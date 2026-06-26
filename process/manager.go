package process

import (
	"fmt"
	"path/filepath"
	"sync"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/calebroseland/mmake/model"
)

// Messages sent back to the TUI
type OutputMsg struct {
	ProcessID string
	Line      string
}

type ExitMsg struct {
	ProcessID string
	ExitCode  int
}

// StateChange is a bubbletea-independent event emitted on process state transitions.
// Subscribers receive these via the channel returned by Subscribe.
type StateChange struct {
	ProcessID string
	State     model.ProcessState
	ExitCode  int
}

// StartedMsg is sent to the TUI program when a process starts, so
// listener-originated starts render without waiting for a poll tick.
type StartedMsg struct{ ProcessID string }

// FocusMsg is sent to the TUI program to focus a process's log tab without
// starting or restarting it. Used by the listener when Run is pressed for an
// already-running process so the user can switch tabs via Stream Deck buttons.
type FocusMsg struct{ ProcessID string }

// RequestFocus sends FocusMsg for id to the TUI program. Nil-safe: if no
// program is set (headless mode), the call is a no-op. The send is dispatched
// from a goroutine to keep the caller's goroutine unblocked.
func (m *Manager) RequestFocus(id string) {
	m.mu.RLock()
	program := m.program
	m.mu.RUnlock()
	if program != nil {
		go program.Send(FocusMsg{ProcessID: id})
	}
}

type ManagedProcess struct {
	Info        model.Process
	SessionName string // tmux session name
	cancel      func()
	done        chan struct{}
}

type Manager struct {
	mu          sync.RWMutex
	processes   map[string]*ManagedProcess
	order       []string // insertion-order process IDs
	program     *tea.Program
	tmux        *TmuxClient
	paneRows    int // last known log panel height
	paneCols    int // last known log panel width
	subscribers map[int]chan StateChange
	nextSubID   int
}

func NewManager(tmux *TmuxClient) *Manager {
	return &Manager{
		processes:   make(map[string]*ManagedProcess),
		tmux:        tmux,
		subscribers: make(map[int]chan StateChange),
	}
}

// Subscribe returns a channel that receives StateChange events for all process
// transitions. The returned cancel func unsubscribes and closes the channel.
// buf sets the channel buffer size (minimum 1).
func (m *Manager) Subscribe(buf int) (<-chan StateChange, func()) {
	if buf < 1 {
		buf = 1
	}
	ch := make(chan StateChange, buf)
	m.mu.Lock()
	id := m.nextSubID
	m.nextSubID++
	m.subscribers[id] = ch
	m.mu.Unlock()
	var once sync.Once
	cancel := func() {
		once.Do(func() {
			m.mu.Lock()
			delete(m.subscribers, id)
			m.mu.Unlock()
			close(ch)
		})
	}
	return ch, cancel
}

// emit fans out non-blocking under RLock so a concurrent cancel() (which
// closes channels only after acquiring the write lock) can never close a
// channel mid-send. Full/slow subscribers drop the event via the default.
func (m *Manager) emit(sc StateChange) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, c := range m.subscribers {
		select {
		case c <- sc:
		default:
		}
	}
}

func (m *Manager) SetProgram(p *tea.Program) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.program = p
}

// npmDirectCommands are npm commands that run directly (npm <cmd>)
// rather than through npm run.
var npmDirectCommands = map[string]bool{
	"install": true, "ci": true, "start": true,
	"test": true, "build": true, "update": true,
	"audit": true, "outdated": true, "publish": true,
}

// CommandFor returns the command string that would be executed for a target.
func CommandFor(repo *model.Repo, targetName string, isNpm bool) string {
	if isNpm {
		if npmDirectCommands[targetName] {
			return fmt.Sprintf("npm %s", targetName)
		}
		return fmt.Sprintf("npm run %s", targetName)
	}
	return fmt.Sprintf("make -C %s %s", repo.Path, targetName)
}

// StartCustom starts a process with a user-provided command string.
func (m *Manager) StartCustom(repo *model.Repo, targetName string, isNpm bool, cmdStr string) error {
	id := repo.Name + ":" + targetName
	m.mu.Lock()

	if existing, ok := m.processes[id]; ok && existing.Info.State == model.ProcessRunning {
		m.mu.Unlock()
		return fmt.Errorf("%s is already running", id)
	}

	dir := repo.Path
	if isNpm {
		dir = filepath.Dir(repo.PackageJSON)
	}

	return m.startProcess(id, repo.Name, targetName, cmdStr, dir)
}

func (m *Manager) Start(repo *model.Repo, targetName string, isNpm bool) error {
	id := repo.Name + ":" + targetName
	m.mu.Lock()

	if existing, ok := m.processes[id]; ok && existing.Info.State == model.ProcessRunning {
		m.mu.Unlock()
		return fmt.Errorf("%s is already running", id)
	}

	var cmdStr string
	var dir string
	if isNpm {
		if npmDirectCommands[targetName] {
			cmdStr = fmt.Sprintf("npm %s", targetName)
		} else {
			cmdStr = fmt.Sprintf("npm run %s", targetName)
		}
		dir = filepath.Dir(repo.PackageJSON)
	} else {
		cmdStr = fmt.Sprintf("make -C %s %s", repo.Path, targetName)
		dir = repo.Path
	}

	return m.startProcess(id, repo.Name, targetName, cmdStr, dir)
}

// startProcess is the shared implementation for Start and StartCustom.
// Caller must hold m.mu.Lock.
func (m *Manager) startProcess(id, repoName, targetName, cmdStr, dir string) error {
	sessionName := SessionName(repoName, targetName)

	// Kill any stale session with the same name
	if m.tmux.HasSession(sessionName) {
		_ = m.tmux.KillSession(sessionName)
	}

	rows := m.paneRows
	cols := m.paneCols
	if rows < 10 {
		rows = 40
	}
	if cols < 20 {
		cols = 120
	}
	err := m.tmux.NewSession(sessionName, cmdStr, dir, rows, cols)
	if err != nil {
		m.mu.Unlock()
		return err
	}

	done := make(chan struct{})
	stopped := make(chan struct{})
	var stopOnce sync.Once
	proc := &ManagedProcess{
		Info: model.Process{
			ID:        id,
			Repo:      repoName,
			Target:    targetName,
			Command:   cmdStr,
			State:     model.ProcessRunning,
			StartedAt: time.Now(),
		},
		SessionName: sessionName,
		cancel:      func() { stopOnce.Do(func() { close(stopped) }) },
		done:        done,
	}
	m.processes[id] = proc
	// Track insertion order — only append if this is a new ID
	found := false
	for _, oid := range m.order {
		if oid == id {
			found = true
			break
		}
	}
	if !found {
		m.order = append(m.order, id)
	}
	program := m.program
	m.mu.Unlock()
	// Lock is NOT held here — safe to call emit (which takes RLock internally).
	m.emit(StateChange{ProcessID: id, State: model.ProcessRunning})
	if program != nil {
		// Start is called synchronously from the TUI's bubbletea Update loop
		// (executeAtCursor → Start → startProcess). Calling program.Send from
		// that goroutine blocks forever once the message channel is full
		// (mouse-cell-motion floods it), since the Update loop is the only
		// drainer. Send from a separate goroutine — the bubbletea-safe pattern.
		go program.Send(StartedMsg{ProcessID: id})
	}

	// Poll to detect when the main command exits.
	// The tmux pane stays alive (sleep wrapper) so background processes keep logging.
	go func() {
		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()

		for {
			select {
			case <-stopped:
				return
			case <-ticker.C:
				if !m.tmux.HasSession(sessionName) {
					// Session was killed externally
					m.mu.Lock()
					proc.Info.State = model.ProcessFailed
					proc.Info.ExitCode = -1
					m.mu.Unlock()
					// Lock is NOT held here — safe to call emit.
					m.emit(StateChange{ProcessID: id, State: model.ProcessFailed, ExitCode: -1})
					close(done)
					if program != nil {
						program.Send(ExitMsg{ProcessID: id, ExitCode: -1})
					}
					return
				}
				if m.tmux.CommandExited(sessionName) {
					// Main command exited; pane stays alive for background output
					exitCode := m.tmux.CommandExitCode(sessionName)
					m.mu.Lock()
					if exitCode == 0 {
						proc.Info.State = model.ProcessExited
					} else {
						proc.Info.State = model.ProcessFailed
					}
					proc.Info.ExitCode = exitCode
					m.mu.Unlock()
					// Lock is NOT held here — safe to call emit.
					exitedState := model.ProcessExited
					if exitCode != 0 {
						exitedState = model.ProcessFailed
					}
					m.emit(StateChange{ProcessID: id, State: exitedState, ExitCode: exitCode})
					close(done)
					if program != nil {
						program.Send(ExitMsg{ProcessID: id, ExitCode: exitCode})
					}
					return
				}
			}
		}
	}()

	return nil
}

// WriteInput sends key sequences to a running process via tmux send-keys.
func (m *Manager) WriteInput(id string, keys ...string) error {
	m.mu.RLock()
	proc, ok := m.processes[id]
	m.mu.RUnlock()

	if !ok {
		return fmt.Errorf("process %s not found", id)
	}

	return m.tmux.SendKeys(proc.SessionName, keys...)
}

// ResizeTmux updates the tmux window size for a process.
func (m *Manager) ResizeTmux(id string, rows, cols int) {
	m.mu.Lock()
	unchanged := m.paneRows == rows && m.paneCols == cols
	m.paneRows = rows
	m.paneCols = cols
	proc, ok := m.processes[id]
	m.mu.Unlock()

	if !ok || unchanged {
		return
	}
	_ = m.tmux.ResizeWindow(proc.SessionName, rows, cols)
}

// CapturePaneContent returns the visible terminal content of a process's tmux pane.
// CapturePaneVisible captures just the visible pane (fast, for auto-scroll).
func (m *Manager) CapturePaneVisible(id string) (string, error) {
	m.mu.RLock()
	proc, ok := m.processes[id]
	m.mu.RUnlock()

	if !ok {
		return "", fmt.Errorf("process %s not found", id)
	}

	return m.tmux.CapturePaneVisible(proc.SessionName)
}

// CapturePaneHistory captures full scrollback (for on-demand scroll).
func (m *Manager) CapturePaneHistory(id string) (string, error) {
	m.mu.RLock()
	proc, ok := m.processes[id]
	m.mu.RUnlock()

	if !ok {
		return "", fmt.Errorf("process %s not found", id)
	}

	return m.tmux.CapturePaneHistory(proc.SessionName)
}

func (m *Manager) Stop(id string) error {
	m.mu.RLock()
	proc, ok := m.processes[id]
	m.mu.RUnlock()

	if !ok {
		return nil
	}

	if proc.Info.State == model.ProcessRunning {
		// Send Ctrl-C to the main command
		_ = m.tmux.SendKeys(proc.SessionName, "C-c")

		select {
		case <-proc.done:
		case <-time.After(5 * time.Second):
		}
	}

	// Always kill the session to clean up the sleep wrapper
	_ = m.tmux.KillSession(proc.SessionName)
	proc.cancel()

	// Wait for poll goroutine to finish
	select {
	case <-proc.done:
	default:
		// If done was already closed, that's fine
	}

	return nil
}

// Remove stops a process (if running) and removes it from the manager entirely.
func (m *Manager) Remove(id string) {
	m.mu.RLock()
	proc, ok := m.processes[id]
	m.mu.RUnlock()

	if ok {
		// Kill the tmux session directly
		_ = m.tmux.KillSession(proc.SessionName)
		proc.cancel()
	}

	m.mu.Lock()
	delete(m.processes, id)
	for i, oid := range m.order {
		if oid == id {
			m.order = append(m.order[:i], m.order[i+1:]...)
			break
		}
	}
	m.mu.Unlock()
	// Lock is NOT held here — safe to call emit.
	m.emit(StateChange{ProcessID: id, State: model.ProcessIdle})
}

func (m *Manager) StopAll() {
	m.mu.RLock()
	ids := make([]string, 0, len(m.processes))
	for id, p := range m.processes {
		if p.Info.State == model.ProcessRunning {
			ids = append(ids, id)
		}
	}
	m.mu.RUnlock()

	for _, id := range ids {
		m.Stop(id)
	}

	// Kill any remaining sessions
	if m.tmux != nil {
		_ = m.tmux.KillAllSessions()
	}
}

func (m *Manager) Get(id string) (*ManagedProcess, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	p, ok := m.processes[id]
	return p, ok
}

func (m *Manager) RunningCount() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	count := 0
	for _, p := range m.processes {
		if p.Info.State == model.ProcessRunning {
			count++
		}
	}
	return count
}

func (m *Manager) FailedCount() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	count := 0
	for _, p := range m.processes {
		if p.Info.State == model.ProcessFailed {
			count++
		}
	}
	return count
}

// ProcessIDs returns all process IDs in the order they were started.
func (m *Manager) ProcessIDs() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	ids := make([]string, len(m.order))
	copy(ids, m.order)
	return ids
}

func (m *Manager) ProcessState(id string) model.ProcessState {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if p, ok := m.processes[id]; ok {
		return p.Info.State
	}
	return model.ProcessIdle
}
