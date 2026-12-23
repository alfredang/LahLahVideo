import { setUI, useStore } from "../lib/store";
import { Inspector } from "./Inspector";
import { Mixer } from "./Mixer";
import { Icon } from "./ui";

/** The right-hand panel. Inspector (the selected clip, or the video itself) and Mixer are its two tabs. */
export function RightPanel() {
  const mixer = useStore((s) => s.ui.mixerOpen);
  const tab = (on: boolean, id: "inspector" | "mixer", label: string, tip: string) => (
    <button type="button" role="tab" id={`tab-${id}`} aria-selected={on} aria-controls="right-body" className={on ? "on" : ""} title={tip} onClick={() => setUI({ mixerOpen: id === "mixer" })}>
      <Icon name={id} size={16} />
      {label}
    </button>
  );
  return (
    <aside className="inspector panel" aria-label="Inspector and Mixer">
      <div className="panel-tabs">
        <div role="tablist" aria-label="Right panel">
          {tab(!mixer, "inspector", "Inspector", "Change the selected clip, or the whole video")}
          {tab(mixer, "mixer", "Mixer", "The loudness of each track")}
        </div>
        <button type="button" className="mini" title="Close this panel for a bigger player" aria-label="Close panel" onClick={() => setUI({ compact: true })}>
          <Icon name="x" size={15} />
        </button>
      </div>
      <div className="right-body" id="right-body" role="tabpanel" aria-labelledby={mixer ? "tab-mixer" : "tab-inspector"}>
        {mixer ? <Mixer /> : <Inspector />}
      </div>
    </aside>
  );
}
