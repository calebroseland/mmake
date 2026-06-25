# mmake Extraction (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lift the `mmake`/DevDash tool out of the Mattermost monorepo (`tools/devdash/`) into a standalone, independently-shippable Go repo, decoupled from Mattermost-specific layout assumptions.

**Architecture:** Verbatim copy of the existing packages (`config`, `discovery`, `process`, `model`, `tui`) into a new module `github.com/calebroseland/mmake`, then surgically replace the hard-coded "find the Mattermost root via server/+webapp/" logic with a layered scan-root resolver: **CWD default → config-defined roots → opt-in `mattermost` preset**. The TUI is decoupled from `discovery.ScanAll` via an injected rescan closure and an explicit favorites base path. Distribution via `go install` + GoReleaser binaries.

**Tech Stack:** Go 1.24, Charmbracelet bubbletea/bubbles/lipgloss, tmux (runtime dep), GoReleaser, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-06-25-mmake-extraction-design.md`

## Global Constraints

- Module path is exactly `github.com/calebroseland/mmake`. Every internal import uses this prefix.
- Go version floor: `go 1.24.0` (toolchain `go1.24.11`), copied verbatim from the source `go.mod`.
- Binary name is exactly `mmake`.
- Favorites on-disk wire format stays `"relativePath::cellID"` (cellID = `repoName:target`). Do not change `config.makeFav`/`parseFav`/`BuildFavorites`. Phase 3 depends on this.
- Config dir is `~/.config/mmake` (honor `$XDG_CONFIG_HOME/mmake`), with a non-destructive read-fallback to `~/.config/devdash`.
- Supported platforms: macOS (arm64/amd64) and Linux (arm64/amd64).
- tmux remains a hard runtime dependency; the startup preflight check stays.
- No listener / IPC and no Stream Deck code in Phase 1 (those are Phases 2/3).
- macOS `sed -i` requires the empty-arg form: `sed -i '' -e '...'`.
- Source of truth for verbatim files: the git ref `origin/feat/devdash` **in the mattermost repo** at `/Users/calebroseland/Sources/github-mattermost/mattermost`. Read files with `git -C <mattermost> show origin/feat/devdash:tools/devdash/<path>`.
- Work happens in the already-initialized repo at `/Users/calebroseland/Sources/github-mattermost/mmake` (git initialized; spec committed). All paths below are relative to that repo root unless stated.

---

### Task 1: Scaffold module + verbatim extraction + module rename (build green)

Mechanical extraction. No feature changes — TDD does not apply; verification is `go build`/`go vet`. The copied `main.go` still contains the Mattermost root-finder at the end of this task; that is removed in Task 7.

**Files:**
- Create (copied verbatim from `origin/feat/devdash:tools/devdash/`): `go.mod`, `go.sum`, `main.go`, `config/config.go`, `discovery/makefile.go`, `discovery/packagejson.go`, `discovery/scanner.go`, `model/config.go`, `model/process.go`, `model/repo.go`, `process/manager.go`, `process/tmux.go`, `scripts/init-mise.sh`, `tui/app.go`, `tui/grid.go`, `tui/keys.go`, `tui/logpanel.go`, `tui/messages.go`, `tui/styles.go`, `tui/tmuxkeys.go`.
- Modify (after copy): every `.go` file's import paths; `go.mod` module line.

**Interfaces:**
- Produces: the full package tree under module `github.com/calebroseland/mmake`, compiling. No API changes yet.

- [ ] **Step 1: Copy the source tree verbatim from the branch**

```bash
cd /Users/calebroseland/Sources/github-mattermost/mmake
MM=/Users/calebroseland/Sources/github-mattermost/mattermost
for f in $(git -C "$MM" ls-tree -r origin/feat/devdash --name-only | grep '^tools/devdash/'); do
  dest="${f#tools/devdash/}"
  mkdir -p "$(dirname "$dest")"
  git -C "$MM" show "origin/feat/devdash:$f" > "$dest"
done
chmod +x scripts/init-mise.sh
ls -R config discovery model process tui scripts
```

Expected: the directory tree mirrors the package list above; `go.mod`, `main.go` present at root.

- [ ] **Step 2: Rewrite the module path in go.mod**

Replace the first line of `go.mod`:

```
module github.com/calebroseland/mmake
```

(Leave the `go 1.24.0` / `toolchain go1.24.11` lines and all `require` blocks untouched.)

- [ ] **Step 3: Rewrite all internal import paths**

```bash
grep -rl 'github.com/mattermost/mattermost/tools/devdash' . --include='*.go' \
  | xargs sed -i '' -e 's#github.com/mattermost/mattermost/tools/devdash#github.com/calebroseland/mmake#g'
grep -rn 'mattermost/mattermost/tools/devdash' . --include='*.go' || echo "NO REMAINING OLD IMPORTS"
```

Expected: final line prints `NO REMAINING OLD IMPORTS`.

- [ ] **Step 4: Tidy and build**

Run:
```bash
go mod tidy
go build ./...
go vet ./...
```
Expected: all succeed with no errors. (`go test ./...` is a no-op — no tests exist yet.)

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: extract mmake from mattermost monorepo (verbatim)

Clean copy of tools/devdash from mattermost/mattermost#35380 into a
standalone module github.com/calebroseland/mmake. Imports rewritten; no
behavior change yet (Mattermost root-finder still present in main.go).

Context: phase 1 extraction, task 1 of the implementation plan."
```

---

### Task 2: Config — move to `~/.config/mmake`, add fallback + `Roots`/`Preset`

**Files:**
- Modify: `config/config.go`
- Test: `config/config_test.go` (create)

**Interfaces:**
- Consumes: existing `Config` struct, `configDir()`, `Load`, `Save`.
- Produces:
  - `type Root struct { Path string; Kind string }`
  - `Config` gains `Roots []Root` (json `roots,omitempty`) and `Preset string` (json `preset,omitempty`).
  - `configDir() string` now returns the `mmake` dir.
  - `oldConfigDir() string` returns the legacy `devdash` dir.
  - `Load(root string) Config` reads `~/.config/mmake/config.json`, falling back to `~/.config/devdash/config.json` when the new file is absent.

- [ ] **Step 1: Write the failing tests**

Create `config/config_test.go`:

```go
package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestConfigDirUsesMmake(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", "/tmp/xdgtest")
	if got := configDir(); got != "/tmp/xdgtest/mmake" {
		t.Fatalf("configDir() = %q, want /tmp/xdgtest/mmake", got)
	}
	if got := oldConfigDir(); got != "/tmp/xdgtest/devdash" {
		t.Fatalf("oldConfigDir() = %q, want /tmp/xdgtest/devdash", got)
	}
}

func TestLoadFallsBackToDevdash(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	// Only the legacy devdash config exists.
	old := filepath.Join(dir, "devdash")
	if err := os.MkdirAll(old, 0o755); err != nil {
		t.Fatal(err)
	}
	legacy := Config{Depth: 2, Favorites: []string{"a/b::a/b:run"}}
	data, _ := json.Marshal(legacy)
	if err := os.WriteFile(filepath.Join(old, "config.json"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	got := Load("")
	if got.Depth != 2 || len(got.Favorites) != 1 || got.Favorites[0] != "a/b::a/b:run" {
		t.Fatalf("Load did not fall back to devdash config: %+v", got)
	}
}

func TestLoadPrefersMmake(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	for name, depth := range map[string]int{"devdash": 1, "mmake": 9} {
		d := filepath.Join(dir, name)
		os.MkdirAll(d, 0o755)
		data, _ := json.Marshal(Config{Depth: depth})
		os.WriteFile(filepath.Join(d, "config.json"), data, 0o644)
	}
	if got := Load(""); got.Depth != 9 {
		t.Fatalf("Load preferred wrong file: Depth=%d, want 9", got.Depth)
	}
}

func TestConfigRoundTripWithRootsAndPreset(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	in := Config{
		Preset: "mattermost",
		Depth:  1,
		Roots:  []Root{{Path: "/a", Kind: "internal"}, {Path: "/b", Kind: "plugin"}},
	}
	if err := Save("", in); err != nil {
		t.Fatal(err)
	}
	got := Load("")
	if got.Preset != "mattermost" || len(got.Roots) != 2 || got.Roots[1].Kind != "plugin" {
		t.Fatalf("round trip lost data: %+v", got)
	}
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./config/ -run 'TestConfigDir|TestLoadFallsBack|TestLoadPrefers|TestConfigRoundTrip' -v`
Expected: FAIL — `oldConfigDir` undefined, `Root` undefined, `Config` has no `Roots`/`Preset`.

- [ ] **Step 3: Implement the config changes**

In `config/config.go`:

Add the `Root` type and extend `Config`:
```go
// Root is a scan target: a directory plus its classification.
type Root struct {
	Path string `json:"path"`
	Kind string `json:"kind,omitempty"` // "internal" | "sibling" | "plugin"
}

// Config holds all persisted mmake state.
type Config struct {
	FavsOnly  bool     `json:"favsOnly,omitempty"`
	Depth     int      `json:"depth,omitempty"`
	Preset    string   `json:"preset,omitempty"`
	Roots     []Root   `json:"roots,omitempty"`
	Favorites []string `json:"favorites,omitempty"`
}
```

Replace `configDir()` and add `oldConfigDir()`:
```go
// configDir returns ~/.config/mmake (or $XDG_CONFIG_HOME/mmake).
func configDir() string { return resolveConfigDir("mmake") }

// oldConfigDir returns the legacy ~/.config/devdash path for migration reads.
func oldConfigDir() string { return resolveConfigDir("devdash") }

func resolveConfigDir(app string) string {
	if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
		return filepath.Join(xdg, app)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", app)
}
```

Replace `Load` so it falls back to the legacy path when the new file is missing:
```go
func Load(root string) Config {
	path := configPath(root)
	if path == "" {
		return Config{}
	}
	data, err := os.ReadFile(path)
	if err != nil {
		// Fall back to the legacy ~/.config/devdash/config.json (read-only migration).
		oldDir := oldConfigDir()
		if oldDir == "" {
			return Config{}
		}
		data, err = os.ReadFile(filepath.Join(oldDir, configFile))
		if err != nil {
			return Config{}
		}
	}
	var c Config
	if err := json.Unmarshal(data, &c); err != nil {
		return Config{}
	}
	return c
}
```

(`Save` is unchanged — it already writes to `configPath` which uses the new `configDir()`. `parseFav`/`makeFav`/`BuildFavorites`/`FavoritesMap`/`FavPathsMap`/`UniqueFavPaths` are unchanged.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `go test ./config/ -v`
Expected: PASS (all four tests).

- [ ] **Step 5: Commit**

```bash
git add config/
git commit -m "feat(config): move to ~/.config/mmake with devdash fallback; add Roots/Preset

Adds Root type and Config.Roots/Config.Preset. Load now reads the new
mmake config dir, falling back non-destructively to the legacy devdash
config so existing favorites migrate on first run.

Context: phase 1 extraction, task 2."
```

---

### Task 3: Discovery — generic `ScanRoots` + per-directory scan helper

Adds a root-list scanner for the generic (non-Mattermost) path. `ScanAll` (the Mattermost scan) is left untouched and reused as the preset in Task 5.

**Files:**
- Modify: `discovery/scanner.go`
- Test: `discovery/scanroots_test.go` (create)

**Interfaces:**
- Consumes: `ParseMakeTargets`, `ParseNpmScripts`, `fileExists`, `discoverSubPackages` (existing in `scanner.go`); `model.Repo`, `model.RepoKind`; `config.Root` is NOT imported here (discovery takes its own param type to avoid an import cycle — `tui` imports both).
- Produces:
  - `func ScanRoots(roots []ScanRoot, subPkgDepth int) ([]model.Repo, error)`
  - `type ScanRoot struct { Path string; Kind model.RepoKind }`
  - `func kindFromString(s string) model.RepoKind`

- [ ] **Step 1: Write the failing tests**

Create `discovery/scanroots_test.go`:

```go
package discovery

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/calebroseland/mmake/model"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestScanRootsFindsMakeAndNpm(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "alpha")
	b := filepath.Join(dir, "beta")
	writeFile(t, filepath.Join(a, "Makefile"), "build:\n\techo hi\n")
	writeFile(t, filepath.Join(b, "package.json"), `{"scripts":{"dev":"vite"}}`)

	repos, err := ScanRoots([]ScanRoot{
		{Path: a, Kind: model.RepoKindInternal},
		{Path: b, Kind: model.RepoKindPlugin},
	}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 2 {
		t.Fatalf("got %d repos, want 2: %+v", len(repos), repos)
	}
	byName := map[string]model.Repo{}
	for _, r := range repos {
		byName[r.Name] = r
	}
	if got := byName["alpha"]; got.Kind != model.RepoKindInternal || len(got.MakeTargets) == 0 {
		t.Fatalf("alpha wrong: %+v", got)
	}
	if got := byName["beta"]; got.Kind != model.RepoKindPlugin || len(got.NpmScripts) == 0 {
		t.Fatalf("beta wrong: %+v", got)
	}
}

func TestScanRootsSkipsEmptyDirs(t *testing.T) {
	dir := t.TempDir()
	empty := filepath.Join(dir, "empty")
	os.MkdirAll(empty, 0o755)
	repos, err := ScanRoots([]ScanRoot{{Path: empty, Kind: model.RepoKindSibling}}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 0 {
		t.Fatalf("expected no repos for an empty dir, got %+v", repos)
	}
}

func TestScanRootsDedupesByPath(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "alpha")
	writeFile(t, filepath.Join(a, "Makefile"), "build:\n\techo hi\n")
	repos, err := ScanRoots([]ScanRoot{
		{Path: a, Kind: model.RepoKindInternal},
		{Path: a, Kind: model.RepoKindInternal},
	}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 1 {
		t.Fatalf("expected path dedup to 1 repo, got %d", len(repos))
	}
}

func TestKindFromString(t *testing.T) {
	cases := map[string]model.RepoKind{
		"internal": model.RepoKindInternal,
		"sibling":  model.RepoKindSibling,
		"plugin":   model.RepoKindPlugin,
		"":         model.RepoKindSibling,
		"bogus":    model.RepoKindSibling,
	}
	for in, want := range cases {
		if got := kindFromString(in); got != want {
			t.Fatalf("kindFromString(%q) = %v, want %v", in, got, want)
		}
	}
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./discovery/ -run 'TestScanRoots|TestKindFromString' -v`
Expected: FAIL — `ScanRoots`, `ScanRoot`, `kindFromString` undefined.

- [ ] **Step 3: Implement `ScanRoots` and helpers**

Append to `discovery/scanner.go`:

```go
// ScanRoot is a single scan target: a directory and its classification.
type ScanRoot struct {
	Path string
	Kind model.RepoKind
}

// kindFromString maps a config "kind" string to a RepoKind (default: sibling).
func kindFromString(s string) model.RepoKind {
	switch s {
	case "internal":
		return model.RepoKindInternal
	case "plugin":
		return model.RepoKindPlugin
	default:
		return model.RepoKindSibling
	}
}

// scanRepoDir builds a Repo from a single directory if it has a Makefile or
// package.json with at least one target/script. Returns (repo, true) on success.
func scanRepoDir(dir, name string, kind model.RepoKind) (model.Repo, bool) {
	mf := filepath.Join(dir, "Makefile")
	pkg := filepath.Join(dir, "package.json")
	hasMakefile := fileExists(mf)
	hasPkgJSON := fileExists(pkg)
	if !hasMakefile && !hasPkgJSON {
		return model.Repo{}, false
	}
	repo := model.Repo{Name: name, Path: dir, Kind: kind}
	if hasMakefile {
		repo.MakefilePath = mf
		if targets, err := ParseMakeTargets(mf); err == nil {
			repo.MakeTargets = targets
		}
	}
	if hasPkgJSON {
		repo.PackageJSON = pkg
		if scripts, err := ParseNpmScripts(pkg); err == nil {
			repo.NpmScripts = scripts
		}
	}
	if len(repo.MakeTargets) == 0 && len(repo.NpmScripts) == 0 {
		return model.Repo{}, false
	}
	return repo, true
}

// ScanRoots scans each root directory as a top-level repo plus its sub-packages
// (up to subPkgDepth). Repos are de-duplicated by absolute path, first occurrence
// winning. Root display names are the directory base name.
func ScanRoots(roots []ScanRoot, subPkgDepth int) ([]model.Repo, error) {
	seenPaths := make(map[string]bool)
	var result []model.Repo
	for _, root := range roots {
		abs, err := filepath.Abs(root.Path)
		if err != nil {
			abs = root.Path
		}
		if seenPaths[abs] {
			continue
		}
		repo, ok := scanRepoDir(abs, filepath.Base(abs), root.Kind)
		if !ok {
			// Root itself has no targets, but sub-packages still might.
			repo = model.Repo{Name: filepath.Base(abs), Path: abs, Kind: root.Kind}
		} else {
			seenPaths[abs] = true
			result = append(result, repo)
		}
		subs := discoverSubPackages(repo, subPkgDepth)
		sort.Slice(subs, func(i, j int) bool { return subs[i].Name < subs[j].Name })
		for _, sub := range subs {
			if seenPaths[sub.Path] {
				continue
			}
			seenPaths[sub.Path] = true
			result = append(result, sub)
		}
	}
	return result, nil
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `go test ./discovery/ -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add discovery/
git commit -m "feat(discovery): add generic ScanRoots over a root list

Adds ScanRoot/ScanRoots and a scanRepoDir helper for the non-Mattermost
scan path: each root is scanned as a top-level repo plus sub-packages,
de-duplicated by absolute path. ScanAll (the Mattermost scan) is unchanged.

Context: phase 1 extraction, task 3."
```

---

### Task 4: First-hit name-conflict resolution + warnings

When multiple roots surface repos with the same display name, their cellIDs (`repoName:target`) collide, which would make favorites ambiguous. Per spec §3.4.1: first-discovered wins, later duplicates are dropped, and a warning is emitted.

**Files:**
- Modify: `discovery/scanner.go`
- Test: `discovery/conflict_test.go` (create)

**Interfaces:**
- Consumes: `model.Repo`.
- Produces: `func ResolveNameConflicts(repos []model.Repo) (kept []model.Repo, warnings []string)`.

- [ ] **Step 1: Write the failing test**

Create `discovery/conflict_test.go`:

```go
package discovery

import (
	"strings"
	"testing"

	"github.com/calebroseland/mmake/model"
)

func TestResolveNameConflictsFirstHitWins(t *testing.T) {
	repos := []model.Repo{
		{Name: "server", Path: "/work/a/server"},
		{Name: "server", Path: "/work/b/server"},
		{Name: "webapp", Path: "/work/a/webapp"},
	}
	kept, warnings := ResolveNameConflicts(repos)
	if len(kept) != 2 {
		t.Fatalf("expected 2 kept repos (first-hit), got %d: %+v", len(kept), kept)
	}
	if kept[0].Path != "/work/a/server" {
		t.Fatalf("expected first-hit /work/a/server to win, got %s", kept[0].Path)
	}
	if len(warnings) != 1 {
		t.Fatalf("expected 1 warning, got %d: %v", len(warnings), warnings)
	}
	if !strings.Contains(warnings[0], "server") ||
		!strings.Contains(warnings[0], "/work/b/server") ||
		!strings.Contains(warnings[0], "/work/a/server") {
		t.Fatalf("warning missing name or both paths: %q", warnings[0])
	}
}

func TestResolveNameConflictsNoConflict(t *testing.T) {
	repos := []model.Repo{{Name: "a", Path: "/x/a"}, {Name: "b", Path: "/x/b"}}
	kept, warnings := ResolveNameConflicts(repos)
	if len(kept) != 2 || len(warnings) != 0 {
		t.Fatalf("unexpected: kept=%d warnings=%v", len(kept), warnings)
	}
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `go test ./discovery/ -run TestResolveNameConflicts -v`
Expected: FAIL — `ResolveNameConflicts` undefined.

- [ ] **Step 3: Implement `ResolveNameConflicts`**

Append to `discovery/scanner.go`:

```go
// ResolveNameConflicts enforces first-hit resolution across discovered repos:
// when two repos share a display name (and thus collide on cellIDs), the first
// occurrence is kept, later ones are dropped, and a warning is returned naming
// the kept and discarded paths.
func ResolveNameConflicts(repos []model.Repo) (kept []model.Repo, warnings []string) {
	seen := make(map[string]string) // name -> winning path
	for _, r := range repos {
		if winPath, ok := seen[r.Name]; ok {
			warnings = append(warnings, fmt.Sprintf(
				"duplicate repo name %q: keeping %s, ignoring %s",
				r.Name, winPath, r.Path))
			continue
		}
		seen[r.Name] = r.Path
		kept = append(kept, r)
	}
	return kept, warnings
}
```

Add `"fmt"` to the import block of `scanner.go` (it currently imports `os`, `path/filepath`, `sort`, `strings`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `go test ./discovery/ -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add discovery/
git commit -m "feat(discovery): first-hit conflict resolution with warnings

Adds ResolveNameConflicts: when discovered repos collide on display name
(and thus cellIDs), keep the first, drop the rest, and surface a warning
naming kept vs ignored paths. Implements spec section 3.4.1.

Context: phase 1 extraction, task 4."
```

---

### Task 5: Scan-root resolver + Mattermost preset + favorites base path

A new `scanenv` package decides what to scan and the favorites base path, given flags + config + CWD. Encapsulates the precedence rule and the (ported) Mattermost root-finder.

**Files:**
- Create: `scanenv/scanenv.go`
- Test: `scanenv/scanenv_test.go`

**Interfaces:**
- Consumes: `config.Config`, `config.Root`; `discovery.ScanRoot`, `discovery.ScanRoots`, `discovery.ScanAll`, `discovery.ResolveNameConflicts`; `model.Repo`.
- Produces:
  - `type Options struct { Preset string; Roots []string; Depth int; CWD string }`
  - `type Env struct { Base string; Rescan func(depth int) ([]model.Repo, error); Warnings []string }`
  - `func Resolve(cfg config.Config, opts Options) Env`
  - `func FindMattermostRoot(start string) (string, bool)` (ported from old `main.go`)
  - `func commonAncestor(paths []string) string`

**Precedence (highest first):** `opts.Preset` → `cfg.Preset` → `opts.Roots` → `cfg.Roots` → CWD default.

- [ ] **Step 1: Write the failing tests**

Create `scanenv/scanenv_test.go`:

```go
package scanenv

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/calebroseland/mmake/config"
)

func TestCommonAncestor(t *testing.T) {
	got := commonAncestor([]string{"/work/a/server", "/work/a/webapp", "/work/b/x"})
	if got != "/work" {
		t.Fatalf("commonAncestor = %q, want /work", got)
	}
	if got := commonAncestor([]string{"/work/only"}); got != "/work/only" {
		t.Fatalf("single-path commonAncestor = %q, want /work/only", got)
	}
}

func TestFindMattermostRoot(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "server"), 0o755)
	os.MkdirAll(filepath.Join(dir, "webapp"), 0o755)
	deep := filepath.Join(dir, "server", "channels")
	os.MkdirAll(deep, 0o755)
	if root, ok := FindMattermostRoot(deep); !ok || root != dir {
		t.Fatalf("FindMattermostRoot(%q) = (%q,%v), want (%q,true)", deep, root, ok, dir)
	}
	if _, ok := FindMattermostRoot(t.TempDir()); ok {
		t.Fatal("expected no mattermost root in empty dir")
	}
}

func TestResolvePrecedenceCWDDefault(t *testing.T) {
	cwd := t.TempDir()
	env := Resolve(config.Config{}, Options{CWD: cwd, Depth: 0})
	if env.Base != filepath.Dir(cwd) {
		t.Fatalf("CWD-default base = %q, want %q", env.Base, filepath.Dir(cwd))
	}
	if env.Rescan == nil {
		t.Fatal("Rescan closure must be set")
	}
}

func TestResolveConfigRootsBaseIsCommonAncestor(t *testing.T) {
	cwd := t.TempDir()
	cfg := config.Config{Roots: []config.Root{
		{Path: "/work/a", Kind: "internal"},
		{Path: "/work/b", Kind: "plugin"},
	}}
	env := Resolve(cfg, Options{CWD: cwd})
	if env.Base != "/work" {
		t.Fatalf("config-roots base = %q, want /work", env.Base)
	}
}

func TestResolvePresetFlagBeatsConfig(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "server"), 0o755)
	os.MkdirAll(filepath.Join(dir, "webapp"), 0o755)
	cfg := config.Config{Roots: []config.Root{{Path: "/work/a", Kind: "internal"}}}
	env := Resolve(cfg, Options{CWD: dir, Preset: "mattermost"})
	// Mattermost preset anchors favorites at the parent of the mm root.
	if env.Base != filepath.Dir(dir) {
		t.Fatalf("preset base = %q, want %q", env.Base, filepath.Dir(dir))
	}
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./scanenv/ -v`
Expected: FAIL — package/functions undefined.

- [ ] **Step 3: Implement `scanenv`**

Create `scanenv/scanenv.go`:

```go
package scanenv

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/discovery"
	"github.com/calebroseland/mmake/model"
)

// Options are the runtime inputs that can override config.
type Options struct {
	Preset string   // --preset
	Roots  []string // repeated --root
	Depth  int      // --depth (0 = use cfg.Depth)
	CWD    string   // working directory
}

// Env is the resolved scanning environment.
type Env struct {
	Base     string                                  // favorites relative-path anchor
	Rescan   func(depth int) ([]model.Repo, error)   // re-discovery for the chosen mode
	Warnings []string                                // startup warnings (e.g. unknown preset)
}

// Resolve applies the precedence rule: opts.Preset > cfg.Preset > opts.Roots >
// cfg.Roots > CWD default.
func Resolve(cfg config.Config, opts Options) Env {
	preset := opts.Preset
	if preset == "" {
		preset = cfg.Preset
	}

	if preset == "mattermost" {
		if env, ok := mattermostEnv(opts.CWD); ok {
			return env
		}
		// Fall through to generic if no mm root found, but warn.
		e := genericEnv(cfg, opts)
		e.Warnings = append(e.Warnings,
			"preset \"mattermost\" requested but no server/+webapp/ root found; using default scan")
		return e
	}
	if preset != "" {
		e := genericEnv(cfg, opts)
		e.Warnings = append(e.Warnings, "unknown preset \""+preset+"\"; using default scan")
		return e
	}
	return genericEnv(cfg, opts)
}

func mattermostEnv(cwd string) (Env, bool) {
	root, ok := FindMattermostRoot(cwd)
	if !ok {
		return Env{}, false
	}
	return Env{
		Base: filepath.Dir(root),
		Rescan: func(depth int) ([]model.Repo, error) {
			repos, err := discovery.ScanAll(root, depth)
			if err != nil {
				return nil, err
			}
			kept, warns := discovery.ResolveNameConflicts(repos)
			_ = warns // ScanAll names are unique by construction; ignore here.
			return kept, nil
		},
	}, true
}

func genericEnv(cfg config.Config, opts Options) Env {
	// Build the root list per precedence.
	var roots []discovery.ScanRoot
	var paths []string
	switch {
	case len(opts.Roots) > 0:
		for _, p := range opts.Roots {
			abs := absPath(p)
			roots = append(roots, discovery.ScanRoot{Path: abs, Kind: model.RepoKindInternal})
			paths = append(paths, abs)
		}
	case len(cfg.Roots) > 0:
		for _, r := range cfg.Roots {
			abs := absPath(r.Path)
			roots = append(roots, discovery.ScanRoot{Path: abs, Kind: kindOf(r.Kind)})
			paths = append(paths, abs)
		}
	default:
		abs := absPath(opts.CWD)
		roots = append(roots, discovery.ScanRoot{Path: abs, Kind: model.RepoKindInternal})
		paths = append(paths, abs)
	}

	base := commonAncestor(paths)
	if len(paths) == 1 {
		// Single root: anchor at its parent so the root shows as "<name>/...".
		base = filepath.Dir(paths[0])
	}

	rootsCopy := roots
	return Env{
		Base: base,
		Rescan: func(depth int) ([]model.Repo, error) {
			repos, err := discovery.ScanRoots(rootsCopy, depth)
			if err != nil {
				return nil, err
			}
			kept, _ := discovery.ResolveNameConflicts(repos)
			return kept, nil
		},
	}
}

func kindOf(s string) model.RepoKind {
	switch s {
	case "internal":
		return model.RepoKindInternal
	case "plugin":
		return model.RepoKindPlugin
	default:
		return model.RepoKindSibling
	}
}

func absPath(p string) string {
	if abs, err := filepath.Abs(p); err == nil {
		return abs
	}
	return p
}

// FindMattermostRoot walks up from start looking for a dir containing both
// server/ and webapp/. Ported from the original devdash main.go.
func FindMattermostRoot(start string) (string, bool) {
	if isMMRoot(start) {
		return start, true
	}
	dir := start
	for {
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		if isMMRoot(parent) {
			return parent, true
		}
		dir = parent
	}
	return "", false
}

func isMMRoot(dir string) bool {
	_, errS := os.Stat(filepath.Join(dir, "server"))
	_, errW := os.Stat(filepath.Join(dir, "webapp"))
	return errS == nil && errW == nil
}

// commonAncestor returns the deepest directory that is a prefix of every path.
func commonAncestor(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	if len(paths) == 1 {
		return paths[0]
	}
	parts := strings.Split(filepath.Clean(paths[0]), string(filepath.Separator))
	for _, p := range paths[1:] {
		pp := strings.Split(filepath.Clean(p), string(filepath.Separator))
		n := len(parts)
		if len(pp) < n {
			n = len(pp)
		}
		i := 0
		for i < n && parts[i] == pp[i] {
			i++
		}
		parts = parts[:i]
	}
	anc := strings.Join(parts, string(filepath.Separator))
	if anc == "" {
		return string(filepath.Separator)
	}
	return anc
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `go test ./scanenv/ -v`
Expected: PASS (all five tests).

- [ ] **Step 5: Commit**

```bash
git add scanenv/
git commit -m "feat(scanenv): scan-root resolver, mattermost preset, favorites base

New scanenv package resolves what to scan (precedence: flag preset >
config preset > flag roots > config roots > CWD), the favorites base path,
and a rescan closure. Ports the server+webapp root-finder as an opt-in
mattermost preset.

Context: phase 1 extraction, task 5."
```

---

### Task 6: Decouple the TUI from `ScanAll` (inject base + rescan closure)

Replace the TUI's three `filepath.Dir(a.repoRoot)` favorites-base sites and its direct `discovery.ScanAll`/`ScanPaths` calls with an injected base path and rescan closure, so the TUI no longer assumes the Mattermost layout.

**Files:**
- Modify: `tui/app.go`

**Interfaces:**
- Consumes: `scanenv.Env` (specifically `Base string` and `Rescan func(int)([]model.Repo,error)`); existing `config.Load`/`Save`/`BuildFavorites`/`FavPathsMap`/`FavoritesMap`.
- Produces:
  - `func Run(repos []model.Repo, mgr *process.Manager, base string, rescan func(depth int) ([]model.Repo, error)) error`
  - `func NewApp(repos []model.Repo, mgr *process.Manager, base string, rescan func(depth int) ([]model.Repo, error)) *App`
  - `App` field `repoRoot string` is renamed to `base string`; new field `rescan func(depth int) ([]model.Repo, error)`.

Note: the `App` struct definition lives near the top of `tui/app.go` (the `repoRoot` field around line 40 region — locate via `grep -n 'repoRoot' tui/app.go`). `NewApp` begins where `cfg := config.Load(repoRoot)` appears (~line 107).

- [ ] **Step 1: Rename the struct field and add the rescan field**

In the `App` struct definition, replace the `repoRoot string` field with:
```go
	base   string                                // favorites relative-path anchor
	rescan func(depth int) ([]model.Repo, error) // re-discovery closure
```
(Find it with `grep -n 'repoRoot' tui/app.go` first; the struct field is the declaration line, not an assignment.)

- [ ] **Step 2: Update `NewApp` signature and body**

Change the `NewApp` signature to:
```go
func NewApp(repos []model.Repo, mgr *process.Manager, base string, rescan func(depth int) ([]model.Repo, error)) *App {
```
In its body, replace:
```go
	cfg := config.Load(repoRoot)

	// Resolve relative favorite paths to absolute
	scanRoot := filepath.Dir(repoRoot)
```
with:
```go
	cfg := config.Load("")

	// Resolve relative favorite paths to absolute
	scanRoot := base
```
and in the `app := &App{ ... }` literal, replace the `repoRoot: repoRoot,` line with:
```go
		base:   base,
		rescan: rescan,
```

- [ ] **Step 3: Update `rescanReposAtDepth`, `scanFavoritePaths`, `saveConfig`**

In `rescanReposAtDepth`, replace:
```go
	repos, err := discovery.ScanAll(a.repoRoot, depth)
```
with:
```go
	repos, err := a.rescan(depth)
```

In `scanFavoritePaths`, replace:
```go
	scanRoot := filepath.Dir(a.repoRoot)
```
with:
```go
	scanRoot := a.base
```
and replace:
```go
	repos, err := discovery.ScanPaths(paths, nil, a.repoRoot)
```
with:
```go
	repos, err := discovery.ScanPaths(paths, nil, a.base)
```

In `saveConfig`, replace:
```go
	scanRoot := filepath.Dir(a.repoRoot)
```
with:
```go
	scanRoot := a.base
```
and replace:
```go
	config.Save(a.repoRoot, config.Config{
```
with:
```go
	config.Save("", config.Config{
```

- [ ] **Step 4: Update `Run`**

Replace the `Run` function:
```go
func Run(repos []model.Repo, mgr *process.Manager, base string, rescan func(depth int) ([]model.Repo, error)) error {
	app := NewApp(repos, mgr, base, rescan)

	p := tea.NewProgram(
		app,
		tea.WithAltScreen(),
		tea.WithMouseCellMotion(),
	)

	mgr.SetProgram(p)

	_, err := p.Run()
	return err
}
```

- [ ] **Step 5: Resolve any remaining `repoRoot` references and unused imports**

Run:
```bash
grep -n 'repoRoot' tui/app.go || echo "NO repoRoot REFERENCES"
go build ./...
```
Expected: `NO repoRoot REFERENCES`, then a build error **only** in `main.go` (it still calls the old `tui.Run(repos, mgr, mmRoot)` — fixed in Task 7). If `tui/app.go` itself reports an unused `discovery` import, leave it: `discovery.ScanPaths` is still used by `scanFavoritePaths`, so the import remains required. If `filepath` becomes unused in `app.go`, remove it from the import block.

- [ ] **Step 6: Verify the tui package compiles in isolation**

Run: `go build ./tui/`
Expected: PASS (the tui package no longer depends on `main`).

- [ ] **Step 7: Commit**

```bash
git add tui/app.go
git commit -m "refactor(tui): inject favorites base + rescan closure

The TUI no longer assumes the Mattermost layout: it takes an explicit
favorites base path and a rescan closure instead of deriving them from a
repoRoot via ScanAll. main.go is wired up in the next task.

Context: phase 1 extraction, task 6."
```

---

### Task 7: Rewrite `main.go` (flags, resolver wiring, warnings, preflight)

**Files:**
- Modify: `main.go` (full rewrite)
- Test: `main_test.go` (create — flag parsing only; the TUI launch is covered by the manual smoke test)

**Interfaces:**
- Consumes: `scanenv.Resolve`/`Options`/`Env`; `config.Load`; `process.NewTmuxClient`/`NewManager`; `tui.Run`.
- Produces: `func parseArgs(argv []string) (scanenv.Options, bool, bool)` returning `(opts, showHelp, showVersion)`; `var version = "dev"` (overridable via ldflags).

- [ ] **Step 1: Write the failing test**

Create `main_test.go`:

```go
package main

import "testing"

func TestParseArgs(t *testing.T) {
	opts, help, ver := parseArgs([]string{"--preset", "mattermost", "--depth", "2", "--root", "/a", "--root", "/b"})
	if help || ver {
		t.Fatalf("unexpected help/version flags")
	}
	if opts.Preset != "mattermost" || opts.Depth != 2 {
		t.Fatalf("bad opts: %+v", opts)
	}
	if len(opts.Roots) != 2 || opts.Roots[0] != "/a" || opts.Roots[1] != "/b" {
		t.Fatalf("bad roots: %+v", opts.Roots)
	}
	if _, h, _ := parseArgs([]string{"--help"}); !h {
		t.Fatal("--help not detected")
	}
	if _, _, v := parseArgs([]string{"--version"}); !v {
		t.Fatal("--version not detected")
	}
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `go test . -run TestParseArgs -v`
Expected: FAIL — `parseArgs` undefined (and `main.go` may still not build; that's expected until Step 3).

- [ ] **Step 3: Rewrite `main.go`**

Replace the entire contents of `main.go`:

```go
package main

import (
	"fmt"
	"os"
	"os/exec"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/process"
	"github.com/calebroseland/mmake/scanenv"
	"github.com/calebroseland/mmake/tui"
)

var version = "dev"

const usage = `mmake - interactive dev dashboard for Make targets and npm scripts

Usage:
  mmake [flags]

Flags:
  --root PATH      Scan PATH (repeatable). Overrides config roots.
  --preset NAME    Use a named preset (e.g. "mattermost").
  --depth N        Sub-package discovery depth (overrides config).
  --version        Print version and exit.
  --help, -h       Show this help.

With no flags, mmake scans the current working directory. Config lives at
~/.config/mmake/config.json (falls back to ~/.config/devdash on first run).`

func parseArgs(argv []string) (opts scanenv.Options, showHelp bool, showVersion bool) {
	for i := 0; i < len(argv); i++ {
		switch argv[i] {
		case "--help", "-h":
			showHelp = true
		case "--version":
			showVersion = true
		case "--preset":
			if i+1 < len(argv) {
				i++
				opts.Preset = argv[i]
			}
		case "--depth":
			if i+1 < len(argv) {
				i++
				fmt.Sscanf(argv[i], "%d", &opts.Depth)
			}
		case "--root":
			if i+1 < len(argv) {
				i++
				opts.Roots = append(opts.Roots, argv[i])
			}
		}
	}
	return opts, showHelp, showVersion
}

func main() {
	opts, showHelp, showVersion := parseArgs(os.Args[1:])
	if showHelp {
		fmt.Println(usage)
		return
	}
	if showVersion {
		fmt.Printf("mmake %s\n", version)
		return
	}

	if _, err := exec.LookPath("tmux"); err != nil {
		fmt.Fprintln(os.Stderr, "error: tmux is required but not found in PATH")
		fmt.Fprintln(os.Stderr, "install with: make init-cli-tools")
		os.Exit(1)
	}

	cwd, err := os.Getwd()
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	opts.CWD = cwd

	cfg := config.Load("")
	if opts.Depth == 0 {
		opts.Depth = cfg.Depth
	}

	env := scanenv.Resolve(cfg, opts)
	for _, w := range env.Warnings {
		fmt.Fprintln(os.Stderr, "warning:", w)
	}

	repos, err := env.Rescan(opts.Depth)
	if err != nil {
		fmt.Fprintf(os.Stderr, "scan error: %v\n", err)
		os.Exit(1)
	}
	if len(repos) == 0 {
		fmt.Fprintln(os.Stderr, "no repos discovered (looked under:", cwd, ")")
		os.Exit(1)
	}

	tmuxClient := process.NewTmuxClient("mmake")
	_ = tmuxClient.CleanStaleSessions()
	mgr := process.NewManager(tmuxClient)

	if err := tui.Run(repos, mgr, env.Base, env.Rescan); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}
```

Note the tmux socket name changes from `"devdash"` to `"mmake"` (isolates sockets/exit-marker dirs under the new name).

- [ ] **Step 4: Run the test and full build**

Run:
```bash
go test . -run TestParseArgs -v
go build ./...
go vet ./...
```
Expected: test PASS; build and vet clean.

- [ ] **Step 5: Manual smoke test**

Run (in a throwaway dir with a Makefile, requires tmux installed):
```bash
go build -o bin/mmake .
mkdir -p /tmp/mmake-smoke/proj && printf 'hello:\n\t@echo hi\n' > /tmp/mmake-smoke/proj/Makefile
( cd /tmp/mmake-smoke/proj && /Users/calebroseland/Sources/github-mattermost/mmake/bin/mmake )
```
Expected: the TUI launches showing a `proj` row with a `hello` target. `q` quits cleanly. Also verify `bin/mmake --help` and `bin/mmake --version` print correctly without launching the TUI.

- [ ] **Step 6: Commit**

```bash
git add main.go main_test.go
git commit -m "feat: rewrite main with flags and generic scan resolution

Replaces the hard-coded Mattermost root-finder with flag parsing
(--root/--preset/--depth/--version/--help) and the scanenv resolver.
Prints conflict/preset warnings; renames the tmux socket to mmake.

Context: phase 1 extraction, task 7."
```

---

### Task 8: Build, distribution, CI, and docs

**Files:**
- Create: `Makefile`, `.goreleaser.yaml`, `.github/workflows/ci.yaml`, `README.md`, `LICENSE`
- Modify: `.gitignore` (already excludes `/mmake`, `/dist/`; add `/bin/`)

**Interfaces:** none (tooling/docs).

- [ ] **Step 1: Write the Makefile**

Create `Makefile` (port only the mmake-relevant targets; drop the Mattermost `run`/`stop`/`check-all`):

```makefile
# mmake - interactive dev dashboard
# Run 'make' to build & launch. Run 'make help' for all targets.

BIN         := bin/mmake
INSTALL_DIR := $(HOME)/.local/bin
CONFIG_DIR  := $(HOME)/.config/mmake
VERSION     := $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS     := -X main.version=$(VERSION)

.PHONY: default build run test lint install uninstall clean init-cli-tools edit-config help

default: run

build: $(BIN) ## Build the mmake binary

$(BIN): $(wildcard *.go **/*.go) go.mod
	@echo "Building mmake $(VERSION)..."
	@go build -ldflags '$(LDFLAGS)' -o $(BIN) .

run: build ## Build and launch the dashboard
	@./$(BIN)

test: ## Run all tests
	@go test ./...

lint: ## Run go vet
	@go vet ./...

install: build ## Install mmake to ~/.local/bin
	@mkdir -p $(INSTALL_DIR)
	@echo "==> Installing mmake to $(INSTALL_DIR)/mmake..."
	@cp $(BIN) $(INSTALL_DIR)/mmake
	@if [ "$$(uname -s)" = "Darwin" ]; then \
		xattr -cr $(INSTALL_DIR)/mmake 2>/dev/null || true; \
		codesign --force --sign - $(INSTALL_DIR)/mmake 2>/dev/null || true; \
	fi
	@echo "==> Installed: $(INSTALL_DIR)/mmake"
	@echo "    Config:    $(CONFIG_DIR)/config.json"
	@if ! echo "$$PATH" | tr ':' '\n' | grep -qx "$(INSTALL_DIR)"; then \
		echo ""; \
		echo "    NOTE: $(INSTALL_DIR) is not on your PATH."; \
		echo "    Add to your shell rc: export PATH=\"$(INSTALL_DIR):\$$PATH\""; \
	fi

uninstall: ## Remove the installed mmake binary
	@rm -f $(INSTALL_DIR)/mmake $(BIN)
	@echo "==> Removed."

clean: ## Remove build artifacts
	@rm -rf bin dist

init-cli-tools: ## Install tmux + mise and generate a starter mise config
	@OS=$$(uname -s); \
	echo "==> Detected OS: $$OS"; \
	echo "==> Installing tmux (if missing)..."; \
	if ! command -v tmux >/dev/null 2>&1; then \
		if [ "$$OS" = "Darwin" ]; then \
			command -v brew >/dev/null 2>&1 || { echo "Error: Homebrew is required on macOS. Install from https://brew.sh"; exit 1; }; \
			brew install tmux; \
		elif [ "$$OS" = "Linux" ]; then \
			if command -v apt-get >/dev/null 2>&1; then sudo apt-get update && sudo apt-get install -y tmux; \
			elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y tmux; \
			elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --noconfirm tmux; \
			else echo "Error: No supported package manager found. Install tmux manually."; exit 1; fi; \
		else echo "Error: Unsupported OS '$$OS'. Install tmux manually."; exit 1; fi; \
	else echo "    tmux already installed."; fi; \
	echo "==> Installing mise (if missing)..."; \
	if ! command -v mise >/dev/null 2>&1; then \
		if [ "$$OS" = "Darwin" ] && command -v brew >/dev/null 2>&1; then brew install mise; \
		else curl https://mise.run | sh; fi; \
	else echo "    mise already installed."; fi
	@MISE_GLOBAL="$${XDG_CONFIG_HOME:-$$HOME/.config}/mise/config.toml"; \
	if [ ! -f mise.toml ] && [ ! -f "$$MISE_GLOBAL" ]; then \
		echo "==> Creating mise config..."; ./scripts/init-mise.sh; \
	else echo "==> mise config already exists, skipping."; fi
	@mise trust --yes 2>/dev/null || true
	@mise install

edit-config: ## Open mise config in your editor
	@mise edit

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-18s\033[0m %s\n", $$1, $$2}'
```

- [ ] **Step 2: Verify build/test/lint via Makefile**

Run:
```bash
make build
make test
make lint
```
Expected: binary built at `bin/mmake`; tests PASS; vet clean.

- [ ] **Step 3: Write the GoReleaser config**

Create `.goreleaser.yaml`:

```yaml
version: 2
project_name: mmake
builds:
  - id: mmake
    main: .
    binary: mmake
    env:
      - CGO_ENABLED=0
    goos: [darwin, linux]
    goarch: [amd64, arm64]
    ldflags:
      - -s -w -X main.version={{.Version}}
archives:
  - id: mmake
    formats: [tar.gz]
    name_template: "{{ .ProjectName }}_{{ .Os }}_{{ .Arch }}"
checksum:
  name_template: "checksums.txt"
release:
  draft: true
```

- [ ] **Step 4: Validate the GoReleaser config**

Run: `goreleaser check` (if `goreleaser` is installed; otherwise note it runs in CI).
Expected: `config is valid` (or skip locally if the tool is absent).

- [ ] **Step 5: Write the CI workflow**

Create `.github/workflows/ci.yaml`:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v5
        with:
          go-version: '1.24'
      - run: go build ./...
      - run: go vet ./...
      - run: go test ./...
```

- [ ] **Step 6: Write README and LICENSE**

Create `README.md`:

```markdown
# mmake

An interactive terminal dashboard for running Make targets and npm scripts
across one or many repos. Each target runs in an isolated tmux session with a
live, filterable log panel and persistable favorites.

> Extracted from the Mattermost monorepo. Originally introduced as DevDash in
> [mattermost/mattermost#35380](https://github.com/mattermost/mattermost/pull/35380).

## Install

```bash
go install github.com/calebroseland/mmake@latest
```

Or download a prebuilt binary from the Releases page (macOS/Linux, amd64/arm64).

**Runtime dependency:** [tmux](https://github.com/tmux/tmux). Run `make init-cli-tools`
to install tmux + mise on macOS/Linux.

## Usage

```bash
mmake                 # scan the current directory
mmake --root ~/a --root ~/b   # scan multiple roots
mmake --preset mattermost     # Mattermost monorepo layout (server/+webapp/ + sibling plugins)
mmake --depth 2       # discover nested sub-packages 2 levels deep
```

## Configuration

Config lives at `~/.config/mmake/config.json` (honors `$XDG_CONFIG_HOME`). On
first run it migrates from the legacy `~/.config/devdash/config.json` if present.

```json
{
  "depth": 1,
  "preset": "",
  "roots": [
    { "path": "/Users/me/work/service-a", "kind": "internal" },
    { "path": "/Users/me/work/plugin-x", "kind": "plugin" }
  ],
  "favorites": ["service-a::service-a:build"]
}
```

Scan-root precedence: `--preset` flag > config `preset` > `--root` flags >
config `roots` > current working directory.

## License

MIT — see [LICENSE](./LICENSE).
```

Create `LICENSE` with the standard MIT license text (year 2026, copyright holder "Caleb Roseland").

- [ ] **Step 7: Add `/bin/` to .gitignore and commit everything**

```bash
printf '/bin/\n' >> .gitignore
git add Makefile .goreleaser.yaml .github/ README.md LICENSE .gitignore
git commit -m "chore: add build, release, CI, and docs

Adds Makefile (build/install/test/lint/init-cli-tools), GoReleaser config
for macOS/Linux binaries, a GitHub Actions CI matrix, README documenting
the scan-root model and config schema, and an MIT LICENSE.

Context: phase 1 extraction, task 8."
```

---

## Self-Review

**Spec coverage:**
- §3.1 repo/module/binary/layout → Task 1 ✓; history = plain copy ✓; README origin ref → Task 8 ✓.
- §3.2 CWD default / config roots / mattermost preset / precedence / `ScanRoots` → Tasks 3, 5 ✓.
- §3.3 config dir move + fallback + `Roots`/`Preset` + favorites format unchanged → Task 2 ✓ (format untouched; `parseFav`/`makeFav`/`BuildFavorites` not modified).
- §3.4 main.go rewrite (flags, precedence, wiring), `tui.Run` signature change → Tasks 6, 7 ✓.
- §3.4.1 favorites first-hit + shadow-and-warn → Task 4 ✓ (warnings surfaced in Task 7 main).
- §3.5 Makefile/goreleaser/install paths/tmux preflight/CI/tests/docs → Tasks 7 (preflight), 8 ✓.
- §3.6 Phase 2 seam (verify no TUI coupling) → satisfied by Task 6 (tui builds independently; `process`/`discovery`/`config` import-free of `tui`).

**Placeholder scan:** No TBD/TODO. The LICENSE body is "standard MIT text" — an explicit, unambiguous instruction, not a placeholder. All code steps include full code.

**Type consistency:**
- `config.Root{Path, Kind string}` (Task 2) vs `discovery.ScanRoot{Path string, Kind model.RepoKind}` (Task 3) — intentionally distinct types (config persists a string kind; discovery uses the enum). `scanenv` (Task 5) bridges them via `kindOf`. Consistent.
- `scanenv.Env{Base, Rescan, Warnings}` (Task 5) matches `tui.Run(..., base string, rescan func(int)([]model.Repo,error))` (Task 6) and `main` wiring (Task 7). Consistent.
- `discovery.ResolveNameConflicts(repos) (kept, warnings)` (Task 4) consumed by `scanenv` (Task 5). Consistent.
- TUI field rename `repoRoot`→`base` applied consistently across struct decl, `NewApp`, `rescanReposAtDepth`, `scanFavoritePaths`, `saveConfig`, `Run` (Task 6). The grep guard in Task 6 Step 5 catches stragglers.

No issues found.
