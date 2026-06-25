import type { Handshake } from "./handshake.js";

export type SnapshotProcess = { id: string; state: string };

export type SseFrame = { event?: string; data?: string };

/**
 * Pure SSE frame parser — no I/O, fully unit-testable.
 *
 * Splits `buffer` on blank lines (the SSE frame separator).  For each
 * complete frame it extracts `event:` and `data:` field values.
 * Lines starting with `:` are keep-alive comments and are ignored.
 * A trailing partial frame (no trailing blank line) is returned in `rest`
 * so callers can prepend it to the next chunk.
 */
export function parseSseFrames(buffer: string): {
  frames: SseFrame[];
  rest: string;
} {
  // Normalise CRLF → LF so the rest of the parser only deals with \n.
  const normalised = buffer.replace(/\r\n/g, "\n");

  // Frames are delimited by a blank line (\n\n).
  const parts = normalised.split("\n\n");

  // The last element is either "" (clean termination) or a partial frame.
  const rest = parts.pop() ?? "";

  const frames: SseFrame[] = [];

  for (const part of parts) {
    const lines = part.split("\n");
    const frame: SseFrame = {};
    let hasContent = false;

    for (const line of lines) {
      if (line.startsWith(":")) {
        // SSE comment / keep-alive — skip
        continue;
      }
      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;

      const field = line.slice(0, colonIdx).trim();
      // Value: strip a single leading space if present (SSE spec §9.2.6)
      const value = line.slice(colonIdx + 1).replace(/^ /, "");

      if (field === "event") {
        frame.event = value;
        hasContent = true;
      } else if (field === "data") {
        frame.data = value;
        hasContent = true;
      }
    }

    if (hasContent) {
      frames.push(frame);
    }
  }

  return { frames, rest };
}

/**
 * Streams Server-Sent Events from mmake's `/v1/events` endpoint.
 *
 * Responsibilities:
 * - Open a single `GET {handshake.url}/v1/events` request with Bearer auth.
 * - Line-buffer the response body and dispatch complete SSE frames.
 * - Call `onSnapshot` when an `event: snapshot` frame arrives.
 * - Call `onState` when an `event: state` frame arrives.
 * - Call `onClosed` exactly once when the stream ends or errors.
 *
 * NOT responsible for reconnection/backoff — that belongs to the Task 5 service.
 */
export class EventStream {
  private controller: AbortController | null = null;
  private closed = false;

  start(
    handshake: Handshake,
    onSnapshot: (procs: SnapshotProcess[]) => void,
    onState: (e: { processId: string; state: string; exitCode: number }) => void,
    onClosed: () => void,
  ): void {
    if (this.controller !== null) {
      // Already running — ignore duplicate calls.
      return;
    }

    this.closed = false;
    const controller = new AbortController();
    this.controller = controller;

    const fireClose = (): void => {
      if (this.closed) return;
      this.closed = true;
      this.controller = null;
      onClosed();
    };

    void (async () => {
      try {
        const response = await fetch(`${handshake.url}/v1/events`, {
          method: "GET",
          headers: { Authorization: `Bearer ${handshake.token}` },
          signal: controller.signal,
        });

        if (!response.ok || response.body === null) {
          fireClose();
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        // eslint-disable-next-line no-constant-condition
        while (true) {
          let result: { done: boolean; value?: Uint8Array };
          try {
            result = await reader.read() as { done: boolean; value?: Uint8Array };
          } catch {
            // AbortError or network error
            break;
          }

          if (result.done) break;

          buffer += decoder.decode(result.value, { stream: true });
          const { frames, rest } = parseSseFrames(buffer);
          buffer = rest;

          for (const frame of frames) {
            if (!frame.data) continue;

            if (frame.event === "snapshot") {
              try {
                const parsed = JSON.parse(frame.data) as { processes: SnapshotProcess[] };
                onSnapshot(parsed.processes);
              } catch {
                // malformed JSON — skip
              }
            } else if (frame.event === "state") {
              try {
                const parsed = JSON.parse(frame.data) as {
                  processId: string;
                  state: string;
                  exitCode: number;
                };
                onState(parsed);
              } catch {
                // malformed JSON — skip
              }
            }
          }
        }
      } catch {
        // fetch() itself threw (e.g. AbortError before response)
      }

      fireClose();
    })();
  }

  /** Abort the in-flight request; `onClosed` will fire once the reader loop exits. */
  stop(): void {
    this.controller?.abort();
  }
}
