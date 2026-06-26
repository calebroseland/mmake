package listener

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/process"
)

func newTestListener() *Listener {
	l := New(process.NewManager(nil), fixtureRepos(), config.Config{
		Favorites: []string{"server::server:run-server"},
	})
	l.token = "secret"
	return l
}

func TestPingRequiresToken(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()

	resp, _ := http.Get(srv.URL + "/v1/ping")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("no token: got %d want 401", resp.StatusCode)
	}

	req, _ := http.NewRequest("GET", srv.URL+"/v1/ping", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ = http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("with token: got %d want 200", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["name"] != "mmake" || body["protocol"] == nil {
		t.Fatalf("ping body=%v", body)
	}
}

func TestPingReportsVersion(t *testing.T) {
	l := newTestListener()
	l.SetVersion("test-1.2.3")
	srv := httptest.NewServer(l.handler())
	defer srv.Close()

	req, _ := http.NewRequest("GET", srv.URL+"/v1/ping", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("got %d want 200", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["version"] != "test-1.2.3" {
		t.Fatalf("ping version=%v, want test-1.2.3", body["version"])
	}
}

func TestRunUnknownCellIs404(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()
	req, _ := http.NewRequest("POST", srv.URL+"/v1/run", strings.NewReader(`{"cellId":"nope:x"}`))
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("got %d want 404", resp.StatusCode)
	}
}

func TestFavoritesEndpoint(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()
	req, _ := http.NewRequest("GET", srv.URL+"/v1/favorites", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("got %d", resp.StatusCode)
	}
	var body struct{ Favorites []FavoriteDTO }
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Favorites) != 1 || body.Favorites[0].CellID != "server:run-server" {
		t.Fatalf("favorites=%+v", body.Favorites)
	}
}

func TestRunMissingCellIdIs400(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()

	// Missing cellId field entirely
	req, _ := http.NewRequest("POST", srv.URL+"/v1/run", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer secret")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty cellId: got %d want 400", resp.StatusCode)
	}

	// Empty cellId string
	req2, _ := http.NewRequest("POST", srv.URL+"/v1/run", strings.NewReader(`{"cellId":""}`))
	req2.Header.Set("Authorization", "Bearer secret")
	resp2, _ := http.DefaultClient.Do(req2)
	if resp2.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty string cellId: got %d want 400", resp2.StatusCode)
	}

	// Malformed JSON
	req3, _ := http.NewRequest("POST", srv.URL+"/v1/run", strings.NewReader(`not-json`))
	req3.Header.Set("Authorization", "Bearer secret")
	resp3, _ := http.DefaultClient.Do(req3)
	if resp3.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad json: got %d want 400", resp3.StatusCode)
	}
}

func TestStopAllEndpoint(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()

	// With token → 200 {"ok":true}
	req, _ := http.NewRequest("POST", srv.URL+"/v1/stop-all", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("with token: got %d want 200", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["ok"] != true {
		t.Fatalf("stop-all body=%v", body)
	}

	// Without token → 401
	req2, _ := http.NewRequest("POST", srv.URL+"/v1/stop-all", nil)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	if resp2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("no token: got %d want 401", resp2.StatusCode)
	}
}

func TestSSESnapshotEvent(t *testing.T) {
	srv := httptest.NewServer(newTestListener().handler())
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/v1/events", nil)
	req.Header.Set("Authorization", "Bearer secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("got %d want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("Content-Type=%q want text/event-stream", ct)
	}

	// Read lines until we see "event: snapshot" then cancel
	scanner := bufio.NewScanner(resp.Body)
	found := false
	for scanner.Scan() {
		line := scanner.Text()
		if line == "event: snapshot" {
			found = true
			break
		}
	}
	cancel()
	if err := scanner.Err(); err != nil {
		t.Logf("sse scanner error: %v", err)
	}
	if !found {
		t.Fatal("never received 'event: snapshot' line")
	}
}

func TestEmptyServerTokenRejectsAll(t *testing.T) {
	l := newTestListener()
	l.token = "" // simulate unset server token
	srv := httptest.NewServer(l.handler())
	defer srv.Close()

	// No Authorization header — must get 401
	resp, err := http.Get(srv.URL + "/v1/ping")
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("no token: got %d want 401", resp.StatusCode)
	}

	// Empty bearer token — ConstantTimeCompare("","") == 1 without the guard,
	// so this case specifically proves the fix works.
	req, _ := http.NewRequest("GET", srv.URL+"/v1/ping", nil)
	req.Header.Set("Authorization", "Bearer ")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("empty bearer token: got %d want 401", resp.StatusCode)
	}
}
