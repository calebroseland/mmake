// Package listener provides the transport-agnostic core of the mmake HTTP
// listener: repo index, cellID resolution, verb dispatch, and favorites
// enrichment. No HTTP logic lives here — handlers call these methods.
package listener

import (
	"errors"
	"net/http"
	"strings"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/model"
	"github.com/calebroseland/mmake/process"
)

// Sentinel errors returned by the verb methods and resolve.
var (
	errNotFound       = errors.New("not found")
	errAlreadyRunning = errors.New("already running")
	errBadRequest     = errors.New("bad request")
)

// Listener is the transport-agnostic brain of the mmake HTTP API.
// It owns the repo index and bridges cellIDs to processIDs.
type Listener struct {
	mgr     *process.Manager
	repos   map[string]*model.Repo // keyed by repo.Name
	cfg     config.Config
	token   string
	version string
	srv     *http.Server
}

// SetVersion sets the version string reported by GET /v1/ping.
func (l *Listener) SetVersion(v string) { l.version = v }

// New constructs a Listener, building a repoName → *model.Repo index.
func New(mgr *process.Manager, repos []model.Repo, cfg config.Config) *Listener {
	idx := make(map[string]*model.Repo, len(repos))
	for i := range repos {
		r := repos[i]
		idx[r.Name] = &r
	}
	return &Listener{mgr: mgr, repos: idx, cfg: cfg}
}

// resolve parses a cellID and returns the repo, target name, and whether it is
// an npm script.
//
// CellID format (frozen):
//   - make:  "<repoName>:<target>"                    e.g. "server:run-server"
//   - npm:   "<repoName>:npm:<target>"                e.g. "server:npm:build"
//     npm targets may themselves contain colons e.g. "server:npm:test:unit"
//
// Algorithm: split on the FIRST ":" (strings.Index, NOT LastIndex) to obtain
// repoName and remainder. If remainder has prefix "npm:", isNpm=true and
// target = remainder[len("npm:"):]. Verify the target exists in the
// appropriate slice. Do NOT try-make-then-npm; the npm: infix is authoritative.
func (l *Listener) resolve(cellID string) (repo *model.Repo, target string, isNpm bool, err error) {
	idx := strings.Index(cellID, ":")
	if idx < 0 {
		return nil, "", false, errNotFound
	}
	repoName := cellID[:idx]
	remainder := cellID[idx+1:]

	repo, ok := l.repos[repoName]
	if !ok {
		return nil, "", false, errNotFound
	}

	const npmPrefix = "npm:"
	if strings.HasPrefix(remainder, npmPrefix) {
		target = remainder[len(npmPrefix):]
		// Verify the npm script exists.
		for _, s := range repo.NpmScripts {
			if s.Name == target {
				return repo, target, true, nil
			}
		}
		return nil, "", false, errNotFound
	}

	// Make target — remainder is the full target name (may not contain colons,
	// but we accept whatever is there and validate against MakeTargets).
	target = remainder
	for _, t := range repo.MakeTargets {
		if t.Name == target {
			return repo, target, false, nil
		}
	}
	return nil, "", false, errNotFound
}

// processID returns the manager key for a repo/target pair. Unlike the cellID
// for npm scripts (which carries the "npm:" infix), the processID never does:
// it is always "<repoName>:<target>".
func (l *Listener) processID(repoName, target string) string {
	return repoName + ":" + target
}

// processes returns a snapshot of all managed processes as DTOs plus running
// and failed counts.
func (l *Listener) processes() ([]ProcessDTO, int, int) {
	ids := l.mgr.ProcessIDs()
	dtos := make([]ProcessDTO, 0, len(ids))
	for _, id := range ids {
		mp, ok := l.mgr.Get(id)
		if !ok {
			continue
		}
		dtos = append(dtos, ProcessDTO{
			ID:        mp.Info.ID,
			Repo:      mp.Info.Repo,
			Target:    mp.Info.Target,
			Command:   mp.Info.Command,
			State:     stateString(mp.Info.State),
			ExitCode:  mp.Info.ExitCode,
			StartedAt: mp.Info.StartedAt,
		})
	}
	return dtos, l.mgr.RunningCount(), l.mgr.FailedCount()
}

// favorites returns all configured favorites enriched with live state and repo
// metadata. Each entry in cfg.Favorites has the frozen format:
//
//	"<relativePath>::<cellID>"
//
// The "::" separator (const favSep in config, two colons) is split locally here
// because config.parseFav is unexported. We split on the FIRST occurrence of
// "::" via strings.Index to correctly handle repoNames that contain "/".
//
// State is keyed by processID (never cellID) so that npm favorites (where
// cellID != processID) show the correct running state.
func (l *Listener) favorites() []FavoriteDTO {
	const sep = "::"
	dtos := make([]FavoriteDTO, 0, len(l.cfg.Favorites))

	for _, entry := range l.cfg.Favorites {
		// Split "path::cellID" on the FIRST "::".
		var path, cellID string
		if i := strings.Index(entry, sep); i >= 0 {
			path = entry[:i]
			cellID = entry[i+len(sep):]
		} else {
			// Legacy format: no path prefix, entire entry is the cellID.
			cellID = entry
		}

		dto := FavoriteDTO{
			CellID: cellID,
			Path:   path,
		}

		// Parse the cellID using the same FIRST-colon + npm-prefix rule.
		idx := strings.Index(cellID, ":")
		var repoName, remainder string
		if idx >= 0 {
			repoName = cellID[:idx]
			remainder = cellID[idx+1:]
		}

		const npmPrefix = "npm:"
		var target string
		var isNpm bool
		if strings.HasPrefix(remainder, npmPrefix) {
			target = remainder[len(npmPrefix):]
			isNpm = true
		} else {
			target = remainder
		}

		// Best-effort processID even for unresolved entries.
		pid := l.processID(repoName, target)
		dto.ProcessID = pid
		dto.IsNpm = isNpm
		dto.Target = target
		dto.Repo = repoName

		// Attempt enrichment from the repo index.
		if repo, ok := l.repos[repoName]; ok {
			if isNpm {
				for _, s := range repo.NpmScripts {
					if s.Name == target {
						dto.Resolves = true
						dto.Label = target
						break
					}
				}
			} else {
				for _, t := range repo.MakeTargets {
					if t.Name == target {
						dto.Resolves = true
						dto.Description = t.Description
						dto.Label = t.Name
						dto.Category = model.CategoryName(t.Category)
						break
					}
				}
			}
		}

		// State is always keyed by processID (not cellID) — for npm, these differ.
		dto.State = stateString(l.mgr.ProcessState(pid))

		dtos = append(dtos, dto)
	}
	return dtos
}

// runByCellID resolves a cellID and starts the corresponding process.
// If the process is already running, errAlreadyRunning is returned.
// In both the fresh-start and already-running cases, RequestFocus is called so
// the TUI focuses the target's log tab — letting the user switch between
// running tabs by pressing Run buttons (e.g. on a Stream Deck).
// The "already running" detection is a string match on the error from
// process.Manager.Start — Manager exposes no sentinel for this condition.
func (l *Listener) runByCellID(cellID string) error {
	repo, target, isNpm, err := l.resolve(cellID)
	if err != nil {
		return err
	}
	pid := l.processID(repo.Name, target)
	if err := l.mgr.Start(repo, target, isNpm); err != nil {
		// Manager returns "<id> is already running" — string-match because
		// process.Manager exposes no sentinel error for this condition.
		if strings.Contains(err.Error(), "already running") {
			l.mgr.RequestFocus(pid)
			return errAlreadyRunning
		}
		return err
	}
	// Fresh start: StartedMsg handles the focus via startProcess, but
	// RequestFocus here is harmless and keeps the call site symmetric.
	// For the already-running path above, this is the sole focus trigger.
	l.mgr.RequestFocus(pid)
	return nil
}

// stopByCellID resolves a cellID and stops the corresponding process.
// A no-op if the processID is unknown to the manager.
func (l *Listener) stopByCellID(cellID string) error {
	repo, target, _, err := l.resolve(cellID)
	if err != nil {
		return err
	}
	pid := l.processID(repo.Name, target)
	return l.mgr.Stop(pid)
}

// dismissByCellID resolves a cellID and removes the corresponding process
// from the manager entirely.
func (l *Listener) dismissByCellID(cellID string) error {
	repo, target, _, err := l.resolve(cellID)
	if err != nil {
		return err
	}
	pid := l.processID(repo.Name, target)
	l.mgr.Remove(pid)
	return nil
}
