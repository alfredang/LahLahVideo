// High-level actions shared by buttons, keyboard shortcuts, the command bar and deep links.
import { apply, clock, pause, project, replaceProject, seek, selected, setUI, ui } from "./lib/store";
import { Clip, MediaItem, MediaKind, Project } from "./lib/types";
import {
  addCaption,
  addMediaToTimeline,
  clipEnd,
  clipsOnTrack,
  duplicateClip,
  firstTrackOfType,
  mainTrack,
  newProject,
  removeClips,
  splitAt,
  touch,
  totalDuration,
  splitClip,
  updateClip,
  uid,
  moveClip,
  detachAudio,
  isLocked,
  jumpPoint,
  pasteAttributes,
  pasteClip,
  toggleMarker,
  trimClip,
  trackAccepts,
  trackOf,
  setAspect,
  nearestAspect,
} from "./lib/project";
import {
  baseName,
  cacheDir,
  dirName,
  ensureDir,
  isDesktop,
  joinPath,
  mediaFromFile,
  mediaFromPath,
  openTextFile,
  pickBrowserFiles,
  pickMediaPaths,
  readText,
  saveTextFile,
  setWindowTitle,
  importUrl,
  grabFrame,
  runFfmpeg,
} from "./lib/platform";
import { toast } from "./lib/toast";
import { addRecent, deserialise, safeFileName, serialise } from "./lib/projectio";
import { captionsOf, checkHandoff, handoffSources, isHandoff, parseSrt, projectFromHandoff, toSrt } from "./lib/handoff";
import { matchClipFrameRate, snapFps } from "./lib/fps";
import { inShotOrder } from "./lib/shots";

/** The clip a command acts on: the selection, else the main-track clip under the playhead. */
export function targetClip(): Clip | null {
  const s = selected();
  if (s) return s;
  const p = project();
  const t = clock.get().t;
  const main = clipsOnTrack(p, mainTrack(p).id);
  return main.find((c) => t >= c.start && t < clipEnd(c)) ?? main[main.length - 1] ?? null;
}

export function select(id: string | null) {
  setUI({ selectedId: id });
}

// ---------------- import ----------------

function addMedia(items: MediaItem[]) {
  if (!items.length) return;
  const p = project();
  // A new project takes the frame rate of its first video, so 24 fps clips stay smooth.
  const firstVideo = !p.media.some((m) => m.kind === "video") ? items.find((m) => m.kind === "video" && m.fps) : undefined;
  const rate = snapFps(firstVideo?.fps);
  const setRate = rate && rate !== p.fps && !p.clips.some((c) => c.type === "video");
  apply((q) => touch({ ...q, fps: setRate ? rate : q.fps, media: [...q.media, ...items] }));
  if (setRate) toast(`Project set to ${rate} fps to match ${firstVideo!.name}`, "info", 6000);
}

/** Files imported together go in by shot number when their names have one. */
function imported(found: MediaItem[], opts: { toTimeline?: boolean; trackId?: string }) {
  const items = inShotOrder(found);
  addMedia(items);
  if (opts.toTimeline) items.forEach((m) => addToTimeline(m.id, opts.trackId));
  const sorted = items.some((m, i) => m !== found[i]);
  if (items.length) toast(`Imported ${items.length} file${items.length > 1 ? "s" : ""}${sorted ? ", put in shot order" : ""}`, "ok");
  return items;
}

export async function importPaths(paths: string[], opts: { toTimeline?: boolean; trackId?: string } = {}) {
  const items: MediaItem[] = [];
  for (const path of paths) {
    const m = await mediaFromPath(path).catch(() => null);
    if (m) items.push(m);
    else toast(`Skipped ${baseName(path)}: not a video, image or audio file`, "error");
  }
  return imported(items, opts);
}

export async function importFiles(files: File[], opts: { toTimeline?: boolean; trackId?: string } = {}) {
  const items: MediaItem[] = [];
  for (const f of files) {
    if (/\.(lahlah|json)$/i.test(f.name)) {
      await openFromText(await f.text());
      continue;
    }
    if (/\.srt$/i.test(f.name)) {
      importSrtText(await f.text());
      continue;
    }
    const m = await mediaFromFile(f);
    if (m) items.push(m);
    else toast(`Skipped ${f.name}: not a video, image or audio file`, "error");
  }
  return imported(items, opts);
}

const ACCEPT: Record<string, string> = {
  any: "video/*,image/*,audio/*,.mov,.mkv",
  audio: "audio/*,.mp3,.wav,.m4a",
  video: "video/*",
  image: "image/*",
};

export async function importDialog(kind?: MediaKind, opts: { toTimeline?: boolean; trackId?: string } = {}) {
  if (isDesktop) return importPaths(await pickMediaPaths(kind), opts);
  return importFiles(await pickBrowserFiles(ACCEPT[kind ?? "any"]), opts);
}

export function addToTimeline(mediaId: string, trackId?: string, at?: number) {
  const p = project();
  const m = p.media.find((x) => x.id === mediaId);
  if (!m) return;
  let target = trackId;
  if (!target && m.kind === "audio") target = firstTrackOfType(p, "audio")!.id;
  const r = addMediaToTimeline(p, m, { trackId: target, at });
  apply(() => r.project);
  select(r.clip.id);
}

/** Put every video and photo that is not on the timeline yet at the end of it, in shot order. */
export function addAllInOrder() {
  const p = project();
  const used = new Set(p.clips.map((c) => c.mediaId));
  const waiting = inShotOrder(p.media.filter((m) => m.kind !== "audio" && !used.has(m.id)));
  if (!waiting.length) return;
  apply((q) => waiting.reduce((acc, m) => addMediaToTimeline(acc, m).project, q));
  toast(`Added ${waiting.length} clips in order`, "ok");
}

export async function addMusic() {
  const p = project();
  const music = p.tracks.find((t) => t.type === "audio" && /music/i.test(t.name)) ?? firstTrackOfType(p, "audio")!;
  const items = await importDialog("audio");
  for (const m of items ?? []) {
    const r = addMediaToTimeline(project(), m, { trackId: music.id, at: 0 });
    apply(() => touch({ ...r.project, clips: r.project.clips.map((c) => (c.id === r.clip.id ? { ...c, audioRole: "music", volume: 0.6 } : c)) }));
  }
}

/** Paste one or more Higgsfield (or any) download links. */
export async function importUrls(text: string): Promise<number> {
  const urls = [...new Set(text.match(/https?:\/\/[^\s"'<>]+/g) ?? [])];
  if (!urls.length) {
    toast("Paste at least one https:// link", "error");
    return 0;
  }
  let ok = 0;
  for (let i = 0; i < urls.length; i++) {
    try {
      toast(`Fetching clip ${i + 1} of ${urls.length}…`);
      const m = await importUrl(urls[i], i);
      addMedia([m]);
      addToTimeline(m.id);
      ok++;
    } catch (e) {
      toast(String((e as Error).message ?? e), "error", 6000);
    }
  }
  if (ok) toast(`Added ${ok} Higgsfield clip${ok > 1 ? "s" : ""} to the timeline`, "ok");
  return ok;
}

// ---------------- projects and hand-off files ----------------

export async function loadHandoff(json: unknown, baseDir?: string) {
  const check = checkHandoff(json);
  if (!check.ok) throw new Error(check.error);
  const h = check.handoff;
  check.warnings.forEach((w) => toast(w, "info", 6000));
  const media = new Map<string, MediaItem>();
  const sources = handoffSources(h);
  let saveDir: string | undefined;
  if (isDesktop) saveDir = baseDir ? await joinPath(baseDir, "higgsfield-downloads") : await cacheDir("downloads");
  let i = 0;
  for (const s of sources) {
    i++;
    try {
      if (/^https?:\/\//i.test(s.src)) {
        toast(`Fetching ${i} of ${sources.length}: ${baseName(s.src).slice(0, 40)}`);
        media.set(s.src, await importUrl(s.src, i, "handoff", saveDir));
      } else if (isDesktop) {
        const abs = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(s.src) ? s.src : baseDir ? await joinPath(baseDir, s.src) : s.src;
        const m = await mediaFromPath(abs, "handoff");
        if (m) media.set(s.src, m);
        else toast(`Could not read ${s.src}`, "error", 6000);
      } else {
        toast(`Browser mode cannot open local file ${s.src}. Use the desktop app or a https link.`, "error", 6000);
      }
    } catch (e) {
      toast(`Skipped ${s.src}: ${(e as Error).message}`, "error", 6000);
    }
  }
  if (!media.size) throw new Error("None of the clips in the hand-off file could be loaded.");
  const matched = matchClipFrameRate(projectFromHandoff(h, media));
  const p = matched.project;
  replaceProject(p);
  if (matched.to) toast(`Project set to ${matched.to} fps to match your ${media.size > 1 ? "Higgsfield clips" : "clip"} (the hand-off said ${matched.from} fps)`, "info", 7000);
  toast(`Laid out ${clipsOnTrack(p, mainTrack(p).id).length} clips from "${p.name}"`, "ok", 5000);
}

export async function openFromText(text: string, path?: string) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    toast("That file is not valid JSON.", "error");
    return;
  }
  try {
    if (isHandoff(json)) {
      if (isDesktop && path) await ensureDir(dirName(path));
      await loadHandoff(json, path ? dirName(path) : undefined);
      return;
    }
    const p = deserialise(text);
    replaceProject(p, path?.endsWith(".lahlah") ? path : undefined);
    if (path) addRecent(path, p.name);
    toast(`Opened "${p.name}"`, "ok");
  } catch (e) {
    toast((e as Error).message, "error", 6000);
  }
}

export async function openPath(path: string) {
  try {
    await openFromText(await readText(path), path);
  } catch (e) {
    toast(`Could not open ${baseName(path)}: ${(e as Error).message}`, "error", 6000);
  }
}

export async function openDialog() {
  const f = await openTextFile(["lahlah", "json"], "LahLah project or hand-off");
  if (f) await openFromText(f.text, f.path);
}

export async function saveProject(saveAs = false) {
  const p = project();
  const path = await saveTextFile(`${safeFileName(p.name)}.lahlah`, serialise(p), ["lahlah"], saveAs ? undefined : ui().projectPath);
  if (!path) return;
  setUI({ projectPath: isDesktop ? path : undefined, dirty: false, lastSaved: Date.now() });
  if (isDesktop) addRecent(path, p.name);
  toast(isDesktop ? `Saved ${baseName(path)}` : `Downloaded ${baseName(path)}`, "ok");
}

export function newProjectAction(p?: Project) {
  pause();
  replaceProject(p ?? newProject());
  setWindowTitle("LahLah Video");
}

// ---------------- editing ----------------

export function splitHere(at?: number) {
  const t = at ?? clock.get().t;
  const hit = selected() ?? targetClip();
  if (hit && t > hit.start && t < clipEnd(hit) && blockedByLock(hit)) return;
  const r = splitAt(project(), t, ui().selectedId);
  if (r.project === project()) {
    toast("Move the playhead over a clip to split it", "info");
    return;
  }
  apply(() => r.project);
  if (at !== undefined) seek(at);
}

export function deleteSelected(ripple = false) {
  const c = targetClip();
  if (!c || blockedByLock(c)) return;
  apply((p) => removeClips(p, [c.id], ripple));
  select(null);
}

export function duplicateSelected() {
  const c = targetClip();
  if (!c || blockedByLock(c)) return;
  const r = duplicateClip(project(), c.id);
  apply(() => r.project);
  if (r.clip) select(r.clip.id);
}

export function selectRelative(which: "next" | "prev" | "first" | "last") {
  const p = project();
  const main = clipsOnTrack(p, mainTrack(p).id);
  if (!main.length) return;
  const cur = targetClip();
  let i = cur ? main.findIndex((c) => c.id === cur.id) : -1;
  if (which === "first") i = 0;
  else if (which === "last") i = main.length - 1;
  else if (which === "next") i = Math.min(main.length - 1, i + 1);
  else i = Math.max(0, i - 1);
  select(main[i].id);
  seek(main[i].start + 0.001);
}

/** True (with a message) when the clip sits on a locked track. */
export function blockedByLock(c: Clip): boolean {
  const p = project();
  if (!isLocked(p, c)) return false;
  toast(`"${p.tracks.find((t) => t.id === c.trackId)?.name}" is locked. Click its padlock to edit it.`, "info");
  return true;
}

/** Razor tool: cut one clip exactly where it was clicked. */
export function razorAt(id: string, t: number) {
  const c = project().clips.find((x) => x.id === id);
  if (!c || blockedByLock(c)) return;
  const r = splitClip(project(), id, t);
  if (r.rightId) apply(() => r.project);
}

/** Throw away everything left (or right) of the playhead in the target clip. */
export function trimToPlayhead(side: "left" | "right") {
  const c = targetClip();
  const t = clock.get().t;
  if (!c || t <= c.start + 0.05 || t >= clipEnd(c) - 0.05) {
    toast("Move the playhead over the clip you want to trim", "info");
    return;
  }
  if (blockedByLock(c)) return;
  apply((p) => (side === "left" ? trimClip(p, c.id, "start", t - c.start) : trimClip(p, c.id, "end", t - clipEnd(c))));
  // The main track closes the gap, so the new first frame sits at the clip's start.
  if (side === "left") seek(project().clips.find((x) => x.id === c.id)?.start ?? t);
}

let copied: Clip | null = null;
export const hasCopied = () => copied !== null;

export function copySelected() {
  const c = targetClip();
  if (!c) return;
  copied = structuredClone(c);
  toast("Copied. Paste puts it at the playhead.", "ok");
}

export function pasteCopied() {
  if (!copied) {
    toast("Copy a clip first", "info");
    return;
  }
  const r = pasteClip(project(), copied, clock.get().t);
  if (!r.clip) {
    toast("That clip's file is no longer in this project", "error");
    return;
  }
  apply(() => r.project);
  select(r.clip.id);
}

export function pasteLook() {
  const c = targetClip();
  if (!copied || !c) {
    toast("Copy the clip whose look you want, then select the clip to change", "info");
    return;
  }
  if (blockedByLock(c)) return;
  const from = copied;
  apply((p) => pasteAttributes(p, c.id, from));
  toast("Pasted the look", "ok");
}

export function separateAudio() {
  const c = targetClip();
  if (!c || blockedByLock(c)) return;
  const r = detachAudio(project(), c.id);
  if (!r.clip) {
    toast("Select a video clip that has sound", "info");
    return;
  }
  apply(() => r.project);
  select(r.clip.id);
  toast("The sound is now its own clip", "ok");
}

export function markHere() {
  apply((p) => toggleMarker(p, clock.get().t));
}

export function jump(dir: 1 | -1) {
  const t = jumpPoint(project(), clock.get().t, dir);
  if (t !== undefined) seek(t);
}

// ---------------- captions ----------------

export function importSrtText(text: string) {
  const caps = parseSrt(text);
  if (!caps.length) {
    toast("No captions found in that SRT file", "error");
    return;
  }
  apply((p) => caps.reduce((acc, c) => addCaption(acc, c.start, c.end, c.text), p));
  toast(`Added ${caps.length} captions`, "ok");
}

export async function importSrt() {
  const f = await openTextFile(["srt"], "Subtitles (SRT)");
  if (f) importSrtText(f.text);
}

export async function exportSrt() {
  const caps = captionsOf(project());
  if (!caps.length) {
    toast("The Captions track is empty", "info");
    return;
  }
  const path = await saveTextFile(`${safeFileName(project().name)}.srt`, toSrt(caps), ["srt"]);
  if (path) toast(`Saved ${baseName(path)}`, "ok");
}

export function clearCaptions() {
  const ids = new Set(project().tracks.filter((t) => t.type === "caption").map((t) => t.id));
  apply((p) => removeClips(p, p.clips.filter((c) => ids.has(c.trackId)).map((c) => c.id)));
}

export function timelineEnd() {
  return totalDuration(project());
}

/** Freeze frame: hold the frame under the playhead for a few seconds (main track). */
export async function freezeFrame(seconds = 2) {
  const p = project();
  const t = clock.get().t;
  const c = clipsOnTrack(p, mainTrack(p).id).find((x) => t >= x.start && t < clipEnd(x));
  const m = c && p.media.find((x) => x.id === c.mediaId);
  if (!c || !m || m.kind !== "video") {
    toast("Park the playhead over a video clip on the main track, then try Freeze again", "info");
    return;
  }
  if (blockedByLock(c)) return;
  const srcT = c.inPoint + (t - c.start) * c.speed;
  let frame: MediaItem | null = null;
  if (isDesktop && m.path) {
    const out = await joinPath(await cacheDir("frames"), `freeze-${Date.now()}.png`);
    const h = await runFfmpeg(["-hide_banner", "-y", "-ss", String(srcT), "-i", m.path, "-frames:v", "1", out]);
    if ((await h.done).code === 0) frame = await mediaFromPath(out, "local");
  } else {
    const url = await grabFrame(m.url, srcT);
    if (url) frame = { id: uid("med"), name: "Freeze frame.png", kind: "image", url, duration: 0, width: m.width, height: m.height, thumb: url, origin: "local" };
  }
  if (!frame) {
    toast("Could not grab that frame", "error");
    return;
  }
  const still = frame;
  let q = splitClip(p, c.id, t).project;
  q = touch({ ...q, media: [...q.media, still] });
  const r = addMediaToTimeline(q, still, { trackId: mainTrack(q).id });
  q = updateClip(r.project, r.clip.id, { start: t - 0.0001, duration: seconds, transform: structuredClone(c.transform), adjust: { ...c.adjust }, label: "Freeze" });
  apply(() => q);
  select(r.clip.id);
  toast(`Froze the frame for ${seconds} seconds`, "ok");
}

/** Put a media item at time t. On the main track it slots in between the clips there. */
export function placeAt(mediaId: string, t: number, trackId?: string) {
  const p = project();
  const m = p.media.find((x) => x.id === mediaId);
  if (!m) return;
  const wanted = p.tracks.find((x) => x.id === trackId);
  const ok = wanted && !wanted.locked && trackAccepts(wanted.type, m.kind);
  const r = addMediaToTimeline(p, m, { trackId: ok ? wanted.id : undefined, at: t });
  const onMain = trackOf(r.project, r.clip)?.type === "main";
  apply(() => (onMain ? moveClip(r.project, r.clip.id, t) : r.project));
  select(r.clip.id);
}

const underPointer = (x: number, y: number, sel: string) => document.elementFromPoint(x, y)?.closest(sel) as HTMLElement | null;

/** What dropping files at this point of the window will do. */
export function dropInfo(x: number, y: number): { target: "media" | "timeline" | "end" | "episodes"; message: string } {
  if (ui().leftTab === "episodes" && underPointer(x, y, ".left")) return { target: "episodes", message: "Drop to add to your episodes" };
  if (underPointer(x, y, ".left")) return { target: "media", message: "Drop to add to your media" };
  if (underPointer(x, y, ".tl-lane[data-track]") && project().clips.length) return { target: "timeline", message: "Drop to place it here on the timeline" };
  return { target: "end", message: project().clips.length ? "Drop to add to the end of your video" : "Drop to start editing" };
}

/** Files dropped on the window go where they were let go: media panel, a spot on a track, or the end. */
export function placeDropped(items: MediaItem[], x: number, y: number) {
  if (!items.length) return;
  const { target } = dropInfo(x, y);
  if (target === "media") return;
  const p = project();
  if (!p.clips.length) {
    // A brand-new project takes the shape of its first video, so nothing has to be set up first.
    const first = items.find((m) => m.kind === "video" && m.width && m.height);
    if (first && p.name === "Untitled video" && p.media.length === items.length) {
      const aspect = nearestAspect(first.width!, first.height!);
      if (aspect !== p.aspect) {
        apply((q) => setAspect(q, aspect));
        toast(`Canvas set to ${aspect} to match ${first.name}`, "info", 5000);
      }
    }
  }
  if (target === "timeline") {
    const lane = underPointer(x, y, ".tl-lane[data-track]")!;
    let t = Math.max(0, (x - lane.getBoundingClientRect().left) / ui().zoom);
    for (const m of items) {
      placeAt(m.id, t, lane.dataset.track);
      t = clipEnd(selected() ?? { start: t, duration: 0 } as Clip) + 0.001;
    }
    return;
  }
  items.forEach((m) => addToTimeline(m.id));
}

/** CapCut habit: the round + on a media card adds it at the playhead. */
export function addAtPlayhead(mediaId: string) {
  const p = project();
  const m = p.media.find((x) => x.id === mediaId);
  if (!m) return;
  const t = clock.get().t;
  const r = addMediaToTimeline(p, m, { at: m.kind === "audio" ? t : undefined });
  let q = r.project;
  if (m.kind !== "audio") q = moveClip(q, r.clip.id, t);
  apply(() => q);
  select(r.clip.id);
}

/** Reverse a video clip: FFmpeg renders the used part backwards once, so preview and export agree. */
export async function reverseClip() {
  const c = targetClip();
  const p = project();
  const m = c && p.media.find((x) => x.id === c.mediaId);
  if (!c || !m || m.kind !== "video") {
    toast("Select a video clip to reverse", "info");
    return;
  }
  if (blockedByLock(c)) return;
  if (!isDesktop || !m.path) {
    toast("Reverse needs the desktop app", "info");
    return;
  }
  toast("Reversing…");
  const used = c.duration * c.speed;
  const out = await joinPath(await cacheDir("reversed"), `${m.name.replace(/\.[^.]+$/, "")}-reversed-${Date.now().toString(36)}.mp4`);
  const audio = m.hasAudio ? ["-af", "areverse"] : ["-an"];
  const h = await runFfmpeg(["-hide_banner", "-y", "-ss", String(c.inPoint), "-t", String(used), "-i", m.path, "-vf", "reverse", ...audio, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", out]);
  if ((await h.done).code !== 0) {
    toast("Could not reverse that clip (very long clips need a lot of memory)", "error", 6000);
    return;
  }
  const rev = await mediaFromPath(out, m.origin);
  if (!rev) return;
  apply((q) => updateClip(touch({ ...q, media: [...q.media, rev] }), c.id, { mediaId: rev.id, inPoint: 0, label: `${c.label ?? m.name} (reversed)` }));
  toast("Reversed", "ok");
}
