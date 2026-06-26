import { action, SingletonAction, type KeyDownEvent } from "@elgato/streamdeck";
import { service } from "../state/service.js";

@action({ UUID: "com.calebroseland.mmake.stopall" })
export class StopAllAction extends SingletonAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      const res = await service.stopAll();
      if (!res.ok) await ev.action.showAlert();
    } catch {
      await ev.action.showAlert();
    }
  }
}
