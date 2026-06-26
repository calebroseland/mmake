import { ListenerClient } from "../client/listener.js";
import { EventStream } from "../client/events.js";
import { Registry, type Instance } from "./registry.js";
import { processIdForCell } from "../client/favorites.js";

const HEARTBEAT_INTERVAL_MS = 5000;
const BACKOFF_INITIAL_MS = 500;
const BACKOFF_CAP_MS = 10_000;

export class MmakeService {
  private readonly client: ListenerClient;
  private readonly registry: Registry;
  private readonly makeStream: () => EventStream;

  private stream: EventStream | null = null;
  private streamOpen = false;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = BACKOFF_INITIAL_MS;

  /** Last known availability — used to detect transitions. */
  private lastAvailable: boolean | null = null;

  constructor(deps?: {
    client?: ListenerClient;
    registry?: Registry;
    makeStream?: () => EventStream;
  }) {
    this.client = deps?.client ?? new ListenerClient();
    this.registry = deps?.registry ?? new Registry();
    this.makeStream = deps?.makeStream ?? (() => new EventStream());
  }

  /** Register a button instance. Starts heartbeat + SSE on first registration. */
  register(cellId: string, inst: Instance): void {
    const pid = processIdForCell(cellId);
    const wasEmpty = this.registry.count() === 0;
    this.registry.register(pid, inst);
    if (wasEmpty) {
      this.startHeartbeat();
      void this.ensureConnected();
    }
  }

  /** Unregister a button instance. Stops heartbeat + SSE when last instance gone. */
  unregister(cellId: string, context: string): void {
    const pid = processIdForCell(cellId);
    this.registry.unregister(pid, context);
    if (this.registry.count() === 0) {
      this.stopHeartbeat();
      this.cancelReconnect();
      this.closeStream();
      this.lastAvailable = null;
      this.backoffMs = BACKOFF_INITIAL_MS;
    }
  }

  /**
   * Idempotent: resolve availability, then open the SSE stream if available
   * and not already open, or close it if not available.
   * Resets reconnect backoff on a successful connection.
   */
  async ensureConnected(): Promise<void> {
    try {
      const avail = await this.client.resolve();
      if (avail.status === "available") {
        this.lastAvailable = true;
        if (!this.streamOpen) {
          this.openStream(avail.handshake);
          // Reset backoff on successful connection
          this.backoffMs = BACKOFF_INITIAL_MS;
        }
      } else {
        const wasAvailable = this.lastAvailable;
        this.lastAvailable = false;
        if (wasAvailable !== false) {
          // Transition to unavailable
          this.registry.markAllUnavailable();
          this.closeStream();
        }
      }
    } catch {
      // Never throw out of public methods — treat errors as unavailable
      const wasAvailable = this.lastAvailable;
      this.lastAvailable = false;
      if (wasAvailable !== false) {
        this.registry.markAllUnavailable();
        this.closeStream();
      }
    }
  }

  /** Delegate verb calls to the ListenerClient. */
  run(cellId: string): Promise<{ ok: boolean; alreadyRunning?: boolean; unavailable?: boolean }> {
    return this.client.run(cellId).catch(() => ({ ok: false }));
  }

  stop(cellId: string): Promise<{ ok: boolean; unavailable?: boolean }> {
    return this.client.stop(cellId).catch(() => ({ ok: false }));
  }

  dismiss(cellId: string): Promise<{ ok: boolean; unavailable?: boolean }> {
    return this.client.dismiss(cellId).catch(() => ({ ok: false }));
  }

  stopAll(): Promise<{ ok: boolean; unavailable?: boolean }> {
    return this.client.stopAll().catch(() => ({ ok: false }));
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private openStream(handshake: import("../client/handshake.js").Handshake): void {
    if (this.streamOpen) return;
    this.stream = this.makeStream();
    this.streamOpen = true;
    this.stream.start(
      handshake,
      (procs) => this.registry.applyAll(procs),
      (e) => this.registry.applyState(e.processId, e.state),
      () => this.handleClosed(),
    );
  }

  private closeStream(): void {
    if (!this.streamOpen) return;
    this.streamOpen = false;
    this.stream?.stop();
    this.stream = null;
  }

  private handleClosed(): void {
    this.streamOpen = false;
    this.stream = null;
    this.registry.markAllUnavailable();
    this.lastAvailable = false;
    // Schedule reconnect only while at least one instance is still registered
    if (this.registry.count() > 0) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    this.cancelReconnect();
    const delay = this.backoffMs;
    // Grow backoff for next attempt, capped
    this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_CAP_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.registry.count() > 0) {
        void this.ensureConnected();
      }
    }, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = setInterval(() => {
      void this.ensureConnected();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}

export const service = new MmakeService();
