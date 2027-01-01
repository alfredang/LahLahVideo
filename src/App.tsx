import { useEffect, useRef, useState } from "react";
import { Header } from "./components/Header";
import { LeftPanel } from "./components/LeftPanel";
import { Preview } from "./components/Preview";
import { RightPanel } from "./components/RightPanel";
import { AgentPanel } from "./components/AgentPanel";
import { Timeline } from "./components/Timeline";
import { CommandBar } from "./components/CommandBar";
import { ExportDialog } from "./components/ExportDialog";
import { HelpDialog } from "./components/HelpDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { CoachMarks } from "./components/CoachMarks";
import { startControlListener } from "./control/handler";
import { clock, redo, replaceProject, seek, setUI, store, togglePlay, undo, useStore } from "./lib/store";
import { useToasts } from "./lib/toast";
import { clamp, totalDuration } from "./lib/project";
import { copySelected, deleteSelected, dropInfo, duplicateSelected, importFiles, importPaths, jump, markHere, pasteCopied, pasteLook, placeDropped, trimToPlayhead, openDialog, openFromText, openPath, saveProject, splitHere, importSrtText } from "./actions";
import { buildDemoProject } from "./lib/demo";
import { autosaveLocal, loadAutosave, serialise } from "./lib/projectio";
import { isDesktop, readText, setWindowTitle } from "./lib/platform";
import { toggleVoiceOver } from "./lib/recorder";
import { runText } from "./commands/execute";
import { installNativeMenu } from "./lib/menu";
import { parseDeepLink } from "./lib/deeplink";
import { toast } from "./lib/toast";
import { startThumbWatcher } from "./lib/thumbs";
import { startMissingWatcher } from "./lib/missing";
import { EpisodePlayer } from "./components/Series";
import { Icon } from "./components/ui";
import { useUpdates } from "./lib/updates";
import { addEpisodeFiles, addEpisodePaths } from "./series";

/** lahlahvideo://command?text=...  or  lahlahvideo://open?file=... */
export function handleDeepLink(url: string) {
  const link = parseDeepLink(url);
  if (link.kind === "command") runText(link.text);
  else if (link.kind === "open") {
    toast(`Opening ${link.file.split(/[\\/]/).pop()}…`);
    void openPath(link.file);
  } else {
    console.warn("Ignored link", url);
    return;
  }
  if (isDesktop) {
    import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      const w = getCurrentWindow();
      void w.unminimize().catch(() => undefined);
      void w.setFocus().catch(() => undefined);
    });
  }
}

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "TEXTAREA" || (tag === "INPUT" && !["range", "checkbox", "color", "button"].includes((el as HTMLInputElement).type)) || el.isContentEditable || tag === "SELECT";
}

function useKeyboard() {
  useEffect(() => startThumbWatcher(), []);
  useEffect(() => startMissingWatcher(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const ui = store.get().ui;
      if (mod && k === "k") {
        e.preventDefault();
        setUI({ commandOpen: !ui.commandOpen });
        return;
      }
      if (e.key === "Escape") {
        if (ui.exportOpen) return; // the export dialog looks after its own closing
        if (ui.fullscreen) setUI({ fullscreen: false });
        else if (ui.commandOpen || ui.helpOpen || ui.settingsOpen) setUI({ commandOpen: false, helpOpen: false, settingsOpen: false });
        else setUI({ selectedId: null });
        return;
      }
      if (ui.commandOpen || ui.exportOpen || ui.helpOpen || ui.settingsOpen) return;
      if (isTyping(e)) return;
      const fps = store.get().project.fps;
      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        redo();
      } else if (mod && k === "s") {
        e.preventDefault();
        void saveProject(e.shiftKey);
      } else if (mod && k === "o") {
        e.preventDefault();
        void openDialog();
      } else if (mod && k === "e") {
        e.preventDefault();
        setUI({ exportOpen: true });
      } else if (mod && k === "d") {
        e.preventDefault();
        duplicateSelected();
      } else if (mod && k === "c") {
        // Leave ordinary copying alone when text on the page is selected.
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        copySelected();
      } else if (mod && k === "v") {
        e.preventDefault();
        if (e.shiftKey) pasteLook();
        else pasteCopied();
      } else if (mod) {
        return;
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (k === "s") {
        splitHere();
      } else if (k === "v") {
        setUI({ tool: "select" });
      } else if (k === "b") {
        setUI({ tool: ui.tool === "razor" ? "select" : "razor" });
      } else if (k === "m") {
        markHere();
      } else if (k === "n") {
        setUI({ snapping: !ui.snapping });
      } else if (k === "l") {
        setUI({ loop: !ui.loop });
      } else if (k === "q") {
        trimToPlayhead("left");
      } else if (k === "w") {
        trimToPlayhead("right");
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        jump(e.key === "ArrowUp" ? -1 : 1);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelected(e.shiftKey);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 1 / fps;
        seek(clock.get().t + (e.key === "ArrowLeft" ? -step : step));
      } else if (e.key === "Home") seek(0);
      else if (e.key === "End") seek(totalDuration(store.get().project));
      else if (e.key === "+" || e.key === "=") setUI({ zoom: clamp(ui.zoom * 1.5, 8, 400) });
      else if (e.key === "-") setUI({ zoom: clamp(ui.zoom / 1.5, 8, 400) });
      else if (k === "r") void toggleVoiceOver();
      else if (e.key === "?") setUI({ helpOpen: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function useFileDrop() {
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    if (isDesktop) {
      let un: (() => void) | undefined;
      import("@tauri-apps/api/webview").then(async ({ getCurrentWebview }) => {
        un = await getCurrentWebview().onDragDropEvent(async (ev) => {
          const pl = ev.payload;
          // The desktop shell reports physical pixels.
          const at = pl.type === "leave" ? null : { x: pl.position.x / window.devicePixelRatio, y: pl.position.y / window.devicePixelRatio };
          if (pl.type === "enter" || pl.type === "over") setOver(dropInfo(at!.x, at!.y).message);
          else if (pl.type === "leave") setOver(null);
          else if (pl.type === "drop") {
            setOver(null);
            if (dropInfo(at!.x, at!.y).target === "episodes") return addEpisodePaths(pl.paths);
            const media: string[] = [];
            for (const path of pl.paths) {
              if (/\.(lahlah|json)$/i.test(path)) await openPath(path);
              else if (/\.srt$/i.test(path)) importSrtText(await readText(path));
              else media.push(path);
            }
            if (media.length) placeDropped(await importPaths(media), at!.x, at!.y);
          }
        });
      });
      return () => un?.();
    }
    const onOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        setOver(dropInfo(e.clientX, e.clientY).message);
      }
    };
    const onLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(null);
    };
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      setOver(null);
      const { clientX: x, clientY: y } = e;
      if (dropInfo(x, y).target === "episodes") return void addEpisodeFiles([...e.dataTransfer.files]);
      void importFiles([...e.dataTransfer.files]).then((items) => placeDropped(items, x, y));
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);
  return over;
}

/** Drag the line between the player and the timeline. The height is remembered on this computer. */
function Splitter() {
  const ref = useRef<HTMLDivElement>(null);
  const KEY = "lahlah.timelineHeight";
  const apply = (px: number) => {
    const max = Math.max(200, window.innerHeight - 360);
    const h = Math.round(clamp(px, 180, max));
    ref.current?.parentElement?.style.setProperty("--timeline-h", `${h}px`);
    return h;
  };
  useEffect(() => {
    const saved = Number(localStorage.getItem(KEY));
    if (saved) apply(saved);
  }, []);
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    let h = 0;
    const move = (ev: PointerEvent) => (h = apply((ref.current?.parentElement?.getBoundingClientRect().bottom ?? window.innerHeight) - ev.clientY - 4));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (h) localStorage.setItem(KEY, String(h));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return <div className="splitter" ref={ref} role="separator" aria-orientation="horizontal" title="Drag to resize the timeline. Double-click to reset." onPointerDown={start} onDoubleClick={() => (localStorage.removeItem(KEY), ref.current?.parentElement?.style.removeProperty("--timeline-h"))} />;
}

let started = false;

function useStartup() {
  useEffect(() => {
    if (started) return; // StrictMode runs effects twice in dev
    started = true;
    let opened = false;
    const done = (async () => {
      if (isDesktop) {
        // Links first, so a link that launched the app is never missed.
        try {
          const dl = await import("@tauri-apps/plugin-deep-link");
          await dl.onOpenUrl((urls) => urls.forEach(handleDeepLink));
          const first = await dl.getCurrent();
          if (first?.length) {
            opened = true;
            first.forEach(handleDeepLink);
          }
        } catch (e) {
          console.warn("Deep links unavailable", e);
        }
        void installNativeMenu();
        void startControlListener();
      }
      // Browser/dev helper: ?cmd=... runs a command, ?demo=1 or ?handoff=URL loads content.
      const qs = new URLSearchParams(location.search);
      if (qs.get("handoff")) {
        opened = true;
        const res = await fetch(qs.get("handoff")!);
        const text = await res.text();
        await openFromText(text);
      } else if (qs.get("demo")) {
        opened = true;
        replaceProject(await buildDemoProject());
      }
      if (!opened) {
        const saved = loadAutosave();
        if (saved) {
          replaceProject(saved);
          toast(`Welcome back. Restored "${saved.name}".`, "ok");
        }
      }
      if (qs.get("cmd")) runText(qs.get("cmd")!);
      if (qs.get("open") === "command") setUI({ commandOpen: true });
    })();
    void done;
  }, []);

  // Auto-save: browser storage always; the .lahlah file too once it has been saved once.
  useEffect(() => {
    let last = store.get().project;
    let fileTimer: ReturnType<typeof setTimeout> | undefined;
    return store.subscribe(() => {
      const s = store.get();
      if (s.project === last) return;
      last = s.project;
      autosaveLocal(s.project);
      setTimeout(() => setUI({ lastAutoSave: Date.now() }), 1300);
      setWindowTitle(`${s.project.name}${s.ui.dirty ? " •" : ""} - LahLah Video`);
      if (isDesktop && s.ui.projectPath && s.ui.dirty) {
        clearTimeout(fileTimer);
        fileTimer = setTimeout(async () => {
          const cur = store.get();
          if (!cur.ui.projectPath) return;
          try {
            const { writeTextFile } = await import("@tauri-apps/plugin-fs");
            await writeTextFile(cur.ui.projectPath, serialise(cur.project));
            setUI({ dirty: false, lastSaved: Date.now() });
          } catch {
            /* keep the dirty flag; the user can Save manually */
          }
        }, 4000);
      }
    });
  }, []);
}

export default function App() {
  useKeyboard();
  useStartup();
  const over = useFileDrop();
  const ui = useStore((s) => s.ui);
  const toasts = useToasts();
  const { current } = useUpdates();
  return (
    <div className="app">
      <Header />
      <div className="body">
        {ui.aiOpen ? (
          <AgentPanel />
        ) : (
          <button type="button" className="ai-rail" onClick={() => setUI({ aiOpen: true })} title="Open the AI assistant: create or edit a video by chatting">
            <Icon name="spark" size={18} />
            <span>AI assistant</span>
          </button>
        )}
        <div className="editor">
          <div className="workspace">
            {ui.leftOpen && <LeftPanel />}
            <Preview />
            {!ui.compact && <RightPanel />}
          </div>
          <Splitter />
          <Timeline />
        </div>
      </div>
      {/* The version is always at the bottom left, as in every LahLah app. */}
      <footer className="version-bar">{current && `Version ${current}`}</footer>
      {over && (
        <div className="drop-overlay">
          <div>
            <Icon name="import" size={26} />
            <b>{over}</b>
            <span>Videos, photos, music, captions (SRT) and LahLah projects</span>
          </div>
        </div>
      )}
      <EpisodePlayer />
      {ui.commandOpen && <CommandBar />}
      {ui.exportOpen && <ExportDialog />}
      {ui.helpOpen && <HelpDialog />}
      {ui.settingsOpen && <SettingsDialog />}
      <CoachMarks />
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
