package listener

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWriteHandshakeAtomicMode0600(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "listener.json")
	info := HandshakeInfo{Protocol: 1, PID: 42, URL: "http://127.0.0.1:9", Token: "t", StartedAt: "now"}
	if err := writeHandshakeAtomic(p, info); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode=%v want 0600", fi.Mode().Perm())
	}
	var got HandshakeInfo
	b, _ := os.ReadFile(p)
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.Protocol != 1 || got.PID != 42 || got.Token != "t" {
		t.Fatalf("roundtrip=%+v", got)
	}
}

func TestHandshakePathUsesMmakeDir(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", tmp)
	got := handshakePath()
	if !strings.HasSuffix(got, filepath.Join("mmake", "listener.json")) {
		t.Fatalf("handshakePath()=%q, want suffix mmake/listener.json", got)
	}
}

func TestStartServesPingAndCleansUp(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", tmp)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l := newTestListener()
	info, err := l.Start(ctx)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	// Handshake file must exist.
	hp := handshakePath()
	if _, err := os.Stat(hp); err != nil {
		t.Fatalf("handshake file not found at %s: %v", hp, err)
	}

	// Token must not be empty.
	if info.Token == "" {
		t.Fatal("Token is empty")
	}

	// URL must be loopback.
	if !strings.HasPrefix(info.URL, "http://127.0.0.1:") {
		t.Fatalf("URL=%q, want http://127.0.0.1:...", info.URL)
	}

	// Ping must succeed with correct bearer token.
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, info.URL+"/v1/ping", nil)
	req.Header.Set("Authorization", "Bearer "+info.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /v1/ping: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ping status=%d, want 200", resp.StatusCode)
	}

	// Shutdown.
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutCancel()
	if err := l.Shutdown(shutCtx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	// Handshake file must be gone.
	if _, err := os.Stat(hp); !os.IsNotExist(err) {
		t.Fatalf("handshake file still exists after Shutdown")
	}

	// Port must no longer accept connections.
	// Parse port from URL.
	addrStr := strings.TrimPrefix(info.URL, "http://")
	_, portStr, _ := net.SplitHostPort(addrStr)
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%s", portStr), 200*time.Millisecond)
	if err == nil {
		_ = conn.Close()
		t.Fatal("port still accepts connections after Shutdown")
	}
}

// TestShutdownStopsServerEvenIfHandshakeFileMissing verifies that Shutdown
// always stops the HTTP server even when the handshake file has already been
// removed (or was never present).
func TestShutdownStopsServerEvenIfHandshakeFileMissing(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l := newTestListener()
	info, err := l.Start(ctx)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	// Simulate the handshake file already being gone before Shutdown.
	if err := os.Remove(handshakePath()); err != nil {
		t.Fatalf("pre-remove handshake file: %v", err)
	}

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutCancel()

	if err := l.Shutdown(shutCtx); err != nil {
		t.Fatalf("Shutdown returned unexpected error: %v", err)
	}

	// The server must have stopped — a new HTTP request must fail.
	_, getErr := http.Get(info.URL + "/v1/ping") //nolint:noctx
	if getErr == nil {
		t.Fatal("expected HTTP request to fail after Shutdown, but it succeeded")
	}
}
