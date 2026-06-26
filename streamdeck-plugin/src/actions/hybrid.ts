/**
 * Hybrid action — a single Stream Deck key that interprets three gestures:
 *   single press  → run
 *   double press  → stop
 *   hold (≥500ms) → dismiss
 *
 * Live run/stop state is reflected via the shared MmakeService SSE stream.
 * The manifest must declare DisableAutomaticStates: true with two states
 * (index 0 = idle, index 1 = running) so applyVisual can call setState.
 */

import streamDeck, {
  action,
  SingletonAction,
  type Action,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type KeyUpEvent,
  type SendToPluginEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { buildFavoriteItems } from "../client/favoriteItems.js";
import { titleForCell } from "../client/favorites.js";
import { GestureRecognizer } from "../gesture.js";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";
import { clearRegistration, currentCellId, syncRegistration } from "./registration.js";

type Settings = { cellId?: string; label?: string };

@action({ UUID: "com.calebroseland.mmake.hybrid" })
export class HybridAction extends SingletonAction<Settings> {
  /**
   * One GestureRecognizer per key context (Stream Deck context string).
   * Maps contextId → { recognizer, stableAction }.
   * We store the stable Action reference so showAlert targets the right key.
   */
  private readonly recognizers = new Map<string, { rec: GestureRecognizer; action: Action }>();

  // ── Property inspector ────────────────────────────────────────────────────

  override async onSendToPlugin(
    ev: SendToPluginEvent<JsonValue, Settings>,
  ): Promise<void> {
    if ((ev.payload as Record<string, unknown>)?.["event"] !== "getFavorites") return;
    try {
      const items = await buildFavoriteItems();
      await streamDeck.ui.sendToPropertyInspector({ event: "getFavorites", items });
    } catch {
      // Never throw
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  override async onWillAppear(ev: WillAppearEvent<Settings>): Promise<void> {
    const { cellId, label } = ev.payload.settings;
    if (!cellId) {
      if (ev.action.isKey()) await ev.action.setTitle(label ?? "Pick target");
      return;
    }
    if (ev.action.isKey()) await ev.action.setTitle(titleForCell(cellId));
    syncRegistration(ev.action, (s) => applyVisual(ev.action, s), cellId);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
    const { cellId, label } = ev.payload.settings;
    // syncRegistration now owns prev→next tracking; it unregisters old + registers new.
    syncRegistration(ev.action, (s) => applyVisual(ev.action, s), cellId);
    if (cellId) {
      if (ev.action.isKey()) void ev.action.setTitle(titleForCell(cellId));
    } else if (ev.action.isKey()) {
      void ev.action.setTitle(label ?? "Pick target");
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    clearRegistration(ev.action.id);
    this.disposeRecognizer(ev.action.id);
  }

  // ── Key events ────────────────────────────────────────────────────────────

  override onKeyDown(ev: KeyDownEvent<Settings>): void {
    // Guard: no target configured — don't start a gesture with no target.
    if (!currentCellId(ev.action.id)) {
      void ev.action.showAlert();
      return;
    }
    this.getOrCreateRecognizer(ev.action.id, ev.action).down();
  }

  override onKeyUp(ev: KeyUpEvent<Settings>): void {
    // Mirror onKeyDown's guard: with no target, onKeyDown alerted and never
    // armed a gesture, so don't arm one here either (avoids a stray recognizer
    // + a second redundant alert when the single-tap timer fires).
    if (!currentCellId(ev.action.id)) {
      return;
    }
    this.getOrCreateRecognizer(ev.action.id, ev.action).up();
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private getOrCreateRecognizer(
    contextId: string,
    stableAction: Action,
  ): GestureRecognizer {
    const existing = this.recognizers.get(contextId);
    if (existing) return existing.rec;

    const rec = new GestureRecognizer({
      onGesture: (gesture) => {
        // Bug 1 fix: read the LIVE cellId at gesture time — not captured settings.
        void this.handleGesture(gesture, contextId, stableAction);
      },
    });
    this.recognizers.set(contextId, { rec, action: stableAction });
    return rec;
  }

  private disposeRecognizer(contextId: string): void {
    const entry = this.recognizers.get(contextId);
    if (entry) {
      entry.rec.dispose();
      this.recognizers.delete(contextId);
    }
  }

  private async handleGesture(
    gesture: "single" | "double" | "hold",
    contextId: string,
    stableAction: Action,
  ): Promise<void> {
    // Always read the live cellId — it may have changed since the recognizer was created.
    const cellId = currentCellId(contextId);
    if (!cellId) {
      // No target configured — alert on the specific key that was pressed.
      if (stableAction.isKey()) await stableAction.showAlert();
      return;
    }

    switch (gesture) {
      case "single": {
        const res = await service.run(cellId).catch(() => ({ ok: false }));
        if (!res.ok) {
          if (stableAction.isKey()) await stableAction.showAlert();
        }
        break;
      }
      case "double": {
        const res = await service.stop(cellId).catch(() => ({ ok: false }));
        if (!res.ok) {
          if (stableAction.isKey()) await stableAction.showAlert();
        }
        break;
      }
      case "hold": {
        const res = await service.dismiss(cellId).catch(() => ({ ok: false }));
        if (!res.ok) {
          if (stableAction.isKey()) await stableAction.showAlert();
        }
        break;
      }
    }
  }
}
