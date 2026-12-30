// Where an update stands, as the desktop shell reports it (src-tauri/src/updates.rs). The words are the same in every LahLah app.
import { useEffect, useState } from "react";
import { version as built } from "../../package.json";
import { isDesktop } from "./platform";
import { saveProject } from "../actions";
import { store } from "./store";

export interface UpdateInfo {
  status: "none" | "unsupported" | "checking" | "current" | "available" | "downloading" | "ready" | "error";
  /** The newer version, once one is known. */
  version: string;
  percent: number;
  error: string;
  /** The switch "Update automatically". */
  auto: boolean;
  /** The version that is running. */
  current: string;
}

const NONE: UpdateInfo = { status: "unsupported", version: "", percent: 0, error: "Updates come with the desktop app.", auto: true, current: built };

/** Empty before the first check. */
export function updateText(s: UpdateInfo): string {
  switch (s.status) {
    case "none": return "";
    case "unsupported": return s.error;
    case "checking": return "Checking for updates…";
    case "current": return "LahLah Video is up to date.";
    case "available": return `New version ${s.version} is available.`;
    case "downloading": return `Downloading version ${s.version}: ${s.percent}%`;
    case "ready": return `New version ${s.version} is available. Restart to update.`;
    case "error": return `The update could not be fetched: ${s.error}`;
  }
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export const updates = {
  check: () => call<void>("update_check"),
  download: () => call<void>("update_download"),
  setAuto: (on: boolean) => call<void>("update_set_auto", { on }),
  /** Quits, puts the new version in place and opens it. Work in progress is saved first. */
  async install() {
    const { projectPath, dirty } = store.get().ui;
    if (projectPath && dirty) await saveProject();
    await new Promise((r) => setTimeout(r, 1500)); // the copy kept in browser storage is written a moment after each change
    await call<void>("update_install");
  },
};

export function useUpdates(): UpdateInfo {
  const [info, set] = useState(NONE);
  useEffect(() => {
    if (!isDesktop) return;
    const on = (e: Event) => set((e as CustomEvent<UpdateInfo>).detail);
    window.addEventListener("lahlah-update", on);
    call<UpdateInfo>("update_state").then(set).catch(() => undefined);
    return () => window.removeEventListener("lahlah-update", on);
  }, []);
  return info;
}
