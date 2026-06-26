/**
 * Shared helper: manage action registration with the MmakeService.
 *
 * This module is the single source of truth for the actionId → current cellId
 * mapping. By tracking the previously-registered cellId internally, callers
 * no longer need to pass a prevCellId — the stale-registration / double-
 * registration bug is impossible by construction.
 *
 * Exported API:
 *   syncRegistration(action, applyVisual, nextCellId?) — update registration
 *   clearRegistration(actionId)                        — unregister + forget
 *   currentCellId(actionId)                            — read live cellId
 */

import type { Action } from "@elgato/streamdeck";
import { service } from "../state/service.js";
import { applyVisual as applyVisualFn } from "../visual.js";

/** actionId → currently-registered cellId */
const registered = new Map<string, string>();

/**
 * Register `nextCellId` for the action, unregistering the previous cellId if
 * it has changed. No-op when prev === next.
 */
export function syncRegistration(
  action: Action | { id: string },
  applyVisual: (state: string) => void,
  nextCellId?: string,
): void {
  const prev = registered.get(action.id);
  if (prev === nextCellId) return;

  if (prev !== undefined) {
    service.unregister(prev, action.id);
  }

  if (nextCellId !== undefined) {
    service.register(nextCellId, {
      context: action.id,
      applyVisual,
    });
    registered.set(action.id, nextCellId);
    void service.ensureConnected();
  } else {
    registered.delete(action.id);
  }
}

/**
 * Unregister the currently-tracked cellId for the action and forget it.
 * Safe to call even if no cellId is tracked (no-op).
 */
export function clearRegistration(actionId: string): void {
  const prev = registered.get(actionId);
  if (prev !== undefined) {
    service.unregister(prev, actionId);
    registered.delete(actionId);
  }
}

/**
 * Return the cellId currently registered for the given actionId, or undefined
 * if none is registered. Use this at gesture time so the callback always reads
 * the live (post-reconfigure) target instead of a captured stale value.
 */
export function currentCellId(actionId: string): string | undefined {
  return registered.get(actionId);
}

/**
 * Convenience wrapper: same as syncRegistration but builds the applyVisual
 * callback from the action object automatically.
 */
export function syncRegistrationForAction(
  action: Action,
  nextCellId?: string,
): void {
  syncRegistration(action, (s) => applyVisualFn(action, s), nextCellId);
}
