package listener

import (
	"encoding/json"
	"testing"

	"github.com/calebroseland/mmake/model"
	"github.com/calebroseland/mmake/process"
)

func TestStateString(t *testing.T) {
	cases := map[model.ProcessState]string{
		model.ProcessIdle:    "idle",
		model.ProcessRunning: "running",
		model.ProcessExited:  "exited",
		model.ProcessFailed:  "failed",
	}
	for in, want := range cases {
		if got := stateString(in); got != want {
			t.Errorf("stateString(%v)=%q want %q", in, got, want)
		}
	}
}

func TestStateEventDTOShape(t *testing.T) {
	sc := process.StateChange{
		ProcessID: "server:run-server",
		State:     model.ProcessRunning,
		ExitCode:  0,
	}
	dto := toStateEvent(sc)
	b, err := json.Marshal(dto)
	if err != nil {
		t.Fatalf("marshal error: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("unmarshal error: %v", err)
	}
	if got, ok := m["processId"]; !ok {
		t.Errorf("expected key %q in JSON output, got keys: %v", "processId", m)
	} else if got != "server:run-server" {
		t.Errorf("processId=%q want %q", got, "server:run-server")
	}
	if got, ok := m["state"]; !ok {
		t.Errorf("expected key %q in JSON output, got keys: %v", "state", m)
	} else if got != "running" {
		t.Errorf("state=%v (type %T) want string %q", got, got, "running")
	}
	if _, ok := m["exitCode"]; !ok {
		t.Errorf("expected key %q in JSON output, got keys: %v", "exitCode", m)
	}
	// Confirm no PascalCase / numeric state leaks through.
	if _, ok := m["ProcessID"]; ok {
		t.Errorf("unexpected PascalCase key %q in SSE state event", "ProcessID")
	}
	if _, ok := m["State"]; ok {
		t.Errorf("unexpected PascalCase key %q in SSE state event", "State")
	}
}

func TestFavoriteDTOProcessIDJSONTag(t *testing.T) {
	dto := FavoriteDTO{
		ProcessID: "myrepo:build",
		CellID:    "myrepo:npm:build",
	}
	b, err := json.Marshal(dto)
	if err != nil {
		t.Fatalf("marshal error: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("unmarshal error: %v", err)
	}
	if _, ok := m["processId"]; !ok {
		t.Errorf("expected key %q in JSON output, got keys: %v", "processId", m)
	}
	if got := m["processId"]; got != "myrepo:build" {
		t.Errorf("processId=%q want %q", got, "myrepo:build")
	}
}
