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
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type KeyUpEvent,
  type SendToPluginEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { buildFavoriteItems } from "../client/favoriteItems.js";
import { GestureRecognizer } from "../gesture.js";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";
import { syncRegistration } from "./registration.js";

type Settings = { cellId?: string; label?: string };

@action({ UUID: "com.calebroseland.mmake.hybrid" })
export class HybridAction extends SingletonAction<Settings> {
  /** One GestureRecognizer per key context (Stream Deck context string). */
  private readonly recognizers = new Map<string, GestureRecognizer>();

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
    service.register(cellId, {
      context: ev.action.id,
      applyVisual: (s) => applyVisual(ev.action, s),
    });
    await service.ensureConnected();
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
    syncRegistration(ev.action, undefined, ev.payload.settings.cellId);
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    const { cellId } = ev.payload.settings;
    if (cellId) service.unregister(cellId, ev.action.id);
    this.disposeRecognizer(ev.action.id);
  }

  // ── Key events ────────────────────────────────────────────────────────────

  override onKeyDown(ev: KeyDownEvent<Settings>): void {
    this.getOrCreateRecognizer(ev.action.id, ev.payload.settings).down();
  }

  override onKeyUp(ev: KeyUpEvent<Settings>): void {
    this.getOrCreateRecognizer(ev.action.id, ev.payload.settings).up();
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private getOrCreateRecognizer(
    contextId: string,
    settings: Settings,
  ): GestureRecognizer {
    const existing = this.recognizers.get(contextId);
    if (existing) return existing;

    const rec = new GestureRecognizer({
      onGesture: (gesture) => {
        void this.handleGesture(gesture, settings);
      },
    });
    this.recognizers.set(contextId, rec);
    return rec;
  }

  private disposeRecognizer(contextId: string): void {
    const rec = this.recognizers.get(contextId);
    if (rec) {
      rec.dispose();
      this.recognizers.delete(contextId);
    }
  }

  private async handleGesture(
    gesture: "single" | "double" | "hold",
    settings: Settings,
  ): Promise<void> {
    const cellId = settings.cellId;
    if (!cellId) {
      // No target configured — find any key action to show an alert on
      for (const a of this.actions) {
        if (a.isKey()) {
          await a.showAlert();
          break;
        }
      }
      return;
    }

    switch (gesture) {
      case "single": {
        const res = await service.run(cellId).catch(() => ({ ok: false }));
        if (!res.ok) await this.showAlertOnAll();
        break;
      }
      case "double": {
        const res = await service.stop(cellId).catch(() => ({ ok: false }));
        if (!res.ok) await this.showAlertOnAll();
        break;
      }
      case "hold": {
        const res = await service.dismiss(cellId).catch(() => ({ ok: false }));
        if (!res.ok) await this.showAlertOnAll();
        break;
      }
    }
  }

  private async showAlertOnAll(): Promise<void> {
    for (const a of this.actions) {
      if (a.isKey()) await a.showAlert();
    }
  }
}
