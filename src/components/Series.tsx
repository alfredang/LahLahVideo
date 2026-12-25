// The panels that turn clips into a finished series: Episodes, Cover and End credits.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  addEpisodeDialog,
  clearEpisodes,
  coverForm,
  CoverForm,
  creditsForm,
  CreditsForm,
  dropCover,
  dropCredits,
  frameHere,
  pickPicture,
  placeCover,
  placeCredits,
  playEpisodes,
  rememberForm,
  removeEpisode,
  renameEpisode,
  saveCover,
  savePlaylist,
  setSeries,
  shiftEpisode,
  sortByNumber,
  stitch,
  useSeries,
} from "../series";
import { coverClip, creditsClip } from "../lib/bookends";
import { AI_LINE, CoverPosition, creditsSeconds, drawCover, drawCredits, hasCredits } from "../lib/cards";
import { episodesLength, mixedNotes, sortEpisodes } from "../lib/episodes";
import { isDesktop } from "../lib/platform";
import { fmtTime } from "../lib/project";
import { openCheck, setUI, useStore } from "../lib/store";
import { toast } from "../lib/toast";
import { ASPECTS } from "../lib/types";
import { Btn, Icon, Modal, Seg, Slider } from "./ui";

const secs = (v: number) => `${v.toFixed(1)}s`;

// ---------------- episodes ----------------

/** Drag a row by its handle. Pointer events, because the desktop window's file drop blocks HTML5 drags on Windows. */
function startRowDrag(e: React.PointerEvent, id: string) {
  if (e.button !== 0) return;
  e.preventDefault();
  const list = (e.currentTarget as HTMLElement).closest("ol")!;
  const move = (ev: PointerEvent) => {
    const rows = [...list.children] as HTMLElement[];
    const from = rows.findIndex((r) => r.dataset.id === id);
    const to = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return ev.clientY >= b.top && ev.clientY < b.bottom;
    });
    // Swap only once the pointer is past the middle of the other row, so rows of any height do not flicker.
    if (to < 0 || to === from) return;
    const b = rows[to].getBoundingClientRect();
    const past = to > from ? ev.clientY > b.top + b.height / 2 : ev.clientY < b.top + b.height / 2;
    if (past) shiftEpisode(from, to);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    document.body.classList.remove("dragging-row");
  };
  document.body.classList.add("dragging-row");
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

export function EpisodesTab() {
  const s = useSeries((x) => x);
  const list = s.episodes;
  const hasClips = useStore((x) => x.project.clips.length > 0);
  const inOrder = sortEpisodes(list).every((e, i) => e === list[i]);
  const title = (
    <>
      <label className="field-label" htmlFor="series-title">
        Series title
      </label>
      <input id="series-title" className="text-field" value={s.title} placeholder="The Last Cup" onChange={(e) => setSeries({ title: e.target.value })} />
    </>
  );
  if (!list.length) {
    return (
      <div className="tab episodes">
        <p className="hint">Put finished episodes in order, then join them into one video or save them as a playlist.</p>
        <button type="button" className="drop-zone wide" disabled={!!s.busy} onClick={() => void addEpisodeDialog()}>
          <Icon name="film" size={28} />
          <b>{s.busy || "Add episodes"}</b>
          <span>{isDesktop ? "MP4 videos, LahLah projects or a playlist" : "MP4 videos"}</span>
        </button>
        <p className="hint">The number in each file name sets the order: ep01, ep02, ep03.</p>
        {hasClips && <FinishRow />}
      </div>
    );
  }
  return (
    <div className="tab episodes">
      <div className="media-toolbar">
        <Btn icon="plus" label="Add episodes" kind="primary" disabled={!!s.busy} onClick={() => void addEpisodeDialog()} />
        <span className="crumb">
          {list.length} · {fmtTime(episodesLength(list))}
        </span>
        <button type="button" className="mini" title="Remove every episode from the list. The files stay where they are." aria-label="Clear the list" onClick={clearEpisodes}>
          <Icon name="trash" size={15} />
        </button>
      </div>
      <ol className="ep-list">
        {list.map((e, i) => (
          <li key={e.id} data-id={e.id}>
            <span className="ep-grip" title="Drag to change the order" onPointerDown={(ev) => startRowDrag(ev, e.id)}>
              {i + 1}
            </span>
            <button type="button" className="ep-thumb" style={e.media.thumb ? { backgroundImage: `url("${e.media.thumb}")` } : undefined} title={`Play from here\n${e.media.name}`} aria-label={`Play from ${e.name}`} onClick={() => playEpisodes(i)}>
              <Icon name="play" size={13} />
            </button>
            <span className="ep-name">
              <input value={e.name} aria-label={`Name of episode ${i + 1}`} title={e.name} onChange={(ev) => renameEpisode(e.id, ev.target.value)} />
              <small>{fmtTime(e.media.duration)}</small>
            </span>
            <span className="ep-tools">
              <button type="button" className="mini" title="Move up" aria-label={`Move ${e.name} up`} disabled={!i} onClick={() => shiftEpisode(i, i - 1)}>
                <Icon name="chevron" size={14} />
              </button>
              <button type="button" className="mini" title="Move down" aria-label={`Move ${e.name} down`} disabled={i === list.length - 1} onClick={() => shiftEpisode(i, i + 1)}>
                <Icon name="chevron" size={14} />
              </button>
              <button type="button" className="mini" title="Take off the list" aria-label={`Take ${e.name} off the list`} onClick={() => removeEpisode(e.id)}>
                <Icon name="x" size={13} />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {!inOrder && (
        <button type="button" className="linkish" onClick={sortByNumber}>
          Sort by episode number
        </button>
      )}
      {mixedNotes(list).map((n) => (
        <p className="hint" key={n}>
          {n}
        </p>
      ))}
      {title}
      <label className="check">
        <input type="checkbox" checked={s.cards} onChange={(e) => setSeries({ cards: e.target.checked })} />
        Title card before each episode
      </label>
      {s.cards && <Slider label="Card length" value={s.cardSeconds} min={1} max={4} step={0.5} onChange={(v) => setSeries({ cardSeconds: v })} format={secs} reset={2} />}
      <Btn big kind="primary" icon="film" className="wide" label={s.busy || "Join into one video"} tip={s.busy || "Put every episode on the timeline of a new project. Undo brings this project back."} disabled={!!s.busy} onClick={() => void stitch()} />
      <Btn icon="play" className="wide" label="Play in order" tip="Watch the episodes one after another, without joining them" onClick={() => playEpisodes()} />
      <Btn icon="folder" className="wide" label="Save as a playlist" tip={isDesktop ? "A folder of numbered MP4s with an .m3u8 playlist beside them" : "Needs the desktop app"} disabled={!!s.busy || !isDesktop} onClick={() => void savePlaylist()} />
      {hasClips && <FinishRow />}
    </div>
  );
}

/** The last steps, one press away from where the episodes are joined. */
function FinishRow() {
  const go = (label: string, icon: string, run: () => void) => (
    <button type="button" onClick={run}>
      <Icon name={icon} size={17} />
      {label}
    </button>
  );
  return (
    <>
      <h4>Finish this video</h4>
      <div className="finish">
        {go("Cover", "media", () => setUI({ leftTab: "cover" }))}
        {go("Text", "text", () => setUI({ leftTab: "text" }))}
        {go("Captions", "captions", () => setUI({ leftTab: "captions" }))}
        {go("Credits", "list", () => setUI({ leftTab: "credits" }))}
        {go("Check", "checklist", openCheck)}
        {go("Export", "export", () => setUI({ exportOpen: true }))}
      </div>
    </>
  );
}

/** Plays the list as a playlist: the next episode starts by itself. */
export function EpisodePlayer() {
  const at = useSeries((s) => s.playing);
  const list = useSeries((s) => s.episodes);
  const title = useSeries((s) => s.title);
  const close = () => setSeries({ playing: null });
  useEffect(() => {
    if (at === null) return;
    // Keys belong to this player while it is open, not to the timeline behind it.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key !== "Tab" && !(e.target as HTMLElement).closest(".ep-player")) e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [at === null]);
  if (at === null || !list[at]) return null;
  const go = (i: number) => (i < list.length ? setSeries({ playing: i }) : close());
  return (
    <Modal title={title.trim() || "Episodes"} onClose={close} wide>
      <div className="ep-player">
        <video key={list[at].id} src={list[at].media.url} controls autoPlay playsInline onEnded={() => go(at + 1)} onError={() => toast(`Could not play ${list[at].name}`, "error")} />
        <ol aria-label="Episodes">
          {list.map((e, i) => (
            <li key={e.id}>
              <button type="button" className={i === at ? "on" : ""} aria-current={i === at} onClick={() => go(i)}>
                <span>{e.name}</span>
                <small>{fmtTime(e.media.duration)}</small>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </Modal>
  );
}

// ---------------- cover and credits ----------------

/** Shows a drawn card at panel size. A roll is taller than the screen, so it scrolls. */
function CardView({ card, label, roll }: { card: HTMLCanvasElement; label: string; roll?: boolean }) {
  const aspect = useStore((s) => s.project.aspect);
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { w, h } = ASPECTS[aspect];
  useEffect(() => {
    const c = ref.current!;
    // Twice the size it is shown at, so it stays sharp.
    c.width = 480;
    c.height = Math.round((480 * card.height) / card.width);
    const g = c.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    g.drawImage(card, 0, 0, c.width, c.height);
  }, [card]);
  useEffect(() => {
    // Start where the words do; above them the roll is a black screen.
    if (roll && box.current) box.current.scrollTop = box.current.clientHeight * 0.9;
  }, [roll]);
  return (
    <div className={`card-view ${h > w ? "tall" : ""}`} style={{ aspectRatio: `${w} / ${h}` }} ref={box} tabIndex={roll ? 0 : undefined}>
      <canvas ref={ref} role="img" aria-label={label} />
    </div>
  );
}

/** Pictures picked for a cover, kept while the app is open so switching panels does not lose them. */
const pictures = new Map<string, HTMLImageElement>();

export function CoverTab() {
  const id = useStore((s) => s.project.id);
  const forms = useSeries((s) => s.forms);
  return <CoverEditor key={`${id}-${forms}`} id={id} />;
}

function CoverEditor({ id }: { id: string }) {
  const p = useStore((s) => s.project);
  const [f, setF] = useState(() => coverForm(p));
  const [picture, setPicture] = useState(pictures.get(id) ?? null);
  const [busy, setBusy] = useState(false);
  const has = !!coverClip(p);
  const set = (patch: Partial<CoverForm>) => {
    const next = { ...f, ...patch };
    setF(next);
    rememberForm(id, { cover: next });
  };
  const use = async (get: () => Promise<HTMLImageElement | null>, none?: string) => {
    setBusy(true);
    try {
      const img = await get();
      if (img) (pictures.set(id, img), setPicture(img));
      else if (none) toast(none);
    } catch (e) {
      toast(String((e as Error)?.message ?? "Could not open that picture"), "error", 6000);
    }
    setBusy(false);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    await fn().catch((e) => toast(String(e?.message ?? e), "error", 6000));
    setBusy(false);
  };
  useEffect(() => {
    // Start from the picture on screen, so there is a cover to look at straight away.
    if (!pictures.has(id) && p.clips.length) void use(frameHere);
  }, []);
  const card = useMemo(() => drawCover(f, p.aspect, picture), [f.series, f.episode, f.position, p.aspect, picture]);
  return (
    <div className="tab">
      <CardView card={card} label="Cover preview" />
      <div className="row pair">
        <Btn label="Use this frame" tip="Use the picture under the playhead" disabled={busy || !p.clips.length} onClick={() => use(frameHere, "Move the playhead onto a shot first.")} />
        <Btn label="Choose a picture" disabled={busy} onClick={() => use(pickPicture)} />
      </div>
      <label className="field-label" htmlFor="cover-series">
        Series title
      </label>
      <input id="cover-series" className="text-field" value={f.series} placeholder="The Last Cup" onChange={(e) => set({ series: e.target.value })} />
      <label className="field-label" htmlFor="cover-episode">
        Episode
      </label>
      <input id="cover-episode" className="text-field" value={f.episode} placeholder="Episode 1" onChange={(e) => set({ episode: e.target.value })} />
      <span className="field-label">Where the words sit</span>
      <Seg<CoverPosition>
        value={f.position}
        onChange={(position) => set({ position })}
        options={[
          { id: "top", label: "Top" },
          { id: "middle", label: "Middle" },
          { id: "bottom", label: "Bottom" },
        ]}
      />
      <p className="hint">All three stay clear of the buttons and captions that apps draw over a video.</p>
      <Slider label="On screen for" value={f.seconds} min={0.5} max={3} step={0.5} onChange={(seconds) => set({ seconds })} format={secs} reset={1} />
      <Btn big kind="primary" className="wide" label={has ? "Update the cover" : "Put it at the start"} tip="Play the cover before the first shot" disabled={busy || !p.clips.length} onClick={() => run(() => placeCover(f, picture, f.seconds))} />
      <div className="row pair">
        <Btn label="Save JPG" tip="Save the cover as a picture, to upload as the thumbnail" disabled={busy} onClick={() => run(() => saveCover(f, picture, "jpg"))} />
        <Btn label="Save PNG" disabled={busy} onClick={() => run(() => saveCover(f, picture, "png"))} />
      </div>
      {has && <Btn icon="trash" kind="danger" className="wide" label="Remove the cover" onClick={dropCover} />}
    </div>
  );
}

export function CreditsTab() {
  const id = useStore((s) => s.project.id);
  const forms = useSeries((s) => s.forms);
  return <CreditsEditor key={`${id}-${forms}`} id={id} />;
}

function CreditsEditor({ id }: { id: string }) {
  const p = useStore((s) => s.project);
  const [f, setF] = useState(() => creditsForm(p));
  const [busy, setBusy] = useState(false);
  const has = !!creditsClip(p);
  const seconds = f.seconds || creditsSeconds(f);
  const set = (patch: Partial<CreditsForm>) => {
    const next = { ...f, ...patch };
    setF(next);
    rememberForm(id, { credits: next });
  };
  const row = (i: number, patch: Partial<CreditsForm["rows"][number]>) => set({ rows: f.rows.map((r, n) => (n === i ? { ...r, ...patch } : r)) });
  const card = useMemo(() => drawCredits(f, p.aspect), [f, p.aspect]);
  return (
    <div className="tab">
      <CardView card={card} label="Credits preview" roll={f.roll} />
      <div className="row between">
        <Seg value={f.roll ? "roll" : "card"} onChange={(v) => set({ roll: v === "roll", seconds: 0 })} options={[{ id: "card", label: "Card", tip: "One still screen" }, { id: "roll", label: "Roll", tip: "The words move up the screen" }]} />
        {f.roll && <span className="hint">Scroll to see it all</span>}
      </div>
      <label className="field-label" htmlFor="credits-series">
        Series title
      </label>
      <input id="credits-series" className="text-field" value={f.series} placeholder="The Last Cup" onChange={(e) => set({ series: e.target.value })} />
      <span className="field-label">Who did what</span>
      <ul className="credit-rows">
        {f.rows.map((r, i) => (
          <li key={i}>
            <input className="text-field" aria-label={`Role ${i + 1}`} placeholder="Role" value={r.role} onChange={(e) => row(i, { role: e.target.value })} />
            <input className="text-field" aria-label={`Name ${i + 1}`} placeholder="Name" value={r.name} onChange={(e) => row(i, { name: e.target.value })} />
            <button type="button" className="mini" title="Remove this line" aria-label={`Remove line ${i + 1}`} onClick={() => set({ rows: f.rows.filter((_, n) => n !== i) })}>
              <Icon name="x" size={13} />
            </button>
          </li>
        ))}
      </ul>
      <Btn icon="plus" label="Add a line" onClick={() => set({ rows: [...f.rows, { role: "", name: "" }] })} />
      <label className="check">
        <input type="checkbox" checked={f.ai} onChange={(e) => set({ ai: e.target.checked })} />
        Show “{AI_LINE}”
      </label>
      <label className="field-label" htmlFor="credits-next">
        Next episode line
      </label>
      <input id="credits-next" className="text-field" value={f.next} placeholder="Next: Episode 2, Friday 8pm" onChange={(e) => set({ next: e.target.value })} />
      <Slider label="On screen for" value={seconds} min={2} max={30} step={0.5} onChange={(v) => set({ seconds: v })} format={secs} reset={creditsSeconds(f)} />
      <Btn
        big
        kind="primary"
        className="wide"
        label={has ? "Update the credits" : "Add end credits"}
        tip="Play the credits after the last shot"
        disabled={busy || !p.clips.length || !hasCredits(f)}
        onClick={async () => {
          setBusy(true);
          await placeCredits(f, seconds).catch((e) => toast(String(e?.message ?? e), "error", 6000));
          setBusy(false);
        }}
      />
      {has && <Btn icon="trash" kind="danger" className="wide" label="Remove the credits" onClick={dropCredits} />}
    </div>
  );
}
