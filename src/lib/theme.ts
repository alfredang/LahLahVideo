// Light, dark or follow the computer. The choice is per computer, not per project.
import { useSyncExternalStore } from "react";
import { isDesktop } from "./platform";

export type ThemePref = "light" | "dark" | "system";
const KEY = "lahlah.theme";
const listeners = new Set<() => void>();

export function isThemePref(v: unknown): v is ThemePref {
  return v === "light" || v === "dark" || v === "system";
}

/** Light unless the user chose otherwise. */
export function resolveTheme(pref: ThemePref, systemDark: boolean): "light" | "dark" {
  return pref === "system" ? (systemDark ? "dark" : "light") : pref;
}

function read(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return isThemePref(v) ? v : "light";
  } catch {
    return "light";
  }
}

let pref: ThemePref = "light";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

function paint() {
  document.documentElement.dataset.theme = resolveTheme(pref, media().matches);
  listeners.forEach((l) => l());
}

async function paintWindow() {
  if (!isDesktop) return;
  // The title bar follows too; null hands it back to the system.
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().setTheme(pref === "system" ? null : pref).catch(() => undefined);
  paint();
}

export function startTheme() {
  pref = read();
  paint();
  media().addEventListener("change", paint);
  void paintWindow();
}

export function setTheme(next: ThemePref) {
  pref = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* private mode: the choice lasts until the window closes */
  }
  paint();
  void paintWindow();
}

export function useTheme(): ThemePref {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pref,
  );
}
