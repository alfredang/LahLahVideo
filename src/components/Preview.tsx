import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { apply, clock, seek, setMasterClock, setUI, togglePlay, useClock, useStore } from "../lib/store";
import { Clip, MediaItem, Project, ASPECTS, AspectId } from "../lib/types";
import {
  canvasSize,
  clipEnd,
  clipInRun,
  clipsOnTrack,
  continuousRuns,
  fadeFactor,
  interpolateKeyframes,
  mainTrack,
  setAspect,
  totalDuration,
  transitionLength,
  isLocked,
  markersOf,
  updateClip,
  upsertKeyframe,
} from "../lib/project";
import { previewImage } from "../lib/raster";
import { BLUR_PX } from "../export/ffmpeg";
import { jump } from "../actions";
import { useRecorder } from "../lib/recorder";
import { Btn, Icon } from "./ui";
import { EmptyStage } from "./EmptyStage";
import { registerMedia } from "../lib/mediaUnlock";
import { findMissing, useMissing } from "../lib/missing";
import { baseName, dirName } from "../lib/platform";
import { toast } from "../lib/toast";

interface Fx {
  opacity: number;
  tx: number;
  ty: number;
  mask?: string;
  scale: number;
  clip?: string;
  hidden?: boolean;
}

const smooth = (a: number, b: number, x: number) => {
  const v = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return v * v * (3 - 2 * v);
};

/** The same transitions FFmpeg's xfade draws in the export. `veil` is the black or white in a dip or flash. */
function mainFx(main: Clip[], t: number, W: number, H: number): { fx: Map<string, Fx>; veil: number; white: boolean } {
  const fx = new Map<string, Fx>();
  let veil = 0;
  let white = false;
  for (let i = 0; i < main.length; i++) {
    const c = main[i];
    if (t < c.start || t >= clipEnd(c)) continue;
    fx.set(c.id, { opacity: 1, tx: 0, ty: 0, scale: 1 });
  }
  for (let i = 1; i < main.length; i++) {
    const c = main[i];
    const prev = main[i - 1];
    const L = transitionLength(prev, c);
    if (!L || t < c.start || t >= c.start + L || !c.transitionIn) continue;
    const p = (t - c.start) / L;
    const inc = fx.get(c.id) ?? { opacity: 1, tx: 0, ty: 0, scale: 1 };
    const out = fx.get(prev.id) ?? { opacity: 1, tx: 0, ty: 0, scale: 1 };
    switch (c.transitionIn.type) {
      case "crossfade":
        inc.opacity = p;
        break;
      case "slide":
        out.tx = -p * W;
        inc.tx = (1 - p) * W;
        break;
      case "zoom":
        out.scale = 1 + p;
        out.opacity = 1 - p;
        inc.opacity = p;
        break;
      case "wipe":
        inc.clip = `inset(0 0 0 ${((1 - p) * 100).toFixed(2)}%)`;
        break;
      case "slideright":
        out.tx = p * W;
        inc.tx = (p - 1) * W;
        break;
      case "slideup":
        out.ty = -p * H;
        inc.ty = (1 - p) * H;
        break;
      case "slidedown":
        out.ty = p * H;
        inc.ty = (p - 1) * H;
        break;
      case "wiperight":
        inc.clip = `inset(0 ${((1 - p) * 100).toFixed(2)}% 0 0)`;
        break;
      case "wipeup":
        inc.clip = `inset(${((1 - p) * 100).toFixed(2)}% 0 0 0)`;
        break;
      case "wipedown":
        inc.clip = `inset(0 0 ${((1 - p) * 100).toFixed(2)}% 0)`;
        break;
      case "circleopen":
      case "circleclose": {
        // A soft edge one half-diagonal wide travels through the picture.
        const z = Math.hypot(W, H) / 2;
        const open = c.transitionIn.type === "circleopen";
        const r0 = (p - 0.5) * 3 * z * (open ? 1 : -1);
        inc.mask = `radial-gradient(circle at center, ${open ? "#000" : "transparent"} ${r0.toFixed(1)}px, ${open ? "transparent" : "#000"} ${(r0 + z).toFixed(1)}px)`;
        break;
      }
      case "dip":
      case "flash": {
        const a = (1 - p) * smooth(0.8, 1, 1 - p);
        const b = p * (1 - smooth(0.2, 1, 1 - p));
        veil = 1 - a - b;
        white = c.transitionIn.type === "flash";
        if (a > b) inc.hidden = true;
        else out.hidden = true;
        break;
      }
    }
    fx.set(c.id, inc);
    fx.set(prev.id, out);
  }
  return { fx, veil, white };
}

function fitBox(m: MediaItem | undefined, c: Clip, W: number, H: number) {
  const cr = c.transform.crop;
  const mw = (m?.width || W) * (1 - cr.l - cr.r);
  const mh = (m?.height || H) * (1 - cr.t - cr.b);
  const a = mw / mh;
  const s = c.transform.scale;
  return a > W / H ? { w: W * s, h: (W * s) / a } : { w: H * s * a, h: H * s };
}

function filterCss(c: Clip) {
  const a = c.adjust;
  const warm = a.temperature > 0 ? ` sepia(${(a.temperature * 0.45).toFixed(3)})` : a.temperature < 0 ? ` hue-rotate(${(a.temperature * 12).toFixed(1)}deg)` : "";
  return `brightness(${1 + a.brightness * 0.6}) contrast(${a.contrast}) saturate(${a.saturation})${warm}`;
}

/** Effects drawn on the picture itself, clipped by its box, in the same strength as the export. */
function pictureCss(c: Clip): string | undefined {
  const a = c.adjust;
  const f = [
    a.hue ? `hue-rotate(${a.hue}deg)` : "",
    a.invert ? "invert(1)" : "",
    a.sharpen ? `url(#sharp-${c.id})` : "",
    a.blur ? `blur(${(a.blur * BLUR_PX).toFixed(1)}px)` : "",
  ].filter(Boolean);
  return f.length ? f.join(" ") : undefined;
}

const GRAIN = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2"/><feColorMatrix type="saturate" values="0"/></filter><rect width="256" height="256" filter="url(#n)"/></svg>')}")`;

/**
 * A media element needs a moment between play() and its first moving frame. The next clip is started
 * this many seconds before its cut, silently, so it is already moving when it appears. Measured as we go.
 */
let startup = 0.28;
const PRELOAD = 1.5;

function measureStartup(el: HTMLMediaElement) {
  const from = el.currentTime;
  const at = performance.now();
  const check = () => {
    const waited = (performance.now() - at) / 1000;
    if (el.paused || el.seeking || waited > 2) return;
    const moved = (el.currentTime - from) / (el.playbackRate || 1);
    // Its clock settles a little after the first moving frame, so read it once it is well under way.
    if (moved < 0.35) requestAnimationFrame(check);
    else startup = Math.min(0.5, Math.max(0.05, startup * 0.5 + (waited - moved) * 0.5));
  };
  requestAnimationFrame(check);
}

function MediaEl({
  clip,
  media,
  active,
  t,
  playing,
  muted,
  onEl,
  master,
  parked,
  gain = 1,
}: {
  clip: Clip;
  media: MediaItem;
  active: boolean;
  t: number;
  playing: boolean;
  muted: boolean;
  onEl?: (el: HTMLVideoElement | null) => void;
  master?: boolean;
  parked?: boolean;
  /** The track's own volume, from the mixer. */
  gain?: number;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const starting = useRef(false);
  useEffect(() => {
    onEl?.(ref.current);
  }, [onEl]);
  useEffect(() => (ref.current ? registerMedia(ref.current) : undefined), []);
  // The playing main-track video is the clock; everything else follows it.
  useEffect(() => {
    if (!master) return;
    const read = () => {
      const el = ref.current;
      if (!el || el.paused || el.seeking || el.readyState < 2) return null;
      return clip.start + (el.currentTime - clip.inPoint) / clip.speed;
    };
    setMasterClock(clip.id, read);
    return () => setMasterClock(clip.id, null);
  }, [master, clip.id, clip.start, clip.inPoint, clip.speed]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const local = Math.min(Math.max(0, t - clip.start), clip.duration);
    const desired = clip.inPoint + local * clip.speed;
    const lead = clip.start - t;
    const rolling = !active && playing && lead > 0 && lead <= startup;
    const run = playing && (active || rolling);
    el.dataset.active = run ? "1" : "0";
    // Only touch properties that changed: setting them every frame costs time in WebKit.
    if (el.playbackRate !== clip.speed) el.playbackRate = clip.speed;
    const mute = muted || clip.muted;
    if (el.muted !== mute) el.muted = mute;
    const vol = rolling ? 0 : Math.min(1, clip.volume * gain * fadeFactor(clip, local));
    if (Math.abs(el.volume - vol) > 0.01 || (vol === 0 && el.volume !== 0)) el.volume = vol;
    if (run) {
      if (el.paused) {
        // Start once and let it run: seeking again while play() is pending stalls the decoder.
        if (starting.current) return;
        if (!el.seeking && Math.abs(el.currentTime - desired) > 0.25) el.currentTime = desired;
        starting.current = true;
        measureStartup(el);
        const done = () => (starting.current = false);
        el.play().then(done, (e: Error) => {
          // Not unlocked by a click (e.g. playback started from a link): keep the picture moving, muted.
          if (e?.name === "NotAllowedError" && !el.muted) {
            el.muted = true;
            el.play().then(done, done);
            warnMutedOnce();
          } else done();
        });
        setTimeout(done, 1500);
      } else if (!rolling && !el.seeking && Math.abs(el.currentTime - desired) > (master ? 0.6 : 0.35)) {
        // Followers re-sync on real drift. The master drives the clock, so it is only re-synced
        // when it has stalled and the clock moved on without it.
        el.currentTime = desired;
      }
    } else {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - desired) > 0.04) el.currentTime = Math.max(0, desired);
    }
  });
  const preload = parked ? "metadata" : "auto";
  if (clip.type === "audio") return <audio ref={ref as any} src={media.url} preload={preload} />;
  return <video ref={ref} src={media.url} preload={preload} playsInline className="media" />;
}

let warnedMuted = false;
function warnMutedOnce() {
  if (warnedMuted) return;
  warnedMuted = true;
  toast("Press Play again to hear the clip sound", "info", 5000);
}

/**
 * The blurred fill behind a clip: a tiny canvas (36 px wide) redrawn about 12 times a second and
 * stretched by the GPU. Much cheaper than a CSS blur over a full-size, constantly changing layer.
 */
function BlurBackdrop({ get, url, kind, W, H }: { get: () => HTMLVideoElement | null; url: string; kind: string; W: number; H: number }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const img = useRef<HTMLImageElement | null>(null);
  const lastDraw = useRef(0);
  const t = useClock((c) => c.t);
  const cw = 36;
  const ch = Math.max(16, Math.round((36 * H) / W));
  const draw = (src: CanvasImageSource, sw: number, sh: number) => {
    const c = cv.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx || !sw || !sh) return;
    const s = Math.max(c.width / sw, c.height / sh);
    try {
      if ("filter" in ctx) ctx.filter = "blur(1.5px)";
      ctx.drawImage(src, (c.width - sw * s) / 2, (c.height - sh * s) / 2, sw * s, sh * s);
      ctx.filter = "none";
      ctx.fillStyle = "rgba(0,0,0,0.22)";
      ctx.fillRect(0, 0, c.width, c.height);
      lastDraw.current = performance.now();
    } catch {
      /* frame not ready */
    }
  };
  useEffect(() => {
    if (kind !== "image") return;
    const im = new Image();
    im.onload = () => draw(im, im.naturalWidth, im.naturalHeight);
    im.src = url;
    img.current = im;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, kind, cw, ch]);
  useEffect(() => {
    if (kind !== "video") return;
    if (clock.get().playing && performance.now() - lastDraw.current < 80) return;
    const v = get();
    if (v && v.readyState >= 2) draw(v, v.videoWidth, v.videoHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, get, kind]);
  return <canvas ref={cv} width={cw} height={ch} className="blur-bg" />;
}

function MainLayer({
  p,
  c,
  fx,
  t,
  playing,
  muted,
  W,
  H,
  onPick,
  master,
  preload,
  parked,
}: {
  p: Project;
  c: Clip;
  fx: Fx;
  t: number;
  playing: boolean;
  muted: boolean;
  W: number;
  H: number;
  onPick: (e: React.PointerEvent, c: Clip) => void;
  master?: boolean;
  preload?: boolean;
  parked?: boolean;
}) {
  const m = p.media.find((x) => x.id === c.mediaId);
  const elRef = useRef<HTMLVideoElement | null>(null);
  const [getEl] = useState(() => () => elRef.current);
  const [setEl] = useState(() => (el: HTMLVideoElement | null) => {
    elRef.current = el;
  });
  if (!m) return null;
  const local = t - c.start;
  const vs = interpolateKeyframes(c, local);
  const box = fitBox(m, { ...c, transform: { ...c.transform, scale: vs.scale } }, W, H);
  const fade = fadeFactor(c, local);
  const wrap: CSSProperties = {
    opacity: fx.hidden || preload || parked ? 0 : fx.opacity,
    visibility: preload || parked ? "hidden" : undefined,
    transform: `translate(${fx.tx}px, ${fx.ty}px) scale(${fx.scale})`,
    clipPath: fx.clip,
    maskImage: fx.mask,
    WebkitMaskImage: fx.mask,
    filter: fade < 1 ? `brightness(${fade})` : undefined,
  };
  return (
    <div className="main-wrap" style={wrap}>
      {p.background.type === "blur" && !preload && !parked ? <BlurBackdrop get={getEl} url={m.url} kind={m.kind} W={W} H={H} /> : <div className="solid-bg" style={{ background: p.background.color }} />}
      <ClipBox c={c} m={m} vs={vs} box={box} W={W} H={H} fade={1} onPick={onPick}>
        {m.kind === "video" ? (
          <MediaEl clip={c} media={m} active={!preload && !parked} t={t} playing={playing} muted={muted} onEl={setEl} master={master} parked={parked} gain={gainOf(p, c)} />
        ) : (
          <img className="media" src={m.url} alt="" draggable={false} />
        )}
      </ClipBox>
    </div>
  );
}

const gainOf = (p: Project, c: Clip) => p.tracks.find((x) => x.id === c.trackId)?.volume ?? 1;

function ClipBox({ c, m, vs, box, W, H, fade, children, onPick }: { c: Clip; m?: MediaItem; vs: ReturnType<typeof interpolateKeyframes>; box: { w: number; h: number }; W: number; H: number; fade: number; children: React.ReactNode; onPick: (e: React.PointerEvent, c: Clip) => void }) {
  const selectedId = useStore((s) => s.ui.selectedId);
  const cr = c.transform.crop;
  const innerW = box.w / Math.max(0.05, 1 - cr.l - cr.r);
  const innerH = box.h / Math.max(0.05, 1 - cr.t - cr.b);
  const a = c.adjust;
  const style: CSSProperties = {
    width: box.w,
    height: box.h,
    left: W / 2 + vs.x * W - box.w / 2,
    top: H / 2 + vs.y * H - box.h / 2,
    opacity: vs.opacity * fade,
    transform: `rotate(${c.transform.rotation}deg) scale(${c.transform.flipH ? -1 : 1}, ${c.transform.flipV ? -1 : 1})`,
    filter: m && m.kind !== "audio" ? filterCss(c) : undefined,
  };
  return (
    <div className={`clip-box ${selectedId === c.id ? "sel" : ""}`} style={style} onPointerDown={(e) => onPick(e, c)}>
      {!!a.sharpen && (
        <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
          <filter id={`sharp-${c.id}`} colorInterpolationFilters="sRGB">
            <feConvolveMatrix order="3" preserveAlpha="true" kernelMatrix={`0 ${-a.sharpen} 0 ${-a.sharpen} ${1 + 4 * a.sharpen} ${-a.sharpen} 0 ${-a.sharpen} 0`} />
          </filter>
        </svg>
      )}
      <div className="clip-inner" style={{ width: innerW, height: innerH, left: -cr.l * innerW, top: -cr.t * innerH, filter: pictureCss(c) }}>
        {children}
      </div>
      {!!a.grain && <div className="grain" style={{ backgroundImage: GRAIN, opacity: a.grain * 0.45 }} />}
      {a.temperature !== 0 && (
        <div className="tint" style={{ background: a.temperature > 0 ? `rgba(255,140,30,${a.temperature * 0.5})` : `rgba(40,130,255,${-a.temperature * 0.5})` }} />
      )}
      {a.vignette > 0 && <div className="vignette" style={{ background: `radial-gradient(ellipse at center, transparent ${70 - a.vignette * 30}%, rgba(0,0,0,${0.35 + a.vignette * 0.55}) 100%)` }} />}
    </div>
  );
}

export function Preview() {
  const p = useStore((s) => s.project);
  const t = useClock((c) => c.t);
  const playing = useClock((c) => c.playing);
  const recording = useRecorder().recording;
  const { w: W, h: H } = canvasSize(p);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0.3);
  const zoom = useStore((s) => s.ui.playerZoom);
  const scale = zoom === "fit" ? fit : zoom;

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setFit(Math.max(0.05, Math.min((r.width - 24) / W, (r.height - 24) / H)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [W, H]);

  const total = totalDuration(p);
  const main = clipsOnTrack(p, mainTrack(p).id);
  const { fx, veil, white } = mainFx(main, t, W, H);
  const hidden = new Set(p.tracks.filter((x) => x.hidden).map((x) => x.id));
  // The incoming main-track video (latest start under the playhead) drives the clock.
  const masterId = main.filter((c) => fx.has(c.id) && c.type === "video" && !hidden.has(c.trackId)).sort((a, b) => b.start - a.start)[0]?.id;
  const mutedTracks = new Set(p.tracks.filter((x) => x.muted).map((x) => x.id));
  const active = (c: Clip) => t >= c.start && t < clipEnd(c);
  const order = [...p.tracks].reverse().filter((x) => x.type === "overlay" || x.type === "caption" || x.type === "text");

  // Drag a layer on the stage to move it.
  const drag = useRef<{ id: string; x0: number; y0: number; cx: number; cy: number } | null>(null);
  const onPick = (e: React.PointerEvent, c: Clip) => {
    e.stopPropagation();
    setUI({ selectedId: c.id });
    if (isLocked(p, c)) return;
    const vs = interpolateKeyframes(c, clock.get().t - c.start);
    drag.current = { id: c.id, x0: e.clientX, y0: e.clientY, cx: vs.x, cy: vs.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const nx = d.cx + (e.clientX - d.x0) / scale / W;
    const ny = d.cy + (e.clientY - d.y0) / scale / H;
    const snap = (v: number) => (Math.abs(v) < 0.015 ? 0 : v);
    apply(
      (q) =>
        updateClip(q, d.id, (c) =>
          c.keyframes?.length
            ? { keyframes: upsertKeyframe(c, clock.get().t - c.start, { x: snap(nx), y: snap(ny) }) }
            : { transform: { ...c.transform, x: snap(nx), y: snap(ny) } },
        ),
      `drag-${d.id}`,
    );
  };

  const full = useStore((s) => s.ui.fullscreen);
  const missing = useMissing();
  const lost = missing.size ? p.media.find((m) => m.path && missing.has(m.path) && p.clips.some((c) => c.mediaId === m.id && !hidden.has(c.trackId) && active(c))) : undefined;
  return (
    <div className={`preview panel ${full ? "fullscreen" : ""}`}>
      <PlayerHeader W={W} H={H} />
      <div className={`stage-wrap ${zoom === "fit" ? "" : "zoomed"}`} ref={wrapRef} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} onPointerDown={() => setUI({ selectedId: null })}>
        {p.clips.length === 0 ? (
          <EmptyStage />
        ) : (
          <div className="stage-pan" style={zoom === "fit" ? undefined : { width: W * scale + 24, height: H * scale + 24 }}>
          <div className="stage" style={{ width: W, height: H, transform: `translate(-50%, -50%) scale(${scale})` }}>
            {/* One layer per run, so playing across a split keeps the same video element. */}
            {continuousRuns(main.filter((c) => !hidden.has(c.trackId)))
              .map((run) => ({ key: run[0].id, c: clipInRun(run, t) }))
              .map(({ key, c }) => (
                <MainLayer
                  key={key}
                  p={p}
                  c={c}
                  fx={fx.get(c.id) ?? { opacity: 0, tx: 0, ty: 0, scale: 1, hidden: true }}
                  preload={!fx.has(c.id) && c.start > t && c.start - t < PRELOAD}
                  parked={!fx.has(c.id) && !(c.start > t && c.start - t < PRELOAD)}
                  master={c.id === masterId}
                  t={t}
                  playing={playing}
                  muted={recording || mutedTracks.has(c.trackId)}
                  W={W}
                  H={H}
                  onPick={onPick}
                />
              ))}
            {veil > 0 && <div className="dip" style={{ opacity: veil, background: white ? "#fff" : "#000" }} />}
            {order.flatMap((track) =>
              track.hidden
                ? []
                : continuousRuns(clipsOnTrack(p, track.id))
                    .map((run) => ({ key: run[0].id, c: clipInRun(run, t) }))
                    .filter(({ c }) => active(c))
                    .map(({ key, c }) => {
                      const local = t - c.start;
                      const vs = interpolateKeyframes(c, local);
                      const fade = fadeFactor(c, local);
                      if (c.type === "text" || c.type === "sticker") {
                        const img = previewImage(c, W);
                        if (!img) return null;
                        return (
                          <ClipBox key={key} c={c} vs={vs} box={{ w: img.w * vs.scale, h: img.h * vs.scale }} W={W} H={H} fade={fade} onPick={onPick}>
                            <img className="media" src={img.url} alt={c.text?.content ?? c.sticker} draggable={false} />
                          </ClipBox>
                        );
                      }
                      const m = p.media.find((x) => x.id === c.mediaId);
                      if (!m) return null;
                      return (
                        <ClipBox key={key} c={c} m={m} vs={vs} box={fitBox(m, { ...c, transform: { ...c.transform, scale: vs.scale } }, W, H)} W={W} H={H} fade={fade} onPick={onPick}>
                          {m.kind === "video" ? <MediaEl clip={c} media={m} active t={t} playing={playing} muted={recording || mutedTracks.has(c.trackId)} gain={gainOf(p, c)} /> : <img className="media" src={m.url} alt="" draggable={false} />}
                        </ClipBox>
                      );
                    }),
            )}
            {/* Audio-only clips play through hidden elements. */}
            {p.tracks
              .filter((x) => !x.hidden)
              .flatMap((x) => continuousRuns(p.clips.filter((c) => c.type === "audio" && c.trackId === x.id)))
              .map((run) => {
                const c = clipInRun(run, t);
                const m = p.media.find((x) => x.id === c.mediaId);
                const on = active(c);
                return m ? <MediaEl key={run[0].id} clip={c} media={m} active={on} parked={!on} t={t} playing={playing} muted={recording || mutedTracks.has(c.trackId)} gain={gainOf(p, c)} /> : null;
              })}
            {recording && <div className="rec-badge">● REC</div>}
          </div>
          </div>
        )}
        {lost && <MissingNotice m={lost} />}
      </div>
      <PreviewBar t={t} total={total} playing={playing} />
    </div>
  );
}

/** Shown over the player when the clip under the playhead is no longer where the project says. */
function MissingNotice({ m }: { m: MediaItem }) {
  return (
    <div className="missing-notice" role="alert" onPointerDown={(e) => e.stopPropagation()}>
      <b>Can't find {baseName(m.path!)}</b>
      <span>It was moved, renamed or deleted. It used to be in:</span>
      <code>{dirName(m.path!)}</code>
      <Btn icon="search" label="Find file…" kind="primary" onClick={() => void findMissing(m.id)} tip="Show LahLah Video where this file is now" />
    </div>
  );
}

function ScrubBar({ t, total }: { t: number; total: number }) {
  const p = useStore((s) => s.project);
  const bar = useRef<HTMLDivElement>(null);
  if (total <= 0) return <div className="scrub" />;
  const at = (x: number) => {
    const r = bar.current!.getBoundingClientRect();
    seek(Math.max(0, Math.min(1, (x - r.left) / r.width)) * total);
  };
  const pos = (s: number) => `${Math.min(100, (s / total) * 100)}%`;
  return (
    <div
      className="scrub"
      ref={bar}
      role="slider"
      tabIndex={0}
      aria-label="Position in the video"
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(t)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        at(e.clientX);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && at(e.clientX)}
    >
      <div className="scrub-track">
        <div className="scrub-done" style={{ width: pos(t) }} />
        {markersOf(p).map((m) => (
          <i key={m.id} style={{ left: pos(m.t), background: m.color }} />
        ))}
      </div>
      <div className="scrub-knob" style={{ left: pos(t) }} />
    </div>
  );
}

function PreviewBar({ t, total, playing }: { t: number; total: number; playing: boolean }) {
  const p = useStore((s) => s.project);
  const full = useStore((s) => s.ui.fullscreen);
  const loop = useStore((s) => s.ui.loop);
  return (
    <div className="preview-foot">
      <ScrubBar t={t} total={total} />
      <div className="preview-bar">
        <div className="pb-left">
          <span className="timecode">
            <b>{timecode(t, p.fps)}</b> <span className="of">/ {timecode(total, p.fps)}</span>
          </span>
        </div>
        <div className="pb-mid">
          <Btn icon="start" className="edge" tip="Go to start (Home)" onClick={() => seek(0)} kind="ghost" />
          <Btn icon="prev" tip="Previous cut or marker (↑)" onClick={() => jump(-1)} kind="ghost" />
          <button type="button" className="play-btn" onClick={togglePlay} title="Play / pause (Space)" aria-label="Play or pause">
            <Icon name={playing ? "pause" : "play"} size={20} />
          </button>
          <Btn icon="next" tip="Next cut or marker (↓)" onClick={() => jump(1)} kind="ghost" />
          <Btn icon="loop" tip={loop ? "Loop is on (L)" : "Loop the video (L)"} active={loop} onClick={() => setUI({ loop: !loop })} kind="ghost" />
        </div>
        <div className="pb-right">
          <label className="ratio-select" title="Canvas shape: 9:16 for TikTok, Shorts and Reels; 16:9 for YouTube">
            <select value={p.aspect} aria-label="Canvas shape" onChange={(e) => apply((q) => setAspect(q, e.target.value as AspectId))}>
              {(Object.keys(ASPECTS) as AspectId[]).map((id) => (
                <option key={id} value={id} title={ASPECTS[id].hint}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <Btn icon="fullscreen" tip={full ? "Exit full screen (Esc)" : "Full screen preview"} onClick={() => setUI({ fullscreen: !full })} kind="ghost" />
        </div>
      </div>
    </div>
  );
}

export function timecode(s: number, fps: number) {
  const f = Math.floor((s - Math.floor(s)) * fps);
  const t = Math.floor(s);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(t / 3600))}:${pad(Math.floor((t % 3600) / 60))}:${pad(t % 60)}:${pad(f)}`;
}

function PlayerHeader({ W, H }: { W: number; H: number }) {
  const zoom = useStore((s) => s.ui.playerZoom);
  const [open, setOpen] = useState(false);
  const p = useStore((s) => s.project);
  const full = useStore((s) => s.ui.fullscreen);
  return (
    <div className="panel-head">
      <select className="zoom-select" value={String(zoom)} aria-label="Player zoom" title="Player zoom" onChange={(e) => setUI({ playerZoom: e.target.value === "fit" ? "fit" : Number(e.target.value) })}>
        <option value="fit">Fit</option>
        {[0.25, 0.5, 1, 2].map((z) => (
          <option key={z} value={z}>
            {z * 100}%
          </option>
        ))}
      </select>
      <span className="player-meta">
        {W} × {H} · {p.fps} fps
      </span>
      <div className="file-menu">
        <button type="button" className="mini" title="Player options" onClick={() => setOpen(!open)}>
          <Icon name="menu" size={16} />
        </button>
        {open && (
          <ul role="menu" className="right" onMouseLeave={() => setOpen(false)}>
            <li>
              <button type="button" onClick={() => (setOpen(false), setUI({ fullscreen: !full }))}>
                {full ? "Exit full screen" : "Full screen"}
              </button>
            </li>
            <li className="sep" />
            <li>
              <button type="button" onClick={() => (setOpen(false), apply((q) => ({ ...q, background: { ...q.background, type: "blur" } })))}>
                Background: blur {p.background.type === "blur" ? "✓" : ""}
              </button>
            </li>
            <li>
              <button type="button" onClick={() => (setOpen(false), apply((q) => ({ ...q, background: { ...q.background, type: "color" } })))}>
                Background: solid colour {p.background.type === "color" ? "✓" : ""}
              </button>
            </li>
          </ul>
        )}
      </div>
    </div>
  );
}
