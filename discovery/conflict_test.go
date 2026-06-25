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
