/**
 * Maps mmake listener state strings to Stream Deck visual feedback.
 *
 * `setState` / `showOk` / `setImage` are only available on `KeyAction`; the
 * action parameter is typed as the common base that all three action classes
 * expose from their event handlers.  We guard with `isKey()` before calling
 * key-only methods so the type-checker (and runtime) are both happy.
 */

import type { Action } from "@elgato/streamdeck";

/**
 * Apply the correct Stream Deck visual for the given mmake state string.
 * Unknown states fall back to the idle visual defensively.
 *
 * @param action  The action instance from the event (may be a KeyAction or DialAction).
 * @param state   The state string emitted by the mmake SSE stream or registry.
 */
export function applyVisual(action: Action, state: string): void {
  // Guard: only KeyAction has setState / showOk / setImage.
  if (!action.isKey()) return;

  switch (state) {
    case "running":
      // State index 1 = "running" in the manifest's States array.
      void action.setState(1);
      break;

    case "exited":
      void action.setState(0);
      void action.showOk();
      break;

    case "failed":
      void action.setState(0);
      void action.showAlert();
      break;

    case "idle":
      void action.setState(0);
      break;

    case "unavailable":
      void action.setState(0);
      void action.setTitle("mmake off");
      break;

    default:
      // Defensive: unknown state → idle visual.
      void action.setState(0);
      break;
  }
}
