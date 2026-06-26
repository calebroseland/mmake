/**
 * Shared helper: re-register an action with the service when settings change.
 * Call from onDidReceiveSettings and onWillAppear.
 *
 * If the new cellId differs from the old one we need to unregister the old
 * entry first so stale process IDs don't accumulate in the registry.
 */

import type { Action } from "@elgato/streamdeck";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";

export function syncRegistration(
  action: Action,
  prevCellId: string | undefined,
  nextCellId: string | undefined,
): void {
  if (prevCellId && prevCellId !== nextCellId) {
    service.unregister(prevCellId, action.id);
  }
  if (!nextCellId) return;
  service.register(nextCellId, {
    context: action.id,
    applyVisual: (s) => applyVisual(action, s),
  });
  void service.ensureConnected();
}
