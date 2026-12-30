import { useEffect, useState } from "react";
import { setUI } from "../lib/store";
import { isDesktop, openExternal } from "../lib/platform";
import { toast } from "../lib/toast";
import { setTheme, useTheme } from "../lib/theme";
import { useYoutube, youtube } from "../lib/youtube";
import { updates, updateText, useUpdates } from "../lib/updates";
import { THEMES } from "./Header";
import { SocialSettings } from "./Social";
import { Btn, Icon, Modal } from "./ui";

function Appearance() {
  const theme = useTheme();
  return (
    <section className="settings-section">
      <h3>Appearance</h3>
      <div className="theme-cards" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => (
          <button type="button" role="radio" aria-checked={theme === t.id} key={t.id} className={theme === t.id ? "on" : ""} onClick={() => setTheme(t.id)}>
            <span className={`theme-swatch ${t.id}`} />
            <span className="with-icon">
              <Icon name={t.icon} size={15} /> {t.label}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Updates() {
  const info = useUpdates();
  const text = updateText(info);
  const run = (go: () => Promise<void>) => void go().catch((e) => toast(String((e as Error)?.message ?? e), "error"));
  return (
    <section className="settings-section">
      <h3>Updates</h3>
      <p>
        <b>LahLah Video</b> version {info.current}
      </p>
      {info.status !== "unsupported" && (
        <>
          <label className="switch">
            <input type="checkbox" checked={info.auto} onChange={(e) => run(() => updates.setAuto(e.target.checked))} />
            <span>Update LahLah Video automatically</span>
          </label>
          <p className="hint">A newer version is downloaded in the background and installed when you quit, or at once with Restart to update.</p>
        </>
      )}
      <div className="row">
        {info.status === "ready" && <Btn kind="primary" label="Restart to update" onClick={() => run(updates.install)} />}
        {info.status === "available" && <Btn kind="primary" label="Download and install" onClick={() => run(updates.download)} />}
        {["none", "current", "error"].includes(info.status) && <Btn label="Check for updates" onClick={() => run(updates.check)} />}
        {text && <span role="status">{text}</span>}
      </div>
    </section>
  );
}

function YoutubeSettings() {
  const [s, set] = useYoutube();
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<typeof s>, ok: string) => {
    setBusy(true);
    setError("");
    try {
      const next = await fn();
      if (next) set(next);
      toast(ok, "ok");
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
    setBusy(false);
  };
  return (
    <section className="settings-section">
      <h3>YouTube</h3>
      {!isDesktop ? (
        <div className="empty-hint">Uploading to YouTube works in the desktop app.</div>
      ) : s?.connected ? (
        <div className="row">
          <span className="with-icon">
            <Icon name="check" size={16} /> Connected. Finished videos can go straight to your channel.
          </span>
          <Btn label="Disconnect" kind="danger" disabled={busy} onClick={() => run(youtube.disconnect, "YouTube disconnected")} />
        </div>
      ) : (
        <>
          <p className="hint">Upload finished videos straight to your channel. Google asks each app owner for their own key, so this takes a few minutes, once:</p>
          <ol className="setup-steps">
            <li>
              In{" "}
              <button type="button" className="linkish" onClick={() => openExternal("https://console.cloud.google.com/apis/library/youtube.googleapis.com")}>
                Google Cloud
              </button>
              , make a project and enable <b>YouTube Data API v3</b>.
            </li>
            <li>Set up the consent screen and add your own Google account as a test user.</li>
            <li>
              Under{" "}
              <button type="button" className="linkish" onClick={() => openExternal("https://console.cloud.google.com/apis/credentials")}>
                Credentials
              </button>
              , create an <b>OAuth client ID</b> of type <b>Desktop app</b>, and paste its two values here.
            </li>
          </ol>
          <div className="api-grid">
            <label className="field-label" htmlFor="yt-id">
              Client ID
            </label>
            <input id="yt-id" className="text-field" value={id} placeholder={s?.clientId || "…apps.googleusercontent.com"} onChange={(e) => setId(e.target.value)} />
            <label className="field-label" htmlFor="yt-secret">
              Client secret
            </label>
            <input id="yt-secret" className="text-field" type="password" value={secret} placeholder={s?.configured ? "Saved" : ""} onChange={(e) => setSecret(e.target.value)} />
          </div>
          <div className="row">
            <Btn
              kind="primary"
              label={busy ? "Waiting for your browser…" : "Connect YouTube"}
              disabled={busy || (!s?.configured && !(id.trim() && secret.trim()))}
              onClick={() =>
                run(async () => {
                  if (id.trim() && secret.trim()) await youtube.configure(id.trim(), secret.trim());
                  return youtube.connect();
                }, "YouTube connected")
              }
            />
          </div>
          <p className="hint">Your browser opens for the sign-in. The key and sign-in stay on this computer, in a file only you can read.</p>
        </>
      )}
      {error && <pre className="error-box">{error}</pre>}
    </section>
  );
}

interface ApiInfo {
  enabled: boolean;
  apiKey: string;
  port: number;
  baseUrl: string;
  controlFile: string;
  version: string;
}

const DOCS = "https://github.com/alfredang/LahLahVideo/blob/main/docs/API.md";

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export function SettingsDialog() {
  const [info, setInfo] = useState<ApiInfo | null>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (isDesktop) call<ApiInfo>("api_info").then(setInfo).catch(() => setInfo(null));
  }, []);
  const copy = async (text: string, what: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    toast(`${what} copied`, "ok");
  };
  return (
    <Modal title="Settings" onClose={() => setUI({ settingsOpen: false })} wide>
      <Appearance />
      <Updates />
      <YoutubeSettings />
      <SocialSettings />
      <section className="settings-section">
        <h3>API</h3>
        <p className="hint">
          Let the AI panel, Claude (through the LahLah Video MCP server), LahLah Voice or your own scripts drive this window. It listens on this computer only (127.0.0.1); nothing on your network or the internet can reach it, and every call needs the key below.
        </p>
        {!isDesktop ? (
          <div className="empty-hint">The API runs in the desktop app.</div>
        ) : !info ? (
          <div className="empty-hint">Starting the API…</div>
        ) : (
          <div className="api-grid">
            <span className="field-label">Allow API control</span>
            <label className="switch" title="Off: the API answers 403 and control.json is removed">
              <input
                type="checkbox"
                checked={info.enabled}
                onChange={async (e) => setInfo(await call<ApiInfo>("api_set_enabled", { enabled: e.target.checked }))}
              />
              <span>{info.enabled ? "On" : "Off"}</span>
            </label>
            <span className="field-label">API key</span>
            <div className="row">
              <code className="key">{show ? info.apiKey : `${info.apiKey.slice(0, 8)}${"•".repeat(24)}`}</code>
              <Btn label={show ? "Hide" : "Show"} onClick={() => setShow(!show)} />
              <Btn label="Copy" onClick={() => copy(info.apiKey, "API key")} />
              <Btn
                label="Regenerate"
                kind="danger"
                tip="Make a new key. Scripts using the old one stop working; the MCP server picks up the new one by itself."
                onClick={async () => {
                  setInfo(await call<ApiInfo>("api_regenerate_key"));
                  toast("New API key made", "ok");
                }}
              />
            </div>
            <span className="field-label">Base URL</span>
            <div className="row">
              <code>{info.baseUrl}</code>
              <Btn label="Copy" onClick={() => copy(info.baseUrl, "Base URL")} />
            </div>
            <span className="field-label">For tools</span>
            <p className="hint">
              The port changes each launch. Tools read it and the key from <code>{info.controlFile}</code> (only your user account can read it).
            </p>
            <span className="field-label">Docs</span>
            <div className="row">
              <Btn label="API reference" icon="link" onClick={() => openExternal(DOCS)} />
              <Btn label="OpenAPI JSON" icon="link" onClick={() => openExternal(`${info.baseUrl}/openapi.json`)} />
            </div>
          </div>
        )}
      </section>
      <section className="settings-section">
        <h3>Use LahLah Video from Claude</h3>
        <p className="hint">
          Install the LahLah Video extension in Claude Desktop (double-click <code>lahlah-video.mcpb</code> from the latest release), or in Claude Code run{" "}
          <code>claude mcp add lahlah-video -- npx -y https://github.com/alfredang/LahLahVideo/releases/latest/download/lahlah-video-mcp.tgz</code>. Then ask Claude to open your hand-off, add a crossfade and export for TikTok.
        </p>
      </section>
    </Modal>
  );
}
