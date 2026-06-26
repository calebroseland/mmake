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

func TestFindMattermostRootSearchesDown(t *testing.T) {
	// Happy path: container/ has a child mm/ with server/ and webapp/.
	container := t.TempDir()
	mmDir := filepath.Join(container, "mm")
	os.MkdirAll(filepath.Join(mmDir, "server"), 0o755)
	os.MkdirAll(filepath.Join(mmDir, "webapp"), 0o755)

	got, ok := FindMattermostRoot(container)
	if !ok {
		t.Fatalf("FindMattermostRoot(%q) returned ok=false, want true", container)
	}
	if got != mmDir {
		t.Fatalf("FindMattermostRoot(%q) = %q, want %q", container, got, mmDir)
	}

	// Sad path: container with no mm-root child returns ("", false).
	empty := t.TempDir()
	os.MkdirAll(filepath.Join(empty, "notmm", "server"), 0o755) // missing webapp
	if _, ok := FindMattermostRoot(empty); ok {
		t.Fatalf("FindMattermostRoot(%q) returned ok=true, want false for non-mm child", empty)
	}
}
