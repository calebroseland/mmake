import streamDeck, { action, SingletonAction, type DidReceiveSettingsEvent, type KeyDownEvent, type SendToPluginEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { buildFavoriteItems } from "../client/favoriteItems.js";
import { titleForCell } from "../client/favorites.js";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";
import { clearRegistration, syncRegistration } from "./registration.js";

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
    syncRegistration(ev.action, (s) => applyVisual(ev.action, s), cellId);
    if (cellId) {
      if (ev.action.isKey()) void ev.action.setTitle(titleForCell(cellId));
    } else if (ev.action.isKey()) {
      void ev.action.setTitle(label ?? "Pick target");
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    clearRegistration(ev.action.id);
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
