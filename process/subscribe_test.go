package process

import (
	"testing"
	"time"

	"github.com/calebroseland/mmake/model"
)

func TestSubscribeReceivesEmittedChanges(t *testing.T) {
	m := NewManager(nil)
	ch, cancel := m.Subscribe(4)
	defer cancel()

	m.emit(StateChange{ProcessID: "a:run", State: model.ProcessRunning})
	select {
	case sc := <-ch:
		if sc.ProcessID != "a:run" || sc.State != model.ProcessRunning {
			t.Fatalf("got %+v", sc)
		}
	case <-time.After(time.Second):
		t.Fatal("no event received")
	}
}

func TestEmitIsNonBlockingWhenBufferFull(t *testing.T) {
	m := NewManager(nil)
	ch, cancel := m.Subscribe(1) // capacity 1
	defer cancel()

	// Fill the buffer, then emit again; must not block.
	m.emit(StateChange{ProcessID: "x", State: model.ProcessRunning})
	done := make(chan struct{})
	go func() {
		m.emit(StateChange{ProcessID: "y", State: model.ProcessExited}) // dropped, must not block
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("emit blocked on full buffer")
	}
	_ = ch
}

func TestCancelUnsubscribes(t *testing.T) {
	m := NewManager(nil)
	ch, cancel := m.Subscribe(1)
	cancel()
	m.emit(StateChange{ProcessID: "z", State: model.ProcessRunning})
	select {
	case _, ok := <-ch:
		if ok {
			t.Fatal("received on cancelled subscription")
		}
	case <-time.After(200 * time.Millisecond):
		// acceptable: no delivery after cancel
	}
}
