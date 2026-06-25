# mmake In-Process Listener (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an in-process, loopback-only HTTP+SSE listener to a running `mmake` so an external client (the Phase 3 Stream Deck plugin) can invoke **Run / Stop / Dismiss**, query process state, read enriched favorites, and subscribe to live state changes — all over the *same* `*process.Manager` the TUI uses.

**Architecture:** A new `listener/` package wraps `process.Manager`. `process.Manager` gains an additive, bubbletea-independent `Subscribe`/`emit` event hook and a `StartedMsg` TUI nudge. `main.go` starts the listener alongside `tui.Run`, sharing one `Manager`. Discovery via a `0600` `listener.json` handshake file in `~/.config/mmake` carrying an ephemeral port + bearer token. See spec.

**Tech Stack:** Go 1.24, stdlib `net/http` (no new deps), `crypto/rand`, `encoding/json`, Charmbracelet bubbletea (existing).

**Spec:** `docs/superpowers/specs/2026-06-25-mmake-listener-design.md`

## Global Constraints

- Module path is exactly `github.com/calebroseland/mmake`. All new imports use this prefix.
- Go version floor stays `go 1.24.0` (do not edit `go.mod` version lines).
- **No new third-party dependencies.** Use only the standard library (`net/http`, `crypto/rand`, `encoding/json`, `context`, `sync`, `time`) plus the already-present bubbletea import for the TUI nudge.
- The listener binds **`127.0.0.1` only** (`net.Listen("tcp", "127.0.0.1:0")`). Never `0.0.0.0`, never a fixed port.
- Every changed `process.Manager` behavior is **additive** — do not change existing method signatures or remove the existing `program.Send(ExitMsg{…})` calls. Phase 1's headless-core guarantee (§3.6) must hold: a `nil` program and zero subscribers must work exactly as today.
- The favorites on-disk format is **frozen** (`path::cellID`). The listener computes enrichment at runtime; it never writes `config.json`.
- **Identifier model (verified against Phase 1 code — do not deviate):** there are TWO distinct identifiers and they are NOT interchangeable.
  - **cellID** (the favorites key, `tui/grid.go:cellID`): make target → `"<repoName>:<target>"`; npm script → `"<repoName>:npm:<target>"`. `repoName` is path-derived (`/`-separated, **no colons**); npm targets MAY contain colons (`test:unit`). Therefore parse a cellID by splitting on the **FIRST** `:` to get `repoName`, then if the remainder begins with `npm:` it is an npm script (`isNpm=true`, target = remainder after `npm:`), else a make target (target = remainder).
  - **processID** (the manager key, `process/manager.go` `Start`: `id := repo.Name + ":" + targetName`): always `"<repoName>:<target>"` with **no** `npm:` infix, for BOTH make and npm. So for an npm favorite, `processID != cellID`.
  - **Listener verbs (run/stop/dismiss) all take a `cellId`.** The listener resolves it to `(repo, target, isNpm)` and derives `processID = repo.Name + ":" + target`. Run → `mgr.Start(repo, target, isNpm)`; Stop → `mgr.Stop(processID)`; Dismiss → `mgr.Remove(processID)`. Live state for a favorite is `mgr.ProcessState(processID)`, never `ProcessState(cellID)`.
  - `FavoriteDTO` and `ProcessDTO` both carry `processId` so the Phase 3 client can correlate SSE `state` events (keyed by processID) back to favorite buttons (keyed by cellID).
- The handshake file path is `<configDir>/listener.json` where `<configDir>` is `$XDG_CONFIG_HOME/mmake` if set else `~/.config/mmake` (must match `config.configDir()` from Phase 1). Mode `0600`. Written atomically (temp + `os.Rename`). Removed on shutdown.
- Wire protocol is versioned under `/v1/...`; `protocol` integer is `1`.
- macOS `sed -i` requires the empty-arg form: `sed -i '' -e '...'`.
- Source of truth for any Phase-1 file you must read: the standalone repo at `/Users/calebroseland/Sources/github-mattermost/mmake` (Phase 1 must be merged/present first). The original devdash ref is `origin/feat/devdash` in the mattermost repo for cross-reference only.
- Work happens in `/Users/calebroseland/Sources/github-mattermost/mmake`. All paths below are relative to that repo root.
- **Prerequisite:** Phase 1 is implemented (the Go packages `config`, `discovery`, `process`, `model`, `tui` exist and build; `config.configDir()`, `config.Load`, `process.Manager`, `model.Repo` are present). If `go build ./...` fails at the start, stop and resolve Phase 1 first.

---

### Task 1: `process.Manager` — additive state-change subscription + TUI nudge (TDD)

Add a bubbletea-independent event hook so the listener can stream state changes, and a lightweight message so listener-originated `Start`/`Remove` render in the TUI promptly. Purely additive.

**Files:**
- Modify: `process/manager.go`
- Create test: `process/subscribe_test.go`
- Modify (tiny): `tui/messages.go` (add `StartedMsg`) and the TUI update switch in `tui/app.go` to treat `StartedMsg` like an existing refresh (reuse whatever the TUI already does on `ExitMsg` to re-read manager state).

**Interfaces:**
- Produces on `*process.Manager`:
  - `type StateChange struct { ProcessID string; State model.ProcessState; ExitCode int }`
  - `func (m *Manager) Subscribe(buf int) (<-chan StateChange, func())`
  - private `func (m *Manager) emit(sc StateChange)` — non-blocking fan-out to subscribers.
- New `process.StartedMsg struct { ProcessID string }` (or in `tui/messages.go` if that's where existing msgs live — match the existing `OutputMsg`/`ExitMsg` location, which is `process/manager.go`; define `StartedMsg` next to `ExitMsg` in `process/manager.go`).
- Consumes: existing `m.mu`, `m.program`, the poll goroutine, `startProcess`, `Remove`.

- [ ] **Step 1: Write the failing test**

Create `process/subscribe_test.go`. It must not require tmux for the subscription mechanics — test `emit`/`Subscribe` fan-out and non-blocking semantics directly (the methods are pure Go around the mutex). Use a manager with a `nil` tmux client and call the unexported `emit` from within the package.

```go
package process

import (
	"testing"
	"time"

	"github.com/calebroseland/mmake/model"
)

func TestSubscribeReceivesEmittedChanges(t *testing.T) {
	m := NewManager(nil)
	ch, cancel := m.Subscribe(4)
	defer cancel()

	m.emit(StateChange{ProcessID: "a:run", State: model.ProcessRunning})
	select {
	case sc := <-ch:
		if sc.ProcessID != "a:run" || sc.State != model.ProcessRunning {
			t.Fatalf("got %+v", sc)
		}
	case <-time.After(time.Second):
		t.Fatal("no event received")
	}
}

func TestEmitIsNonBlockingWhenBufferFull(t *testing.T) {
	m := NewManager(nil)
	ch, cancel := m.Subscribe(1) // capacity 1
	defer cancel()

	// Fill the buffer, then emit again; must not block.
	m.emit(StateChange{ProcessID: "x", State: model.ProcessRunning})
	done := make(chan struct{})
	go func() {
		m.emit(StateChange{ProcessID: "y", State: model.ProcessExited}) // dropped, must not block
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("emit blocked on full buffer")
	}
	_ = ch
}

func TestCancelUnsubscribes(t *testing.T) {
	m := NewManager(nil)
	ch, cancel := m.Subscribe(1)
	cancel()
	m.emit(StateChange{ProcessID: "z", State: model.ProcessRunning})
	select {
	case _, ok := <-ch:
		if ok {
			t.Fatal("received on cancelled subscription")
		}
	case <-time.After(200 * time.Millisecond):
		// acceptable: no delivery after cancel
	}
}
```

Run: `go test ./process/ -run 'Subscribe|Emit|Cancel'` — expect compile failure (symbols missing).

- [ ] **Step 2: Implement on `process/manager.go`**

Add to the `Manager` struct: `subscribers map[int]chan StateChange` and `nextSubID int` (both guarded by existing `m.mu`). Initialize the map in `NewManager`.

```go
type StateChange struct {
	ProcessID string
	State     model.ProcessState
	ExitCode  int
}

// StartedMsg is sent to the TUI program when a process starts, so
// listener-originated starts render without waiting for a poll tick.
type StartedMsg struct{ ProcessID string }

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

// emit fans out non-blocking; full subscribers drop the event.
func (m *Manager) emit(sc StateChange) {
	m.mu.RLock()
	subs := make([]chan StateChange, 0, len(m.subscribers))
	for _, c := range m.subscribers {
		subs = append(subs, c)
	}
	m.mu.RUnlock()
	for _, c := range subs {
		select {
		case c <- sc:
		default:
		}
	}
}
```

Wire `emit` at the existing transition points (do **not** remove existing `program.Send` calls):
- End of `startProcess` (after `m.mu.Unlock()`, alongside reading `program`): `m.emit(StateChange{ProcessID: id, State: model.ProcessRunning})` and, if `program != nil`, `program.Send(StartedMsg{ProcessID: id})`.
- In the poll goroutine, external-kill branch (after setting `ProcessFailed`): `m.emit(StateChange{ProcessID: id, State: model.ProcessFailed, ExitCode: -1})`.
- In the poll goroutine, command-exited branch: `m.emit(StateChange{ProcessID: id, State: <exited|failed>, ExitCode: exitCode})`.
- In `Remove`, after deleting: `m.emit(StateChange{ProcessID: id, State: model.ProcessIdle})`.

Note: the `emit` call inside the poll goroutine must read the channel snapshot under `RLock`, which is fine — the goroutine does not hold `m.mu` at those points (it locks/unlocks narrowly around the state write). Verify by reading the current goroutine body before editing.

- [ ] **Step 3: TUI nudge**

In `tui/app.go`'s `Update` switch, add a `case process.StartedMsg:` that does the same state-refresh the `process.ExitMsg` case already performs (locate the `ExitMsg` case and mirror it — typically it triggers a re-read of `Manager` and a re-render; reuse that path, do not invent new behavior). This guarantees listener-triggered starts appear in the grid.

- [ ] **Step 4: Run tests + build**

```bash
go test ./process/ -run 'Subscribe|Emit|Cancel' -count=1
go build ./...
go vet ./...
```
Expected: green. The existing `nil`-program path is unchanged (subscribers map simply empty → `emit` is a no-op fan-out).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(process): add state-change Subscribe and StartedMsg nudge

Additive, bubbletea-independent fan-out so the Phase 2 listener can
stream process state. Non-blocking emit preserves the headless-core
guarantee (nil program / no subscribers behaves as before). StartedMsg
lets listener-originated starts render in the TUI grid.

Context: phase 2 listener, task 1."
```

---

### Task 2: `listener` package — DTOs + state mapping (TDD, no I/O)

Pure data layer: the wire DTOs and the `model.ProcessState` ↔ string mapping. Isolated so it's testable without HTTP.

**Files:**
- Create: `listener/dto.go`
- Create test: `listener/dto_test.go`

**Interfaces:**
- `type ProcessDTO struct { ID, Repo, Target, Command, State string; ExitCode int; StartedAt time.Time }` with JSON tags `id,repo,target,command,state,exitCode,startedAt`. `ID` is the **processID** (`repoName:target`, no npm infix), i.e. the key from `mgr.ProcessIDs()`.
- `type FavoriteDTO struct { CellID, ProcessID, Path, Repo, Target, Label, Description string; IsNpm bool; Category string; Resolves bool; State string }` with matching json tags (`cellId`,`processId`,`path`,`repo`,`target`,`label`,`description`,`isNpm`,`category`,`resolves`,`state`). `CellID` is the favorites key (may contain the `npm:` infix); `ProcessID` is the derived manager key (`repoName:target`); the Phase 3 client uses `ProcessID` to match SSE `state` events to this favorite.
- `func stateString(s model.ProcessState) string` → `idle|running|exited|failed`.
- `type apiError struct { Code, Message string }` + helper `errBody(code, msg string)` returning `map[string]any{"error":…}`.

- [ ] **Step 1: Failing test** — `listener/dto_test.go`:

```go
package listener

import (
	"testing"

	"github.com/calebroseland/mmake/model"
)

func TestStateString(t *testing.T) {
	cases := map[model.ProcessState]string{
		model.ProcessIdle:    "idle",
		model.ProcessRunning: "running",
		model.ProcessExited:  "exited",
		model.ProcessFailed:  "failed",
	}
	for in, want := range cases {
		if got := stateString(in); got != want {
			t.Errorf("stateString(%v)=%q want %q", in, got, want)
		}
	}
}
```

Run: `go test ./listener/ -run StateString` → compile failure.

- [ ] **Step 2: Implement `listener/dto.go`** with the structs, `stateString`, and `errBody`. Build the package.

- [ ] **Step 3:** `go test ./listener/ -count=1` green. Commit:

```bash
git add -A && git commit -m "feat(listener): wire DTOs and process-state mapping

Context: phase 2 listener, task 2."
```

---

### Task 3: `listener` core — repo index, verb dispatch, favorites enrichment (TDD)

The transport-agnostic brain. No HTTP yet — methods that the handlers will call, so they're unit-testable without a server or tmux.

**Files:**
- Create: `listener/listener.go`
- Create test: `listener/listener_test.go`

**Interfaces:**
- `type Listener struct { mgr *process.Manager; repos map[string]*model.Repo; cfg config.Config; token string; ... }`
- `func New(mgr *process.Manager, repos []model.Repo, cfg config.Config) *Listener` — builds the `repoName → *model.Repo` index.
- `func (l *Listener) resolve(cellID string) (repo *model.Repo, target string, isNpm bool, err error)` — parse per the Identifier model in Global Constraints: split on the **FIRST** `:` → `repoName` + remainder; look up `repoName` in the index (else `errNotFound`); if the remainder begins with `npm:`, `isNpm=true` and `target = remainder[len("npm:"):]`, else `isNpm=false` and `target = remainder`; verify the target exists in `NpmScripts` (npm) or `MakeTargets` (make) respectively, else `errNotFound`. Do NOT split on the last `:` (npm targets may contain colons) and do NOT "try make then npm" (the `npm:` infix is authoritative).
- `func (l *Listener) processID(repoName, target string) string` — returns `repoName + ":" + target` (the manager key). Verbs use this for Stop/Dismiss/state.
- `func (l *Listener) processes() ([]ProcessDTO, int, int)` — from `mgr.ProcessIDs()` + `mgr.Get(id)` + counts.
- `func (l *Listener) favorites() []FavoriteDTO` — from `cfg.Favorites` (parse `path::cellID`), enriched by the repo index (label/description/isNpm/category/resolves) and live `mgr.ProcessState`.
- Sentinel errors: `errNotFound`, `errAlreadyRunning`, `errBadRequest` (map to codes in Task 4).

**Interfaces consumed:** `process.Manager.{Start,Stop,Remove,ProcessIDs,Get,ProcessState,RunningCount,FailedCount}`, `model.Repo`, `config.Config` (`Favorites`, and the existing `FavPathsMap`/`FavoritesMap` helpers if useful).

- [ ] **Step 1: Failing test** — `listener/listener_test.go`. Use fixture repos (no tmux needed for `resolve`/`favorites`):

```go
package listener

import (
	"testing"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/model"
	"github.com/calebroseland/mmake/process"
)

func fixtureRepos() []model.Repo {
	return []model.Repo{{
		Name: "server", Path: "/abs/server",
		MakeTargets: []model.Target{{Name: "run-server", Description: "Run it", Category: model.CategoryRun}},
		NpmScripts:  []model.NpmScript{{Name: "build", Command: "tsc"}},
		PackageJSON: "/abs/server/package.json",
	}}
}

func TestResolveMakeTarget(t *testing.T) {
	l := New(process.NewManager(nil), fixtureRepos(), config.Config{})
	repo, target, isNpm, err := l.resolve("server:run-server")
	if err != nil || repo.Name != "server" || target != "run-server" || isNpm {
		t.Fatalf("got repo=%v target=%q isNpm=%v err=%v", repo, target, isNpm, err)
	}
}

func TestResolveNpmScriptByInfix(t *testing.T) {
	// npm cellIDs carry the "npm:" infix: "<repo>:npm:<script>".
	l := New(process.NewManager(nil), fixtureRepos(), config.Config{})
	repo, target, isNpm, err := l.resolve("server:npm:build")
	if err != nil || repo.Name != "server" || target != "build" || !isNpm {
		t.Fatalf("got repo=%v target=%q isNpm=%v err=%v", repo, target, isNpm, err)
	}
}

func TestResolveNpmScriptWithColonInName(t *testing.T) {
	// npm script names may contain colons; only the FIRST ":" splits repo
	// and the "npm:" prefix marks it npm. Add such a script to the fixture.
	repos := fixtureRepos()
	repos[0].NpmScripts = append(repos[0].NpmScripts, model.NpmScript{Name: "test:unit", Command: "vitest"})
	l := New(process.NewManager(nil), repos, config.Config{})
	repo, target, isNpm, err := l.resolve("server:npm:test:unit")
	if err != nil || repo.Name != "server" || target != "test:unit" || !isNpm {
		t.Fatalf("got repo=%v target=%q isNpm=%v err=%v", repo, target, isNpm, err)
	}
}

func TestResolveUnknownRepo(t *testing.T) {
	l := New(process.NewManager(nil), fixtureRepos(), config.Config{})
	if _, _, _, err := l.resolve("nope:x"); err != errNotFound {
		t.Fatalf("want errNotFound, got %v", err)
	}
}

func TestProcessIDHasNoNpmInfix(t *testing.T) {
	l := New(process.NewManager(nil), fixtureRepos(), config.Config{})
	if got := l.processID("server", "build"); got != "server:build" {
		t.Fatalf("processID = %q, want server:build (no npm infix)", got)
	}
}

func TestFavoritesEnrichment(t *testing.T) {
	cfg := config.Config{Favorites: []string{
		"server::server:run-server", // make, resolves
		"server::server:npm:build",  // npm, resolves
		"server::server:ghost",      // does not resolve
	}}
	l := New(process.NewManager(nil), fixtureRepos(), cfg)
	favs := l.favorites()
	byID := map[string]FavoriteDTO{}
	for _, f := range favs {
		byID[f.CellID] = f
	}
	if f := byID["server:run-server"]; !f.Resolves || f.IsNpm || f.Description != "Run it" || f.ProcessID != "server:run-server" {
		t.Fatalf("run-server enrichment wrong: %+v", f)
	}
	if f := byID["server:npm:build"]; !f.Resolves || !f.IsNpm || f.Target != "build" || f.ProcessID != "server:build" {
		t.Fatalf("npm build enrichment wrong (ProcessID must drop the npm infix): %+v", f)
	}
	if f := byID["server:ghost"]; f.Resolves {
		t.Fatalf("ghost should not resolve: %+v", f)
	}
}
```

Run: `go test ./listener/ -run 'Resolve|Favorites'` → compile failure.

- [ ] **Step 2: Implement `listener/listener.go`.** Notes:
  - Parse `cellID` per the Identifier model (Global Constraints): split on the **FIRST** `:` (`strings.Index`) for `repoName`; if the remainder has prefix `"npm:"` it is npm (target = remainder after the prefix), else make (target = remainder). Never `strings.LastIndex`.
  - `favorites()`: iterate `cfg.Favorites`; `parseFav` is unexported in `config`, so split each entry on the FIRST `"::"` here (`strings.Index`; the `::` separator is part of the frozen format — document the literal). The right side is the cellID; derive `repo`/`target`/`isNpm` via the same first-`:`+`npm:` rule; `resolves` = repo found AND target found in the matching list. Set `ProcessID = repoName + ":" + target` (NO npm infix) for every entry (even unresolved — best-effort from the parsed cellID).
  - `category` = `model.CategoryName(t.Category)` when it's a resolved Make target, else `""`.
  - `state` = `stateString(l.mgr.ProcessState(processID))` — use the **processID**, never the cellID (they differ for npm).
- Add `runByCellID`, `stopByCellID`, `dismissByCellID` methods that resolve the cellID, derive the processID, call the manager, and map errors:
  - `runByCellID(cellID)`: `resolve` → `mgr.Start(repo, target, isNpm)`; if the error string indicates already-running, return `errAlreadyRunning`. (Manager returns a formatted error; detect via `strings.Contains(err.Error(), "already running")` — documented coupling; Phase 1 exposes no sentinel, so string-match and add a code comment.)
  - `stopByCellID(cellID)`: `resolve` → `mgr.Stop(processID)` (no-op on unknown processID is fine).
  - `dismissByCellID(cellID)`: `resolve` → `mgr.Remove(processID)`.
  - Rationale: all three verbs take a cellID (what the Phase 3 client has from favorites); the listener owns the cellID→processID mapping so the client never has to.

- [ ] **Step 3:** `go test ./listener/ -count=1` green. `go vet ./...`. Commit:

```bash
git add -A && git commit -m "feat(listener): repo index, verb dispatch, favorites enrichment

Context: phase 2 listener, task 3."
```

---

### Task 4: HTTP handlers + auth (TDD with httptest)

Wrap the core in `net/http` with bearer-token auth and the `/v1/...` routes. Test with `net/http/httptest` (no real port, no tmux for the read/auth paths).

**Files:**
- Create: `listener/http.go`
- Create test: `listener/http_test.go`

**Interfaces:**
- `func (l *Listener) handler() http.Handler` — returns a `*http.ServeMux` (Go 1.22+ method+path patterns) wrapped in an auth middleware.
- Routes per spec §3.1: `GET /v1/ping`, `GET /v1/processes`, `GET /v1/favorites`, `POST /v1/run`, `POST /v1/stop`, `POST /v1/dismiss`, `GET /v1/events`.
- Auth middleware: require `Authorization: Bearer <l.token>`; mismatch/missing → `401` `errBody("unauthorized",…)`. (Exempt nothing — even `/ping` requires the token, so a prober without the file gets 401.)
- Error mapping: `errNotFound`→404, `errAlreadyRunning`→409, `errBadRequest`/JSON decode failure→400, else→500. Always JSON `errBody`.

- [ ] **Step 1: Failing test** — `listener/http_test.go`:

```go
package listener

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/process"
)

func newTestListener() *Listener {
	l := New(process.NewManager(nil), fixtureRepos(), config.Config{
		Favorites: []string{"server::server:run-server"},
	})
	l.token = "secret"
	return l
}

func TestPingRequiresToken(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()

	resp, _ := http.Get(srv.URL + "/v1/ping")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("no token: got %d want 401", resp.StatusCode)
	}

	req, _ := http.NewRequest("GET", srv.URL+"/v1/ping", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ = http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("with token: got %d want 200", resp.StatusCode)
	}
	var body map[string]any
	json.NewDecoder(resp.Body).Decode(&body)
	if body["name"] != "mmake" || body["protocol"] == nil {
		t.Fatalf("ping body=%v", body)
	}
}

func TestRunUnknownCellIs404(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()
	req, _ := http.NewRequest("POST", srv.URL+"/v1/run", strings.NewReader(`{"cellId":"nope:x"}`))
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("got %d want 404", resp.StatusCode)
	}
}

func TestFavoritesEndpoint(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()
	req, _ := http.NewRequest("GET", srv.URL+"/v1/favorites", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("got %d", resp.StatusCode)
	}
	var body struct{ Favorites []FavoriteDTO }
	json.NewDecoder(resp.Body).Decode(&body)
	if len(body.Favorites) != 1 || body.Favorites[0].CellID != "server:run-server" {
		t.Fatalf("favorites=%+v", body.Favorites)
	}
}
```

Run: `go test ./listener/ -run 'Ping|Run|Favorites'` → compile failure.

- [ ] **Step 2: Implement `listener/http.go`.** Use `http.NewServeMux` with patterns like `mux.HandleFunc("POST /v1/run", …)`. Auth middleware wraps the mux. The three verb endpoints (`/v1/run`, `/v1/stop`, `/v1/dismiss`) all accept the SAME body `{"cellId": "<cellID>"}` and call `runByCellID`/`stopByCellID`/`dismissByCellID` respectively (the listener maps cellID→processID internally; the client only ever sends cellIDs). A missing/empty `cellId` → `errBadRequest` (400). On success return `200` with the affected favorite's current `ProcessDTO`/state (or `{"ok":true,"processId":"…"}` for stop/dismiss). `/v1/ping` returns `{"name":"mmake","version":Version,"pid":os.Getpid(),"protocol":1}` (define a package `Version` const or accept it via `New`; simplest: a package-level `const Protocol = 1` and a `version` string set from `main` via a field — keep it a field `l.version`). JSON-encode all responses; set `Content-Type: application/json`.

  `/v1/events` (SSE): set `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`; flush after each write; on connect call `l.mgr.Subscribe(16)`, write a `snapshot` event from `l.processes()`, then loop: on each `StateChange` write a `state` event, plus a 15s keep-alive `:` comment via a `time.Ticker`; exit and `cancel()` when `r.Context().Done()`. Use `http.NewResponseController(w).Flush()` (Go 1.20+) for flushing.

- [ ] **Step 3:** `go test ./listener/ -count=1` green. Add an SSE test if feasible (open the stream with a context, read the first `event: snapshot` line, cancel). Keep it short and deterministic. `go vet ./...`. Commit:

```bash
git add -A && git commit -m "feat(listener): HTTP+SSE handlers with bearer-token auth

Context: phase 2 listener, task 4."
```

---

### Task 5: Server lifecycle + handshake file (TDD where pure, integration where not)

Bind loopback, generate the token, write/remove `listener.json` atomically, serve, shut down.

**Files:**
- Create: `listener/server.go`
- Create test: `listener/server_test.go`

**Interfaces:**
- `type HandshakeInfo struct { Protocol int; PID int; URL, Token, StartedAt string }` (json: `protocol,pid,url,token,startedAt`).
- `func (l *Listener) Start(ctx context.Context) (HandshakeInfo, error)` — `crypto/rand` token (hex), `net.Listen("tcp","127.0.0.1:0")`, set `l.token`, build `HandshakeInfo` (`url = "http://"+addr`), write handshake file atomically (`0600`), serve `l.handler()` on the listener via `http.Serve` in a goroutine.
- `func (l *Listener) Shutdown(ctx context.Context) error` — remove the handshake file, `http.Server.Shutdown(ctx)`.
- `func handshakePath() string` — `filepath.Join(configDir, "listener.json")` mirroring `config.configDir()` resolution. (Reimplement the XDG logic here to avoid touching `config`'s unexported `configDir`; or add an exported `config.Dir()` in a one-line additive change to Phase 1 `config` — **decision: add `config.Dir() string` exported wrapper** so both `config.json` and `listener.json` agree on the directory. This is additive, no format change. Flag in commit.)
- `func writeHandshakeAtomic(path string, info HandshakeInfo) error` — write to `path+".tmp"` `0600`, `os.Rename`.

- [ ] **Step 1: Failing test** — `listener/server_test.go`. Test the pure pieces deterministically:

```go
package listener

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestWriteHandshakeAtomicMode0600(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "listener.json")
	info := HandshakeInfo{Protocol: 1, PID: 42, URL: "http://127.0.0.1:9", Token: "t", StartedAt: "now"}
	if err := writeHandshakeAtomic(p, info); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode=%v want 0600", fi.Mode().Perm())
	}
	var got HandshakeInfo
	b, _ := os.ReadFile(p)
	json.Unmarshal(b, &got)
	if got.Protocol != 1 || got.PID != 42 || got.Token != "t" {
		t.Fatalf("roundtrip=%+v", got)
	}
}
```

Add a `handshakePath` test that sets `XDG_CONFIG_HOME` via `t.Setenv` and asserts the path ends in `mmake/listener.json`.

- [ ] **Step 2: Implement `listener/server.go`** and the additive `config.Dir()` (move/duplicate the existing `configDir()` body into an exported `Dir()` and have the unexported one call it, or just export — keep behavior identical, including the XDG branch and `~/.config/mmake`). Build.

- [ ] **Step 3: Integration test (real loopback).** Add `TestStartServesPingAndCleansUp`:
  - `t.Setenv("XDG_CONFIG_HOME", t.TempDir())`.
  - `l := newTestListener()` (manager with `nil` tmux — fine, no process started).
  - `info, err := l.Start(ctx)`; assert handshake file exists at `handshakePath()`.
  - `GET info.URL+"/v1/ping"` with `Authorization: Bearer info.Token` → 200.
  - `l.Shutdown(ctx)`; assert handshake file removed and the port no longer accepts.

- [ ] **Step 4:** `go test ./listener/ -count=1` green; `go build ./...`; `go vet ./...`. Commit:

```bash
git add -A && git commit -m "feat(listener): loopback server lifecycle + 0600 handshake file

Adds config.Dir() (additive export) so listener.json shares the mmake
config dir resolution with config.json.

Context: phase 2 listener, task 5."
```

---

### Task 6: Wire the listener into `main.go` (integration)

Start the listener alongside the TUI, sharing the one `*process.Manager`; best-effort (a bind failure logs and continues so the TUI still runs); shut down on exit.

**Files:**
- Modify: `main.go`

**Interfaces consumed:** `listener.New`, `(*Listener).Start`, `(*Listener).Shutdown`; existing `discovery.ScanRoots`/`ScanAll`, `process.NewManager`, `tui.Run`, `config.Load`.

- [ ] **Step 1:** After the manager is created and repos resolved, before `tui.Run`:

```go
lis := listener.New(mgr, repos, cfg)
ctx, cancel := context.WithCancel(context.Background())
defer cancel()
if info, err := lis.Start(ctx); err != nil {
	fmt.Fprintf(os.Stderr, "warning: listener disabled: %v\n", err)
} else {
	fmt.Fprintf(os.Stderr, "listener: %s (token in %s)\n", info.URL, /* handshake path */ "~/.config/mmake/listener.json")
	defer func() {
		shCtx, shCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer shCancel()
		_ = lis.Shutdown(shCtx)
	}()
}
```

Place the `Shutdown` defer so it runs after `tui.Run` returns. Ensure `cfg` (the loaded `config.Config`) is in scope (Phase 1 `main.go` already loads it; if it only kept `cfg.Depth`, retain the full `cfg`).

- [ ] **Step 2:** `go build ./...` and a manual smoke test (requires tmux):

```bash
go build -o /tmp/mmake . && (cd /some/project && /tmp/mmake) &
# in another shell:
TOKEN=$(python3 -c "import json;print(json.load(open(__import__('os').path.expanduser('~/.config/mmake/listener.json')))['token'])")
URL=$(python3 -c "import json;print(json.load(open(__import__('os').path.expanduser('~/.config/mmake/listener.json')))['url'])")
curl -s -H "Authorization: Bearer $TOKEN" "$URL/v1/ping"; echo
curl -s -H "Authorization: Bearer $TOKEN" "$URL/v1/favorites"; echo
```
Expected: ping returns `{"name":"mmake",...,"protocol":1}`; favorites returns the enriched list. Quit `mmake` (q) → confirm `~/.config/mmake/listener.json` is removed.

- [ ] **Step 3:** Commit:

```bash
git add -A && git commit -m "feat: start in-process listener alongside the TUI

Listener shares the single process.Manager; best-effort start (TUI runs
even if the listener can't bind); handshake file removed on exit.

Context: phase 2 listener, task 6."
```

---

### Task 7: Docs + README

**Files:**
- Modify: `README.md` (add a "Listener (Phase 2)" section: what it is, ephemeral lifecycle, `listener.json` location/shape, the `/v1` endpoints table, security posture, and a `curl` example).
- Create: `docs/listener-protocol.md` (the authoritative wire reference: endpoints, DTOs, SSE framing, error codes — lifted from the spec §3–§4 so external clients have one canonical doc).

- [ ] **Step 1:** Write the docs (mirror spec §3.1, §4.3, §5, §6).
- [ ] **Step 2:** Verify the markdown renders (no broken tables) and the endpoint table matches `listener/http.go` exactly.
- [ ] **Step 3:** Commit:

```bash
git add -A && git commit -m "docs: document the mmake listener protocol and config

Context: phase 2 listener, task 7."
```

---

### Task 8: Full verification gate

- [ ] `go build ./...` — clean.
- [ ] `go vet ./...` — clean.
- [ ] `go test ./... -count=1` — all green (process + listener tests).
- [ ] `golangci-lint run` (or the repo's `make lint`) — clean.
- [ ] Manual: two `mmake` instances → confirm last-writer-wins on `listener.json` (documented behavior, not a bug).
- [ ] Confirm the Phase 1 headless-core invariant: `go test ./process/ ./discovery/ ./config/ -count=1` still green; a `Manager` with `nil` program and no subscribers behaves as before.
- [ ] Commit any lint fixes:

```bash
git add -A && git commit -m "chore(listener): lint and verification pass

Context: phase 2 listener, task 8."
```

---

## Sequencing & dependencies

Task 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 (each builds on the prior). Tasks 2–4 are pure/`httptest` and need no tmux; Tasks 5–6 touch real sockets/files; Task 6 needs tmux for the full smoke test. The single Phase-1-file edit (`process/manager.go`, `tui/*`, and the additive `config.Dir()`) is isolated to Tasks 1 and 5 and is **additive only** — see the spec's Phase 1 revisit flags (§10).
