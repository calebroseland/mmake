package process

import (
	"sync"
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

// TestRequestFocusNilProgramNoPanic verifies that RequestFocus is a no-op (and
// does not panic) when the manager was constructed without a TUI program.
func TestRequestFocusNilProgramNoPanic(t *testing.T) {
	m := NewManager(nil) // nil TmuxClient + nil program
	// Must not panic — the goroutine path is guarded by a nil check.
	m.RequestFocus("server:run-server")
	// Give the goroutine (if any were erroneously spawned) time to settle.
	time.Sleep(20 * time.Millisecond)
}

// TestEmitCancelRaceNoPanic exercises the race between emit (sending on
// subscriber channels) and cancel (closing subscriber channels).  Under the
// old snapshot-then-send-outside-lock implementation this panics with
// "send on closed channel"; under the fixed RLock-held implementation it
// completes cleanly.  Run with -race to confirm no data races either.
func TestEmitCancelRaceNoPanic(t *testing.T) {
	const (
		numSubscribers  = 50
		emittersCount   = 4
		emitsPerEmitter = 2000
	)

	m := NewManager(nil)

	var wg sync.WaitGroup

	// Spawn subscribers; each drains its channel for a bit then cancels.
	for i := 0; i < numSubscribers; i++ {
		ch, cancel := m.Subscribe(4)
		wg.Add(1)
		go func(ch <-chan StateChange, cancel func()) {
			defer wg.Done()
			defer cancel()
			// Drain until the channel is closed or we've read a few events.
			read := 0
			for read < 3 {
				select {
				case _, ok := <-ch:
					if !ok {
						return
					}
					read++
				case <-time.After(100 * time.Millisecond):
					return
				}
			}
		}(ch, cancel)
	}

	// Spawn emitters hammering emit in a tight loop.
	for i := 0; i < emittersCount; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < emitsPerEmitter; j++ {
				m.emit(StateChange{ProcessID: "stress:run", State: model.ProcessRunning})
			}
		}()
	}

	wg.Wait()
	// Reaching here without panic is the pass condition.
}
