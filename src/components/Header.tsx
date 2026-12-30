import { useEffect, useRef, useState } from "react";
import { saveProject } from "../actions";
import { apply, setUI, useStore } from "../lib/store";
import { modKey } from "../lib/platform";
import { FILE_MENU } from "../lib/menu";
import { setTheme, ThemePref, useTheme } from "../lib/theme";
import { updates, useUpdates } from "../lib/updates";
import { ASSET_GROUPS, groupOf } from "./LeftPanel";
import { Btn, Icon, Wordmark } from "./ui";

function useClickAway(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    window.addEventListener("mousedown", off);
    return () => window.removeEventListener("mousedown", off);
  }, [open]);
  return ref;
}

function FileMenu() {
  const [open, setOpen] = useState(false);
  const ref = useClickAway(open, () => setOpen(false));
  return (
    <div className="file-menu" ref={ref}>
      <button type="button" className="btn ghost menu-btn" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title="New, open, save, import, export">
        <span>File</span>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <ul role="menu">
          {FILE_MENU.map((e, i) =>
            e === "-" ? (
              <li key={i} className="sep" />
            ) : (
              <li key={e.id}>
                <button type="button" role="menuitem" onClick={() => (setOpen(false), e.run())}>
                  {e.label}
                  {e.hint && <small>{e.hint}</small>}
                </button>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

export const THEMES: { id: ThemePref; label: string; icon: string }[] = [
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
  { id: "system", label: "System", icon: "monitor" },
];

/** Everything about the app itself, behind one button: theme, shortcuts and settings. */
function AppMenu() {
  const [open, setOpen] = useState(false);
  const ref = useClickAway(open, () => setOpen(false));
  const theme = useTheme();
  return (
    <div className="file-menu" ref={ref}>
      <Btn icon="gear" tip="Theme, keyboard shortcuts and settings" kind="ghost" onClick={() => setOpen(!open)} />
      {open && (
        <ul role="menu" className="right small">
          <li className="menu-title">Theme</li>
          {THEMES.map((t) => (
            <li key={t.id}>
              <button type="button" role="menuitemradio" aria-checked={theme === t.id} onClick={() => (setOpen(false), setTheme(t.id))}>
                <span className="with-icon">
                  <Icon name={t.icon} size={16} /> {t.label}
                </span>
                {theme === t.id && <Icon name="check" size={16} />}
              </button>
            </li>
          ))}
          <li className="sep" />
          <li>
            <button type="button" role="menuitem" onClick={() => (setOpen(false), setUI({ helpOpen: true }))}>
              <span className="with-icon">
                <Icon name="keyboard" size={16} /> Shortcuts and help
              </span>
              <small>?</small>
            </button>
          </li>
          <li>
            <button type="button" role="menuitem" onClick={() => (setOpen(false), setUI({ settingsOpen: true }))}>
              <span className="with-icon">
                <Icon name="gear" size={16} /> Settings, accounts and API
              </span>
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

/** Top bar: File and the asset panels on the left, the video's name in the middle, the app menu and Export on the right. */
export function Header() {
  const p = useStore((s) => s.project);
  const ui = useStore((s) => s.ui);
  const group = groupOf(ui.leftTab).id;
  const saved = ui.lastAutoSave;
  const update = useUpdates();
  return (
    <header className="header">
      <Wordmark version={update.current} />
      <FileMenu />
      <nav className="top-tabs" aria-label="Asset panels">
        {ASSET_GROUPS.map((g) => {
          const on = ui.leftOpen && group === g.id;
          return (
            <button type="button" key={g.id} className={on ? "on" : ""} aria-pressed={on} title={on ? `Hide ${g.label}` : g.tip} data-coach={g.id === "media" ? "media" : undefined} onClick={() => setUI(on ? { leftOpen: false } : { leftTab: group === g.id ? ui.leftTab : g.id })}>
              <Icon name={g.icon} size={17} />
              <span>{g.label}</span>
            </button>
          );
        })}
      </nav>
      <div className="header-mid">
        <input className="proj-name" value={p.name} aria-label="Video name" title="Rename your video" onChange={(e) => apply((q) => ({ ...q, name: e.target.value }), "name")} />
        <Btn icon="save" tip={`Save project (${modKey}+S). ${saved ? `Auto-saved at ${new Date(saved).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "LahLah keeps a copy as you work"}`} onClick={() => saveProject()} kind="ghost" className={ui.dirty ? "dirty" : ""} />
      </div>
      <div className="header-actions">
        {update.status === "ready" && <Btn kind="primary" tip={`Restart to update. New version ${update.version} is available. It is also installed when you quit.`} onClick={() => void updates.install()}><span className="two-lines"><small>New version {update.version} is available</small>Restart to update</span></Btn>}
        <Btn icon="panelright" kind="ghost" active={!ui.compact} tip={ui.compact ? "Show the Inspector, Mixer and Check" : "Hide the Inspector, Mixer and Check"} onClick={() => setUI({ compact: !ui.compact })} className="panel-toggle" />
        <AppMenu />
        <Btn icon="export" label="Export" kind="cta" tip={`Download an MP4 or upload to YouTube, TikTok or Instagram (${modKey}+E)`} onClick={() => setUI({ exportOpen: true })} className="export-btn" />
      </div>
    </header>
  );
}
