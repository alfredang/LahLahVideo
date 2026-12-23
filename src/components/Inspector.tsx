import { useEffect, useState } from "react";
import { apply, clock, InspectorTab, setUI, useClock, useStore } from "../lib/store";
import { toggleVoiceOver } from "../lib/recorder";
import { ASPECTS, AspectId, Clip, TextStyle, Project, TRANSITIONS, TransitionType } from "../lib/types";
import {
  clamp,
  clipsOnTrack,
  interpolateKeyframes,
  isLocked,
  LayoutId,
  layoutTransform,
  mainTrack,
  canvasSize,
  LOOKS,
  setAspect,
  setSpeed,
  setTransition,
  TEXT_PRESETS,
  TEXT_PRESET_LABELS,
  trackOf,
  updateClip,
  upsertKeyframe,
  VisualState,
} from "../lib/project";
import { blockedByLock } from "../actions";
import { previewImage } from "../lib/raster";
import { saveProject } from "../actions";
import { Btn, Icon, Section, Seg, Slider } from "./ui";

type Tab = InspectorTab;

const TAB_ICON: Record<Tab, string> = { text: "text", video: "film", audio: "volume", speed: "speed", animation: "animate", adjust: "sliders", transition: "transition" };

const LAYOUTS: { id: LayoutId; label: string; tip: string }[] = [
  { id: "center", label: "Fit", tip: "Whole picture, centred" },
  { id: "fill", label: "Fill", tip: "Fill the canvas; the edges may be cut off" },
  { id: "tl", label: "Top left", tip: "Picture-in-picture, top left" },
  { id: "tr", label: "Top right", tip: "Picture-in-picture, top right" },
  { id: "bl", label: "Bottom left", tip: "Picture-in-picture, bottom left" },
  { id: "br", label: "Bottom right", tip: "Picture-in-picture, bottom right" },
];

const pct = (v: number) => `${Math.round(v * 100)}%`;
const secs = (v: number) => `${v.toFixed(1)}s`;

export function Inspector() {
  const p = useStore((s) => s.project);
  const selectedId = useStore((s) => s.ui.selectedId);
  const c = p.clips.find((x) => x.id === selectedId);
  if (!c) return <ProjectSettings p={p} />;
  return <ClipInspector key={c.id} p={p} c={c} />;
}

function ClipInspector({ p, c }: { p: Project; c: Clip }) {
  const isVisual = c.type !== "audio";
  const isMedia = c.type === "video" || c.type === "image";
  const hasSound = c.type === "audio" || (c.type === "video" && p.media.find((m) => m.id === c.mediaId)?.hasAudio !== false);
  const isMain = trackOf(p, c)?.type === "main";
  const afterCut = isMain && clipsOnTrack(p, mainTrack(p).id)[0]?.id !== c.id;
  const locked = isLocked(p, c);
  const tabs: { id: Tab; label: string }[] = [
    ...(c.type === "text" ? [{ id: "text" as Tab, label: "Text" }] : []),
    ...(isVisual ? [{ id: "video" as Tab, label: c.type === "video" || c.type === "image" ? "Video" : "Basic" }] : []),
    ...(hasSound ? [{ id: "audio" as Tab, label: "Audio" }] : []),
    ...(c.type === "video" || c.type === "audio" ? [{ id: "speed" as Tab, label: "Speed" }] : []),
    { id: "animation", label: "Animate" },
    ...(isMedia ? [{ id: "adjust" as Tab, label: "Colour" }] : []),
    ...(afterCut ? [{ id: "transition" as Tab, label: "Transition" }] : []),
  ];
  const request = useStore((s) => s.ui.inspectorTab);
  const section = useStore((s) => s.ui.inspectorSection);
  const [tab, setTab] = useState<Tab>(request && tabs.some((x) => x.id === request) ? request : tabs[0].id);
  const [cropAsked, setCropAsked] = useState(0);
  useEffect(() => {
    if (request && section === "crop") setCropAsked((n) => n + 1);
    if (request && tabs.some((x) => x.id === request)) setTab(request);
    if (request) setUI({ inspectorTab: undefined, inspectorSection: undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  // Follow the playhead only while paused; during playback the panel would re-render every frame.
  const tPaused = useClock((x) => (x.playing ? -1 : x.t));
  const t = tPaused < 0 ? clock.get().t : tPaused;
  const local = clamp(t - c.start, 0, c.duration);
  const vs = interpolateKeyframes(c, local);
  const m = p.media.find((x) => x.id === c.mediaId);
  const key = (k: string) => `${c.id}-${k}`;
  const upd = (patch: Partial<Clip> | ((x: Clip) => Partial<Clip>), k: string) => apply((q) => updateClip(q, c.id, patch), key(k));

  const hasKf = (prop: keyof VisualState) => (c.keyframes ?? []).some((k) => k[prop] !== undefined);
  const setVis = (prop: keyof VisualState, v: number) => {
    if (hasKf(prop)) upd((x) => ({ keyframes: upsertKeyframe(x, clock.get().t - x.start, { [prop]: v }) }), prop);
    else upd((x) => ({ transform: { ...x.transform, [prop]: v } }), prop);
  };
  const kfToggle = (prop: keyof VisualState) => ({
    on: hasKf(prop),
    toggle: () => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: upsertKeyframe(x, clock.get().t - x.start, { [prop]: interpolateKeyframes(x, clock.get().t - x.start)[prop] }) }))),
  });

  return (
    <>
      <div className="insp-title">
        <strong>{c.type === "text" ? "Text" : c.type === "sticker" ? `Sticker ${c.sticker}` : (c.label ?? m?.name ?? "Clip")}</strong>
        <span className="muted-label">
          {secs(c.duration)} on {trackOf(p, c)?.name}
        </span>
      </div>
      <div className="insp-tabs">
        {tabs.map((x) => (
          <button type="button" key={x.id} className={tab === x.id ? "on" : ""} title={x.label} onClick={() => setTab(x.id)}>
            <Icon name={TAB_ICON[x.id]} size={17} />
            <span>{x.label}</span>
          </button>
        ))}
      </div>
      {locked && (
        <div className="lock-note">
          <Icon name="lock" size={15} /> {trackOf(p, c)?.name} is locked
          <Btn label="Unlock" onClick={() => apply((q) => ({ ...q, tracks: q.tracks.map((x) => (x.id === c.trackId ? { ...x, locked: false } : x)) }))} />
        </div>
      )}
      <fieldset className="insp-body" disabled={locked}>
        {tab === "text" && c.text && <TextEditor c={c} upd={upd} W={canvasSize(p).w} />}

        {tab === "video" && (
          <>
            <Section
              title="Transform"
              onReset={() => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: (x.keyframes ?? []).map(({ t: at, opacity }) => ({ t: at, opacity })).filter((k) => k.opacity !== undefined), transform: { ...x.transform, x: 0, y: 0, scale: 1, rotation: 0, flipH: false, flipV: false } })))}
            >
              <Slider label="Size" value={vs.scale} min={0.1} max={4} onChange={(v) => setVis("scale", v)} format={pct} reset={1} keyframe={kfToggle("scale")} />
              <Slider label="Left / right" value={vs.x} min={-1} max={1} onChange={(v) => setVis("x", v)} format={pct} reset={0} keyframe={kfToggle("x")} tip="Or drag the clip in the player" />
              <Slider label="Up / down" value={vs.y} min={-1} max={1} onChange={(v) => setVis("y", v)} format={pct} reset={0} keyframe={kfToggle("y")} />
              <Slider label="Rotate" value={c.transform.rotation} min={-180} max={180} step={1} onChange={(v) => upd((x) => ({ transform: { ...x.transform, rotation: v } }), "rot")} format={(v) => `${Math.round(v)}°`} reset={0} />
              <div className="row">
                <Btn label="Flip ↔" tip="Mirror left to right" active={c.transform.flipH} onClick={() => upd((x) => ({ transform: { ...x.transform, flipH: !x.transform.flipH } }), "flipH")} />
                <Btn label="Flip ↕" tip="Flip upside down" active={c.transform.flipV} onClick={() => upd((x) => ({ transform: { ...x.transform, flipV: !x.transform.flipV } }), "flipV")} />
              </div>
            </Section>
            {isMedia && (
              <Section title="Layout">
                <div className="layouts">
                  {LAYOUTS.map((l) => (
                    <button type="button" key={l.id} title={l.tip} onClick={() => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: (x.keyframes ?? []).map(({ t: at, opacity }) => ({ t: at, opacity })).filter((k) => k.opacity !== undefined), transform: { ...x.transform, ...layoutTransform(q, x, l.id) } })))}>
                      <span className={`lay ${l.id}`} />
                      {l.label}
                    </button>
                  ))}
                </div>
              </Section>
            )}
            {isMedia && (
              <Section title="Crop" closed reveal={cropAsked} onReset={() => upd((x) => ({ transform: { ...x.transform, crop: { l: 0, t: 0, r: 0, b: 0 } } }), "crop0")}>
                {(["l", "r", "t", "b"] as const).map((side) => (
                  <Slider
                    key={side}
                    label={{ l: "Left", r: "Right", t: "Top", b: "Bottom" }[side]}
                    value={c.transform.crop[side]}
                    min={0}
                    max={0.45}
                    onChange={(v) => upd((x) => ({ transform: { ...x.transform, crop: { ...x.transform.crop, [side]: v } } }), `crop${side}`)}
                    format={pct}
                    reset={0}
                  />
                ))}
              </Section>
            )}
            <Section title="Blend" onReset={() => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: (x.keyframes ?? []).map(({ opacity: _, ...k }) => k).filter((k) => Object.keys(k).length > 1), transform: { ...x.transform, opacity: 1 } })))}>
              <Slider label="Opacity" value={vs.opacity} min={0} max={1} onChange={(v) => setVis("opacity", v)} format={pct} reset={1} keyframe={kfToggle("opacity")} />
            </Section>
            {isMain && (
              <Section title="Background" closed>
                <BackgroundPicker p={p} />
              </Section>
            )}
          </>
        )}

        {tab === "transition" && (
          <>
            <p className="hint">How the clip before this one changes into it.</p>
            <TransitionGrid value={c.transitionIn?.type ?? "cut"} onPick={(type) => apply((q) => setTransition(q, c.id, type, c.transitionIn?.duration ?? 0.5))} />
            {c.transitionIn && <Slider label="Length" value={c.transitionIn.duration} min={0.1} max={2} step={0.1} onChange={(v) => apply((q) => setTransition(q, c.id, c.transitionIn!.type, v), key("tlen"))} format={secs} reset={0.5} />}
          </>
        )}

        {tab === "speed" && (
          <>
            <Slider label="Speed" value={c.speed} min={0.25} max={4} step={0.05} onChange={(v) => apply((q) => setSpeed(q, c.id, v), key("speed"))} format={(v) => `${v.toFixed(2)}x`} reset={1} />
            <div className="row wrap">
              {[0.25, 0.5, 1, 1.5, 2, 4].map((s) => (
                <Btn key={s} label={`${s}x`} active={c.speed === s} onClick={() => apply((q) => setSpeed(q, c.id, s))} />
              ))}
            </div>
            <p className="hint">Faster clips get shorter on the timeline. Voices keep their pitch.</p>
          </>
        )}

        {tab === "audio" && (
          <>
            <Slider label="Volume" value={c.volume} min={0} max={2} onChange={(v) => upd({ volume: v, muted: false }, "vol")} format={pct} reset={1} />
            <div className="row">
              <Btn icon={c.muted ? "mute" : "volume"} label={c.muted ? "Muted" : "Mute"} active={c.muted} onClick={() => upd({ muted: !c.muted }, "mute")} />
            </div>
            {c.type === "audio" && (
              <>
                <span className="field-label">This sound is</span>
                <Seg
                  value={c.audioRole ?? "sfx"}
                  options={[
                    { id: "music", label: "Music", tip: "Ducks under voice-over" },
                    { id: "vo", label: "Voice-over", tip: "Music ducks under this" },
                    { id: "sfx", label: "Sound effect" },
                  ]}
                  onChange={(v) => upd({ audioRole: v }, "role")}
                />
              </>
            )}
            <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.min(5, c.duration / 2)} onChange={(v) => upd({ fadeIn: v }, "fi")} format={secs} reset={0} />
            <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.min(5, c.duration / 2)} onChange={(v) => upd({ fadeOut: v }, "fo")} format={secs} reset={0} />
            <h4>Voice-over</h4>
            <Btn icon="mic" label="Record voice-over" tip="Records from your microphone from the playhead (R)" onClick={toggleVoiceOver} className="wide" />
          </>
        )}

        {tab === "animation" && (
          <>
            <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.min(5, c.duration / 2)} onChange={(v) => upd({ fadeIn: v }, "fi")} format={secs} reset={0} />
            <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.min(5, c.duration / 2)} onChange={(v) => upd({ fadeOut: v }, "fo")} format={secs} reset={0} />
            {isVisual && (
              <>
                <h4>Keyframes</h4>
                <p className="hint">Park the playhead, press ◆ next to Left/right, Up/down, Size or Opacity on the Video or Basic tab, then move the playhead and change the value. LahLah animates between them.</p>
                <div className="row wrap">
                  <Btn label="Ken Burns zoom" tip="Slow zoom from 100% to 115% across the clip" onClick={() => apply((q) => updateClip(q, c.id, { keyframes: [{ t: 0, scale: 1 }, { t: c.duration, scale: 1.15 }] }))} />
                  <Btn label="Pop in" tip="Grow from 60% with a fade in the first half second" onClick={() => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: [{ t: 0, scale: x.transform.scale * 0.6, opacity: 0 }, { t: Math.min(0.5, c.duration), scale: x.transform.scale, opacity: 1 }] })))} />
                  <Btn label="Slide up" tip="Rise into place over half a second" onClick={() => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: [{ t: 0, y: x.transform.y + 0.15, opacity: 0 }, { t: Math.min(0.5, c.duration), y: x.transform.y, opacity: 1 }] })))} />
                  <Btn label="Clear" kind="danger" disabled={!c.keyframes?.length} onClick={() => apply((q) => updateClip(q, c.id, { keyframes: [] }))} />
                </div>
                <ul className="kf-list">
                  {(c.keyframes ?? []).map((k, i) => (
                    <li key={i}>
                      <button type="button" className="linkish" onClick={() => clock.set({ ...clock.get(), t: c.start + k.t })}>
                        ◆ {k.t.toFixed(2)}s
                      </button>
                      <span>
                        {(["x", "y", "scale", "opacity"] as const)
                          .filter((pr) => k[pr] !== undefined)
                          .map((pr) => `${pr} ${pr === "scale" || pr === "opacity" ? pct(k[pr]!) : k[pr]!.toFixed(2)}`)
                          .join(" · ")}
                      </span>
                      <button type="button" className="mini" title="Delete keyframe" onClick={() => apply((q) => updateClip(q, c.id, (x) => ({ keyframes: (x.keyframes ?? []).filter((_, j) => j !== i) })))}>
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}

        {tab === "adjust" && (
          <>
            <Section title="Looks" onReset={() => apply((q) => updateClip(q, c.id, (x) => ({ adjust: { ...x.adjust, ...LOOKS[0].adjust, look: LOOKS[0].id } })))}>
            <div className="looks">
              {LOOKS.map((l) => (
                <button type="button" key={l.id} className={`look ${c.adjust.look === l.id || (!c.adjust.look && l.id === "none") ? "on" : ""}`} onClick={() => apply((q) => updateClip(q, c.id, (x) => ({ adjust: { ...x.adjust, ...l.adjust, look: l.id } })))}>
                  <span className="swatch" style={{ background: l.swatch }} />
                  {l.name}
                </button>
              ))}
            </div>
            </Section>
            <Section title="Colour" onReset={() => upd((x) => ({ adjust: { ...x.adjust, brightness: 0, contrast: 1, saturation: 1, temperature: 0, vignette: 0, look: undefined } }), "col0")}>
            <Slider label="Brightness" value={c.adjust.brightness} min={-0.5} max={0.5} onChange={(v) => upd((x) => ({ adjust: { ...x.adjust, brightness: v } }), "br")} format={(v) => (v > 0 ? "+" : "") + Math.round(v * 100)} factor={100} reset={0} />
            <Slider label="Contrast" value={c.adjust.contrast} min={0.5} max={1.8} onChange={(v) => upd((x) => ({ adjust: { ...x.adjust, contrast: v } }), "ct")} format={pct} reset={1} />
            <Slider label="Saturation" value={c.adjust.saturation} min={0} max={2.5} onChange={(v) => upd((x) => ({ adjust: { ...x.adjust, saturation: v } }), "sat")} format={pct} reset={1} />
            <Slider label="Temperature" value={c.adjust.temperature} min={-1} max={1} onChange={(v) => upd((x) => ({ adjust: { ...x.adjust, temperature: v } }), "temp")} format={(v) => (v > 0 ? "Warm " : v < 0 ? "Cool " : "") + Math.round(Math.abs(v) * 100)} factor={100} reset={0} />
            <Slider label="Vignette" value={c.adjust.vignette} min={0} max={1} onChange={(v) => upd((x) => ({ adjust: { ...x.adjust, vignette: v } }), "vig")} format={pct} reset={0} />
            </Section>
            <Section title="Picture effects" onReset={() => upd((x) => ({ adjust: { ...x.adjust, blur: 0, sharpen: 0, grain: 0, hue: 0, invert: false } }), "fx0")}>
              <PictureEffects c={c} />
            </Section>
          </>
        )}
      </fieldset>
    </>
  );
}

/** Blur, sharpen, film grain, hue and negative. Also used by the Effects panel. */
export function PictureEffects({ c }: { c: Clip | null }) {
  if (!c) return <p className="hint">Select a video or photo clip to use these.</p>;
  const a = c.adjust;
  const upd = (patch: Partial<Clip["adjust"]>, k: string) => !blockedByLock(c) && apply((q) => updateClip(q, c.id, (x) => ({ adjust: { ...x.adjust, ...patch } })), `${c.id}-fx-${k}`);
  return (
    <>
      <Slider label="Blur" value={a.blur ?? 0} min={0} max={1} onChange={(v) => upd({ blur: v }, "blur")} format={pct} reset={0} />
      <Slider label="Sharpen" value={a.sharpen ?? 0} min={0} max={1} onChange={(v) => upd({ sharpen: v }, "sharpen")} format={pct} reset={0} />
      <Slider label="Film grain" value={a.grain ?? 0} min={0} max={1} onChange={(v) => upd({ grain: v }, "grain")} format={pct} reset={0} />
      <Slider label="Hue" value={a.hue ?? 0} min={-180} max={180} step={1} onChange={(v) => upd({ hue: v }, "hue")} format={(v) => `${Math.round(v)}°`} reset={0} />
      <label className="check">
        <input type="checkbox" checked={!!a.invert} onChange={(e) => upd({ invert: e.target.checked }, "invert")} /> Negative
      </label>
    </>
  );
}

function TextEditor({ c, upd, W }: { c: Clip; W: number; upd: (patch: Partial<Clip> | ((x: Clip) => Partial<Clip>), k: string) => void }) {
  const s = c.text!;
  // Left- and right-aligned text grows away from its own edge, so a lower third stays on its margin.
  const set = (patch: Partial<TextStyle>, k: string) =>
    upd((x) => {
      const text = { ...x.text!, ...patch };
      if (text.align === "center" || patch.align || x.keyframes?.length) return { text };
      const grow = (previewImage({ ...x, text }, W)?.w ?? 0) - (previewImage(x, W)?.w ?? 0);
      const dx = ((grow * x.transform.scale) / 2 / W) * (text.align === "left" ? 1 : -1);
      return { text, transform: { ...x.transform, x: clamp(x.transform.x + dx, -1, 1) } };
    }, k);
  return (
    <>
      <textarea className="text-input" value={s.content} rows={3} onChange={(e) => set({ content: e.target.value }, "content")} placeholder="Type your text" />
      <span className="field-label">Style</span>
      <div className="presets">
        {Object.keys(TEXT_PRESETS).map((id) => (
          <button type="button" key={id} className={s.preset === id ? "on" : ""} onClick={() => set({ ...TEXT_PRESETS[id], preset: id }, "preset")}>
            {TEXT_PRESET_LABELS[id]}
          </button>
        ))}
      </div>
      <Slider label="Text size" value={s.size} min={24} max={220} step={1} onChange={(v) => set({ size: v }, "size")} format={(v) => `${Math.round(v)}`} />
      <div className="row colours">
        <label title="Text colour">
          Text <input type="color" value={s.color.slice(0, 7)} onChange={(e) => set({ color: e.target.value }, "color")} />
        </label>
        <label title="Outline colour">
          Outline <input type="checkbox" checked={!!s.stroke} onChange={(e) => set({ stroke: e.target.checked ? "#000000" : undefined }, "strokeOn")} />
          {s.stroke && <input type="color" value={s.stroke.slice(0, 7)} onChange={(e) => set({ stroke: e.target.value }, "stroke")} />}
        </label>
        <label title="Box behind the text">
          Box <input type="checkbox" checked={!!s.bg} onChange={(e) => set({ bg: e.target.checked ? "#000000b3" : undefined }, "bgOn")} />
          {s.bg && <input type="color" value={s.bg.slice(0, 7)} onChange={(e) => set({ bg: e.target.value + "cc" }, "bg")} />}
        </label>
      </div>
      <div className="row">
        <Btn label="B" tip="Bold" active={s.bold} onClick={() => set({ bold: !s.bold }, "bold")} />
        <Btn label="I" tip="Italic" active={!!s.italic} onClick={() => set({ italic: !s.italic }, "italic")} />
        <Seg value={s.align} options={[{ id: "left", label: "Left" }, { id: "center", label: "Centre" }, { id: "right", label: "Right" }]} onChange={(v) => set({ align: v }, "align")} />
      </div>
      <span className="field-label">Font</span>
      <select value={s.font} onChange={(e) => set({ font: e.target.value }, "font")}>
        {["Inter, Arial, sans-serif", "Arial Black, Arial, sans-serif", "Georgia, serif", "Trebuchet MS, Arial, sans-serif", "Courier New, monospace", "Impact, Arial Black, sans-serif", "Comic Sans MS, Comic Sans, cursive"].map((f) => (
          <option key={f} value={f}>
            {f.split(",")[0]}
          </option>
        ))}
      </select>
    </>
  );
}

export const TRANSITION_INFO: Record<TransitionType, { label: string; tip: string; icon: string }> = {
  cut: { label: "Cut", tip: "Straight cut, no effect", icon: "▮▮" },
  crossfade: { label: "Crossfade", tip: "One shot melts into the next", icon: "◐" },
  slide: { label: "Slide", tip: "Next shot pushes in from the right", icon: "⇠" },
  zoom: { label: "Zoom", tip: "Punch in, then reveal the next shot", icon: "⊕" },
  wipe: { label: "Wipe", tip: "A hard edge sweeps across", icon: "▧" },
  dip: { label: "Dip to black", tip: "Fade out to black, then fade in", icon: "●" },
  flash: { label: "Flash", tip: "A quick white flash between the shots", icon: "✺" },
  slideright: { label: "Slide right", tip: "Next shot pushes in from the left", icon: "⇢" },
  slideup: { label: "Slide up", tip: "Next shot pushes in from the bottom", icon: "⇡" },
  slidedown: { label: "Slide down", tip: "Next shot pushes in from the top", icon: "⇣" },
  wiperight: { label: "Wipe right", tip: "A hard edge sweeps left to right", icon: "◧" },
  wipeup: { label: "Wipe up", tip: "A hard edge sweeps upwards", icon: "⬓" },
  wipedown: { label: "Wipe down", tip: "A hard edge sweeps downwards", icon: "⬒" },
  circleopen: { label: "Circle open", tip: "Next shot opens from a circle in the middle", icon: "◎" },
  circleclose: { label: "Circle close", tip: "Next shot closes in from the edges", icon: "◉" },
};

export function TransitionGrid({ value, onPick }: { value: TransitionType; onPick: (t: TransitionType) => void }) {
  return (
    <div className="trans-grid">
      {TRANSITIONS.map((t) => (
        <button type="button" key={t} className={value === t ? "on" : ""} title={TRANSITION_INFO[t].tip} onClick={() => onPick(t)}>
          <span className="trans-icon">{TRANSITION_INFO[t].icon}</span>
          {TRANSITION_INFO[t].label}
        </button>
      ))}
    </div>
  );
}

/** Nothing selected: the settings of the whole video, ready to change. */
function ProjectSettings({ p }: { p: Project }) {
  const path = useStore((s) => s.ui.projectPath);
  const { w, h } = ASPECTS[p.aspect];
  return (
    <>
      <div className="insp-title">
        <strong>Your video</strong>
        <span className="muted-label">Select a clip on the timeline to edit that clip</span>
      </div>
      <div className="insp-body">
        <label className="field-label" htmlFor="video-name">
          Name
        </label>
        <input id="video-name" className="text-field" value={p.name} onChange={(e) => apply((q) => ({ ...q, name: e.target.value }), "name")} />
        <span className="field-label">Shape</span>
        <div className="shapes">
          {(Object.keys(ASPECTS) as AspectId[]).map((id) => (
            <button type="button" key={id} className={p.aspect === id ? "on" : ""} aria-pressed={p.aspect === id} title={ASPECTS[id].hint} onClick={() => apply((q) => setAspect(q, id))}>
              <i style={{ aspectRatio: id.replace(":", "/"), [ASPECTS[id].w >= ASPECTS[id].h ? "width" : "height"]: 22 }} />
              {id}
            </button>
          ))}
        </div>
        <p className="hint">
          {ASPECTS[p.aspect].hint}, {w} × {h}. Export up to 4K.
        </p>
        <span className="field-label">Frames per second</span>
        <Seg value={String(p.fps)} options={["24", "25", "30", "50", "60"].map((f) => ({ id: f, label: f }))} onChange={(v) => apply((q) => ({ ...q, fps: Number(v) }))} />
        <BackgroundPicker p={p} />
        <label className="check" title="Lower the music automatically while a voice-over plays">
          <input type="checkbox" checked={p.ducking} onChange={(e) => apply((q) => ({ ...q, ducking: e.target.checked }))} /> Lower music under voice-over
        </label>
        <div className="saved-line">
          <span>Saved in</span>
          {path ? (
            <b title={path}>{path.split(/[\\/]/).slice(-2).join(" › ")}</b>
          ) : (
            <button type="button" className="linkish" title="LahLah keeps a copy as you work. Save a project file to keep it for good." onClick={() => void saveProject()}>
              This app only. Save as a file…
            </button>
          )}
        </div>
        {p.higgsfield?.name && (
          <div className="saved-line">
            <span>Higgsfield project</span>
            <b>{p.higgsfield.name}</b>
          </div>
        )}
      </div>
    </>
  );
}

function BackgroundPicker({ p }: { p: Project }) {
  return (
    <>
      <span className="field-label">Fill behind clips that do not cover the frame</span>
      <div className="row">
        <Seg<"blur" | "color">
          value={p.background.type}
          options={[
            { id: "blur", label: "Blur", tip: "A blurred copy of the clip fills the edges" },
            { id: "color", label: "Colour", tip: "A solid colour fills the edges" },
          ]}
          onChange={(type) => apply((q) => ({ ...q, background: { ...q.background, type } }))}
        />
        {p.background.type === "color" && (
          <input type="color" value={p.background.color} title="Background colour" onChange={(e) => apply((q) => ({ ...q, background: { ...q.background, color: e.target.value } }), "bg-color")} />
        )}
      </div>
    </>
  );
}
