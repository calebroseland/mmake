package listener

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/calebroseland/mmake/config"
)

// HandshakeInfo is written to listener.json so the CLI and TUI can connect.
type HandshakeInfo struct {
	Protocol  int    `json:"protocol"`
	PID       int    `json:"pid"`
	URL       string `json:"url"`
	Token     string `json:"token"`
	StartedAt string `json:"startedAt"`
}

// Start binds an ephemeral loopback port, writes the handshake file, and
// begins serving. It returns the HandshakeInfo on success.
func (l *Listener) Start(ctx context.Context) (HandshakeInfo, error) {
	// Generate a cryptographically random bearer token.
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return HandshakeInfo{}, err
	}
	token := hex.EncodeToString(raw)
	l.token = token

	// Bind loopback-only on an ephemeral port (NEVER 0.0.0.0, never fixed port).
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return HandshakeInfo{}, err
	}

	info := HandshakeInfo{
		Protocol:  Protocol,
		PID:       os.Getpid(),
		URL:       "http://" + ln.Addr().String(),
		Token:     token,
		StartedAt: time.Now().UTC().Format(time.RFC3339),
	}

	// Write handshake file atomically, mode 0600.
	if err := writeHandshakeAtomic(handshakePath(), info); err != nil {
		_ = ln.Close()
		return HandshakeInfo{}, err
	}

	srv := &http.Server{
		Handler:           l.handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	l.srv = srv

	go func() {
		_ = srv.Serve(ln)
	}()

	return info, nil
}

// Shutdown removes the handshake file and gracefully stops the server.
// File removal is best-effort: even if it fails the server is always stopped.
func (l *Listener) Shutdown(ctx context.Context) error {
	var removeErr error
	if err := os.Remove(handshakePath()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		// Non-fatal: capture but continue to stop the server.
		removeErr = err
	}

	if l.srv != nil {
		if err := l.srv.Shutdown(ctx); err != nil {
			return err
		}
	}
	return removeErr
}

// handshakePath returns the absolute path to listener.json in the mmake config dir.
func handshakePath() string {
	return filepath.Join(config.Dir(), "listener.json")
}

// writeHandshakeAtomic marshals info to JSON, writes to path+".tmp" with mode
// 0600, then renames atomically to path.
func writeHandshakeAtomic(path string, info HandshakeInfo) error {
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp) }() // clean up temp file if rename fails (no-op on success)
	return os.Rename(tmp, path)
}
