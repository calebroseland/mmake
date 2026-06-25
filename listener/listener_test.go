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
