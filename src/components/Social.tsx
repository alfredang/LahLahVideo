// Post one finished video to YouTube, Instagram and TikTok through the user's own social media
// software. This is the only place that can publish: from the button under the full summary.
import { useEffect, useRef, useState } from "react";
import { baseName, isDesktop, openExternal } from "../lib/platform";
import { setUI } from "../lib/store";
import { toast } from "../lib/toast";
import { keepKey, listNames, Network, networkName, NETWORKS, newPostKey, notReady, PostResult, socialpost, SocialStatus, SOCIAL_NAME } from "../lib/socialpost";
import { CheckItem, countChecks } from "../lib/quality";
import { CheckSummary } from "./Check";
import { Btn, Icon, Seg } from "./ui";

const message = (e: unknown) => String((e as Error)?.message ?? e);
const CHOICE = "lahlah.social";

export interface SocialChoice {
  status: SocialStatus | null;
  profiles: string[];
  profile: string;
  networks: Network[];
  /** Local date and time from the picker; undefined = post now. */
  when?: string;
  problem: string;
  set: (patch: { profile?: string; networks?: Network[]; when?: string | undefined }) => void;
}

/** What was chosen last time is remembered here; the key and address never reach the page's storage. */
export function useSocial(active: boolean): SocialChoice {
  const [status, setStatus] = useState<SocialStatus | null>(null);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [problem, setProblem] = useState("");
  const [pick, setPick] = useState<{ profile: string; networks: Network[]; when?: string }>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(CHOICE) ?? "{}");
      return { profile: s.profile ?? "", networks: NETWORKS.map((n) => n.id).filter((id) => (s.networks ?? NETWORKS.map((n) => n.id)).includes(id)) };
    } catch {
      return { profile: "", networks: NETWORKS.map((n) => n.id) };
    }
  });
  useEffect(() => {
    if (!active || !isDesktop) return;
    let live = true;
    (async () => {
      const s = await socialpost.status();
      if (!live) return;
      setStatus(s);
      if (!s?.configured) return;
      const list = await socialpost.profiles();
      if (!live) return;
      setProfiles(list);
      setProblem(list.length ? "" : `${SOCIAL_NAME} has no profiles yet. Make one there and connect your accounts to it.`);
      setPick((p) => ({ ...p, profile: list.includes(p.profile) ? p.profile : (list[0] ?? "") }));
    })().catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [active]);
  const set: SocialChoice["set"] = (patch) => {
    const next = { ...pick, ...patch };
    setPick(next);
    localStorage.setItem(CHOICE, JSON.stringify({ profile: next.profile, networks: next.networks }));
  };
  return { status, profiles, problem, ...pick, set };
}

export function SocialFields({ s }: { s: SocialChoice }) {
  if (!s.status?.configured) {
    return (
      <div className="share-note">
        <span>
          {isDesktop
            ? `${SOCIAL_NAME} is a separate program that posts to all three for you. Add your key once.`
            : `Posting through ${SOCIAL_NAME} works in the desktop app.`}
        </span>
        {isDesktop && <Btn label="Set up" onClick={() => setUI({ exportOpen: false, exportPreset: undefined, settingsOpen: true })} />}
      </div>
    );
  }
  return (
    <>
      <div className="export-grid">
        <span className="field-label">Post to</span>
        <div className="net-ticks">
          {NETWORKS.map((n) => (
            <label key={n.id} className="check">
              <input type="checkbox" checked={s.networks.includes(n.id)} onChange={(e) => s.set({ networks: NETWORKS.map((x) => x.id).filter((id) => (id === n.id ? e.target.checked : s.networks.includes(id))) })} />
              {n.label}
            </label>
          ))}
        </div>
        <label className="field-label" htmlFor="sp-profile">
          Profile
        </label>
        <select id="sp-profile" value={s.profile} disabled={!s.profiles.length} onChange={(e) => s.set({ profile: e.target.value })}>
          {!s.profiles.length && <option value="">{s.problem ? "None" : "Loading…"}</option>}
          {s.profiles.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <span className="field-label">When</span>
        <div className="row">
          <Seg value={s.when === undefined ? "now" : "later"} onChange={(v) => s.set({ when: v === "now" ? undefined : "" })} options={[{ id: "now", label: "Now" }, { id: "later", label: "Later" }]} />
          {s.when !== undefined && <input type="datetime-local" className="text-field when" aria-label="Day and time" value={s.when} onChange={(e) => s.set({ when: e.target.value })} />}
        </div>
      </div>
      {s.problem && <pre className="error-box">{s.problem}</pre>}
    </>
  );
}

/** "Post anyway", shown before a video with things to fix goes public. */
export function FixFirst({ checks, agreed, onAgree }: { checks: CheckItem[]; agreed: boolean; onAgree: (v: boolean) => void }) {
  const n = countChecks(checks).fix;
  if (!n) return null;
  return (
    <label className="check fix-first">
      <input type="checkbox" checked={agreed} onChange={(e) => onAgree(e.target.checked)} />
      The check found {n} {n === 1 ? "thing" : "things"} to fix. Publish it anyway.
    </label>
  );
}

const STATE_WORD = { posted: "Posted", failed: "Not posted", waiting: "Sending…", scheduled: "Scheduled" };

/** Exactly what goes where, then one button. Nothing is sent before that button is pressed. */
export function SocialReview(p: { file: string; title: string; caption: string; choice: SocialChoice; checks: CheckItem[]; onBusy: (b: boolean) => void; onBack: () => void; onSeeCheck: () => void; onClose: () => void }) {
  const { profile, when } = p.choice;
  const [todo, setTodo] = useState<Network[]>(p.choice.networks);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<PostResult | null>(null);
  const [done, setDone] = useState<PostResult["networks"]>([]);
  const key = useRef(newPostKey());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const take = (r: PostResult) => {
    if (!alive.current) return;
    setResult(r);
    if (!r.networks.length) return;
    setDone((old) => [...old.filter((n) => !r.networks.some((x) => x.id === n.id)), ...r.networks]);
    // Only the networks that said no are tried again, as a new post.
    if (r.state === "done") setTodo(r.networks.filter((n) => n.state === "failed").map((n) => n.id as Network));
  };

  // Slow networks (TikTok above all) finish after the first answer, so keep asking for a while.
  const waitingFor = result?.state === "waiting" ? result.requestId : undefined;
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!waitingFor || asked >= 60) return;
    const t = setTimeout(async () => {
      const r = await socialpost.result(waitingFor).catch(() => null);
      if (r) take(r);
      if (alive.current) setAsked((n) => n + 1);
    }, 5000);
    return () => clearTimeout(t);
  }, [waitingFor, asked]);

  const problem = result ? null : notReady({ title: p.title, profile, networks: todo, when });
  const send = async () => {
    if (result && !keepKey(result)) key.current = newPostKey();
    setSending(true);
    p.onBusy(true);
    setProgress(0);
    setAsked(0);
    try {
      const request = { path: p.file, title: p.title.trim(), description: p.caption.trim(), profile, networks: todo, key: key.current, ...(when ? { scheduled: new Date(when).toISOString() } : {}) };
      take(await socialpost.publish(request, (f) => alive.current && setProgress(f)));
    } catch (e) {
      // Refused on this computer, before anything was sent.
      take({ state: "refused", message: message(e), networks: [] });
    }
    p.onBusy(false);
    if (alive.current) setSending(false);
  };

  const names = listNames(todo);
  const failed = result?.state === "done" && todo.length > 0;
  const label = result
    ? failed
      ? `Try ${names} again`
      : "Try again"
    : when
      ? `Schedule for ${names}`
      : `Publish to ${names}`;
  const canSend = !result || failed || result.state === "refused" || result.state === "unknown";
  return (
    <div className="review">
      <h3>{result ? "How it went" : "Check this, then publish"}</h3>
      <dl>
        <dt>File</dt>
        <dd title={p.file}>{baseName(p.file)}</dd>
        <dt>Title</dt>
        <dd>{p.title.trim()}</dd>
        <dt>Caption</dt>
        <dd className="review-caption">{p.caption.trim() || "None"}</dd>
        <dt>Profile</dt>
        <dd>
          {profile} <small>in {SOCIAL_NAME}</small>
        </dd>
        <dt>Networks</dt>
        <dd>{listNames(p.choice.networks)}</dd>
        <dt>When</dt>
        <dd>{when ? new Date(when).toLocaleString([], { dateStyle: "full", timeStyle: "short" }) : "Now, as soon as you press the button"}</dd>
      </dl>
      {!result && (
        <>
          <p className="public-note">
            <Icon name="eye" size={17} />
            <span>
              <b>This is public.</b> Anyone can see it {when ? "from that time" : "straight away"}. Taking it down means deleting it on each network yourself.
            </span>
          </p>
          <div className="export-check">
            <CheckSummary items={p.checks} />
            <Btn label="See the check" tip="Close this and open the quality check" onClick={p.onSeeCheck} />
          </div>
          <FixFirst checks={p.checks} agreed={agreed} onAgree={setAgreed} />
        </>
      )}
      {sending && (
        <div className="progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div className="bar" style={{ width: `${Math.round(progress * 100)}%` }} />
          <span>{progress < 1 ? `Sending to ${SOCIAL_NAME} ${Math.round(progress * 100)}%` : `${SOCIAL_NAME} is posting it. This can take a few minutes.`}</span>
        </div>
      )}
      {result && !sending && (
        <p className={`review-result ${result.state}`} role="status">
          {result.message}
          {result.state === "unknown" && " It may already be public. Trying again is safe: the same video is not posted twice."}
        </p>
      )}
      {done.length > 0 && (
        <ul className="net-results">
          {done.map((n) => (
            <li key={n.id} className={n.state}>
              <Icon name={n.state === "failed" ? "alert" : n.state === "posted" ? "check" : "loop"} size={16} />
              <b>{networkName(n.id)}</b>
              <span>{n.error ?? STATE_WORD[n.state]}</span>
              {n.url && <Btn icon="link" label="Open" tip={`Open it on ${networkName(n.id)}`} onClick={() => openExternal(n.url!)} />}
            </li>
          ))}
        </ul>
      )}
      <div className="export-foot">
        {problem && <span className="hint warn">{problem}</span>}
        <span className="tl-grow" />
        {sending ? (
          progress < 1 && <Btn kind="danger" label="Cancel" onClick={() => void socialpost.cancel()} />
        ) : (
          <>
            {result ? <Btn label="Done" onClick={p.onClose} /> : <Btn label="Not now" tip="Keep the file and go back" onClick={p.onBack} />}
            {canSend && <Btn kind="cta" big icon={result ? "loop" : "export"} label={label} disabled={!!problem || (!result && !agreed && countChecks(p.checks).fix > 0)} onClick={() => void send()} />}
          </>
        )}
      </div>
    </div>
  );
}

export function SocialSettings() {
  const [s, set] = useState<SocialStatus | null>(null);
  const [url, setUrl] = useState("");
  const [apiKey, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const show = (next: SocialStatus | null) => {
    set(next);
    setUrl(next?.baseUrl ?? "");
  };
  useEffect(() => {
    if (isDesktop) socialpost.status().then(show).catch((e) => setError(message(e)));
  }, []);
  const run = async (fn: () => Promise<SocialStatus>, ok: string) => {
    setBusy(true);
    setError("");
    try {
      show(await fn());
      setKey("");
      toast(ok, "ok");
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  return (
    <section className="settings-section">
      <h3>{SOCIAL_NAME}</h3>
      {!isDesktop ? (
        <div className="empty-hint">Posting through {SOCIAL_NAME} works in the desktop app.</div>
      ) : (
        <>
          <p className="hint">Post a finished video to YouTube, Instagram and TikTok in one go. You need an account on a {SOCIAL_NAME} server, with your networks connected there. LahLah always shows you what goes where and waits for your click.</p>
          <div className="api-grid">
            <label className="field-label" htmlFor="sp-url">
              Address
            </label>
            <input id="sp-url" className="text-field" value={url} placeholder={s?.baseUrl} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
            <label className="field-label" htmlFor="sp-key">
              API key
            </label>
            <input id="sp-key" className="text-field" type="password" autoComplete="off" value={apiKey} placeholder={s?.configured ? "Saved" : "Paste your key"} onChange={(e) => setKey(e.target.value)} />
          </div>
          <div className="row">
            <Btn kind="primary" label={busy ? "Checking…" : "Save and check"} disabled={busy || (!apiKey.trim() && !s?.configured)} onClick={() => run(() => socialpost.configure(url.trim(), apiKey.trim()), `${SOCIAL_NAME} connected`)} />
            {s?.configured && <Btn kind="danger" label="Remove the key" disabled={busy} onClick={() => run(socialpost.forget, "Key removed")} />}
            {s?.configured && (
              <span className="with-icon">
                <Icon name="check" size={16} /> Connected
              </span>
            )}
          </div>
          <p className="hint">The key stays on this computer, in a file only you can read, and is sent only to this address.</p>
        </>
      )}
      {error && <pre className="error-box">{error}</pre>}
    </section>
  );
}
