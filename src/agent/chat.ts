// The AI panel's state: which agent, the conversation, and the run in progress. It lives outside
// React so a chat keeps going while the panel is closed. The Rust side (src-tauri/src/agent.rs)
// starts Claude Code or Codex; this file sends the text and reads the lines that come back.
import { useSyncExternalStore } from "react";
import { clock, store } from "../lib/store";
import { totalDuration } from "../lib/project";
import { isDesktop } from "../lib/platform";
import { AgentId, applyEvent, ChatMessage, finishTurn, messageId, parseLine, Turn } from "./stream";

export type Access = "edit" | "full";
/** Codex model: Astra 6.3, or whatever ~/.codex/config.toml says. Names are resolved in agent.rs. */
export type CodexModel = "astra-6.3" | "default";
export type VoiceState = "idle" | "listening" | "working";

export interface Detected {
  /** signedIn is null when the program can not tell. */
  claude: { path: string; version: string | null; signedIn: boolean | null } | null;
  codex: { path: string; version: string | null; signedIn: boolean | null } | null;
  node: boolean;
  apiEnabled: boolean;
  voice: boolean;
}

export interface ChatState {
  agent: AgentId;
  access: Access;
  model: CodexModel;
  detected: Detected | null;
  messages: ChatMessage[];
  running: boolean;
  voice: VoiceState;
}

const AGENT_KEY = "lahlah.agent";
const ACCESS_KEY = "lahlah.agentAccess";
const MODEL_KEY = "lahlah.codexModel";
const saved = (key: string) => (typeof localStorage === "undefined" ? null : localStorage.getItem(key));

let state: ChatState = {
  agent: saved(AGENT_KEY) === "claude" ? "claude" : "codex",
  access: saved(ACCESS_KEY) === "full" ? "full" : "edit",
  model: saved(MODEL_KEY) === "default" ? "default" : "astra-6.3",
  detected: null,
  messages: [],
  running: false,
  voice: "idle",
};
const subs = new Set<() => void>();
const set = (patch: Partial<ChatState>) => {
  state = { ...state, ...patch };
  subs.forEach((s) => s());
};

export const chat = { get: () => state };
export function useChat(): ChatState {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => state,
  );
}

// One chat per agent, continued with the agent's own session id.
const sessions: Partial<Record<AgentId, string>> = {};
let run: { id: number; agent: AgentId; turn: Turn; before: ChatMessage[]; stderr: string; stopped: boolean } | null = null;
let listening = false;

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

function render() {
  if (run) set({ messages: [...run.before, ...run.turn.messages] });
}

type Wire = { type: "line"; run: number; err: boolean; line: string } | { type: "exit"; run: number; code: number | null };
// Output can arrive before agent_send has returned the run id; hold it until then.
let starting = false;
let early: Wire[] = [];

function receive(w: Wire) {
  if (starting) {
    early.push(w);
    return;
  }
  if (!run || w.run !== run.id) return;
  if (w.type === "exit") {
    run.turn = finishTurn(run.turn, w.code, run.stderr, run.stopped);
    render();
    run = null;
    set({ running: false });
    return;
  }
  if (w.err) {
    run.stderr = (run.stderr + w.line + "\n").slice(-4000);
    return;
  }
  const events = parseLine(run.agent, w.line);
  if (!events.length) return;
  run.turn = events.reduce(applyEvent, run.turn);
  if (run.turn.session) sessions[run.agent] = run.turn.session;
  render();
}

async function listen() {
  if (listening || !isDesktop) return;
  listening = true;
  const { listen } = await import("@tauri-apps/api/event");
  await listen<{ run: number; err: boolean; line: string }>("agent://line", (e) => receive({ type: "line", ...e.payload }));
  await listen<{ run: number; code: number | null }>("agent://exit", (e) => receive({ type: "exit", ...e.payload }));
  await listen<string>("voice://state", (e) => {
    const v = e.payload;
    if (v === "idle" || v === "listening" || v === "working") set({ voice: v });
  });
}

export async function detect(): Promise<void> {
  if (!isDesktop) return;
  await listen();
  try {
    const detected = await invoke<Detected>("agent_detect");
    // Fall back to the agent that is installed.
    const agent = !detected[state.agent] && detected[state.agent === "claude" ? "codex" : "claude"] ? (state.agent === "claude" ? "codex" : "claude") : state.agent;
    set({ detected, agent });
  } catch {
    set({ detected: { claude: null, codex: null, node: false, apiEnabled: false, voice: false } });
  }
}

export function setAgent(agent: AgentId) {
  if (state.running) return;
  localStorage.setItem(AGENT_KEY, agent);
  set({ agent });
}

export function setAccess(access: Access) {
  localStorage.setItem(ACCESS_KEY, access);
  set({ access });
}

export function setModel(model: CodexModel) {
  localStorage.setItem(MODEL_KEY, model);
  set({ model });
}

/** One line telling the agent what the user is looking at, like a colleague glancing at the screen. */
export function editorContext(): string {
  const s = store.get();
  const p = s.project;
  const sel = p.clips.find((c) => c.id === s.ui.selectedId);
  const media = sel ? p.media.find((m) => m.id === sel.mediaId) : undefined;
  const selName = sel ? (sel.type === "text" ? `text "${sel.text?.content ?? ""}"` : (sel.label ?? media?.name ?? sel.type)) : "";
  const parts = [
    `project "${p.name}"`,
    `${totalDuration(p).toFixed(1)} s long`,
    `${p.aspect} canvas`,
    `${p.clips.length} clip${p.clips.length === 1 ? "" : "s"}`,
    `playhead at ${clock.get().t.toFixed(2)} s`,
    sel ? `selected: ${selName} (${sel.start.toFixed(2)}–${(sel.start + sel.duration).toFixed(2)} s)` : "nothing selected",
  ];
  return `[Editor now: ${parts.join(", ")}. "Here" and "this" mean the playhead and the selection.]`;
}

export async function send(text: string): Promise<void> {
  const prompt = text.trim();
  if (!prompt || state.running) return;
  await listen();
  const agent = state.agent;
  const before: ChatMessage[] = [...state.messages, { id: messageId(), role: "user", text: prompt }];
  const turn: Turn = { messages: [{ id: messageId(), role: "agent", text: "", steps: [], live: true }], finished: false };
  set({ messages: [...before, ...turn.messages], running: true });
  starting = true;
  early = [];
  try {
    const id = await invoke<number>("agent_send", { agent, access: state.access, model: state.model, prompt, context: editorContext(), session: sessions[agent] ?? null });
    run = { id, agent, turn, before, stderr: "", stopped: false };
  } catch (e) {
    set({ messages: [...before, { id: messageId(), role: "error", text: String((e as Error)?.message ?? e) }], running: false });
  } finally {
    starting = false;
    early.splice(0).forEach(receive);
  }
}

export function stop() {
  if (!run) return;
  run.stopped = true;
  void invoke("agent_stop", { run: run.id }).catch(() => undefined);
}

export function newChat() {
  if (state.running) stop();
  delete sessions.claude;
  delete sessions.codex;
  set({ messages: [] });
}

/** Start or stop LahLah Voice. It types what it hears into the box that has the cursor. */
export async function toggleVoice(): Promise<void> {
  await listen();
  await invoke("voice_toggle");
}

/** Opens a terminal that runs the agent's own sign-in (it opens the browser). Returns the command. */
export async function signIn(agent: AgentId): Promise<string> {
  return invoke<string>("agent_login", { agent });
}
