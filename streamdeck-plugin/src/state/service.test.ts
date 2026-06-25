import { describe, it, expect, vi, afterEach } from "vitest";
import type { Handshake } from "../client/handshake.js";
import type { SnapshotProcess } from "../client/events.js";
import type { Instance } from "./registry.js";
import { MmakeService } from "./service.js";

// ── Fake EventStream ─────────────────────────────────────────────────────────

type StartArgs = Parameters<import("../client/events.js").EventStream["start"]>;

class FakeEventStream {
  startCalls: StartArgs[] = [];
  stopCalls = 0;
  onClosedCb: (() => void) | null = null;

  start(...args: StartArgs): void {
    this.startCalls.push(args);
    this.onClosedCb = args[3]; // onClosed callback
  }

  stop(): void {
    this.stopCalls++;
    // Do NOT fire onClosed here — the real EventStream fires it asynchronously
    // after the reader loop exits. Tests that need it can call simulateClose().
    this.onClosedCb = null;
  }

  /** Test helper: simulate a server-side stream close. */
  simulateClose(): void {
    const cb = this.onClosedCb;
    this.onClosedCb = null;
    cb?.();
  }
}

// ── Fake ListenerClient ──────────────────────────────────────────────────────

const MOCK_HANDSHAKE: Handshake = {
  protocol: 1,
  pid: 42,
  url: "http://127.0.0.1:9999",
  token: "test-token",
  startedAt: "2026-01-01T00:00:00Z",
};

function makeAvailableClient() {
  return {
    resolve: vi.fn().mockResolvedValue({
      status: "available",
      handshake: MOCK_HANDSHAKE,
    }),
    run: vi.fn().mockResolvedValue({ ok: true }),
    stop: vi.fn().mockResolvedValue({ ok: true }),
    dismiss: vi.fn().mockResolvedValue({ ok: true }),
  };
}

function makeUnavailableClient() {
  return {
    resolve: vi.fn().mockResolvedValue({ status: "not-running" }),
    run: vi.fn().mockResolvedValue({ ok: false, unavailable: true }),
    stop: vi.fn().mockResolvedValue({ ok: false, unavailable: true }),
    dismiss: vi.fn().mockResolvedValue({ ok: false, unavailable: true }),
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeInstance(context: string): Instance {
  return { context, applyVisual: vi.fn() };
}

/**
 * Drain pending microtasks by awaiting a few resolved promise ticks.
 * Avoids using setTimeout (which fake timers intercept).
 */
async function flush(): Promise<void> {
  // Four ticks is enough for our async chains (resolve → ensureConnected → openStream)
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("MmakeService", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("first register opens the stream exactly once", async () => {
    const fakeStream = new FakeEventStream();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", makeInstance("ctx-1"));
    await flush();

    expect(fakeStream.startCalls).toHaveLength(1);
  });

  it("second register (different context, same processId) does NOT open a second stream", async () => {
    const fakeStream = new FakeEventStream();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", makeInstance("ctx-1"));
    await flush();

    svc.register("repo:build", makeInstance("ctx-2"));
    await flush();

    expect(fakeStream.startCalls).toHaveLength(1);
  });

  it("second register with a different cellId also reuses the open stream", async () => {
    const fakeStream = new FakeEventStream();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", makeInstance("ctx-1"));
    await flush();

    svc.register("repo:test", makeInstance("ctx-2"));
    await flush();

    expect(fakeStream.startCalls).toHaveLength(1);
  });

  it("unregistering the last instance stops the stream", async () => {
    const fakeStream = new FakeEventStream();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", makeInstance("ctx-1"));
    await flush();

    svc.unregister("repo:build", "ctx-1");
    // stop() is called synchronously in unregister path

    expect(fakeStream.stopCalls).toBeGreaterThanOrEqual(1);
  });

  it("unregistering one of two instances keeps the stream open", async () => {
    const fakeStream = new FakeEventStream();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", makeInstance("ctx-1"));
    svc.register("repo:build", makeInstance("ctx-2"));
    await flush();

    svc.unregister("repo:build", "ctx-1");

    expect(fakeStream.stopCalls).toBe(0);
  });

  it("does not open stream when server unavailable; marks all unavailable", async () => {
    const fakeStream = new FakeEventStream();
    const applyVisual = vi.fn();
    const svc = new MmakeService({
      client: makeUnavailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", { context: "ctx-1", applyVisual });
    await flush();

    expect(fakeStream.startCalls).toHaveLength(0);
    expect(applyVisual).toHaveBeenCalledWith("unavailable");
  });

  it("onState callback is wired to registry.applyState via processId", async () => {
    const fakeStream = new FakeEventStream();
    const applyVisual = vi.fn();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", { context: "ctx-1", applyVisual });
    await flush();

    expect(fakeStream.startCalls).toHaveLength(1);
    const [, , onState] = fakeStream.startCalls[0];
    onState({ processId: "repo:build", state: "running", exitCode: 0 });

    expect(applyVisual).toHaveBeenCalledWith("running");
  });

  it("onSnapshot callback is wired to registry.applyAll", async () => {
    const fakeStream = new FakeEventStream();
    const applyVisual = vi.fn();
    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream: () => fakeStream as any,
    });

    svc.register("repo:build", { context: "ctx-1", applyVisual });
    await flush();

    const [, onSnapshot] = fakeStream.startCalls[0];
    const snapshot: SnapshotProcess[] = [{ id: "repo:build", state: "exited" }];
    onSnapshot(snapshot);

    expect(applyVisual).toHaveBeenCalledWith("exited");
  });

  it("backoff resets to initial after full teardown (remove-all then re-register)", async () => {
    vi.useFakeTimers();

    const streams: FakeEventStream[] = [];
    const makeStream = () => {
      const s = new FakeEventStream();
      streams.push(s);
      return s as any;
    };

    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream,
    });

    // Phase 1: register, open stream, simulate multiple closes to grow backoff.
    svc.register("repo:build", makeInstance("ctx-1"));
    await vi.advanceTimersByTimeAsync(0); // flush microtasks

    expect(streams).toHaveLength(1);

    // First close: schedules reconnect at 500ms, backoff grows to 1000ms.
    streams[0].simulateClose();
    // Advance past 500ms so reconnect fires and a new stream opens.
    await vi.advanceTimersByTimeAsync(600);
    expect(streams).toHaveLength(2);

    // Second close: backoff is now 1000ms, grows to 2000ms after scheduling.
    streams[1].simulateClose();
    // Do NOT advance timers here — we want the pending 1000ms reconnect to be cancelled.

    // Phase 2: unregister all — teardown should cancel the pending reconnect AND reset backoffMs.
    svc.unregister("repo:build", "ctx-1");

    // Phase 3: re-register fresh.
    svc.register("repo:build", makeInstance("ctx-2"));
    await vi.advanceTimersByTimeAsync(0); // flush microtasks — opens stream[2]

    expect(streams).toHaveLength(3);

    // Simulate close again; the next reconnect should fire at ~500ms (initial backoff), not 2000ms.
    streams[2].simulateClose();

    // Advance just under 500ms — reconnect should NOT have fired yet.
    await vi.advanceTimersByTimeAsync(400);
    expect(streams).toHaveLength(3);

    // Advance past 500ms — reconnect fires and opens stream[3].
    await vi.advanceTimersByTimeAsync(200);
    expect(streams).toHaveLength(4);
    expect(streams[3].startCalls).toHaveLength(1);
  });

  it("SSE close marks all unavailable and reconnects after backoff", async () => {
    vi.useFakeTimers();

    const applyVisual = vi.fn();
    const streams: FakeEventStream[] = [];
    const makeStream = () => {
      const s = new FakeEventStream();
      streams.push(s);
      return s as any;
    };

    const svc = new MmakeService({
      client: makeAvailableClient() as any,
      makeStream,
    });

    svc.register("repo:build", { context: "ctx-1", applyVisual });

    // Advance past microtasks + no pending timers yet (initial connect is immediate)
    await vi.advanceTimersByTimeAsync(0);

    expect(streams).toHaveLength(1);
    expect(streams[0].startCalls).toHaveLength(1);

    // Simulate server-side SSE close (not triggered by stop())
    streams[0].simulateClose();

    expect(applyVisual).toHaveBeenCalledWith("unavailable");

    // Advance past the initial backoff (500ms) but not past heartbeat (5000ms)
    await vi.advanceTimersByTimeAsync(600);

    // ensureConnected ran after backoff → opened a new stream
    expect(streams).toHaveLength(2);
    expect(streams[1].startCalls).toHaveLength(1);
  });
});
