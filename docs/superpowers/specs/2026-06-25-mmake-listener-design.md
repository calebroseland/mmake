# mmake In-Process Listener — Design Spec (Phase 2)

**Date:** 2026-06-25
**Status:** Proposed design, pending implementation plan
**Scope:** Phase 2 only (the in-process command listener). Phase 3 (Stream Deck plugin) consumes this listener and is specified separately in `docs/superpowers/specs/2026-06-25-streamdeck-plugin-design.md`.
**Depends on:** Phase 1 extraction — `docs/superpowers/specs/2026-06-25-mmake-extraction-design.md` (esp. §3.3 config, §3.4.1 favorites, §3.6 the headless-core seam) and the Phase 1 plan `docs/superpowers/plans/2026-06-25-mmake-extraction.md`.

---

## 1. Context & Goal

`mmake` is a Bubbletea terminal UI that discovers and runs Make targets / npm scripts across repos, each in an isolated tmux session, coordinated by a single `*process.Manager`. Phase 1 lifted it into a standalone module (`github.com/calebroseland/mmake`) and verified (§3.6) that `discovery` + `process.Manager` + `config` + `model` form a TUI-independent "core."

**Goal of Phase 2:** add an **in-process listener** to a running `mmake` so an external client (specifically the Phase 3 Stream Deck plugin, but the transport is generic) can trigger the same three lifecycle verbs the TUI exposes:

- **Run** → `Manager.Start(repo, target, isNpm)`
- **Stop** → `Manager.Stop(id)`
- **Dismiss** → `Manager.Remove(id)`

plus a **list/status** query and a **state-change event stream** so the client can reflect each process's running / exited / failed state on physical buttons.

The listener shares the *same* `*process.Manager` instance the TUI uses. Commands from the listener must take effect in the live TUI grid, and TUI actions must be observable through the listener's status/event surface — there is one source of truth.

### 1.1 The hard constraint: the listener is ephemeral

Per the user requirement, the listener **lives inside the running `mmake` process** ("while running can receive commands from a Stream Deck plugin"). It is **not** a separate always-on daemon. Implications, which this design must honor:

- The listener starts when `mmake` starts and dies when `mmake` exits.
- A client (Stream Deck) can only execute commands **while `mmake` is running**. When `mmake` is not running, the client must degrade gracefully and clearly surface "mmake not running" rather than failing opaquely. (How the *client* surfaces this is a Phase 3 concern; Phase 2's job is to make "not running" cheaply and unambiguously **detectable** — see §6, the discovery/handshake file.)
- There is no persistence of process state across `mmake` restarts. tmux sessions may outlive the process (the Phase 1 backend keeps panes alive via a sleep wrapper and cleans stale sessions on next launch), but the listener's in-memory view resets each run.

### Non-goals (Phase 2)

- No daemonization, no auto-start, no system service. (Could be a future phase; explicitly out of scope.)
- No remote / network-exposed control. Loopback only.
- No new TUI features beyond the minimal wiring needed for listener-originated actions to render (§7).
- No change to the favorites on-disk wire format (Phase 1 froze it; Phase 3 reads it). Any enrichment is additive and served by the listener at runtime, never by rewriting the favorites file (§5).
- No multi-client coordination semantics beyond "many readers, idempotent writers" (§4.4). The listener does not arbitrate between the TUI and N Stream Decks; the `Manager`'s existing mutex + idempotent verbs are the whole story.

---

## 2. Reused core (from Phase 1 §3.6)

The listener is a thin adapter over already-existing, already-thread-safe methods on `*process.Manager`:

| Verb / query | `Manager` method | Notes |
|---|---|---|
| Run | `Start(repo *model.Repo, target string, isNpm bool) error` | Errors if `id` already running. `id = repo.Name + ":" + target`. |
| Stop | `Stop(id string) error` | Sends `C-c`, waits up to 5s, kills tmux session. No-op if unknown id. |
| Dismiss | `Remove(id string)` | Kills session + deletes from manager + order list. |
| List ids | `ProcessIDs() []string` | Insertion order. |
| State of one | `ProcessState(id string) model.ProcessState` | `Idle/Running/Exited/Failed`. |
| Full record | `Get(id string) (*ManagedProcess, bool)` | Exposes `Info model.Process` (Repo, Target, Command, State, StartedAt, ExitCode). |
| Counters | `RunningCount()`, `FailedCount()` | For at-a-glance status. |
| Command preview | `process.CommandFor(repo, target, isNpm) string` | Pure; useful for the enrichment endpoint (§5). |

`Manager` already guards all state with `sync.RWMutex`, and it already pushes `process.ExitMsg{ProcessID, ExitCode}` to a `*tea.Program` when a process exits (when one is set). Phase 2 adds **one** new capability to the core: a way to subscribe to state changes that does **not** require a `*tea.Program` (so the listener can stream events). See §4.3.

**Repo lookup gap.** `Start` needs a `*model.Repo` (for `Path` / `PackageJSON` / `Name`), but the listener receives a string identifier from the wire. The listener owns an index `map[string]*model.Repo` keyed by repo name, built from the discovered `[]model.Repo` at startup. The wire identifier is the `cellID` (`repoName:target`), which the listener splits to find the repo and target. Whether a target is npm is resolved from the repo's `MakeTargets` / `NpmScripts` slices, not trusted from the client (§4.2).

---

## 3. Design question 1 — Transport

**Options weighed:**

| Option | Calling from Node (Stream Deck) | Eventing | Security surface | Verdict |
|---|---|---|---|---|
| **Loopback HTTP/1.1 + SSE** | `fetch()` built into Node 20/24 — zero deps for commands; SSE consumed with a streamed `fetch` body reader | Server-Sent Events over a long-lived `GET` — trivial in Node | Bind `127.0.0.1` only; bearer token header | **Chosen** |
| Loopback WebSocket | Needs a `ws` dependency in the plugin (Node has no built-in WS *client* in the stable API surface the SDK targets); full-duplex we don't need | Native bidirectional | Same as HTTP; plus handshake/upgrade complexity | Rejected — full-duplex is overkill; adds a Node dep |
| Unix domain socket | Node `net` can dial a UDS path, but you must hand-roll HTTP framing or a line protocol over it; awkward from the Stream Deck plugin | Manual | Strongest (filesystem perms, no port at all) | Rejected as primary; see note |

**Recommendation: loopback HTTP/1.1 on `127.0.0.1` with a bearer-token handshake, commands as JSON request/response, and a state-change feed as Server-Sent Events (SSE) on a dedicated endpoint.**

Rationale:

1. **Lowest client friction.** The Stream Deck plugin is Node (v20/v24 per the SDK). Node's global `fetch` calls the command endpoints with no extra dependency, and SSE is just a `GET` whose body is read incrementally — also dependency-free. WebSocket would force a `ws` dependency for marginal benefit because our traffic is strictly request/response + a one-way event stream (server→client). UDS would force the plugin to implement HTTP-over-socket or a bespoke framing.
2. **Security is adequate with localhost + token.** Binding to `127.0.0.1` means no other host can reach it. The residual risk is *other local processes / browser pages* hitting the port. We mitigate with (a) a per-run random bearer token the client must echo, and (b) sending the token + port out-of-band via a 0600 handshake file (§6) — never over the network, never discoverable by a browser. A web page cannot read the handshake file and cannot read our responses cross-origin (we set no permissive CORS), so DNS-rebinding/CSRF-style local attacks can't exfiltrate or usefully drive it. This is the same posture used by countless local dev tools and is sufficient for a developer-workstation control plane that only runs Make targets the developer already configured.
3. **UDS stays as a documented hardening option.** If a future requirement demands eliminating the localhost port entirely, the same HTTP handlers can be served over a UDS (`net.Listen("unix", …)`), and the handshake file would carry the socket path instead of a port. The wire protocol below is transport-agnostic by design. We note this rather than build it now.

### 3.1 Wire protocol (HTTP)

Base URL: `http://127.0.0.1:<port>`. All requests must carry `Authorization: Bearer <token>` (the token from the handshake file, §6). Missing/wrong token → `401`. All request and response bodies are JSON (`Content-Type: application/json`), except SSE (`text/event-stream`).

A small, explicit, versioned surface:

| Method & path | Purpose | Request body | Success response |
|---|---|---|---|
| `GET /v1/ping` | Liveness + identity check | — | `200 {"name":"mmake","version":"<v>","pid":<int>,"protocol":1}` |
| `GET /v1/processes` | List all tracked processes + state | — | `200 {"processes":[ProcessDTO...],"running":<int>,"failed":<int>}` |
| `GET /v1/favorites` | Enriched favorites (labels + isNpm + resolvability) | — | `200 {"favorites":[FavoriteDTO...]}` (see §5) |
| `POST /v1/run` | Run a target | `{"cellId":"repo:target"}` **or** `{"repo":"…","target":"…"}` | `200 {"id":"repo:target","state":"running"}` |
| `POST /v1/stop` | Stop a process | `{"id":"repo:target"}` | `200 {"id":"…","state":"<state>"}` |
| `POST /v1/dismiss` | Remove a process | `{"id":"repo:target"}` | `200 {"id":"…","state":"idle"}` |
| `GET /v1/events` | SSE state-change stream | — | `200 text/event-stream` (see §4.3) |

`/v1/` prefix + the `protocol` integer in `/ping` give us a forward-compatible versioning hook without committing to anything heavier.

**`ProcessDTO`** (mirror of `model.Process`, JSON-friendly, state as a string):

```json
{
  "id": "server:run-server",
  "repo": "server",
  "target": "run-server",
  "command": "make -C /abs/path run-server",
  "state": "running",
  "exitCode": 0,
  "startedAt": "2026-06-25T15:00:00Z"
}
```

`state` ∈ `"idle" | "running" | "exited" | "failed"` (string form of `model.ProcessState`; the listener owns the enum↔string mapping so the wire never leaks Go iota values).

**Error envelope** (any 4xx/5xx): `{"error":{"code":"<machine_code>","message":"<human>"}}`, codes: `unauthorized`, `bad_request`, `not_found`, `already_running`, `internal`. HTTP status mirrors the class. Example: `POST /v1/run` for an already-running id → `409 {"error":{"code":"already_running","message":"server:run-server is already running"}}` (mapped from `Manager.Start`'s error).

---

## 4. Verb semantics & concurrency

### 4.1 Identifier resolution

> **⚠️ CORRECTION (supersedes the original text below; the implementation plan's "Identifier model" is authoritative).** The original draft assumed `cellID == repoName:target == Manager id`. That is **false**, verified against Phase 1 code:
> - **cellID** (`tui/grid.go:cellID`): make → `"<repoName>:<target>"`; npm → `"<repoName>:npm:<target>"` (note the `npm:` infix). `repoName` is path-derived (no colons); npm targets may contain colons.
> - **processID** (`Manager.Start`: `id := repo.Name + ":" + targetName`): always `"<repoName>:<target>"`, **no** `npm:` infix — so for npm, `processID != cellID`.
> - Parse a cellID by splitting on the **FIRST** `:` (not last); if the remainder starts with `npm:` it's an npm script. All verbs (`run`/`stop`/`dismiss`) take a **`cellId`**; the listener resolves it and derives `processID = repoName + ":" + target` for `Stop`/`Remove`/state lookups. Clients never send a processID.

Clients address actions by **`cellId`**. The listener:

1. Splits `cellId` on the **first** `:` → `repoName` + remainder; if the remainder begins with `npm:` it is an npm script (target = remainder after the prefix), else a Make target (target = remainder).
2. Looks up `repoName` in its `map[string]*model.Repo`. Miss → `404 not_found`.
3. Verifies `target` exists in the matching list (`NpmScripts` for npm, else `MakeTargets`). Not found → `404 not_found`.
4. Derives `processID = repoName + ":" + target` for any `Manager` Stop/Remove/state call.

`run`, `stop`, and `dismiss` all accept `{"cellId": "..."}`. The listener owns the cellID→processID mapping so the client only ever deals in cellIDs.

### 4.2 `isNpm` is server-resolved, never client-trusted

The client must not have to know whether a target is a Make target or an npm script — and we don't want it to be able to mis-drive the `Manager`. The listener resolves `isNpm` by checking the repo's discovered `NpmScripts` (and the `npmDirectCommands` set already in `process`) vs `MakeTargets`. If a name exists in both, Make wins (matches TUI grid precedence; documented). This is also what the `/v1/favorites` enrichment reports so the plugin's labels are correct (§5).

### 4.3 State-change events (the one new core capability)

The `Manager` already emits `ExitMsg` to a `*tea.Program`. For the listener we need state-change notifications **independent of bubbletea**. Add a tiny, additive observer hook to `process.Manager`:

```go
// process/manager.go (additive)

// StateChange describes a process transitioning to a new state.
type StateChange struct {
    ProcessID string
    State     model.ProcessState
    ExitCode  int
}

// Subscribe registers a channel that receives a StateChange on every
// process state transition (start, exit, fail, remove). The returned
// func unsubscribes and closes nothing the caller owns. Non-blocking
// sends: if a subscriber's buffer is full the event is dropped (clients
// reconcile via GET /v1/processes), so a slow listener can never stall
// the Manager or the TUI.
func (m *Manager) Subscribe(buf int) (<-chan StateChange, func())
```

Implementation notes (for the plan, stated here so the design is unambiguous):

- `Manager` gains `subscribers map[int]chan StateChange` guarded by the existing mutex, plus a monotonic id for unsubscribe.
- A private `emit(StateChange)` is called at exactly the points state changes today: in `startProcess` (after inserting, → `running`), in the poll goroutine on external-kill (→ `failed`) and on command exit (→ `exited`/`failed`), and in `Remove` (→ a synthetic `idle`/removed signal). `Stop` reaches `exited/failed` through the same poll goroutine path, so no separate emit is needed there; `Remove` emits explicitly.
- `emit` does **non-blocking** sends (`select { case ch <- ev: default: }`). This preserves the Phase 1 guarantee that nothing external can block the manager. It also means events are **best-effort**; `GET /v1/processes` is the authoritative reconcile (clients poll it on connect and on any SSE gap).
- This change is **purely additive** — the existing `program.Send(ExitMsg{…})` calls stay. The TUI is untouched. (Optionally the TUI could later migrate to `Subscribe`, but that is explicitly *not* part of Phase 2.)

**SSE framing on `GET /v1/events`:** on connect, the listener first emits a `snapshot` event (the full `/v1/processes` payload) so the client starts consistent, then one `state` event per transition:

```
event: snapshot
data: {"processes":[…],"running":1,"failed":0}

event: state
data: {"id":"server:run-server","state":"exited","exitCode":0}

: keep-alive (comment line every 15s)
```

Each connected SSE client gets its own `Subscribe` channel; on disconnect the handler calls the unsubscribe func. Keep-alive comments let the client detect a dead connection (and thus "mmake exited").

### 4.4 Concurrency & idempotency

- All command handlers call `Manager` methods directly; `Manager`'s `RWMutex` is the serialization point. No new locking in the listener except around its own subscriber map (inside `Manager`).
- Verbs are **idempotent / safe under races**: `Start` on a running id returns `already_running` (surfaced as `409`, not a crash); `Stop`/`Remove` on an unknown id are no-ops returning the resting state. Two Stream Decks (or a Stream Deck + the TUI) mashing the same button cannot corrupt state.
- The HTTP server runs on its own goroutine(s) (Go's `net/http` is concurrent by default); this is independent of the bubbletea event loop. They communicate only through the shared `Manager`.

---

## 5. Design question 2 — Discovery / enrichment for the plugin

The user's directive: *the Stream Deck plugin scans the favorites JSON to get entries for buttons.* Favorites are `path::cellID` where `cellID = repoName:target` (Phase 1 §3.3, frozen). The plugin's Property Inspector needs, per favorite: a **human label**, the **cellId** to send, and ideally **whether it's npm** + **whether it currently resolves** to a discovered repo.

**Does the frozen favorites string carry enough?** Partially. From `path::repoName:target` the plugin can derive a serviceable label (`repoName › target`) and the `cellId` — entirely offline, file-only. What it **cannot** know from the file alone: whether the target is npm vs make, whether the favorite still resolves under the current scan roots (favorites can go stale / be shadowed per Phase 1 §3.4.1), the human Make-target *description*, or live state.

**Recommendation: both, with a clean split of duties.**

- **File, read directly by the plugin (offline path):** the favorites array in `~/.config/mmake/config.json`. This is the *enumeration* source — it works even when `mmake` is **not** running, so the Property Inspector can always populate its dropdown with the developer's chosen buttons. Label = derived from the string. This satisfies the user's "scan the JSON" requirement literally and keeps button *configuration* possible offline.
- **Listener `GET /v1/favorites` (online enrichment):** when `mmake` *is* running, the plugin calls this to upgrade each favorite with `isNpm`, a richer `label` (Make target `Description` when available), category, and a `resolves` boolean (false ⇒ favorite is stale/shadowed under current roots — Phase 1 §3.4.1). The PI merges: file entries are the spine; listener entries enrich-by-cellId when present.

**`FavoriteDTO`:**

```json
{
  "cellId": "server:run-server",
  "path": "server",
  "repo": "server",
  "target": "run-server",
  "label": "server › run-server",
  "description": "Run the Mattermost server",
  "isNpm": false,
  "category": "Run",
  "resolves": true,
  "state": "running"
}
```

`/v1/favorites` is built from `config.Load(...)` favorites **intersected with** the listener's discovered repo index, reusing `config.parseFav` semantics via the existing `FavPathsMap()`/`FavoritesMap()` helpers (the listener gets the resolved `[]model.Repo` and the loaded `Config` at construction). `state` is the live state from `Manager` (or `"idle"`).

**Phase 1 revisit flag — NONE REQUIRED.** Enrichment is served *at runtime by the listener*, computed from the already-discovered repos. The favorites **file format stays exactly as frozen in Phase 1** — no fields added, nothing rewritten. The plugin's offline fallback derives labels from the existing string. This deliberately avoids reopening the frozen wire format. *If* a future product decision wants offline `isNpm`/labels without a running `mmake`, that would require an additive favorites-file extension and a Phase 1 revisit — we explicitly **do not** need it for Phase 2/3 and flag it only as a known, deferred option.

---

## 6. Design question 3 — Lifecycle & discovery (how the plugin finds the listener)

**Recommendation: an ephemeral port chosen by the OS, advertised together with the token in a 0600 handshake file at a well-known path under the config dir.**

On startup, after resolving config, `mmake`:

1. Generates a 256-bit random token (`crypto/rand`, hex-encoded).
2. Listens on `127.0.0.1:0` (OS picks a free port) — avoids fixed-port collisions when multiple `mmake` instances run (e.g. one per project; see §6.1).
3. Writes the handshake file **atomically** (write temp + `rename`) with mode `0600`:

   `~/.config/mmake/listener.json` (honoring `$XDG_CONFIG_HOME/mmake`, same dir as `config.json`):

   ```json
   {
     "protocol": 1,
     "pid": 12345,
     "url": "http://127.0.0.1:53017",
     "token": "9f8c…",
     "startedAt": "2026-06-25T15:00:00Z"
   }
   ```

4. On clean exit (and via a deferred handler / signal trap), **removes** the handshake file.

**Why a file in the config dir, not a fixed port or env var:**

- The Stream Deck plugin already reads `~/.config/mmake/config.json` for favorites (§5) — it knows this directory. Reading a sibling `listener.json` is the same `fs` access, no new discovery mechanism.
- A fixed port is fragile (collisions, port already taken) and is *guessable* by other local processes; an OS-assigned ephemeral port + token-in-0600-file is both collision-free and not guessable.
- An env var can't cross from `mmake`'s terminal to the Stream Deck app's separate process tree, so it's unusable here.
- `pid` lets the plugin liveness-check cheaply (`kill -0`/`process.kill(pid, 0)`) and detect stale files.

### 6.1 "mmake not running" detection (Phase 2's contract; Phase 3 renders it)

The plugin treats `mmake` as **available** iff: `listener.json` exists **and** (`pid` is alive **or** `GET /v1/ping` returns `200` with a matching token). Failure modes the listener guarantees are distinguishable:

- **File absent** → never started / cleanly exited → "mmake not running."
- **File present, `connect refused` / ping fails / pid dead** → stale file from a crash → "mmake not running" (and the plugin may clean the stale file, or `mmake` overwrites it next run).
- **File present, ping OK** → available.

This is the whole mechanism that lets the Phase 3 plugin show a clear "mmake not running" state on its buttons (rendering is Phase 3; *detectability* is the Phase 2 deliverable).

### 6.2 Multiple `mmake` instances (documented, minimal handling)

If a developer runs `mmake` in two projects, the second overwrites `listener.json`. For Phase 2 we accept **last-writer-wins** and document it: the Stream Deck plugin talks to whichever `mmake` last wrote the file. A future enhancement could key handshake files by working dir; out of scope now, noted so it isn't a surprise.

---

## 7. Design question 4 — Integration into `mmake` without disrupting the TUI

The listener is started from `main.go` **alongside** `tui.Run`, sharing the one `*process.Manager`. Concretely:

- New package `listener/` (TUI-independent, depends only on `process`, `config`, `model`, `net/http`, stdlib).
- `listener.New(mgr *process.Manager, repos []model.Repo, cfg config.Config) *Listener` builds the repo index and the favorites enrichment view.
- `Listener.Start(ctx) (info HandshakeInfo, err error)` binds `127.0.0.1:0`, writes `listener.json`, and serves in a goroutine. `Listener.Shutdown(ctx)` removes the file and `http.Server.Shutdown`s.
- `main.go` wires it: resolve roots → scan → create tmux client + `Manager` → **start listener** (best-effort: a listener bind failure logs a warning to stderr and continues; the TUI must still run even if the listener can't start) → `tui.Run(...)` → on return, `listener.Shutdown`.

**Do listener-originated commands show up live in the TUI grid?** Yes — that is required and it works because there is **one** `Manager`. The TUI's grid renders from `Manager` state, and the `Manager` already pushes `ExitMsg` to the `*tea.Program` it was given (`SetProgram`). The remaining gap: when the listener calls `Start`, the *new running process* needs to appear in the grid promptly. Two acceptable mechanisms, decided here:

- **Chosen:** `Manager` gets a second optional notification — when a `*tea.Program` is set, `startProcess` and `Remove` also `program.Send` a lightweight refresh message (e.g. a new `process.StartedMsg{ProcessID}` / reuse of an existing rescan/refresh tick the TUI already handles). The TUI already re-reads `Manager` state on messages; a nudge is enough. This is a small, additive TUI message — the only TUI-touching change in Phase 2, and it's needed solely so externally-triggered starts/removes don't wait for the next poll tick to render.
- Rejected: a TUI polling timer purely for this. The push nudge is cheaper and matches the existing `ExitMsg` pattern.

**Thread-safety:** all cross-goroutine state lives in `Manager` behind its `RWMutex` (existing) plus the additive subscriber map (also under the mutex). The HTTP server, the bubbletea loop, and the per-process poll goroutines never share mutable state directly — only via `Manager` methods. No new lock ordering concerns are introduced because the listener never holds a lock while calling into the TUI; it only calls `Manager` methods and `program.Send` (which is itself safe and non-blocking).

---

## 8. End-to-end sequence (Run, with live state)

```
Stream Deck plugin (Node)        mmake listener (Go)            process.Manager / tmux            TUI
        │                                │                              │                          │
  read ~/.config/mmake/listener.json     │                              │                          │
  GET /v1/ping (Bearer token) ──────────►│  verify token                │                          │
        │◄───────────── 200 {name,ver}   │                              │                          │
  GET /v1/favorites ────────────────────►│  Config∩repos → DTOs         │                          │
        │◄───────────── 200 {favorites}  │                              │                          │
  (PI dropdown populated)                │                              │                          │
  open SSE GET /v1/events ──────────────►│ Subscribe(buf); send snapshot │                          │
        │◄═══════════ event: snapshot    │                              │                          │
  keyDown → POST /v1/run {cellId} ──────►│ split id, find repo,         │                          │
        │                                │ resolve isNpm → Start(...) ──►│ tmux NewSession          │
        │◄───────── 200 {id,"running"}   │   emit(StateChange running) ─►│ (subscriber chan)        │
        │◄═══════════ event: state run   │   program.Send(StartedMsg) ──────────────────────────► grid shows running
        │ (button → green/running)       │                              │                          │
        │                                │   poll goroutine: exit 0 ────►│ CommandExited            │
        │◄═══════════ event: state exit  │◄── emit(StateChange exited)   │ program.Send(ExitMsg) ─► grid shows exited
        │ (button → idle/✓)              │                              │                          │
```

Stop and Dismiss are the same shape: `POST /v1/stop` / `POST /v1/dismiss` → `Manager.Stop`/`Remove` → state events → button + grid update. When the user quits `mmake`, the SSE connection drops and `listener.json` is removed → the plugin flips every button to "mmake not running."

---

## 9. Security summary

- **Bind `127.0.0.1` only** (or UDS as a documented hardening path) — unreachable off-host.
- **Per-run random bearer token**, delivered only via a `0600` handshake file readable by the user's own processes; required on every request including SSE. No token → `401`.
- **No CORS headers** → browser pages can't read responses cross-origin; combined with the unguessable token this defeats local DNS-rebinding/CSRF-style attempts to drive the API from a web page.
- **Capability scope is inherently limited:** the listener can only run targets that exist in repos the developer already pointed `mmake` at; it executes nothing the TUI couldn't. It is a remote control for an existing local tool, not a new code-execution surface.
- **No secrets stored**; the token is ephemeral and dies with the process.

This is proportionate: a developer-workstation, localhost-only control plane for a tool the developer is actively running. We are not building an authn/z system; localhost + token + 0600 handshake is the right amount of security and is explicitly justified above rather than assumed.

---

## 10. Phase 1 revisit flags (for the human)

1. **`process.Manager` gains additive methods/messages** — `Subscribe`/`emit` for events and a small `StartedMsg` nudge to the TUI. These are **additive and backward-compatible**; they do not alter existing signatures or the Phase 1 "headless core" guarantee. *No Phase 1 redesign needed*, but they touch a Phase 1 file (`process/manager.go`) and add a TUI message — called out so the human knows Phase 2 edits Phase-1 code (additively).
2. **Favorites file format: unchanged.** Enrichment is runtime-only (§5). The *only* scenario that would force a Phase 1 revisit is wanting offline `isNpm`/rich labels without a running `mmake` — **not required** for Phases 2/3; flagged as a deferred option, not a blocker.
3. **Handshake file `listener.json` lives in the Phase 1 config dir** (`~/.config/mmake`). This reuses, and lightly extends the contents of, a directory Phase 1 owns. No format conflict with `config.json` (separate file). Noted for completeness.

No decision here *requires* reopening an approved Phase 1 choice; items (1) and (3) are additive and within the seam Phase 1 explicitly anticipated (§3.6).
