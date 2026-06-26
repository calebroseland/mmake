package listener

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"
)

// Protocol is the API version number sent in the /v1/ping response.
const Protocol = 1

// handler returns an http.Handler with all /v1/... routes wrapped in bearer-token auth.
func (l *Listener) handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /v1/ping", l.handlePing)
	mux.HandleFunc("GET /v1/processes", l.handleProcesses)
	mux.HandleFunc("GET /v1/favorites", l.handleFavorites)
	mux.HandleFunc("POST /v1/run", l.handleRun)
	mux.HandleFunc("POST /v1/stop", l.handleStop)
	mux.HandleFunc("POST /v1/stop-all", l.handleStopAll)
	mux.HandleFunc("POST /v1/dismiss", l.handleDismiss)
	mux.HandleFunc("GET /v1/events", l.handleEvents)

	return l.authMiddleware(mux)
}

// authMiddleware enforces Bearer token authentication on every request.
func (l *Listener) authMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if l.token == "" || subtle.ConstantTimeCompare([]byte(token), []byte(l.token)) != 1 {
			writeJSON(w, http.StatusUnauthorized, errBody("unauthorized", "invalid or missing bearer token"))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// writeJSON encodes v as JSON to w with the given status code.
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// writeErr maps sentinel errors to HTTP status codes and writes a JSON error body.
func writeErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errNotFound):
		writeJSON(w, http.StatusNotFound, errBody("not_found", err.Error()))
	case errors.Is(err, errAlreadyRunning):
		writeJSON(w, http.StatusConflict, errBody("already_running", err.Error()))
	case errors.Is(err, errBadRequest):
		writeJSON(w, http.StatusBadRequest, errBody("bad_request", err.Error()))
	default:
		writeJSON(w, http.StatusInternalServerError, errBody("internal", err.Error()))
	}
}

// cellIDBody is the shared request body for verb endpoints.
type cellIDBody struct {
	CellID string `json:"cellId"`
}

// decodeCellID decodes the request body and returns the cellID.
// Returns an error and writes a 400 response on failure.
func decodeCellID(w http.ResponseWriter, r *http.Request) (string, bool) {
	var b cellIDBody
	if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
		writeJSON(w, http.StatusBadRequest, errBody("bad_request", "invalid JSON body"))
		return "", false
	}
	if b.CellID == "" {
		writeJSON(w, http.StatusBadRequest, errBody("bad_request", "cellId is required"))
		return "", false
	}
	return b.CellID, true
}

func (l *Listener) handlePing(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"name":     "mmake",
		"version":  l.version,
		"pid":      os.Getpid(),
		"protocol": Protocol,
	})
}

func (l *Listener) handleProcesses(w http.ResponseWriter, r *http.Request) {
	procs, running, failed := l.processes()
	writeJSON(w, http.StatusOK, map[string]any{
		"processes": procs,
		"running":   running,
		"failed":    failed,
	})
}

func (l *Listener) handleFavorites(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"favorites": l.favorites(),
	})
}

func (l *Listener) handleRun(w http.ResponseWriter, r *http.Request) {
	cellID, ok := decodeCellID(w, r)
	if !ok {
		return
	}
	if err := l.runByCellID(cellID); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (l *Listener) handleStop(w http.ResponseWriter, r *http.Request) {
	cellID, ok := decodeCellID(w, r)
	if !ok {
		return
	}
	if err := l.stopByCellID(cellID); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (l *Listener) handleStopAll(w http.ResponseWriter, _ *http.Request) {
	l.mgr.StopAll()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (l *Listener) handleDismiss(w http.ResponseWriter, r *http.Request) {
	cellID, ok := decodeCellID(w, r)
	if !ok {
		return
	}
	if err := l.dismissByCellID(cellID); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (l *Listener) handleEvents(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	rc := http.NewResponseController(w)

	ch, cancel := l.mgr.Subscribe(16)
	defer cancel()

	// Send initial snapshot.
	procs, running, failed := l.processes()
	snapshotData, _ := json.Marshal(map[string]any{
		"processes": procs,
		"running":   running,
		"failed":    failed,
	})
	_, _ = w.Write([]byte("event: snapshot\ndata: " + string(snapshotData) + "\n\n"))
	_ = rc.Flush()

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case sc, ok := <-ch:
			if !ok {
				return
			}
			data, _ := json.Marshal(toStateEvent(sc))
			_, _ = w.Write([]byte("event: state\ndata: " + string(data) + "\n\n"))
			_ = rc.Flush()
		case <-ticker.C:
			_, _ = w.Write([]byte(": keep-alive\n\n"))
			_ = rc.Flush()
		}
	}
}
