import { describe, expect, it } from "vitest";
import { applyEvent, explainFailure, finishTurn, parseClaudeLine, parseCodexLine, stepLabel, Turn } from "./stream";

const SID = "4326b193-1e48-4025-bb3f-c71a87b15f06";

// Lines as Claude Code 2.1 prints them with -p --output-format stream-json --include-partial-messages.
const claude = [
  `{"type":"system","subtype":"init","cwd":"/tmp","session_id":"${SID}","tools":["Read"]}`,
  `{"type":"system","subtype":"status","status":"requesting","session_id":"${SID}"}`,
  `{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},"session_id":"${SID}","parent_tool_use_id":null}`,
  `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Adding a "}},"session_id":"${SID}","parent_tool_use_id":null}`,
  `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"crossfade."}},"session_id":"${SID}","parent_tool_use_id":null}`,
  `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Adding a crossfade."}]},"parent_tool_use_id":null}`,
  `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"mcp__lahlah-video__run_command","input":{"text":"add crossfade"}}]},"parent_tool_use_id":null}`,
  `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
  `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done."}},"parent_tool_use_id":null}`,
  `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Done. Crossfade between shots 2 and 3."}]},"parent_tool_use_id":null}`,
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}`,
  `{"type":"result","subtype":"success","is_error":false,"result":"Done. Crossfade between shots 2 and 3.","session_id":"${SID}"}`,
];

// Lines as codex-cli 0.169 prints them with exec --json.
const codex = [
  `Reading additional input from stdin...`,
  `{"type":"thread.started","thread_id":"01a1f6be-d26b-7480-9dfd-ddba36f8d6b0"}`,
  `{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Under-development features enabled: chronicle."}}`,
  `{"type":"turn.started"}`,
  `2026-11-20T02:17:45Z ERROR rmcp::transport::worker: worker quit with fatal`,
  `{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call","server":"lahlah-video","tool":"run_command","arguments":{"text":"split at 3 seconds"},"status":"in_progress"}}`,
  `{"type":"item.completed","item":{"id":"item_1","type":"mcp_tool_call","server":"lahlah-video","tool":"run_command","status":"completed"}}`,
  `{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"Split the first shot at 3 s."}}`,
  `{"type":"turn.completed","usage":{"input_tokens":35293,"output_tokens":42}}`,
];

const run = (lines: string[], parse: (l: string) => ReturnType<typeof parseClaudeLine>): Turn => lines.flatMap(parse).reduce(applyEvent, { messages: [], finished: false } as Turn);

describe("Claude Code stream", () => {
  it("reads the session, text, tool steps and the end", () => {
    const events = claude.flatMap(parseClaudeLine);
    expect(events[0]).toEqual({ kind: "session", id: SID });
    expect(events).toContainEqual({ kind: "delta", text: "Adding a " });
    expect(events).toContainEqual({ kind: "step", label: "Edit: add crossfade" });
    expect(events[events.length - 1]).toEqual({ kind: "done", ok: true });
  });

  it("builds a chat: a note, the activity, then the answer", () => {
    const t = run(claude, parseClaudeLine);
    expect(t.session).toBe(SID);
    expect(t.finished).toBe(true);
    expect(t.messages.map((m) => [m.role, m.text, m.steps ?? []])).toEqual([
      ["agent", "Adding a crossfade.", []],
      ["agent", "Done. Crossfade between shots 2 and 3.", ["Edit: add crossfade"]],
    ]);
    expect(t.messages.every((m) => !m.live)).toBe(true);
  });

  it("shows text as it streams", () => {
    const t = claude.slice(0, 5).flatMap(parseClaudeLine).reduce(applyEvent, { messages: [], finished: false } as Turn);
    expect(t.messages).toHaveLength(1);
    expect(t.messages[0]).toMatchObject({ role: "agent", text: "Adding a crossfade.", live: true });
  });

  it("ignores sub-agent chatter and junk", () => {
    expect(parseClaudeLine(`{"type":"assistant","parent_tool_use_id":"t9","message":{"content":[{"type":"text","text":"inner"}]}}`)).toEqual([]);
    expect(parseClaudeLine("not json")).toEqual([]);
    expect(parseClaudeLine("{broken")).toEqual([]);
  });

  it("reports an error result", () => {
    const ev = parseClaudeLine(`{"type":"result","subtype":"success","is_error":true,"result":"Credit balance is too low","session_id":"${SID}"}`);
    expect(ev[ev.length - 1]).toEqual({ kind: "done", ok: false, error: "Credit balance is too low" });
    const t = ev.reduce(applyEvent, { messages: [], finished: false } as Turn);
    expect(t.messages).toEqual([expect.objectContaining({ role: "error", text: "Credit balance is too low" })]);
  });
});

describe("Codex stream", () => {
  it("reads the thread, tool steps, the message and the end", () => {
    const t = run(codex, parseCodexLine);
    expect(t.session).toBe("01a1f6be-d26b-7480-9dfd-ddba36f8d6b0");
    expect(t.finished).toBe(true);
    expect(t.messages.map((m) => [m.role, m.text, m.steps])).toEqual([["agent", "Split the first shot at 3 s.", ["Edit: split at 3 seconds"]]]);
  });

  it("reports a failed turn", () => {
    expect(parseCodexLine(`{"type":"turn.failed","error":{"message":"stream disconnected"}}`)).toEqual([{ kind: "done", ok: false, error: "stream disconnected" }]);
  });
});

describe("the end of a turn", () => {
  const open: Turn = { messages: [{ id: 1, role: "agent", text: "Working", live: true }], finished: false };

  it("a clean exit closes the reply", () => {
    const t = finishTurn(open, 0, "", false);
    expect(t.finished).toBe(true);
    expect(t.messages).toEqual([{ id: 1, role: "agent", text: "Working", live: false }]);
  });

  it("a crash explains itself in plain words", () => {
    const t = finishTurn(open, 1, "Error: Not logged in · Please run /login", false);
    expect(t.messages[t.messages.length - 1]).toMatchObject({ role: "error" });
    expect(t.messages[t.messages.length - 1].text).toMatch(/not signed in/);
  });

  it("Stop is not an error, and nothing changes after the end", () => {
    const t = finishTurn(open, null, "killed", true);
    expect(t.messages.some((m) => m.role === "error")).toBe(false);
    expect(applyEvent(t, { kind: "text", text: "late" })).toBe(t);
  });

  it("falls back to the last stderr line", () => {
    expect(explainFailure("warn: a\nfatal: model not found\n", 2)).toBe("fatal: model not found");
    expect(explainFailure("", 3)).toBe("The agent stopped unexpectedly (code 3).");
  });
});

describe("step labels", () => {
  it("names editor tools in plain words", () => {
    expect(stepLabel("mcp__lahlah-video__snapshot", { t: 9.3 })).toBe("Looking at the frame at 9.3s");
    expect(stepLabel("mcp__lahlah-video__add_clips", { sources: ["a.mp4"] })).toBe("Adding 1 clip");
    expect(stepLabel("mcp__lahlah-video__add_clips", { sources: ["a.mp4", "b.mp4"] })).toBe("Adding 2 clips");
    expect(stepLabel("mcp__lahlah-video__export", { preset: "tiktok" })).toBe("Exporting for tiktok");
    expect(stepLabel("mcp__higgsfield__generate_video")).toBe("Using higgsfield › generate_video");
  });
});
