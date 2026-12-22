import { apply, setUI, useStore } from "../lib/store";
import { Track } from "../lib/types";
import { Btn, Icon } from "./ui";

/** One fader per track that can make a sound. Levels multiply each clip's own volume. */
export function Mixer() {
  const tracks = useStore((s) => s.project.tracks);
  const ducking = useStore((s) => s.project.ducking);
  const sound = tracks.filter((t) => t.type === "main" || t.type === "overlay" || t.type === "audio");
  const patch = (id: string, p: Partial<Track>, key?: string) => apply((q) => ({ ...q, tracks: q.tracks.map((t) => (t.id === id ? { ...t, ...p } : t)) }), key);
  return (
    <div className="inspector panel">
      <div className="panel-head">
        <span>Mixer</span>
        <Btn icon="x" kind="ghost" tip="Close the mixer and show the Inspector" onClick={() => setUI({ mixerOpen: false })} />
      </div>
      <div className="insp-body">
        {sound.map((t) => {
          const v = t.volume ?? 1;
          return (
            <div key={t.id} className={`mix-row ${t.muted ? "muted" : ""}`}>
              <button type="button" className="mini" title={t.muted ? `Unmute ${t.name}` : `Mute ${t.name}`} aria-label={t.muted ? `Unmute ${t.name}` : `Mute ${t.name}`} onClick={() => patch(t.id, { muted: !t.muted })}>
                <Icon name={t.muted ? "mute" : "volume"} size={16} />
              </button>
              <label>
                <span>{t.name}</span>
                <input type="range" min={0} max={2} step={0.01} value={v} onChange={(e) => patch(t.id, { volume: Number(e.target.value) }, `mix-${t.id}`)} onDoubleClick={() => patch(t.id, { volume: 1 })} />
              </label>
              <span className="slider-value">{Math.round(v * 100)}%</span>
            </div>
          );
        })}
        <label className="check" title="Lower the music automatically while a voice-over plays">
          <input type="checkbox" checked={ducking} onChange={(e) => apply((q) => ({ ...q, ducking: e.target.checked }))} /> Lower music under voice-over
        </label>
        <p className="hint">Double-click a fader to reset it. The player tops out at 100%; louder levels and the lowered music are heard in the exported video.</p>
      </div>
    </div>
  );
}
