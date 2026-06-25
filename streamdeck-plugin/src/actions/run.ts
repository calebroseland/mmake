import { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";

type Settings = { cellId?: string; label?: string };

@action({ UUID: "com.calebroseland.mmake.run" })
export class RunAction extends SingletonAction<Settings> {
  override async onWillAppear(ev: WillAppearEvent<Settings>): Promise<void> {
    const cellId = ev.payload.settings.cellId;
    if (!cellId) {
      if (ev.action.isKey()) await ev.action.setTitle("Pick target");
      return;
    }
    service.register(cellId, {
      context: ev.action.id,
      applyVisual: (s) => applyVisual(ev.action, s),
    });
    await service.ensureConnected();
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
