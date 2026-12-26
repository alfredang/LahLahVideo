import { useEffect, useRef, useState } from "react";
import { setUI } from "../lib/store";
import { isDesktop, isMac, openExternal } from "../lib/platform";
import { Access, CodexModel, detect, newChat, send, setAccess, setAgent, setModel, signIn, stop, toggleVoice, useChat } from "../agent/chat";
import { AgentId, ChatMessage } from "../agent/stream";
import { Btn, Icon } from "./ui";

const AGENTS: { id: AgentId; label: string; install: string; url: string }[] = [
  { id: "codex", label: "Codex", install: "npm install -g @openai/codex", url: "https://developers.openai.com/codex/cli" },
  { id: "claude", label: "Claude Code", install: "npm install -g @anthropic-ai/claude-code", url: "https://claude.com/claude-code" },
];

/** Starters that make something new put the words in the box, so the user can name their own topic. */
const CREATE = [
  { label: "Explainer video", prompt: "Create a 30-second vertical explainer video about " },
  { label: "Product promo", prompt: "Create a 15-second product promo with bold titles and music for " },
  { label: "Slideshow from my media", prompt: "Create a video from the media already in this project: put it in the best order, add crossfades, a title and captions. The topic is " },
];

const IDEAS = ["Add a crossfade between every shot", "Trim the first clip to 3 seconds and add the title “Save first”", "Make it vertical for TikTok", "Look at the frame at the playhead. Is the caption easy to read?"];

const VOICE_URL = "https://alfredang.github.io/lahlahvoiceapp/";

function Message({ m }: { m: ChatMessage }) {
  if (m.role === "user") return <div className="ai-msg user">{m.text}</div>;
  if (m.role === "error") return <div className="ai-msg error">{m.text}</div>;
  return (
    <div className="ai-msg agent">
      {!!m.steps?.length && (
        <ul className="ai-steps">
          {m.steps.map((s, i) => (
            <li key={i} className={m.live && i === m.steps!.length - 1 && !m.text ? "now" : ""}>
              <Icon name={m.live && i === m.steps!.length - 1 && !m.text ? "spark" : "check"} size={13} />
              <span>{s}</span>
            </li>
          ))}
        </ul>
      )}
      {m.text && <div className="ai-text">{m.text}</div>}
      {m.live && !m.text && !m.steps?.length && <div className="ai-thinking">Thinking…</div>}
    </div>
  );
}

/** The collapsible AI sidebar on the left: create or edit a video by chatting with Claude Code or Codex, typed or spoken through LahLah Voice. */
export function AgentPanel() {
  const c = useChat();
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const voiceRef = useRef(c.voice);
  voiceRef.current = c.voice;

  useEffect(() => {
    void detect();
    box.current?.focus();
  }, []);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [c.messages]);
  useEffect(() => {
    if (c.voice !== "idle") setNote("");
  }, [c.voice]);

  const d = c.detected;
  const installed = d?.[c.agent];
  const agent = AGENTS.find((a) => a.id === c.agent)!;
  const ready = isDesktop && !!installed && installed.signedIn !== false && !!d?.apiEnabled;

  const login = async () => {
    try {
      const cmd = await signIn(c.agent);
      setNote(`A terminal window is running "${cmd}" and will open your browser. Sign in there, then press Check again.`);
    } catch (e) {
      setNote(String((e as Error)?.message ?? e));
    }
  };

  const submit = (value = text) => {
    if (!value.trim() || c.running || !ready) return;
    setText("");
    setNote("");
    void send(value);
  };

  const mic = async () => {
    box.current?.focus();
    if (!isMac) {
      setNote("Click in the box and press Win + H to dictate, then press Enter.");
      return;
    }
    if (d && !d.voice) {
      setNote("LahLah Voice is not installed. Get it free, or press Fn twice for Apple Dictation.");
      return;
    }
    const starting = voiceRef.current === "idle";
    try {
      await toggleVoice();
    } catch (e) {
      setNote(String((e as Error)?.message ?? e));
      return;
    }
    // Pressed to stop: going back to idle is the answer.
    if (!starting) return;
    // LahLah Voice is opened first when it is closed, then answers with its state. Silence now
    // means it is too old to know this app, or it has no microphone or Accessibility permission.
    setTimeout(() => {
      if (voiceRef.current === "idle") setNote("LahLah Voice did not answer. Open LahLah Voice and check it has Microphone and Accessibility permission (update it if it is old), or click in the box and hold Fn to dictate.");
    }, 2500);
  };

  const pickAccess = (a: Access): boolean => {
    if (a === "full" && c.access !== "full" && !window.confirm(`Full access lets ${agent.label} run commands and create or change files on this computer without asking first. It is needed to create new videos (generate shots, write a hand-off, render). Turn it on?`)) return false;
    setAccess(a);
    return true;
  };

  const startCreating = (prompt: string) => {
    setText(prompt);
    setNote(c.access === "full" ? "" : "To make new shots, switch “Edit this video” below to Full access. Without it, the AI builds from media already in this project.");
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(prompt.length, prompt.length);
    });
  };

  return (
    <aside className="ai panel" aria-label="AI assistant">
      <div className="ai-head">
        <span className="ai-title">
          <Icon name="spark" size={16} />
        </span>
        <div className="seg" role="tablist" aria-label="Agent">
          {AGENTS.map((a) => (
            <button type="button" key={a.id} role="tab" aria-selected={c.agent === a.id} className={c.agent === a.id ? "on" : ""} disabled={c.running} title={d?.[a.id] ? `${a.label} ${d[a.id]!.version ?? ""}`.trim() : d ? `${a.label} is not installed` : a.label} onClick={() => setAgent(a.id)}>
              {a.label}
            </button>
          ))}
        </div>
        <span className="ai-head-actions">
          <Btn icon="new" kind="ghost" tip="New chat" onClick={newChat} disabled={!c.messages.length} />
          <Btn icon="collapse" kind="ghost" tip="Collapse the AI sidebar" onClick={() => setUI({ aiOpen: false })} />
        </span>
      </div>

      <div className="ai-list" ref={list} aria-live="polite">
        {!isDesktop ? (
          <div className="empty-hint">The AI panel runs in the desktop app, where it can start Claude Code or Codex on your computer.</div>
        ) : !d ? (
          <div className="empty-hint">Looking for Claude Code and Codex…</div>
        ) : !installed ? (
          <div className="ai-setup">
            <b>{agent.label} is not installed</b>
            <p className="hint">LahLah Video uses the {agent.label} on your computer, with your own sign-in. Install it, run it once in a terminal to sign in, then come back.</p>
            <code>{agent.install}</code>
            <div className="row">
              <Btn label={`Get ${agent.label}`} icon="link" onClick={() => openExternal(agent.url)} />
              <Btn label="Check again" onClick={() => detect()} />
            </div>
          </div>
        ) : installed.signedIn === false ? (
          <div className="ai-setup">
            <b>Sign in to {agent.label}</b>
            <p className="hint">
              {agent.label} is installed but not signed in. Sign in with your own {c.agent === "codex" ? "ChatGPT" : "Claude"} account; LahLah Video never sees your password or key.
            </p>
            <div className="row">
              <Btn label={`Sign in to ${agent.label}`} kind="primary" onClick={login} />
              <Btn label="Check again" onClick={() => detect()} />
            </div>
          </div>
        ) : !d.apiEnabled ? (
          <div className="ai-setup">
            <b>API control is off</b>
            <p className="hint">The AI edits this video through LahLah Video's local API. Turn on Settings › API › Allow API control.</p>
            <div className="row">
              <Btn label="Open Settings" icon="gear" onClick={() => setUI({ settingsOpen: true })} />
              <Btn label="Check again" onClick={() => detect()} />
            </div>
          </div>
        ) : c.messages.length === 0 ? (
          <div className="ai-empty">
            <b>What are we making today?</b>
            <p className="hint">Describe a new video or a change to this one. Edits land on the timeline as you watch, and Undo takes them back.</p>
            {!d.node && <p className="hint warn">Node.js 18 or later is needed so the agent can reach the editor. Install it from nodejs.org.</p>}
            <h4>Create a video</h4>
            <div className="ai-ideas">
              {CREATE.map((s) => (
                <button type="button" key={s.label} onClick={() => startCreating(s.prompt)}>
                  {s.label}
                </button>
              ))}
            </div>
            <h4>Edit this video</h4>
            <div className="ai-ideas">
              {IDEAS.map((s) => (
                <button type="button" key={s} onClick={() => submit(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          c.messages.map((m) => <Message key={m.id} m={m} />)
        )}
      </div>

      {note && (
        <div className="ai-note">
          {note}{" "}
          {note.startsWith("LahLah Voice is not installed") && (
            <button type="button" className="linkish" onClick={() => openExternal(VOICE_URL)}>
              Get LahLah Voice
            </button>
          )}
        </div>
      )}

      <div className={`ai-compose ${c.voice === "listening" ? "listening" : ""}`}>
        <textarea
          ref={box}
          value={text}
          rows={2}
          placeholder={c.voice === "listening" ? "Listening… say what to change" : c.voice === "working" ? "Writing what you said…" : "Ask for an edit, or a new video"}
          aria-label={`Message to ${agent.label}`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="ai-compose-row">
          <select className="ai-access" value={c.access} onChange={(e) => pickAccess(e.target.value as Access)} aria-label="What the agent may do" title={c.access === "full" ? "The agent can run commands and write files without asking" : "The agent can use the editor and read files, nothing else"}>
            <option value="edit">Edit this video</option>
            <option value="full">Full access</option>
          </select>
          {c.agent === "codex" && (
            <select className="ai-access" value={c.model} onChange={(e) => setModel(e.target.value as CodexModel)} aria-label="Codex model" title="Which Codex model answers">
              <option value="astra-6.3">Astra 6.3</option>
              <option value="default">My Codex default</option>
            </select>
          )}
          <span className="ai-compose-actions">
            <button type="button" className={`ai-mic ${c.voice !== "idle" ? "on" : ""}`} onClick={mic} title={c.voice === "listening" ? "Stop and send" : "Speak with LahLah Voice"} aria-label={c.voice === "listening" ? "Stop and send" : "Speak with LahLah Voice"} aria-pressed={c.voice !== "idle"}>
              <Icon name="mic" size={18} />
            </button>
            {c.running ? (
              <Btn label="Stop" kind="plain" tip="Stop the agent" onClick={stop} />
            ) : (
              <Btn label="Send" kind="primary" tip="Send (Enter)" onClick={() => submit()} disabled={!ready || !text.trim()} />
            )}
          </span>
        </div>
      </div>
    </aside>
  );
}
