import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GestureRecognizer, type Gesture } from "./gesture.js";

describe("GestureRecognizer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeRecognizer(holdMs = 500, doubleMs = 300): {
    gestures: Gesture[];
    rec: GestureRecognizer;
  } {
    const gestures: Gesture[] = [];
    const rec = new GestureRecognizer({
      onGesture: (g) => gestures.push(g),
      holdMs,
      doubleMs,
    });
    return { gestures, rec };
  }

  it("emits 'single' after a short tap followed by doubleMs timeout", () => {
    const { gestures, rec } = makeRecognizer();
    rec.down();
    rec.up();
    expect(gestures).toHaveLength(0); // not yet
    vi.advanceTimersByTime(300);
    expect(gestures).toEqual(["single"]);
    rec.dispose();
  });

  it("emits 'double' when two taps occur within doubleMs", () => {
    const { gestures, rec } = makeRecognizer();
    rec.down();
    rec.up();
    vi.advanceTimersByTime(100); // still within 300ms window
    rec.down();
    rec.up();
    expect(gestures).toEqual(["double"]);
    rec.dispose();
  });

  it("emits 'hold' after holdMs with key still down", () => {
    const { gestures, rec } = makeRecognizer();
    rec.down();
    vi.advanceTimersByTime(500);
    expect(gestures).toEqual(["hold"]);
    rec.up(); // up after hold — should not emit anything extra
    expect(gestures).toEqual(["hold"]);
    rec.dispose();
  });

  it("does not emit 'single' if key is held longer than holdMs", () => {
    const { gestures, rec } = makeRecognizer();
    rec.down();
    vi.advanceTimersByTime(600);
    rec.up();
    vi.advanceTimersByTime(300);
    expect(gestures).toEqual(["hold"]);
    rec.dispose();
  });

  it("two taps just outside doubleMs emit two 'single' gestures", () => {
    const { gestures, rec } = makeRecognizer(500, 300);
    rec.down();
    rec.up();
    vi.advanceTimersByTime(301); // past doubleMs — first single fires
    rec.down();
    rec.up();
    vi.advanceTimersByTime(300); // second single fires
    expect(gestures).toEqual(["single", "single"]);
    rec.dispose();
  });

  it("dispose clears pending timers and emits nothing", () => {
    const { gestures, rec } = makeRecognizer();
    rec.down();
    rec.dispose();
    vi.advanceTimersByTime(1000);
    expect(gestures).toHaveLength(0);
  });

  it("dispose after tap clears pending single timer", () => {
    const { gestures, rec } = makeRecognizer();
    rec.down();
    rec.up();
    rec.dispose();
    vi.advanceTimersByTime(300);
    expect(gestures).toHaveLength(0);
  });

  it("respects custom holdMs and doubleMs", () => {
    const { gestures, rec } = makeRecognizer(200, 150);
    rec.down();
    vi.advanceTimersByTime(200);
    expect(gestures).toEqual(["hold"]);
    rec.dispose();
  });
});
