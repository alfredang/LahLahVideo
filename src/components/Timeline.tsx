import { useEffect, useRef, useState } from "react";
import { apply, clock, project, redo, seek, setUI, undo, useClock, useStore } from "../lib/store";
import { Clip, Marker, MediaItem, Project, Track } from "../lib/types";
import { addTrack, clamp, clipEnd, clipsOnTrack, fmtTime, mainTrack, isLocked, MARKER_COLORS, markersOf, moveClip, removeGaps, removeMarker, totalDuration, trackAccepts, transitionLength, trimClip, updateClip, updateMarker } from "../lib/project";
import { copySelected, deleteSelected, duplicateSelected, freezeFrame, hasCopied, markHere, pasteCopied, pasteLook, placeAt, razorAt, reverseClip, separateAudio, splitHere, trimToPlayhead } from "../actions";
import { useWave } from "../lib/wave";
import { timecode } from "./Preview";
import { Btn, Icon } from "./ui";
import { modKey } from "../lib/platform";

const HEAD_W = 196;
const TRACK_H: Record<Track["type"], number> = { main: 64, overlay: 44, text: 34, caption: 34, audio: 40 };
/** V1 is the main track, V2 and up sit above it; text, captions and audio count down the list. */
function trackBadges(tracks: Track[]): Map<string, string> {
  const out = new Map<string, string>();
  const over = tracks.filter((t) => t.type === "overlay");
  over.forEach((t, i) => out.set(t.id, `V${over.length - i + 1}`));
  const n = { text: 0, caption: 0, audio: 0 };
  for (const t of tracks) {
    if (t.type === "main") out.set(t.id, "V1");
    else if (t.type !== "overlay") out.set(t.id, `${{ text: "T", caption: "C", audio: "A" }[t.type]}${++n[t.type]}`);
  }
  return out;
}

interface DragState {
  id: string;
  mode: "move" | "start" | "end";
  x0: number;
  y0: number;
  dt: number;
  trackId: string;
  moved: boolean;
}

function snapPoints(p: Project, exceptId: string, t: number): number[] {
  const pts = [0, t];
  for (const c of p.clips) if (c.id !== exceptId) pts.push(c.start, clipEnd(c));
  for (const m of p.markers ?? []) pts.push(m.t);
  return pts;
}

function snapValue(v: number, pts: number[], zoom: number): number | null {
  let best: number | null = null;
  let bestD = 9 / zoom;
  for (const p of pts) {
    const d = Math.abs(p - v);
    if (d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

export function Timeline() {
  const p = useStore((s) => s.project);
  const ui = useStore((s) => s.ui);
  const zoom = ui.zoom;
  const total = totalDuration(p);
  const width = Math.max(1200, (total + 20) * zoom);
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  const timeAt = (clientX: number) => {
    const el = scroller.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + el.scrollLeft - HEAD_W) / zoom);
  };

  const scrub = (e: React.PointerEvent) => {
    seek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => seek(timeAt(ev.clientX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const startDrag = (e: React.PointerEvent, c: Clip, mode: DragState["mode"]) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (ui.tool === "razor") {
      razorAt(c.id, timeAt(e.clientX));
      return;
    }
    setUI({ selectedId: c.id });
    if (isLocked(p, c)) return;
    const st: DragState = { id: c.id, mode, x0: e.clientX, y0: e.clientY, dt: 0, trackId: c.trackId, moved: false };
    setDrag(st);
    const move = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      let dt = (ev.clientX - d.x0) / zoom;
      const proj = project();
      const clip = proj.clips.find((x) => x.id === d.id)!;
      if (ui.snapping) {
        const pts = snapPoints(proj, d.id, clock.get().t);
        if (mode === "move") {
          const s1 = snapValue(clip.start + dt, pts, zoom);
          const s2 = snapValue(clipEnd(clip) + dt, pts, zoom);
          if (s1 !== null) dt = s1 - clip.start;
          else if (s2 !== null) dt = s2 - clipEnd(clip);
        } else {
          const edge = mode === "start" ? clip.start : clipEnd(clip);
          const s = snapValue(edge + dt, pts, zoom);
          if (s !== null) dt = s - edge;
        }
      }
      let trackId = d.trackId;
      if (mode === "move") {
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-track]") as HTMLElement | null;
        const tid = el?.dataset.track;
        const tr = proj.tracks.find((x) => x.id === tid);
        if (tr && !tr.locked && trackAccepts(tr.type, clip.type)) trackId = tr.id;
      }
      setDrag({ ...d, dt, trackId, moved: d.moved || Math.abs(ev.clientX - d.x0) > 3 || Math.abs(ev.clientY - d.y0) > 3 });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const d = dragRef.current;
      setDrag(null);
      if (!d || !d.moved) return;
      const clip = project().clips.find((x) => x.id === d.id);
      if (!clip) return;
      if (d.mode === "move") apply((q) => moveClip(q, d.id, Math.max(0, clip.start + d.dt), d.trackId));
      else apply((q) => trimClip(q, d.id, d.mode as "start" | "end", d.dt));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setUI({ zoom: clamp(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 8, 400) });
    }
  };

  const onDrop = (e: React.DragEvent, track: Track) => {
    const id = e.dataTransfer.getData("application/x-lahlah-media");
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    placeAt(id, timeAt(e.clientX), track.id);
  };

  const ticks: number[] = [];
  const step = zoom > 120 ? 0.5 : zoom > 50 ? 1 : zoom > 20 ? 5 : 10;
  for (let s = 0; s * zoom < width; s += step) ticks.push(s);

  const sel = p.clips.find((c) => c.id === ui.selectedId);
  const videoSel = sel && sel.type === "video" ? sel : null;
  const [flag, setFlag] = useState<{ x: number; y: number; id: string } | null>(null);
  const badges = trackBadges(p.tracks);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const [axisX, setAxisX] = useState<number | null>(null);
  const [pop, setPop] = useState<{ x: number; y: number; id: "tools" | "tracks" } | null>(null);
  const openPop = (e: React.MouseEvent, id: "tools" | "tracks") => {
    const b = e.currentTarget.getBoundingClientRect();
    setPop(pop?.id === id ? null : { x: b.left, y: b.bottom + 6, id });
  };
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const visualSel = sel && sel.type !== "audio" ? sel : null;
  const mediaSel = sel && (sel.type === "video" || sel.type === "image") ? sel : null;
  const turn = (fn: (t: Clip["transform"]) => Partial<Clip["transform"]>) => visualSel && apply((q) => updateClip(q, visualSel.id, (c) => ({ transform: { ...c.transform, ...fn(c.transform) } })));
  const popItems: (MenuItem | null)[] =
    pop?.id === "tracks"
      ? [
          { label: "Overlay track", hint: "picture-in-picture", icon: "media", run: () => apply((q) => addTrack(q, "overlay")) },
          { label: "Audio track", hint: "music or sounds", icon: "music", run: () => apply((q) => addTrack(q, "audio")) },
        ]
      : [
          { label: "Freeze frame", hint: "2 seconds", icon: "freeze", run: () => void freezeFrame() },
          { label: "Play backwards", icon: "reverse", off: !videoSel, run: () => void reverseClip() },
          { label: "Separate the sound", icon: "detach", off: !videoSel, run: separateAudio },
          null,
          { label: "Crop", icon: "crop", off: !mediaSel, run: () => setUI({ compact: false, rightTab: "inspector", inspectorTab: "video", inspectorSection: "crop" }) },
          { label: "Mirror", icon: "mirror", off: !visualSel, run: () => turn((t) => ({ flipH: !t.flipH })) },
          { label: "Rotate 90°", icon: "rotate", off: !visualSel, run: () => turn((t) => ({ rotation: (t.rotation + 90) % 360 })) },
          null,
          { label: "Preview while hovering", icon: ui.previewAxis ? "check" : "axis", run: () => setUI({ previewAxis: !ui.previewAxis }) },
        ];

  return (
    <div className="timeline panel">
      <div className="tl-toolbar" data-coach="timeline">
        <div className="tl-group">
          <Btn icon="undo" tip={`Undo (${modKey}+Z)`} kind="ghost" onClick={undo} disabled={!canUndo} />
          <Btn icon="redo" tip={`Redo (${modKey}+Shift+Z)`} kind="ghost" onClick={redo} disabled={!canRedo} />
          <button type="button" className="ask-pill" onClick={() => setUI({ commandOpen: true })} title={`Type or say a command (${modKey}+K)`}>
            <Icon name="mic" size={14} />
            <span>Command</span>
          </button>
        </div>
        <div className="tl-group mid">
          <Btn icon="pointer" tip="Select and move (V)" kind="ghost" active={ui.tool === "select"} onClick={() => setUI({ tool: "select" })} />
          <Btn icon="razor" tip="Razor: click a clip to cut it there (B)" kind="ghost" active={ui.tool === "razor"} onClick={() => setUI({ tool: "razor" })} />
          <span className="tl-sep" />
          <Btn icon="split" label="Split" tip="Split at the playhead (S)" kind="ghost" onClick={() => splitHere()} />
          <Btn icon="trash" label="Delete" tip="Delete (Delete). Shift+Delete also closes the gap" kind="ghost" onClick={() => deleteSelected(false)} disabled={!sel} />
          <Btn icon="trimleft" tip="Delete everything left of the playhead in this clip (Q)" kind="ghost" onClick={() => trimToPlayhead("left")} />
          <Btn icon="trimright" tip="Delete everything right of the playhead in this clip (W)" kind="ghost" onClick={() => trimToPlayhead("right")} />
          <Btn icon="marker" tip="Add or remove a marker at the playhead (M)" kind="ghost" onClick={markHere} />
          <span className="tl-sep" />
          <button type="button" className={`btn ghost ${pop?.id === "tools" ? "active" : ""}`} data-pop aria-haspopup="menu" aria-expanded={pop?.id === "tools"} title="More tools for the selected clip" onClick={(e) => openPop(e, "tools")}>
            <Icon name="more" size={18} />
            <span>More</span>
          </button>
        </div>
        <div className="tl-group end">
          <button type="button" className={`btn ghost ${pop?.id === "tracks" ? "active" : ""}`} data-pop aria-haspopup="menu" aria-expanded={pop?.id === "tracks"} title="Add another track" onClick={(e) => openPop(e, "tracks")}>
            <Icon name="plus" size={18} />
            <span>Track</span>
          </button>
          <Btn icon="magnet" tip={ui.snapping ? "Snapping is on (N)" : "Snapping is off (N)"} kind="ghost" active={ui.snapping} onClick={() => setUI({ snapping: !ui.snapping })} />
          <span className="tl-sep" />
          <Btn icon="zoomout" tip="Zoom out (-)" onClick={() => setUI({ zoom: clamp(zoom / 1.5, 8, 400) })} kind="ghost" />
          <input className="tl-zoom" type="range" min={8} max={400} value={zoom} onChange={(e) => setUI({ zoom: Number(e.target.value) })} title="Timeline zoom" aria-label="Timeline zoom" />
          <Btn icon="zoomin" tip="Zoom in (+)" onClick={() => setUI({ zoom: clamp(zoom * 1.5, 8, 400) })} kind="ghost" />
          <button
            type="button"
            className="btn ghost"
            title="Fit the whole video in view"
            onClick={() => {
              const w = (scroller.current?.clientWidth ?? 1000) - HEAD_W - 40;
              setUI({ zoom: clamp(w / Math.max(5, total), 8, 400) });
            }}
          >
            Fit
          </button>
        </div>
      </div>
      {p.clips.length === 0 ? (
        <div className="tl-empty" data-track={mainTrack(p).id}>
          <Icon name="media" size={26} />
          <b>Drag a video here to start</b>
          <span>Drop an MP4 from your computer, or click + on a media card</span>
        </div>
      ) : (
      <div
        className={`tl-scroll ${ui.tool}`}
        ref={scroller}
        onWheel={onWheel}
        onPointerMove={(e) => {
          if (!ui.previewAxis || drag || clock.get().playing) return;
          const t = timeAt(e.clientX);
          setAxisX(HEAD_W + t * zoom);
          seek(t);
        }}
        onPointerLeave={() => setAxisX(null)}
        onContextMenu={(e) => {
          const el = (e.target as HTMLElement).closest("[data-clip]") as HTMLElement | null;
          if (!el) return;
          e.preventDefault();
          setUI({ selectedId: el.dataset.clip! });
          setMenu({ x: e.clientX, y: e.clientY, id: el.dataset.clip! });
        }}
      >
        <div className="tl-inner" style={{ width: width + HEAD_W, ["--head-w" as string]: `${HEAD_W}px` }}>
          <div className="tl-ruler" onPointerDown={scrub} style={{ paddingLeft: HEAD_W }}>
            <div className="tl-ruler-head" style={{ width: HEAD_W }} onPointerDown={(e) => e.stopPropagation()}>
              <BigTime fps={p.fps} />
            </div>
            {ticks.map((s) => (
              <span key={s} className="tick" style={{ left: HEAD_W + s * zoom }}>
                {Number.isInteger(s) && s % (step >= 5 ? step : step < 1 ? 1 : step) === 0 ? fmtTime(s) : ""}
              </span>
            ))}
            {markersOf(p).map((m) => (
              <button
                type="button"
                key={m.id}
                className="tl-flag"
                style={{ left: HEAD_W + m.t * zoom, color: m.color }}
                title={`${m.label || "Marker"} at ${fmtTime(m.t)}. Click to name or recolour it.`}
                aria-label={`${m.label || "Marker"} at ${fmtTime(m.t)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  seek(m.t);
                  setFlag({ x: e.clientX, y: e.clientY, id: m.id });
                }}
              >
                <i />
                {m.label && <span>{m.label}</span>}
              </button>
            ))}
          </div>
          {p.tracks.map((track) => (
            <TrackRow key={track.id} badge={badges.get(track.id)!} p={p} track={track} zoom={zoom} drag={drag} selectedId={ui.selectedId} startDrag={startDrag} onDrop={onDrop} onBackground={(e) => (setUI({ selectedId: null }), scrub(e))} />
          ))}
          <Playhead zoom={zoom} scroller={scroller} onScrub={scrub} />
          {axisX !== null && ui.previewAxis && <div className="tl-axis" style={{ left: axisX }} />}
        </div>
      </div>
      )}
      {pop && <PopMenu at={pop} items={popItems} onClose={() => setPop(null)} />}
      {menu && <ClipMenu p={p} at={menu} onClose={() => setMenu(null)} />}
      {flag && <MarkerEditor at={flag} m={p.markers?.find((m) => m.id === flag.id)} onClose={() => setFlag(null)} />}
    </div>
  );
}

function useDismiss(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // A button that opens a menu closes it again itself.
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.("[data-pop]") && close.current();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("pointerdown", off, true);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", off, true);
      window.removeEventListener("keydown", esc);
    };
  }, []);
  return ref;
}

interface MenuItem {
  label: string;
  hint?: string;
  icon?: string;
  off?: boolean;
  run: () => void;
}

function PopMenu({ at, items, onClose }: { at: { x: number; y: number }; items: (MenuItem | null)[]; onClose: () => void }) {
  const ref = useDismiss(onClose);
  // Opens upwards when there is no room below.
  const up = at.y > window.innerHeight - items.length * 32 - 20;
  return (
    <div ref={ref} className="ctx-menu" role="menu" style={{ left: Math.min(at.x, window.innerWidth - 250), ...(up ? { bottom: window.innerHeight - at.y + 40 } : { top: at.y }) }}>
      {items.map((it, i) =>
        it ? (
          <button type="button" role="menuitem" key={it.label} disabled={it.off} title={it.off ? "Select a video or photo clip first" : undefined} onClick={() => (onClose(), it.run())}>
            <span className="with-icon">
              {it.icon && <Icon name={it.icon} size={16} />} {it.label}
            </span>
            {it.hint && <small>{it.hint}</small>}
          </button>
        ) : (
          <hr key={i} />
        ),
      )}
    </div>
  );
}

function ClipMenu({ p, at, onClose }: { p: Project; at: { x: number; y: number; id: string }; onClose: () => void }) {
  const ref = useDismiss(onClose);
  const c = p.clips.find((x) => x.id === at.id);
  if (!c) return null;
  const main = c.trackId === mainTrack(p).id;
  const items: ([string, string, () => void] | null)[] = [
    ["Split at playhead", "S", () => splitHere()],
    ["Trim left of playhead", "Q", () => trimToPlayhead("left")],
    ["Trim right of playhead", "W", () => trimToPlayhead("right")],
    null,
    ["Copy", `${modKey} C`, copySelected],
    ...(hasCopied() ? ([["Paste at playhead", `${modKey} V`, pasteCopied], ["Paste look only", `${modKey} ⇧ V`, pasteLook]] as [string, string, () => void][]) : []),
    ["Duplicate", `${modKey} D`, duplicateSelected],
    null,
    ...(c.type === "video" ? ([["Separate sound", "", separateAudio], ["Reverse", "", () => void reverseClip()]] as [string, string, () => void][]) : []),
    ["Freeze frame", "", () => void freezeFrame()],
    ...(main || isLocked(p, c) ? [] : ([["Close gaps on this track", "", () => apply((q) => removeGaps(q, c.trackId))]] as [string, string, () => void][])),
    null,
    ["Delete", "⌫", () => deleteSelected(false)],
    ...(main ? [] : ([["Delete and close the gap", "⇧ ⌫", () => deleteSelected(true)]] as [string, string, () => void][])),
  ];
  // Opens upwards near the bottom of the window, where the timeline is.
  const up = at.y > window.innerHeight - 380;
  return (
    <div ref={ref} className="ctx-menu" role="menu" style={{ left: Math.min(at.x, window.innerWidth - 250), ...(up ? { bottom: window.innerHeight - at.y } : { top: at.y }) }}>
      {items.map((it, i) =>
        it ? (
          <button type="button" role="menuitem" key={it[0]} onClick={() => (onClose(), it[2]())}>
            {it[0]}
            {it[1] && <small>{it[1]}</small>}
          </button>
        ) : (
          <hr key={i} />
        ),
      )}
    </div>
  );
}

function MarkerEditor({ at, m, onClose }: { at: { x: number; y: number }; m?: Marker; onClose: () => void }) {
  const ref = useDismiss(onClose);
  if (!m) return null;
  return (
    <div ref={ref} className="ctx-menu flag-edit" role="dialog" aria-label="Marker" style={{ left: Math.min(at.x, window.innerWidth - 250), top: at.y + 12 }}>
      <input className="text-field" autoFocus value={m.label ?? ""} placeholder="Name this marker" onChange={(e) => apply((q) => updateMarker(q, m.id, { label: e.target.value || undefined }), `mk-${m.id}`)} onKeyDown={(e) => e.key === "Enter" && onClose()} />
      <div className="row">
        {MARKER_COLORS.map((col) => (
          <button type="button" key={col} className={`dot ${m.color === col ? "on" : ""}`} style={{ background: col }} aria-label={`Colour ${col}`} onClick={() => apply((q) => updateMarker(q, m.id, { color: col }))} />
        ))}
        <span className="tl-grow" />
        <Btn icon="trash" kind="ghost" tip="Delete marker" onClick={() => (onClose(), apply((q) => removeMarker(q, m.id)))} />
      </div>
    </div>
  );
}

/** The large time readout in the corner of the timeline. */
function BigTime({ fps }: { fps: number }) {
  const t = useClock((c) => c.t);
  return <b className="big-time">{timecode(t, fps)}</b>;
}

/** The sound's real shape, stretched to the clip's zoom, speed and trim. */
function Wave({ c, m, zoom, shift }: { c: Clip; m?: MediaItem; zoom: number; shift: number }) {
  const url = useWave(m);
  if (!url || !m) return null;
  const px = zoom / c.speed;
  const mask = `url("${url}") ${-(c.inPoint * px + shift * zoom)}px 50% / ${m.duration * px}px 100% no-repeat`;
  return <div className="wave" style={{ mask, WebkitMask: mask }} />;
}

function TrackRow({
  p,
  badge,
  track,
  zoom,
  drag,
  selectedId,
  startDrag,
  onDrop,
  onBackground,
}: {
  p: Project;
  badge: string;
  track: Track;
  zoom: number;
  drag: DragState | null;
  selectedId: string | null;
  startDrag: (e: React.PointerEvent, c: Clip, mode: DragState["mode"]) => void;
  onDrop: (e: React.DragEvent, t: Track) => void;
  onBackground: (e: React.PointerEvent) => void;
}) {
  const clips = clipsOnTrack(p, track.id);
  const ghosts = drag && drag.mode === "move" && drag.trackId === track.id ? p.clips.filter((c) => c.id === drag.id && c.trackId !== track.id) : [];
  // Tracks with nothing on them stay slim until something is dropped there.
  const h = clips.length || ghosts.length || track.type === "main" ? TRACK_H[track.type] : 28;
  const toggle = (k: "muted" | "hidden" | "locked") => apply((q) => ({ ...q, tracks: q.tracks.map((x) => (x.id === track.id ? { ...x, [k]: !x[k] } : x)) }));
  const main = track.type === "main";
  return (
    <div className={`tl-track ${track.type} ${track.hidden ? "hidden" : ""} ${track.locked ? "locked" : ""}`} style={{ height: h }}>
      <div className="tl-head" style={{ width: HEAD_W }}>
        <span className="tl-badge">{badge}</span>
        {main && <CoverTile p={p} />}
        <span className="tl-name" title={track.name}>
          {track.name}
        </span>
        <button type="button" className={`mini ${track.locked ? "on" : ""}`} title={track.locked ? "Unlock track" : "Lock track, so nothing on it can change"} aria-pressed={!!track.locked} onClick={() => toggle("locked")}>
          <Icon name={track.locked ? "lock" : "unlock"} size={14} />
        </button>
        {track.type !== "audio" && (
          <button type="button" className={`mini ${track.hidden ? "on" : ""}`} title={track.hidden ? "Show track" : "Hide track"} onClick={() => toggle("hidden")}>
            <Icon name={track.hidden ? "eyeoff" : "eye"} size={14} />
          </button>
        )}
        {(track.type === "audio" || track.type === "main" || track.type === "overlay") && (
          <button type="button" className={`mini ${track.muted ? "on" : ""}`} title={track.muted ? "Unmute track" : "Mute track"} onClick={() => toggle("muted")}>
            <Icon name={track.muted ? "mute" : "volume"} size={14} />
          </button>
        )}
      </div>
      <div
        className="tl-lane"
        data-track={track.id}
        onPointerDown={onBackground}
        onDragOver={(e) => e.dataTransfer.types.includes("application/x-lahlah-media") && e.preventDefault()}
        onDrop={(e) => onDrop(e, track)}
      >
        {clips.length === 0 && !ghosts.length && <span className="lane-hint">{hintFor(track)}</span>}
        {[...clips, ...ghosts].map((c, i) => {
          const isDrag = drag?.id === c.id;
          let left = c.start * zoom;
          let w = c.duration * zoom;
          if (isDrag && drag) {
            if (drag.mode === "move") left = Math.max(0, c.start + drag.dt) * zoom;
            if (drag.mode === "start") {
              left = (c.start + drag.dt) * zoom;
              w = (c.duration - drag.dt) * zoom;
            }
            if (drag.mode === "end") w = (c.duration + drag.dt) * zoom;
          }
          if (isDrag && drag?.mode === "move" && drag.trackId !== track.id) return null;
          const m = p.media.find((x) => x.id === c.mediaId);
          const prev = main && i > 0 ? clips[i - 1] : undefined;
          const tl = prev ? transitionLength(prev, c) : 0;
          return (
            <div
              key={c.id}
              data-clip={c.id}
              className={`tl-clip ${c.type} ${selectedId === c.id ? "sel" : ""} ${isDrag ? "dragging" : ""} ${c.muted ? "muted" : ""}`}
              style={{
                left,
                width: Math.max(6, w),
                backgroundImage: (c.type === "video" || c.type === "image") && m?.thumb ? `url("${m.thumb}")` : undefined,
              }}
              title={`${c.label ?? m?.name ?? c.text?.content ?? c.sticker ?? ""}  ${c.duration.toFixed(1)}s${c.speed !== 1 ? `  ${c.speed}x` : ""}`}
              onPointerDown={(e) => startDrag(e, c, "move")}
            >
              <div className="tl-handle l" onPointerDown={(e) => startDrag(e, c, "start")} title="Drag to trim the start" />
              <span className="tl-clip-label">
                {c.type === "sticker" ? c.sticker : c.type === "text" ? c.text?.content : `${c.label ? c.label + " · " : ""}${m?.name ?? ""}`}
                {c.speed !== 1 && <em className="speed-tag">{c.speed}x</em>}
                {(c.keyframes?.length ?? 0) > 0 && <em className="kf-tag">◆</em>}
              </span>
              {c.type === "audio" && <Wave c={c} m={m} zoom={zoom} shift={isDrag && drag?.mode === "start" ? drag.dt : 0} />}
              <div className="tl-handle r" onPointerDown={(e) => startDrag(e, c, "end")} title="Drag to trim the end" />
              {main && prev && (
                <button
                  type="button"
                  className={`tl-trans ${c.transitionIn ? "on" : ""}`}
                  style={{ left: -(tl * zoom) / 2 - 11 }}
                  title={c.transitionIn ? `${c.transitionIn.type} transition (${tl.toFixed(1)}s). Click to change.` : "Add a transition here"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setUI({ selectedId: c.id, compact: false, rightTab: "inspector", inspectorTab: "transition" });
                  }}
                >
                  <Icon name="transition" size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The playhead is the only part of the timeline that moves every frame, so it subscribes to the
 * clock on its own; the tracks re-render only when the edit changes.
 */
function Playhead({ zoom, scroller, onScrub }: { zoom: number; scroller: React.RefObject<HTMLDivElement | null>; onScrub: (e: React.PointerEvent) => void }) {
  const t = useClock((c) => c.t);
  const playing = useClock((c) => c.playing);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = t * zoom + HEAD_W;
    if (x > el.scrollLeft + el.clientWidth - 60) el.scrollLeft = x - HEAD_W - 40;
  }, [t, zoom, playing, scroller]);
  return (
    <div className="tl-playhead" style={{ transform: `translateX(${HEAD_W + t * zoom}px)` }} onPointerDown={onScrub}>
      <div className="tl-playhead-cap" />
    </div>
  );
}

/** CapCut-style "Cover" tile at the start of the main track: the first frame people see. */
function CoverTile({ p }: { p: Project }) {
  const first = clipsOnTrack(p, mainTrack(p).id)[0];
  const thumb = first ? p.media.find((m) => m.id === first.mediaId)?.thumb : undefined;
  return (
    <button
      type="button"
      className="cover-tile"
      title="The first frame people see. Click to make a cover with a title on it."
      style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined}
      onClick={() => {
        seek(0);
        setUI({ selectedId: first?.id ?? null, leftTab: "cover", leftOpen: true });
      }}
    >
      <span>Cover</span>
    </button>
  );
}

function hintFor(t: Track): string {
  switch (t.type) {
    case "main":
      return "Main video: drop clips here. They snap end to end.";
    case "overlay":
      return "Overlay: picture-in-picture, logos and stickers";
    case "text":
      return "Text: titles and labels";
    case "caption":
      return "Captions: subtitles, SRT import or auto-captions";
    case "audio":
      return /music/i.test(t.name) ? "Music: drop a song here" : "Voice-over and sound effects (press R to record)";
  }
}

export function mainClipsCount(p: Project) {
  return clipsOnTrack(p, mainTrack(p).id).length;
}
