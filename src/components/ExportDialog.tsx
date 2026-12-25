import { useEffect, useRef, useState } from "react";
import { apply, openCheck, project, setUI, useStore } from "../lib/store";
import { useCheck } from "../lib/check";
import { outputSize } from "../export/ffmpeg";
import { ExportJob, startExport } from "../export/run";
import { defaultExportDir, fileExists, isDesktop, joinPath, openExternal, pickSavePath, reveal } from "../lib/platform";
import { fmtTime, setAspect, totalDuration } from "../lib/project";
import { safeFileName } from "../lib/projectio";
import { DESTINATIONS, DestId, hashtags, isYoutube, Privacy, youtubeTitle } from "../lib/social";
import { useYoutube, youtube } from "../lib/youtube";
import { notReady } from "../lib/socialpost";
import { toast } from "../lib/toast";
import { saveProject } from "../actions";
import { countChecks } from "../lib/quality";
import { CheckSummary } from "./Check";
import { FixFirst, SocialFields, SocialReview, useSocial } from "./Social";
import { Btn, Icon, Modal, Seg } from "./ui";

type Quality = "720p" | "1080p" | "4k";
/** "review" is the summary someone reads before a video is posted to several networks. */
type Stage = "idle" | "export" | "upload" | "review" | "done";

const DEST_ICON: Record<DestId, string> = { mp4: "import", youtube: "play", shorts: "play", tiktok: "music", reels: "film", social: "export" };
const message = (e: unknown) => String((e as Error)?.message ?? e);

export function ExportDialog() {
  const p = useStore((s) => s.project);
  const ui = useStore((s) => s.ui);
  const [dest, setDest] = useState<DestId>(ui.exportPreset ?? "mp4");
  const [quality, setQuality] = useState<Quality>(ui.exportQuality ?? "1080p");
  const [fps, setFps] = useState(p.fps);
  const [name, setName] = useState(safeFileName(p.name));
  const [dir, setDir] = useState("");
  const [title, setTitle] = useState(p.name);
  const [caption, setCaption] = useState("");
  const [privacy, setPrivacy] = useState<Privacy>("private");
  const [kids, setKids] = useState(false);
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState(0);
  const [file, setFile] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [yt, setYt] = useYoutube();
  const [connecting, setConnecting] = useState(false);
  const job = useRef<ExportJob | null>(null);
  const cancelled = useRef(false);
  const [posting, setPosting] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const busy = stage === "export" || stage === "upload" || posting;

  const d = DESTINATIONS.find((x) => x.id === dest)!;
  const toYoutube = isYoutube(dest);
  const direct = toYoutube && !!yt?.connected;
  const toSocial = dest === "social";
  const social = useSocial(toSocial);
  const size = outputSize(p, quality);
  const total = totalDuration(p);
  const checks = useCheck();

  const close = () => {
    if (busy) return;
    setUI({ exportOpen: false, exportPreset: undefined, exportQuality: undefined, exportNow: false });
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);

  useEffect(() => {
    if (isDesktop) defaultExportDir().then(setDir).catch(() => setDir(""));
  }, []);

  // "export for TikTok now" starts as soon as the save folder is known. It only makes the file:
  // publishing always takes a press of the button here.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!ui.exportNow || autoStarted.current || !dir) return;
    autoStarted.current = true;
    setUI({ exportNow: false });
    void go(true);
  }, [ui.exportNow, dir]);

  const pick = (id: DestId) => {
    setDest(id);
    setStage("idle");
    setError(null);
    setFile(null);
    setLink(null);
    const aspect = DESTINATIONS.find((x) => x.id === id)!.aspect;
    if (aspect && aspect !== project().aspect) {
      apply((q) => setAspect(q, aspect));
      toast(`Canvas changed to ${aspect}. Undo changes it back.`, "info", 4000);
    }
  };

  const copyCaption = async () => {
    const ok = await navigator.clipboard.writeText(caption).then(
      () => true,
      () => false,
    );
    toast(ok ? "Caption copied" : "Could not copy. Select the caption and copy it yourself.", ok ? "ok" : "error");
  };

  const upload = async (path: string) => {
    setError(null);
    setStage("upload");
    setProgress(0);
    try {
      const r = await youtube.upload({ path, title: youtubeTitle(title), description: caption, tags: hashtags(caption), privacy, madeForKids: kids }, setProgress);
      setLink(r.url);
    } catch (e) {
      setError(message(e));
    }
    setStage("done");
  };

  const handOff = async (path: string) => {
    await reveal(path).catch(() => undefined);
    if (d.page) await openExternal(d.page);
  };

  const go = async (fileOnly = false) => {
    setError(null);
    setFile(null);
    setLink(null);
    cancelled.current = false;
    // Copied now, while the click still allows it; the export takes a while.
    if (!fileOnly && d.page && !direct && caption.trim()) await navigator.clipboard.writeText(caption).catch(() => undefined);
    let out = dir ? await joinPath(dir, `${safeFileName(name)}.mp4`) : "";
    if (!out) {
      const chosen = await pickSavePath(`${safeFileName(name)}.mp4`, "mp4");
      if (!chosen) return;
      out = chosen;
    } else if (!fileOnly && (await fileExists(out).catch(() => false)) && !window.confirm(`${safeFileName(name)}.mp4 is already in that folder. Replace it?`)) return;
    setStage("export");
    setProgress(0);
    try {
      job.current = await startExport(project(), { ...size, fps, output: out }, setProgress);
      const r = await job.current.done;
      job.current = null;
      if (!r.ok) {
        if (!cancelled.current) setError(r.error ?? "Export failed");
        setStage("idle");
        return;
      }
      setFile(r.output);
      if (!fileOnly && direct) return await upload(r.output);
      if (!fileOnly && toSocial) return setStage("review");
      setStage("done");
      if (!fileOnly && d.page) await handOff(r.output);
    } catch (e) {
      job.current = null;
      setError(message(e));
      setStage("idle");
    }
  };

  const cancel = () => {
    cancelled.current = true;
    if (stage === "upload") void youtube.cancel();
    else job.current?.cancel();
  };

  const connect = async () => {
    setConnecting(true);
    setError(null);
    try {
      setYt(await youtube.connect());
    } catch (e) {
      setError(message(e));
    }
    setConnecting(false);
  };

  const notYet = toSocial ? (!social.status?.configured ? "" : notReady({ ...social, title })) : null;
  // The MP4 on its own is never held back; only going public is.
  const hold = direct && !agreed && countChecks(checks).fix > 0;
  const seeCheck = () => (close(), openCheck());
  const action = toSocial ? "Export and review" : !d.site ? "Export MP4" : direct ? "Export and upload" : `Export and open ${d.site}`;

  return (
    <Modal title="Export and share" onClose={close} wide>
      {total <= 0 ? (
        <p>The timeline is empty. Import a clip first.</p>
      ) : stage === "review" && file ? (
        <SocialReview file={file} title={title} caption={caption} choice={social} checks={checks} onBusy={setPosting} onBack={() => setStage("done")} onSeeCheck={seeCheck} onClose={close} />
      ) : (
        <>
          <div className="dest-cards" role="radiogroup" aria-label="Where the video goes">
            {DESTINATIONS.map((x) => (
              <button type="button" role="radio" aria-checked={dest === x.id} key={x.id} className={`${dest === x.id ? "on" : ""} ${x.id}`} onClick={() => pick(x.id)} disabled={busy}>
                <span className="dest-icon">
                  <Icon name={DEST_ICON[x.id]} size={20} />
                </span>
                <b>{x.label}</b>
                <small>{x.hint}</small>
              </button>
            ))}
          </div>

          <fieldset className="export-form" disabled={busy}>
            {(d.site || toSocial) && (
              <div className="export-grid">
                {(toYoutube || toSocial) && (
                  <>
                    <label className="field-label" htmlFor="ex-title">
                      Title
                    </label>
                    <input id="ex-title" className="text-field" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
                  </>
                )}
                <label className="field-label" htmlFor="ex-caption">
                  {toYoutube ? "Description" : "Caption"}
                </label>
                <textarea id="ex-caption" className="text-input" rows={3} value={caption} placeholder="Say what the video is about. Add #hashtags if you like." onChange={(e) => setCaption(e.target.value)} />
                {direct && (
                  <>
                    <span className="field-label">Who can watch</span>
                    <Seg<Privacy>
                      value={privacy}
                      onChange={setPrivacy}
                      options={[
                        { id: "private", label: "Private", tip: "Only you" },
                        { id: "unlisted", label: "Unlisted", tip: "Anyone with the link" },
                        { id: "public", label: "Public", tip: "Everyone" },
                      ]}
                    />
                    <span className="field-label">Made for kids</span>
                    <Seg value={kids ? "yes" : "no"} onChange={(v) => setKids(v === "yes")} options={[{ id: "no", label: "No" }, { id: "yes", label: "Yes" }]} />
                  </>
                )}
              </div>
            )}
            {toSocial && <SocialFields s={social} />}
            {isDesktop && toYoutube && yt && !yt.connected && (
              <div className="share-note">
                <span>{yt.configured ? "Sign in once to upload straight from here." : "Want to upload straight from here? Connect your YouTube channel once."}</span>
                {yt.configured ? <Btn label={connecting ? "Waiting for your browser…" : "Connect YouTube"} disabled={connecting} onClick={connect} /> : <Btn label="Set up" onClick={() => (close(), setUI({ settingsOpen: true }))} />}
              </div>
            )}
            {d.site && !direct && (
              <p className="hint">
                LahLah makes the MP4, copies your {toYoutube ? "description" : "caption"}, opens {d.site} and shows you the file. {d.steps}
              </p>
            )}
            <div className="export-grid">
              <span className="field-label">Quality</span>
              <Seg<Quality>
                value={quality}
                onChange={setQuality}
                options={[
                  { id: "720p", label: "720p", tip: "Smaller file, quick to upload" },
                  { id: "1080p", label: "1080p", tip: "Best for most videos" },
                  { id: "4k", label: "4K", tip: "Largest file, slow to export" },
                ]}
              />
              <span className="field-label">Frame rate</span>
              <Seg value={String(fps)} onChange={(v) => setFps(Number(v))} options={["24", "25", "30", "50", "60"].map((f) => ({ id: f, label: f }))} />
              <label className="field-label" htmlFor="ex-name">
                File name
              </label>
              <input id="ex-name" className="text-field" value={name} onChange={(e) => setName(e.target.value)} />
              {isDesktop && (
                <>
                  <span className="field-label">Save to</span>
                  <div className="row">
                    <code className="path" title={dir}>
                      {dir || "Ask me where"}
                    </code>
                    <Btn
                      label="Change"
                      onClick={async () => {
                        const chosen = await pickSavePath(dir ? await joinPath(dir, `${safeFileName(name)}.mp4`) : `${safeFileName(name)}.mp4`, "mp4");
                        if (chosen) {
                          setDir(chosen.replace(/[\\/][^\\/]*$/, ""));
                          setName(chosen.replace(/^.*[\\/]/, "").replace(/\.mp4$/i, ""));
                        }
                      }}
                    />
                  </div>
                </>
              )}
            </div>
          </fieldset>

          {busy && (
            <div className="progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className="bar" style={{ width: `${Math.round(progress * 100)}%` }} />
              <span>
                {stage === "upload" ? "Uploading to YouTube" : "Exporting"} {Math.round(progress * 100)}%
              </span>
            </div>
          )}
          {error && <pre className="error-box">{error}</pre>}
          {stage === "done" && file && !error && (
            <div className="done-box" role="status">
              <Icon name="check" size={18} />
              <span>{link ? `Uploaded to YouTube as ${privacy}.` : d.site ? `Your video is ready. ${d.steps}` : "Your video is ready."}</span>
            </div>
          )}
          {!isDesktop && (
            <div className="share-note">
              <span>Exporting needs the LahLah Video desktop app. Save this project here, then open it in the app.</span>
              <Btn icon="save" label="Save project" onClick={() => saveProject()} />
              <Btn icon="link" label="Get the app" onClick={() => openExternal("https://github.com/alfredang/LahLahVideo#1-minute-install")} />
            </div>
          )}
          {!busy && stage !== "done" && (
            <div className="export-check">
              <CheckSummary items={checks} />
              <Btn label="See the check" tip="Close this and open the quality check" onClick={seeCheck} />
            </div>
          )}
          {!busy && stage !== "done" && direct && <FixFirst checks={checks} agreed={agreed} onAgree={setAgreed} />}
          <div className="export-foot">
            <span className="hint">
              {size.width} × {size.height} · {fps} fps · {fmtTime(total)} · MP4
            </span>
            {notYet && stage === "idle" && <span className="hint warn">{notYet}</span>}
            <span className="tl-grow" />
            {busy ? (
              <Btn kind="danger" label="Cancel" onClick={cancel} />
            ) : stage === "done" && file ? (
              <>
                <Btn icon="folder" label="Show file" onClick={() => reveal(file)} />
                {link && <Btn kind="primary" icon="link" label="Watch on YouTube" onClick={() => openExternal(link)} />}
                {error && direct && <Btn kind="primary" label="Try the upload again" onClick={() => upload(file)} />}
                {d.page && !link && !direct && caption.trim() && <Btn label="Copy caption" onClick={copyCaption} />}
                {d.page && !link && <Btn kind={direct ? "plain" : "primary"} icon="link" label={`Open ${d.site}`} onClick={() => handOff(file)} />}
                {toSocial && <Btn kind="primary" label="Review and publish" onClick={() => setStage("review")} />}
                <Btn label="Done" onClick={close} />
              </>
            ) : (
              <Btn kind="cta" big icon="export" label={action} disabled={!isDesktop || connecting || hold || notYet !== null} onClick={() => go()} />
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
