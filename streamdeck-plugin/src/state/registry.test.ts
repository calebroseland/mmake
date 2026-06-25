import { describe, it, expect, vi } from "vitest";
import { Registry } from "./registry.js";

describe("Registry", () => {
  it("applies state to all instances bound to a processId", () => {
    const r = new Registry();
    const a = { context: "a", applyVisual: vi.fn() };
    const b = { context: "b", applyVisual: vi.fn() };
    // Both buttons target the same processId (e.g. an npm favourite whose
    // cellId is "webapp:npm:build" registers under processId "webapp:build").
    r.register("webapp:build", a);
    r.register("webapp:build", b);
    r.applyState("webapp:build", "running");
    expect(a.applyVisual).toHaveBeenCalledWith("running");
    expect(b.applyVisual).toHaveBeenCalledWith("running");
  });

  it("applyAll reaches all registered instances via processId", () => {
    const r = new Registry();
    const a = { context: "a", applyVisual: vi.fn() };
    const b = { context: "b", applyVisual: vi.fn() };
    r.register("webapp:build", a);
    r.register("webapp:build", b);
    r.applyAll([{ id: "webapp:build", state: "exited" }]);
    expect(a.applyVisual).toHaveBeenCalledWith("exited");
    expect(b.applyVisual).toHaveBeenCalledWith("exited");
  });

  it("applyAll ignores entries whose processId is not registered", () => {
    const r = new Registry();
    const a = { context: "a", applyVisual: vi.fn() };
    r.register("webapp:build", a);
    // "other:process" is not registered — should not throw
    r.applyAll([
      { id: "webapp:build", state: "running" },
      { id: "other:process", state: "stopped" },
    ]);
    expect(a.applyVisual).toHaveBeenCalledOnce();
    expect(a.applyVisual).toHaveBeenCalledWith("running");
  });

  it("markAllUnavailable calls applyVisual with 'unavailable' on every instance", () => {
    const r = new Registry();
    const a = { context: "a", applyVisual: vi.fn() };
    const b = { context: "b", applyVisual: vi.fn() };
    r.register("webapp:build", a);
    r.register("repo:test", b);
    r.markAllUnavailable();
    expect(a.applyVisual).toHaveBeenCalledWith("unavailable");
    expect(b.applyVisual).toHaveBeenCalledWith("unavailable");
  });

  it("unregister removes the instance so applyState no longer calls it", () => {
    const r = new Registry();
    const a = { context: "a", applyVisual: vi.fn() };
    r.register("webapp:build", a);
    r.unregister("webapp:build", "a");
    r.applyState("webapp:build", "running");
    expect(a.applyVisual).not.toHaveBeenCalled();
  });

  it("unregistering one of two instances leaves the other still active", () => {
    const r = new Registry();
    const a = { context: "a", applyVisual: vi.fn() };
    const b = { context: "b", applyVisual: vi.fn() };
    r.register("webapp:build", a);
    r.register("webapp:build", b);
    r.unregister("webapp:build", "a");
    r.applyState("webapp:build", "running");
    expect(a.applyVisual).not.toHaveBeenCalled();
    expect(b.applyVisual).toHaveBeenCalledWith("running");
  });
});
