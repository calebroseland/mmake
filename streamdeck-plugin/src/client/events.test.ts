import { describe, it, expect } from "vitest";
import { parseSseFrames } from "./events.js";

describe("parseSseFrames", () => {
  it("parses two complete frames from a single chunk", () => {
    const input =
      'event: snapshot\ndata: {"processes":[{"id":"a:b","state":"running"}]}\n\n' +
      'event: state\ndata: {"processId":"a:b","state":"exited","exitCode":0}\n\n';

    const { frames, rest } = parseSseFrames(input);

    expect(frames).toHaveLength(2);
    expect(frames[0]).toEqual({
      event: "snapshot",
      data: '{"processes":[{"id":"a:b","state":"running"}]}',
    });
    expect(frames[1]).toEqual({
      event: "state",
      data: '{"processId":"a:b","state":"exited","exitCode":0}',
    });
    expect(rest).toBe("");
  });

  it("keeps a partial trailing frame in rest", () => {
    const input =
      'event: snapshot\ndata: {"processes":[]}\n\n' +
      "event: state\ndata: {partial";

    const { frames, rest } = parseSseFrames(input);

    expect(frames).toHaveLength(1);
    expect(frames[0]!.event).toBe("snapshot");
    expect(rest).toBe("event: state\ndata: {partial");
  });

  it("ignores keep-alive comment lines (:-prefixed)", () => {
    const input = ": keep-alive\n\nevent: state\ndata: {\"processId\":\"x\",\"state\":\"running\",\"exitCode\":0}\n\n";

    const { frames, rest } = parseSseFrames(input);

    // The comment-only frame is dropped; only the state frame survives
    expect(frames).toHaveLength(1);
    expect(frames[0]!.event).toBe("state");
    expect(rest).toBe("");
  });

  it("returns empty frames and empty rest for empty input", () => {
    const { frames, rest } = parseSseFrames("");
    expect(frames).toHaveLength(0);
    expect(rest).toBe("");
  });

  it("handles CRLF line endings", () => {
    const input = "event: state\r\ndata: {\"processId\":\"x\",\"state\":\"running\",\"exitCode\":0}\r\n\r\n";
    const { frames, rest } = parseSseFrames(input);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.event).toBe("state");
    expect(rest).toBe("");
  });

  it("handles a frame split across two calls via rest concatenation", () => {
    const chunk1 = "event: state\n";
    const chunk2 = 'data: {"processId":"x","state":"running","exitCode":0}\n\n';

    const { frames: f1, rest: r1 } = parseSseFrames(chunk1);
    expect(f1).toHaveLength(0);
    expect(r1).toBe("event: state\n");

    const { frames: f2, rest: r2 } = parseSseFrames(r1 + chunk2);
    expect(f2).toHaveLength(1);
    expect(f2[0]!.event).toBe("state");
    expect(r2).toBe("");
  });
});
