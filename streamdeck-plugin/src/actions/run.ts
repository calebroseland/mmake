import streamDeck, { action, SingletonAction, type DidReceiveSettingsEvent, type KeyDownEvent, type SendToPluginEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { buildFavoriteItems } from "../client/favoriteItems.js";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";
import { syncRegistration } from "./registration.js";

type Settings = { cellId?: string; label?: string };

@action({ UUID: "com.calebroseland.mmake.run" })
export class RunAction extends SingletonAction<Settings> {
  override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, Settings>): Promise<void> {
    if ((ev.payload as Record<string, unknown>)?.["event"] !== "getFavorites") return;
    try {
      const items = await buildFavoriteItems();
      await streamDeck.ui.sendToPropertyInspector({ event: "getFavorites", items });
    } catch {
      // Never throw
    }
  }

  override async onWillAppear(ev: WillAppearEvent<Settings>): Promise<void> {
    const settings = ev.payload.settings;
    const cellId = settings.cellId;
    if (!cellId) {
      if (ev.action.isKey()) await ev.action.setTitle(settings.label ?? "Pick target");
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
    const cellId = ev.payload.settings.cellId;
    if (cellId) service.unregister(cellId, ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    const cellId = ev.payload.settings.cellId;
    if (!cellId) {
      await ev.action.showAlert();
      return;
    }
    try {
      const res = await service.run(cellId);
      if (!res.ok) {
        await ev.action.showAlert();
      } else if (res.alreadyRunning) {
        await ev.action.showOk();
      }
      // Running visual arrives via SSE state event.
    } catch {
      await ev.action.showAlert();
    }
  }
}
