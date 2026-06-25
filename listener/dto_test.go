package listener

import (
	"encoding/json"
	"testing"

	"github.com/calebroseland/mmake/model"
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
