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

// TestScanPathsHonorsRepoNamesForRoundTrip verifies that favorites-only mode
// produces repo names that match normal-mode names when a repoNames map is
// passed to ScanPaths. It also demonstrates the mismatch that occurs without
// the map (i.e., documenting the bug the map fixes).
func TestScanPathsHonorsRepoNamesForRoundTrip(t *testing.T) {
	root := t.TempDir()
	alpha := filepath.Join(root, "alpha")
	beta := filepath.Join(root, "beta")

	writeFile(t, filepath.Join(alpha, "Makefile"), "build:\n\techo hi\n")
	writeFile(t, filepath.Join(beta, "package.json"), `{"scripts":{"dev":"vite"}}`)

	// Normal-mode scan: get canonical names the way the TUI full scan would.
	normalRepos, err := ScanRoots([]ScanRoot{
		{Path: alpha, Kind: model.RepoKindInternal},
		{Path: beta, Kind: model.RepoKindPlugin},
	}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(normalRepos) != 2 {
		t.Fatalf("ScanRoots returned %d repos, want 2", len(normalRepos))
	}

	// Build repoNames map (path → name) from the normal scan.
	repoNames := make(map[string]string, len(normalRepos))
	paths := make([]string, 0, len(normalRepos))
	for _, r := range normalRepos {
		repoNames[r.Path] = r.Name
		paths = append(paths, r.Path)
	}

	// Favorites-only scan WITH repoNames: names must round-trip regardless of base.
	// Use an arbitrary base that differs from what ScanRoots used.
	arbitraryBase := filepath.Join(root, "some", "other", "base")
	withMap, err := ScanPaths(paths, repoNames, arbitraryBase)
	if err != nil {
		t.Fatal(err)
	}
	if len(withMap) != 2 {
		t.Fatalf("ScanPaths(with map) returned %d repos, want 2", len(withMap))
	}
	withMapByPath := make(map[string]string, len(withMap))
	for _, r := range withMap {
		withMapByPath[r.Path] = r.Name
	}
	for _, r := range normalRepos {
		got := withMapByPath[r.Path]
		if got != r.Name {
			t.Errorf("name mismatch for %s: ScanPaths returned %q, want %q (normal-mode name)", r.Path, got, r.Name)
		}
	}

	// Without repoNames, ScanPaths derives names from filepath.Dir(arbitraryBase),
	// which is a different root than what ScanRoots used — names differ for at least one repo.
	withoutMap, err := ScanPaths(paths, nil, arbitraryBase)
	if err != nil {
		t.Fatal(err)
	}
	withoutMapByPath := make(map[string]string, len(withoutMap))
	for _, r := range withoutMap {
		withoutMapByPath[r.Path] = r.Name
	}
	anyDiff := false
	for _, r := range normalRepos {
		if withoutMapByPath[r.Path] != r.Name {
			anyDiff = true
			break
		}
	}
	if !anyDiff {
		t.Error("expected ScanPaths(nil map, different base) to produce at least one name that differs from the normal-mode name, but all matched — the test may not be demonstrating the bug it intends to")
	}
}
