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
	if err := os.MkdirAll(empty, 0o755); err != nil {
		t.Fatal(err)
	}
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
