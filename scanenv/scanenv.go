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
	Base     string                                // favorites relative-path anchor
	Rescan   func(depth int) ([]model.Repo, error) // re-discovery for the chosen mode
	Warnings []string                              // startup warnings (e.g. unknown preset)
	Preset   string                                // resolved preset name (e.g. "mattermost"), or "" for generic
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
			env.Preset = "mattermost"
			return env
		}
		// Fall through to generic if no mm root found, but warn.
		e := genericEnv(cfg, opts)
		e.Warnings = append(e.Warnings,
			"preset \"mattermost\" requested but no server/ and webapp/ root found; using default scan")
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

	rootsCopy := append([]discovery.ScanRoot(nil), roots...)
	return Env{
		Base: base,
		Rescan: func(depth int) ([]model.Repo, error) {
			repos, err := discovery.ScanRoots(rootsCopy, depth)
			if err != nil {
				return nil, err
			}
			// Multi-root conflicts are dropped here; the resolver already keeps
			// the first-hit repo. Surfacing them is deferred (see plan).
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
// If no match is found by walking up, it also checks immediate children of
// start (one level down), returning the first child that is an mm root.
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
	// One-level-down search: check immediate children of start.
	entries, err := os.ReadDir(start)
	if err != nil {
		return "", false
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		child := filepath.Join(start, e.Name())
		if isMMRoot(child) {
			return child, true
		}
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
