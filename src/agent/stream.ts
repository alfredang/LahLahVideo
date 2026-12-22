// Turns the JSON lines Claude Code (`--output-format stream-json`) and Codex (`exec --json`)
// print into the few events the AI panel shows, and folds those events into the chat. Pure.

export type AgentId = "claude" | "codex";

export type AgentEvent =
  | { kind: "session"; id: string }
  /** A piece of the reply as it is typed (Claude Code only). */
  | { kind: "delta"; text: string }
  /** A whole reply message. Replaces the pieces streamed since the last one. */
  | { kind: "text"; text: string }
  /** The agent is using a tool: one short line for the activity list. */
  | { kind: "step"; label: string }
  | { kind: "done"; ok: boolean; error?: string };

const MCP_PREFIX = /^mcp__lahlah-video__/;

const quote = (s: unknown, max = 60) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** What a tool call looks like to someone watching: "Edit: add crossfade", "Checking a frame". */
export function stepLabel(tool: string, input: any = {}): string {
  switch (tool.replace(MCP_PREFIX, "")) {
    case "run_command":
      return `Edit: ${quote(input?.text)}`;
    case "get_timeline":
      return "Reading the timeline";
    case "status":
      return "Checking the editor";
    case "snapshot":
      return typeof input?.t === "number" ? `Looking at the frame at ${input.t}s` : "Looking at a frame";
    case "add_clips":
      return `Adding ${Array.isArray(input?.sources) ? input.sources.length : ""} clip${Array.isArray(input?.sources) && input.sources.length === 1 ? "" : "s"}`.replace("  ", " ");
    case "open_handoff":
      return "Laying out the hand-off";
    case "set_captions":
      return "Setting captions";
    case "export":
      return `Exporting${input?.preset ? ` for ${quote(input.preset, 20)}` : ""}`;
    case "export_status":
      return "Checking the export";
    case "save_project":
      return "Saving the project";
    case "list_projects":
      return "Listing projects";
    case "Bash":
    case "command_execution":
      return `Running: ${quote(input?.command ?? input?.description ?? "a command", 48)}`;
    case "Read":
    case "Glob":
    case "Grep":
      return "Reading files";
    case "Write":
    case "Edit":
    case "file_change":
      return "Writing a file";
    case "WebSearch":
    case "WebFetch":
    case "web_search":
      return "Searching the web";
    case "Skill":
      return `Using the ${quote(input?.skill ?? "skill", 30)} skill`;
    case "Task":
    case "Agent":
      return "Working on a sub-task";
    default:
      return `Using ${quote(tool.replace(/^mcp__/, "").replace(/__/g, " › "), 40)}`;
  }
}

function parse(line: string): any | null {
  const t = line.trim();
  if (!t.startsWith("{")) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

export function parseClaudeLine(line: string): AgentEvent[] {
  const m = parse(line);
  if (!m) return [];
  // Sub-agents report through their parent; only the main thread is shown.
  if (m.parent_tool_use_id) return [];
  if (m.type === "system" && m.subtype === "init" && m.session_id) return [{ kind: "session", id: m.session_id }];
  if (m.type === "stream_event") {
    const d = m.event?.delta;
    if (m.event?.type === "content_block_delta" && d?.type === "text_delta" && d.text) return [{ kind: "delta", text: d.text }];
    return [];
  }
  if (m.type === "assistant") {
    const out: AgentEvent[] = [];
    for (const b of m.message?.content ?? []) {
      if (b.type === "text" && b.text?.trim()) out.push({ kind: "text", text: b.text });
      else if (b.type === "tool_use") out.push({ kind: "step", label: stepLabel(b.name ?? "", b.input) });
    }
    return out;
  }
  if (m.type === "result") {
    const out: AgentEvent[] = m.session_id ? [{ kind: "session", id: m.session_id }] : [];
    const ok = !m.is_error && m.subtype !== "error_during_execution" && m.subtype !== "error_max_turns";
    out.push(ok ? { kind: "done", ok: true } : { kind: "done", ok: false, error: quote(m.result ?? m.subtype ?? "The agent stopped with an error.", 400) });
    return out;
  }
  return [];
}

export function parseCodexLine(line: string): AgentEvent[] {
  const m = parse(line);
  if (!m) return [];
  if (m.type === "thread.started" && m.thread_id) return [{ kind: "session", id: m.thread_id }];
  if (m.type === "turn.completed") return [{ kind: "done", ok: true }];
  if (m.type === "turn.failed") return [{ kind: "done", ok: false, error: quote(m.error?.message ?? "Codex stopped with an error.", 400) }];
  const it = m.item;
  if (!it) return [];
  if (m.type === "item.completed" && it.type === "agent_message" && it.text?.trim()) return [{ kind: "text", text: it.text }];
  if (m.type === "item.started") {
    if (it.type === "mcp_tool_call") return [{ kind: "step", label: stepLabel(it.server === "lahlah-video" ? `mcp__lahlah-video__${it.tool}` : `mcp__${it.server}__${it.tool}`, it.arguments) }];
    if (it.type === "command_execution") return [{ kind: "step", label: stepLabel("command_execution", { command: it.command }) }];
    if (it.type === "file_change" || it.type === "web_search") return [{ kind: "step", label: stepLabel(it.type) }];
  }
  return [];
}

export const parseLine = (agent: AgentId, line: string) => (agent === "codex" ? parseCodexLine(line) : parseClaudeLine(line));

// ---------------- the chat ----------------

export interface ChatMessage {
  id: number;
  role: "user" | "agent" | "error";
  text: string;
  /** Tool activity that led to this reply. */
  steps?: string[];
  /** Still being written. */
  live?: boolean;
}

export interface Turn {
  messages: ChatMessage[];
  session?: string;
  finished: boolean;
}

let nextId = 1;
export const messageId = () => nextId++;

/** The reply being written: the last message when it is a live agent message, else a new one. */
function liveReply(messages: ChatMessage[]): [ChatMessage[], ChatMessage] {
  const last = messages[messages.length - 1];
  if (last?.role === "agent" && last.live) return [messages.slice(0, -1), last];
  return [messages, { id: messageId(), role: "agent", text: "", steps: [], live: true }];
}

/** Fold one event into the turn. Returns a new Turn (messages are never mutated). */
export function applyEvent(turn: Turn, ev: AgentEvent): Turn {
  if (turn.finished) return turn;
  if (ev.kind === "session") return { ...turn, session: ev.id };
  if (ev.kind === "done") {
    const messages = turn.messages.map((m) => (m.live ? { ...m, live: false } : m)).filter((m) => m.role !== "agent" || m.text.trim() || m.steps?.length);
    if (!ev.ok) messages.push({ id: messageId(), role: "error", text: ev.error || "The agent stopped with an error." });
    return { ...turn, messages, finished: true };
  }
  const [rest, cur] = liveReply(turn.messages);
  if (ev.kind === "delta") return { ...turn, messages: [...rest, { ...cur, text: cur.text + ev.text }] };
  if (ev.kind === "text") {
    // The whole message has arrived: close this bubble so the next text starts a new one.
    return { ...turn, messages: [...rest, { ...cur, text: ev.text.trim(), live: false }] };
  }
  // A step. Text streamed before it stays in its own (closed) bubble; steps collect in a live one.
  if (cur.text.trim()) return { ...turn, messages: [...rest, { ...cur, live: false }, { id: messageId(), role: "agent", text: "", steps: [ev.label], live: true }] };
  return { ...turn, messages: [...rest, { ...cur, steps: [...(cur.steps ?? []), ev.label] }] };
}

/** The process ended. If the agent never said it was done, say why. */
export function finishTurn(turn: Turn, code: number | null, stderrTail: string, stopped: boolean): Turn {
  if (turn.finished) return turn;
  if (stopped) return applyEvent(turn, { kind: "done", ok: true });
  if (code === 0) return applyEvent(turn, { kind: "done", ok: true });
  return applyEvent(turn, { kind: "done", ok: false, error: explainFailure(stderrTail, code) });
}

export function explainFailure(stderr: string, code: number | null): string {
  const s = stderr.toLowerCase();
  if (/not logged in|please run \/login|login required|unauthorized|401|sign in|codex login/.test(s)) return "The agent is not signed in. Open a terminal, run it once (claude or codex), sign in, then try again.";
  if (/rate limit|usage limit|quota|credit/.test(s)) return "The agent has reached its usage limit for now. Try again later or switch agent.";
  if (/enoent|command not found|no such file/.test(s) && /npx|node/.test(s)) return "Node.js was not found. Install Node.js 18 or later so the agent can reach the editor.";
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  return last ? quote(last, 300) : `The agent stopped unexpectedly${code === null ? "" : ` (code ${code})`}.`;
}
