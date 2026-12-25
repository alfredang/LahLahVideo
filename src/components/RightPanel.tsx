import { RightTab, setUI, useStore } from "../lib/store";
import { Check } from "./Check";
import { Inspector } from "./Inspector";
import { Mixer } from "./Mixer";
import { Icon } from "./ui";

const TABS: { id: RightTab; label: string; icon: string; tip: string }[] = [
  { id: "inspector", label: "Inspector", icon: "inspector", tip: "Change the selected clip, or the whole video" },
  { id: "mixer", label: "Mixer", icon: "mixer", tip: "The loudness of each track" },
  { id: "check", label: "Check", icon: "checklist", tip: "Look for problems before you post" },
];

/** The right-hand panel. Inspector (the selected clip, or the video itself), Mixer and Check are its tabs. */
export function RightPanel() {
  const tab = useStore((s) => s.ui.rightTab);
  return (
    <aside className="inspector panel" aria-label="Inspector, Mixer and Check">
      <div className="panel-tabs">
        <div role="tablist" aria-label="Right panel">
          {TABS.map((t) => (
            <button type="button" role="tab" key={t.id} id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls="right-body" className={tab === t.id ? "on" : ""} title={t.tip} onClick={() => setUI({ rightTab: t.id })}>
              <Icon name={t.icon} size={16} />
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" className="mini" title="Close this panel for a bigger player" aria-label="Close panel" onClick={() => setUI({ compact: true })}>
          <Icon name="x" size={15} />
        </button>
      </div>
      <div className="right-body" id="right-body" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "check" ? <Check /> : tab === "mixer" ? <Mixer /> : <Inspector />}
      </div>
    </aside>
  );
}
