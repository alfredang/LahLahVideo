// A project stores the path of each clip. When a file or its folder is moved or renamed, the
// Player only showed black (the cached thumbnail still looked fine). Keep track of which files
// cannot be found, so the Player and the media panel can say so, and point them at the new place.
import { useSyncExternalStore } from "react";
import { MediaItem, Project } from "./types";
import { store } from "./store";
import { ffmpegThumb, filesMissing, isDesktop, mediaFromPath, pickMediaPaths, refreshUrls } from "./platform";
import { retryThumb } from "./thumbs";
import { toast } from "./toast";

let missing: ReadonlySet<string> = new Set();
const subs = new Set<() => void>();
let run = 0;

export const missingPaths = () => missing;

export function useMissing(): ReadonlySet<string> {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => missing,
  );
}

/** Change media everywhere, undo history included: a moved file must not come back as missing on Undo. */
function patchMedia(fn: (m: MediaItem) => MediaItem, dirty: boolean) {
  const s = store.get();
  const fix = (p: Project): Project => ({ ...p, media: p.media.map(fn) });
  store.set({ ...s, project: fix(s.project), past: s.past.map(fix), future: s.future.map(fix), ui: dirty ? { ...s.ui, dirty: true } : s.ui });
}

/** Look for every media file on disk. */
export async function checkMissing(): Promise<void> {
  if (!isDesktop) return;
  const mine = ++run;
  const paths = [...new Set(store.get().project.media.map((m) => m.path).filter((p): p is string => !!p))];
  const gone = new Set(await filesMissing(paths));
  if (mine !== run) return; // a newer check has started
  const back = [...missing].filter((p) => paths.includes(p) && !gone.has(p));
  if (gone.size === missing.size && [...gone].every((p) => missing.has(p))) return;
  missing = gone;
  subs.forEach((f) => f());
  // A drive was plugged back in, or the file was put back: the player gave up on that address, so give it a new one.
  back.forEach(retryThumb);
  if (back.length) patchMedia((m) => (m.path && back.includes(m.path) ? reload(m) : m), false);
}

const reload = (m: MediaItem): MediaItem => {
  const n = refreshUrls(m);
  return { ...n, url: `${n.url}?v=${Date.now().toString(36)}` };
};

/** Check whenever the media list changes and when the window comes back to the front. */
export function startMissingWatcher(): () => void {
  if (!isDesktop) return () => undefined;
  let last = store.get().project.media;
  const check = () => void checkMissing();
  check();
  window.addEventListener("focus", check);
  const stop = store.subscribe(() => {
    const media = store.get().project.media;
    if (media === last) return;
    last = media;
    check();
  });
  return () => {
    window.removeEventListener("focus", check);
    stop();
  };
}

/**
 * The folder that moved, worked out from one file's old and new path: the parts they share at the
 * end are dropped. /a/old/clips/1.mp4 -> /a/new/clips/1.mp4 gives /a/old -> /a/new.
 */
export function movedFolder(from: string, to: string): { from: string; to: string } | null {
  const split = (p: string) => p.split(/[\\/]/);
  const a = split(from);
  const b = split(to);
  let n = 0;
  while (n < a.length - 1 && n < b.length - 1 && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  if (!n) return null; // the file itself was renamed: says nothing about the others
  const cut = (p: string, parts: string[]) => p.slice(0, p.length - parts.slice(parts.length - n).join("/").length);
  return { from: cut(from, a), to: cut(to, b) };
}

export function movedPath(path: string, move: { from: string; to: string }): string | null {
  return path.startsWith(move.from) ? move.to + path.slice(move.from.length) : null;
}

/** Point media at a new file, then find other missing files that moved with the same folder. Returns how many were found. */
export async function relinkTo(mediaId: string, path: string): Promise<number> {
  const item = store.get().project.media.find((m) => m.id === mediaId);
  if (!item) return 0;
  const found = await mediaFromPath(path, item.origin);
  if (!found || found.kind !== item.kind) throw new Error(`Choose ${item.kind === "image" ? "a photo" : item.kind === "audio" ? "an audio file" : "a video"} to replace ${item.name}.`);
  const swaps = new Map<string, string>();
  if (item.path) {
    swaps.set(item.path, path);
    const move = movedFolder(item.path, path);
    if (move) {
      const guesses = [...missing].flatMap((old) => {
        const now = old === item.path ? null : movedPath(old, move);
        return now ? [[old, now] as const] : [];
      });
      const absent = new Set(await filesMissing(guesses.map(([, now]) => now)));
      for (const [old, now] of guesses) if (!absent.has(now)) swaps.set(old, now);
    }
  }
  const need = Math.max(0, ...store.get().project.clips.filter((c) => c.mediaId === mediaId).map((c) => c.inPoint + c.duration * c.speed));
  const thumbs = new Map<string, string | undefined>();
  for (const [old, now] of swaps) if (old !== item.path) thumbs.set(old, await ffmpegThumbOf(old, now));
  patchMedia((m) => {
    if (m.id === mediaId) return { ...found, id: m.id };
    const now = m.path && swaps.get(m.path);
    return now ? refreshUrls({ ...m, path: now, thumb: thumbs.get(m.path!) ?? m.thumb }) : m;
  }, true);
  await checkMissing();
  if (item.kind !== "image" && found.duration < need - 0.1) toast(`${found.name} is shorter than the clips cut from it, so the end of some clips will be empty.`, "info", 8000);
  return Math.max(1, swaps.size);
}

async function ffmpegThumbOf(old: string, now: string) {
  const kind = store.get().project.media.find((m) => m.path === old)?.kind;
  return kind === "video" ? ffmpegThumb(now).catch(() => undefined) : undefined;
}

/** "Find file…": ask where the file is now. */
export async function findMissing(mediaId: string) {
  const item = store.get().project.media.find((m) => m.id === mediaId);
  if (!item) return;
  try {
    const [path] = await pickMediaPaths(item.kind);
    if (!path) return;
    const n = await relinkTo(mediaId, path);
    toast(n > 1 ? `Found ${n} files in their new folder` : `Found ${item.name}`, "ok");
  } catch (e) {
    toast((e as Error).message, "error", 6000);
  }
}
