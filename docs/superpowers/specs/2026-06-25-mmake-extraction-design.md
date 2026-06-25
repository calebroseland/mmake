# mmake Extraction — Design Spec (Phase 1)

**Date:** 2026-06-25
**Status:** Approved design, pending implementation plan
**Scope:** Phase 1 only (extraction). Phases 2 (listener) and 3 (Stream Deck plugin) are sketched in a non-binding appendix.

---

## 1. Context & Goal

`mmake` (a.k.a. DevDash, "Mattermost Make") is a Bubbletea terminal UI that discovers and runs Make targets / npm scripts across multiple repos, running each target in an isolated tmux session with a live log panel. It currently lives **inside the Mattermost monorepo** as a Go module at `tools/devdash/` (module path `github.com/mattermost/mattermost/tools/devdash`), introduced in [mattermost/mattermost#35380](https://github.com/mattermost/mattermost/pull/35380).

**Goal of Phase 1:** lift `mmake` out of the monorepo into its own standalone, independently-shippable repository, decoupled from any Mattermost-specific assumptions, so it can be installed and used in any project.

This is the foundation for two later phases (sketched at the end): an in-process **listener** so external clients can trigger targets, and a **Stream Deck plugin** that drives mmake from physical buttons.

### Non-goals (Phase 1)
- No listener / IPC server (Phase 2).
- No Stream Deck integration (Phase 3).
- No change to the favorites JSON on-disk format (Phase 3 depends on its stability).
- No replacement of tmux as the process backend.
- No new TUI features.

---

## 2. Current Architecture (as extracted from PR #35380)

Module: `github.com/mattermost/mattermost/tools/devdash`, Go 1.24.

| Package | Responsibility |
|---|---|
| `config/` | Persisted state in `~/.config/devdash/config.json` (or `$XDG_CONFIG_HOME/devdash`): `FavsOnly`, `Depth`, `Favorites []string`. Favorites are `"relativePath::cellID"` strings, e.g. `mattermost/server::mattermost/server:run-server`. |
| `discovery/` | `ScanAll(root, depth)` walks a root for Makefiles + `package.json`, classifies targets into categories, supports sub-package depth. |
| `process/` | `Manager` (start/stop/remove/track processes, send Bubbletea msgs) + `TmuxClient` (runs each target in a dedicated tmux socket session, captures panes, detects exit via marker files). TUI-independent except for `tea.Program` message sending. |
| `model/` | Plain data types: `Repo`, `Target`, `NpmScript`, `Process`, `Config`, `Hotkey`, enums. |
| `tui/` | The Bubbletea app (grid, log panel, keymaps, styles, mouse hit-zones). Entry: `tui.Run(repos, mgr, mmRoot)`. |
| `main.go` | Checks tmux is present, **finds the Mattermost root via `server/` + `webapp/`**, loads config, scans, launches TUI. |

**Key launch primitive:** `process.Manager.Start(repo, targetName, isNpm)` → builds `make -C <path> <target>` or `npm run <script>` and runs it in tmux. `Manager.Stop(id)` and `Manager.Remove(id)` are the other lifecycle verbs.

**Key coupling to remove:** `main.go`'s `findRepoRoot()` / `isMMRoot()` hard-code the Mattermost monorepo layout.

---

## 3. Phase 1 Design

### 3.1 Repo & module identity
- **New repo:** `github.com/calebroseland/mmake` (personal org; transferable to the `mattermost` org later).
- **Module path:** `github.com/calebroseland/mmake`. All internal imports rewrite from `github.com/mattermost/mattermost/tools/devdash/*` → `github.com/calebroseland/mmake/*`.
- **Binary name:** `mmake`.
- **Layout:** preserve existing package structure at the repo root — `config/`, `discovery/`, `process/`, `model/`, `tui/`, `scripts/`, and `main.go`.
- **History:** **plain extraction** — a clean copy of `tools/devdash/` contents into the new repo as the initial commit. The README credits the origin and links [mattermost/mattermost#35380](https://github.com/mattermost/mattermost/pull/35380). No git-history rewriting.

### 3.2 Decoupling from the Mattermost monorepo (the core work)
Replace the `server/`+`webapp/` root-finder with a generic, layered scan-root resolver:

1. **Default (zero-config):** scan the **current working directory** plus its sub-packages, honoring the existing `Depth` setting. Running `mmake` in any project "just works."
2. **Config-defined roots:** a new `roots` array in the config file. Each entry is `{ "path": "<abs-or-~-path>", "kind": "internal|sibling|plugin" }`. Enables multi-repo / sibling-repo setups.
3. **Mattermost preset:** the existing behavior (locate root by `server/`+`webapp/`, scan internal subdirs + sibling `mattermost-plugin-*` repos) is **preserved but demoted to an opt-in named preset**, selectable via `--preset mattermost` (flag) or `"preset": "mattermost"` (config). This keeps the current Mattermost workflow one flag away without making it the default.

**Resolution precedence:** explicit `--preset` flag > config `preset` > config `roots` > CWD default.

**Discovery API:** keep `discovery.ScanAll(root, depth)` unchanged. Add a thin `discovery.ScanRoots(roots []Root, depth) ([]model.Repo, error)` wrapper that fans out across multiple roots, tags each resulting `Repo.Kind`, and de-duplicates. The Mattermost preset is implemented as a function that *produces* a `[]Root` (root + discovered siblings), then calls `ScanRoots` — so the preset is just a root-list generator, not a special code path in the scanner.

### 3.3 Config changes
- **Move config dir** `~/.config/devdash` → `~/.config/mmake` (still honoring `$XDG_CONFIG_HOME/mmake`).
- **Back-compat:** on load, if `~/.config/mmake/config.json` does not exist but `~/.config/devdash/config.json` does, read the old file (transparent migration). On next `Save`, write to the new path. Old file is left untouched (no destructive migration).
- **Extend `Config`:**
  - `Roots []Root` — `Root{ Path string; Kind string }`.
  - `Preset string` — e.g. `"mattermost"` or empty.
  - Existing fields (`FavsOnly`, `Depth`, `Favorites`) unchanged.
- **Favorites format unchanged:** still `"relativePath::cellID"`. This is a hard constraint — Phase 3's Stream Deck plugin reads this file directly.

### 3.4 main.go rewrite
- Drop `findRepoRoot()` / `isMMRoot()`.
- New flow: parse flags (`--preset`, `--depth`, `--root` repeatable, `--help`, `--version`) → load config → resolve scan roots per precedence above → `discovery.ScanRoots(...)` → tmux preflight check → launch TUI.
- `tui.Run` signature: replace the `mmRoot string` argument with the resolved root set / a primary base path used for relative-path display of favorites (see §3.4.1).

### 3.4.1 Favorites resolution across multiple roots (first-hit + warn)
Favorites remain `"relativePath::cellID"` where `cellID` = `repoName:target`. With multiple scan roots, resolution is **first-hit**:
- During discovery, repos are produced in root order (config `roots` order, or preset/CWD order). A favorite matches the **first discovered repo** whose `cellID` matches; the stored `relativePath` is used to disambiguate when more than one candidate shares the `cellID`.
- The `relativePath` is stored relative to the root under which that repo was discovered (round-trips with the existing `path::cellID` format).
- **Conflict rule:** if two discovered repos collide on the same `cellID`, the first-discovered wins; the later one is **shadowed/discarded** for favorite-matching purposes, and mmake **surfaces a warning** (stderr on startup and/or a transient TUI notice) naming the conflicting paths. No favorites are silently mis-targeted.
- Covered by round-trip + conflict-warning tests.

### 3.5 Build, test & distribution
- **`Makefile`:** `build`, `install` (to `~/.local/bin`), `test`, `lint`, `init-cli-tools` (port the existing tmux + mise bootstrap, `scripts/init-mise.sh`).
- **`.goreleaser.yaml`:** prebuilt release binaries for **macOS (arm64/amd64) and Linux (arm64/amd64)** — the platforms already supported. Tag-driven releases.
- **Install paths:** `go install github.com/calebroseland/mmake@latest` and prebuilt binaries from GitHub Releases. **Homebrew tap deferred** (addable later without rework).
- **tmux** remains a hard runtime dependency; preflight check stays.
- **CI:** GitHub Actions workflow — build + test + lint on macOS and Linux.
- **Tests:** port existing tests; add coverage for (a) the multi-root resolver + precedence, (b) the `~/.config/mmake` ← `~/.config/devdash` fallback, (c) the Mattermost preset root-list generation, (d) favorites first-hit resolution + conflict-warning (§3.4.1).
- **Docs:** `README.md` (install, usage, config schema, scan-root model, presets) and `LICENSE`.

### 3.6 The Phase 2 seam (verify, don't refactor)
The future listener needs headless access to `discovery` + `process.Manager` **without** the TUI. These packages are already TUI-independent (the only coupling is `Manager` sending `tea.Msg`s via an injected `*tea.Program`, which can be nil). **Phase 1 does no restructuring** — it only *verifies* there is no hidden TUI coupling and leaves `discovery` + `process` + `config` + `model` as the importable "core." No code change required beyond what the extraction already entails.

---

## 4. Risks & Mitigations
- **History extraction friction** → fallback to clean copy with attribution.
- **Favorites base-path semantics across multiple roots** → resolved in §3.4.1 (first-hit + shadow-and-warn); `path::cellID` wire format stays stable; round-trip + conflict tests required.
- **Hidden TUI coupling in `process`/`discovery`** → verified during extraction; if found, document for Phase 2 rather than over-engineering now.
- **Config migration data loss** → non-destructive (old file untouched); covered by tests.

---

## 5. Appendix — Forward-sketch of Phases 2 & 3 (non-binding)

> Recorded so Phase 1 decisions don't block later work. **Not** approved designs — each gets its own spec.

### Phase 2 — in-process listener
- Started alongside the TUI; lives only while `mmake` runs ("while running can receive commands").
- Likely transport: **loopback HTTP/WebSocket on a configurable port with a local token** (trivial for a Node Stream Deck plugin to call). Unix-domain socket is the more-secure alternative to weigh then.
- Verbs (match the Phase 3 requirement): **Run** → `Manager.Start`, **Stop** → `Manager.Stop`, **Dismiss** → `Manager.Remove`. Plus a **status/events** feed so external clients can reflect running/exited/failed state.
- Reuses the verified headless core (`discovery` + `process.Manager`).

### Phase 3 — Stream Deck plugin
- TypeScript plugin on the Elgato Stream Deck SDK (Node).
- **Reads `~/.config/mmake/config.json` favorites directly** to populate Property Inspector dropdowns (which favorite a given button targets).
- **Calls the Phase 2 listener** to execute. Ships three action types: **Run / Stop / Dismiss**.
- Button visual state driven by the Phase 2 status/events feed.
- **Phase-1 implications captured:** favorites format frozen; config at a predictable, documented path.
