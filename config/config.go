package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const configFile = "config.json"

// Favorites are stored as strings: "relativePath::cellID"
// e.g. "mattermost/server::mattermost/server:run-server"
const favSep = "::"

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

// configDir returns ~/.config/mmake (or $XDG_CONFIG_HOME/mmake).
func configDir() string { return resolveConfigDir("mmake") }

// Dir returns the mmake config directory (mirrors where config.json lives).
func Dir() string { return configDir() }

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

// configPath ignores the root parameter — config always lives in ~/.config/mmake/.
func configPath(_ string) string {
	dir := configDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, configFile)
}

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

func Save(root string, c Config) error {
	path := configPath(root)
	if path == "" {
		return nil
	}

	// Ensure config directory exists
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}

	sort.Strings(c.Favorites)

	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}

	// Write atomically: a temp file + rename, so a concurrent reader never
	// observes a torn/empty file and a crash mid-write can't truncate the
	// config (which previously could leave it as "{}" / wipe favorites).
	tmp, err := os.CreateTemp(filepath.Dir(path), configFile+".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // no-op once renamed; cleans up on error
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpName, 0644); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

// parseFav splits a "path::id" string into (path, id).
func parseFav(entry string) (path, id string) {
	if i := strings.Index(entry, favSep); i >= 0 {
		return entry[:i], entry[i+len(favSep):]
	}
	// Legacy format: just an id with no path
	return "", entry
}

// makeFav joins a relative path and cellID into "path::id".
func makeFav(relPath, id string) string {
	return relPath + favSep + id
}

// FavoritesMap returns a set of favorite cellIDs for fast grid lookup.
func (c Config) FavoritesMap() map[string]bool {
	m := make(map[string]bool, len(c.Favorites))
	for _, entry := range c.Favorites {
		_, id := parseFav(entry)
		m[id] = true
	}
	return m
}

// FavPathsMap returns a map from cellID to relative repo path.
func (c Config) FavPathsMap() map[string]string {
	m := make(map[string]string, len(c.Favorites))
	for _, entry := range c.Favorites {
		path, id := parseFav(entry)
		m[id] = path
	}
	return m
}

// UniqueFavPaths returns the unique relative repo paths from all favorites.
func (c Config) UniqueFavPaths() []string {
	seen := make(map[string]bool)
	var paths []string
	for _, entry := range c.Favorites {
		path, _ := parseFav(entry)
		if path != "" && !seen[path] {
			seen[path] = true
			paths = append(paths, path)
		}
	}
	return paths
}

// BuildFavorites constructs the favorites string slice from the ID set and path map.
// Paths should be relative (caller converts absolute → relative before calling).
func BuildFavorites(favs map[string]bool, relPaths map[string]string) []string {
	var list []string
	for id := range favs {
		list = append(list, makeFav(relPaths[id], id))
	}
	return list
}
