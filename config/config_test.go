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
