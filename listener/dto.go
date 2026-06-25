package listener

import (
	"time"

	"github.com/calebroseland/mmake/model"
	"github.com/calebroseland/mmake/process"
)

// ProcessDTO is the wire representation of a running process sent to SSE clients.
type ProcessDTO struct {
	ID        string    `json:"id"`
	Repo      string    `json:"repo"`
	Target    string    `json:"target"`
	Command   string    `json:"command"`
	State     string    `json:"state"`
	ExitCode  int       `json:"exitCode"`
	StartedAt time.Time `json:"startedAt"`
}

// FavoriteDTO is the wire representation of a favorites cell sent to HTTP clients.
// CellID is the favorites key (may contain the npm: infix).
// ProcessID is the derived manager key (repoName:target) used to match SSE state events.
type FavoriteDTO struct {
	CellID      string `json:"cellId"`
	ProcessID   string `json:"processId"`
	Path        string `json:"path"`
	Repo        string `json:"repo"`
	Target      string `json:"target"`
	Label       string `json:"label"`
	Description string `json:"description"`
	IsNpm       bool   `json:"isNpm"`
	Category    string `json:"category"`
	Resolves    bool   `json:"resolves"`
	State       string `json:"state"`
}

// apiError is the wire representation of an error response body.
type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// errBody returns a map suitable for JSON-encoding as {"error": {"code": ..., "message": ...}}.
func errBody(code, msg string) map[string]any {
	return map[string]any{
		"error": apiError{Code: code, Message: msg},
	}
}

// StateEventDTO is the SSE "state" event payload — camelCase + string state,
// consistent with ProcessDTO/FavoriteDTO (process.StateChange has no json tags).
type StateEventDTO struct {
	ProcessID string `json:"processId"`
	State     string `json:"state"`
	ExitCode  int    `json:"exitCode"`
}

// toStateEvent maps a process.StateChange to the wire DTO.
func toStateEvent(sc process.StateChange) StateEventDTO {
	return StateEventDTO{
		ProcessID: sc.ProcessID,
		State:     stateString(sc.State),
		ExitCode:  sc.ExitCode,
	}
}

// stateString converts a model.ProcessState to its canonical string representation.
func stateString(s model.ProcessState) string {
	switch s {
	case model.ProcessRunning:
		return "running"
	case model.ProcessExited:
		return "exited"
	case model.ProcessFailed:
		return "failed"
	default:
		return "idle"
	}
}
