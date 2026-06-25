/**
 * Registry maps processId → Set of button instances.
 *
 * IMPORTANT: keys are processIds, NOT cellIds.
 * The caller (the service, Task 5) is responsible for translating a button's
 * cellId to a processId via processIdForCell() before calling register/unregister.
 * For example, the npm favourite with cellId "webapp:npm:build" maps to
 * processId "webapp:build" — that processId is what the SSE stream emits.
 */

export type Instance = {
  /** The Stream Deck button context handle (unique per physical key). */
  context: string;
  /** Called whenever the visual state should change (e.g. "running", "exited", "unavailable"). */
  applyVisual: (state: string) => void;
};

export class Registry {
  private readonly map = new Map<string, Set<Instance>>();

  /**
   * Register a button instance under the given processId.
   * Multiple instances may share the same processId (e.g. duplicate buttons).
   */
  register(processId: string, inst: Instance): void {
    let set = this.map.get(processId);
    if (set === undefined) {
      set = new Set();
      this.map.set(processId, set);
    }
    set.add(inst);
  }

  /**
   * Remove the instance identified by `context` from the given processId bucket.
   * Cleans up the empty Set so the Map stays tidy.
   */
  unregister(processId: string, context: string): void {
    const set = this.map.get(processId);
    if (set === undefined) return;
    for (const inst of set) {
      if (inst.context === context) {
        set.delete(inst);
        break;
      }
    }
    if (set.size === 0) {
      this.map.delete(processId);
    }
  }

  /**
   * Push a state update to every instance registered under processId.
   * No-op if no instances are registered for that processId.
   */
  applyState(processId: string, state: string): void {
    const set = this.map.get(processId);
    if (set === undefined) return;
    for (const inst of set) {
      inst.applyVisual(state);
    }
  }

  /**
   * Apply a batch snapshot — each entry's `id` field is a processId.
   * Entries whose processId has no registered instances are silently ignored.
   */
  applyAll(snapshot: { id: string; state: string }[]): void {
    for (const entry of snapshot) {
      this.applyState(entry.id, entry.state);
    }
  }

  /**
   * Mark every registered instance as unavailable.
   * Called when the mmake server goes away so all buttons reflect the disconnected state.
   */
  markAllUnavailable(): void {
    for (const set of this.map.values()) {
      for (const inst of set) {
        inst.applyVisual("unavailable");
      }
    }
  }

  /** Total number of registered instances across all processIds. Useful for tests. */
  count(): number {
    let n = 0;
    for (const set of this.map.values()) n += set.size;
    return n;
  }

  /** Number of distinct processIds that have at least one registered instance. */
  size(): number {
    return this.map.size;
  }
}
