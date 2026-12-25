// Actions for a series: the episode list, joining and playlists, the cover and the end credits.
import { COVER, coverClip, CREDITS, creditsClip, putCover, putCredits, removeCover, removeCredits } from "./lib/bookends";
import { CoverSpec, creditsSeconds, CreditsSpec, drawCover, drawCredits, drawEpisodeCard } from "./lib/cards";
import { addEpisodes, Episode, episodeFile, episodeName, makeEpisode, moveEpisode, parseM3u, sortEpisodes, seriesAspect, stitchEpisodes, toM3u } from "./lib/episodes";
import { startExport } from "./export/run";
import { outputSize } from "./export/ffmpeg";
import { baseName, cacheDir, copyFileTo, dataDir, dirName, ensureDir, EPISODE_EXT, grabFrame, isDesktop, joinPath, kindOf, loadPicture, mediaFromFile, mediaFromPath, pickBrowserFiles, pickFolder, pickPaths, readText, refreshUrls, reveal, runFfmpeg, saveBinary, writeBinary } from "./lib/platform";
import { clipEnd, clipsOnTrack, mainTrack, mediaOf, uid } from "./lib/project";
import { deserialise, safeFileName } from "./lib/projectio";
import { canvasToPng } from "./lib/raster";
import { apply, clock, makeStore, pause, project, seek, setUI, useSelector } from "./lib/store";
import { toast } from "./lib/toast";
import { MediaItem, Project } from "./lib/types";

// ---------------- the list ----------------

interface SeriesState {
  title: string;
  episodes: Episode[];
  cards: boolean;
  cardSeconds: number;
  /** What is being prepared, for the button. */
  busy: string;
  /** The episode the playlist player shows, or null when it is closed. */
  playing: number | null;
  /** Counts up when a command fills in a cover or credits form, so an open panel shows the new words. */
  forms: number;
}

const KEY = "lahlah.series";

function restore(): SeriesState {
  const empty: SeriesState = { title: "", episodes: [], cards: true, cardSeconds: 2, busy: "", playing: null, forms: 0 };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...empty, title: s.title ?? "", cards: s.cards ?? true, cardSeconds: s.cardSeconds ?? 2, episodes: (s.episodes ?? []).map((e: Episode) => ({ ...e, media: refreshUrls(e.media) })) };
  } catch {
    return empty;
  }
}

const series = makeStore<SeriesState>(restore());
export const seriesState = series.get;
export const useSeries = <T,>(sel: (s: SeriesState) => T): T => useSelector(series, sel);

export function setSeries(patch: Partial<SeriesState>) {
  series.set({ ...series.get(), ...patch });
  const s = series.get();
  try {
    // Files opened in the browser are gone after a reload, so only real paths are kept.
    localStorage.setItem(KEY, JSON.stringify({ title: s.title, cards: s.cards, cardSeconds: s.cardSeconds, episodes: s.episodes.filter((e) => e.media.path).map((e) => ({ ...e, media: { ...e.media, url: "" } })) }));
  } catch {
    /* storage full: the list still works until the app closes */
  }
}

const say = (e: unknown) => toast(String((e as Error)?.message ?? e), "error", 7000);

/** A LahLah project becomes an episode by exporting it once, out of sight. */
async function renderProject(path: string): Promise<MediaItem | null> {
  const p = deserialise(await readText(path));
  const name = safeFileName(baseName(path).replace(/\.lahlah$/i, ""));
  const out = await joinPath(await cacheDir("episodes"), `${name}-${Date.now().toString(36)}.mp4`);
  const job = await startExport(p, { ...outputSize(p, "1080p"), fps: p.fps, output: out }, (f) => setSeries({ busy: `Making ${name} ${Math.round(f * 100)}%` }));
  const r = await job.done;
  if (!r.ok) throw new Error(`Could not make ${name}: ${r.error}`);
  const m = await mediaFromPath(out);
  return m && { ...m, name: `${name}.mp4` };
}

async function readEpisodes(paths: string[]): Promise<{ list: Episode[]; title?: string }> {
  const list: Episode[] = [];
  let title: string | undefined;
  for (const path of paths) {
    setSeries({ busy: `Reading ${baseName(path)}` });
    try {
      if (/\.m3u8?$/i.test(path)) {
        const pl = parseM3u(await readText(path));
        title = pl.title ?? title;
        for (const x of pl.items) {
          const file = /^([a-z]:[\\/]|\/|\\\\)/i.test(x.file) ? x.file : await joinPath(dirName(path), x.file);
          const m = await mediaFromPath(file).catch(() => null);
          if (m?.width) list.push(makeEpisode(m, x.name));
          else toast(`Could not open ${baseName(x.file)}`, "error", 6000);
        }
        continue;
      }
      const m = /\.lahlah$/i.test(path) ? await renderProject(path) : kindOf(path) === "video" ? await mediaFromPath(path) : null;
      if (m) list.push(makeEpisode(m));
      else toast(`Skipped ${baseName(path)}: an episode is a video, a LahLah project or a playlist`, "error", 6000);
    } catch (e) {
      say(e);
    }
  }
  return { list, title };
}

function added(more: Episode[], title?: string) {
  const s = series.get();
  const fresh = more.filter((m) => !m.media.path || !s.episodes.some((e) => e.media.path === m.media.path));
  setSeries({ busy: "", episodes: addEpisodes(s.episodes, fresh), title: s.title || title || "" });
  if (fresh.length) toast(`Added ${fresh.length} episode${fresh.length > 1 ? "s" : ""}`, "ok");
  else if (more.length) toast("Those episodes are in the list already", "info");
}

export async function addEpisodePaths(paths: string[]) {
  if (!paths.length || series.get().busy) return;
  const r = await readEpisodes(paths);
  added(r.list, r.title);
}

export async function addEpisodeFiles(files: File[]) {
  const list: Episode[] = [];
  for (const f of files) {
    const m = kindOf(f.name, f.type) === "video" ? await mediaFromFile(f) : null;
    if (m) list.push(makeEpisode(m));
    else toast(`Skipped ${f.name}: add MP4 videos here. LahLah projects and playlists need the desktop app.`, "error", 6000);
  }
  added(list);
}

export async function addEpisodeDialog() {
  if (isDesktop) return addEpisodePaths(await pickPaths("Episodes", EPISODE_EXT));
  return addEpisodeFiles(await pickBrowserFiles("video/*,.mov,.mkv"));
}

const setList = (episodes: Episode[]) => setSeries({ episodes });
export const removeEpisode = (id: string) => setList(series.get().episodes.filter((e) => e.id !== id));
export const renameEpisode = (id: string, name: string) => setList(series.get().episodes.map((e) => (e.id === id ? { ...e, name } : e)));
export const shiftEpisode = (from: number, to: number) => setList(moveEpisode(series.get().episodes, from, to));
export const sortByNumber = () => setList(sortEpisodes(series.get().episodes));
export const clearEpisodes = () => setList([]);

export const seriesTitle = () => series.get().title.trim();

/** Join the episodes on the timeline of a fresh project. Undo brings the last project back. */
export async function stitch(): Promise<boolean> {
  const s = series.get();
  if (!s.episodes.length || s.busy) return false;
  setSeries({ busy: "Joining…" });
  try {
    const aspect = seriesAspect(s.episodes);
    const cards = s.cards ? await Promise.all(s.episodes.map((e) => keepPicture(drawEpisodeCard(e.name, s.title, aspect), `Card - ${safeFileName(e.name)}`))) : undefined;
    const p = stitchEpisodes(s.episodes, { name: seriesTitle() || "All episodes", cards, cardSeconds: s.cardSeconds });
    pause();
    // The new project must not be auto-saved over the file of the one it replaces.
    setUI({ projectPath: undefined, selectedId: null, watched: [] });
    apply(() => p);
    seek(0);
    toast(`Joined ${s.episodes.length} episodes. Undo brings your last project back.`, "ok", 5000);
    return true;
  } catch (e) {
    say(e);
    return false;
  } finally {
    setSeries({ busy: "" });
  }
}

export function playEpisodes(from = 0) {
  if (!series.get().episodes.length) return false;
  pause();
  setSeries({ playing: from });
  return true;
}

/** A folder of numbered MP4s with a playlist beside them. */
export async function savePlaylist() {
  const s = series.get();
  const parent = await pickFolder("Where should the playlist folder go?");
  if (!parent) return;
  const title = seriesTitle() || "Episodes";
  try {
    const dir = await joinPath(parent, safeFileName(title));
    await ensureDir(dir);
    const items: { file: string; name: string; duration: number }[] = [];
    for (let i = 0; i < s.episodes.length; i++) {
      const e = s.episodes[i];
      setSeries({ busy: `Saving ${i + 1} of ${s.episodes.length}` });
      const file = episodeFile(e, i, s.episodes.length);
      const out = await joinPath(dir, file);
      if (!e.media.path) throw new Error(`${e.name} is not saved on this computer.`);
      if (out !== e.media.path) {
        if (/\.(mp4|m4v)$/i.test(e.media.path)) await copyFileTo(e.media.path, out);
        else {
          const h = await runFfmpeg(["-hide_banner", "-y", "-i", e.media.path, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out]);
          if ((await h.done).code !== 0) throw new Error(`Could not turn ${e.media.name} into an MP4.`);
        }
      }
      items.push({ file, name: e.name, duration: e.media.duration });
    }
    const list = await joinPath(dir, `${safeFileName(title)}.m3u8`);
    await writeBinary(list, new TextEncoder().encode(toM3u(title, items)));
    toast(`Saved ${items.length} episodes and a playlist`, "ok");
    await reveal(list);
  } catch (e) {
    say(e);
  } finally {
    setSeries({ busy: "" });
  }
}

// ---------------- pictures ----------------

/** Keep a drawn card as a picture the project can use. */
async function keepPicture(cv: HTMLCanvasElement, name: string): Promise<MediaItem> {
  const size = { width: cv.width, height: cv.height };
  if (isDesktop) {
    const path = await joinPath(await dataDir("cards"), `${safeFileName(name)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.png`);
    await writeBinary(path, await canvasToPng(cv));
    const m = await mediaFromPath(path);
    if (m) return { ...m, name: `${name}.png`, ...size };
  }
  const url = cv.toDataURL("image/jpeg", 0.92);
  return { id: uid("med"), name: `${name}.png`, kind: "image", url, duration: 0, ...size, thumb: url, origin: "local" };
}

/** The picture of the main-track shot under the playhead, without the words on top of it. */
export async function frameHere(): Promise<HTMLImageElement | null> {
  const p = project();
  const t = clock.get().t;
  const shots = clipsOnTrack(p, mainTrack(p).id).filter((c) => c.label !== COVER && c.label !== CREDITS);
  const c = shots.find((x) => t >= x.start && t < clipEnd(x)) ?? shots[0];
  const m = c && mediaOf(p, c);
  if (!m) return null;
  if (m.kind === "image") return loadPicture(m);
  const at = c.inPoint + Math.max(0, t - c.start) * c.speed;
  if (isDesktop && m.path) {
    const out = await joinPath(await cacheDir("frames"), `cover-${Date.now()}.png`);
    const h = await runFfmpeg(["-hide_banner", "-y", "-ss", String(at), "-i", m.path, "-frames:v", "1", out]);
    return (await h.done).code === 0 ? loadPicture({ path: out, url: "" }) : null;
  }
  const url = await grabFrame(m.url, at);
  return url ? loadPicture({ url }) : null;
}

export async function pickPicture(): Promise<HTMLImageElement | null> {
  if (isDesktop) {
    const [path] = await pickPaths("Pictures", ["png", "jpg", "jpeg", "webp"]);
    return path ? loadPicture({ path, url: "" }) : null;
  }
  const [file] = await pickBrowserFiles("image/*", false);
  return file ? loadPicture({ url: URL.createObjectURL(file) }) : null;
}

// ---------------- cover and credits ----------------

export async function placeCover(spec: CoverSpec, picture: HTMLImageElement | null, seconds: number) {
  const had = !!coverClip(project());
  const m = await keepPicture(drawCover(spec, project().aspect, picture), COVER);
  const r = putCover(project(), m, seconds);
  apply(() => r.project);
  setUI({ selectedId: r.clip.id });
  seek(0);
  toast(had ? "Cover updated" : "Cover added at the start. Captions and voice moved with their shots.", "ok");
}

export async function saveCover(spec: CoverSpec, picture: HTMLImageElement | null, type: "jpg" | "png") {
  const cv = drawCover(spec, project().aspect, picture);
  const mime = type === "jpg" ? "image/jpeg" : "image/png";
  const name = safeFileName([spec.series, spec.episode].filter((x) => x.trim()).join(" - ") || project().name);
  const saved = await saveBinary(`${name} - cover.${type}`, await canvasToPng(cv, mime), mime);
  if (saved) toast(`Saved ${saved}`, "ok");
}

export async function placeCredits(spec: CreditsSpec, seconds: number) {
  const had = !!creditsClip(project());
  const m = await keepPicture(drawCredits(spec, project().aspect), CREDITS);
  const r = putCredits(project(), m, seconds);
  apply(() => r.project);
  setUI({ selectedId: r.clip.id });
  seek(r.clip.start + (spec.roll ? seconds * 0.4 : Math.min(1, seconds / 2)));
  toast(had ? "Credits updated" : "Credits added at the end", "ok");
}

export const dropCover = () => apply(removeCover);
export const dropCredits = () => apply(removeCredits);

// ---------------- what was typed ----------------

export interface CoverForm extends CoverSpec {
  seconds: number;
}
export interface CreditsForm extends CreditsSpec {
  /** 0 = work it out from the number of lines. */
  seconds: number;
}
interface Forms {
  cover?: Partial<CoverForm>;
  credits?: Partial<CreditsForm>;
}

const FORMS = "lahlah.cards";
const readForms = (): Record<string, Forms> => {
  try {
    return JSON.parse(localStorage.getItem(FORMS) ?? "{}");
  } catch {
    return {};
  }
};
/** The words on a card live in its picture, so they are remembered here (per project) to edit again. */
export function rememberForm(id: string, patch: Forms) {
  const all = readForms();
  const rest = Object.entries(all).filter(([k]) => k !== id).slice(-39);
  localStorage.setItem(FORMS, JSON.stringify(Object.fromEntries([...rest, [id, { ...all[id], ...patch }]])));
}

const filled = () => setSeries({ forms: series.get().forms + 1 });

/** "add a cover 'The Last Cup' episode 2": fill the form and put it in place with the picture on screen. */
export function coverFromCommand(title?: string, episode?: string): string {
  const p = project();
  const form = { ...coverForm(p), ...(title ? { series: title } : {}), ...(episode ? { episode } : {}) };
  rememberForm(p.id, { cover: form });
  filled();
  if (!p.clips.length) return "Add a clip first, then press Put it at the start";
  void frameHere().then((picture) => placeCover(form, picture, form.seconds)).catch(say);
  return `Cover: ${[form.series, form.episode].filter(Boolean).join(", ")}`;
}

export function creditsFromCommand(rows: CreditsForm["rows"]): string {
  const p = project();
  const form = { ...creditsForm(p), rows };
  rememberForm(p.id, { credits: form });
  filled();
  if (!p.clips.length) return "Add a clip first, then press Add end credits";
  void placeCredits(form, form.seconds || creditsSeconds(form)).catch(say);
  return `End credits with ${rows.length} ${rows.length === 1 ? "line" : "lines"}`;
}

const firstTitle = (p: Project) => seriesTitle() || (p.name === "Untitled video" || /^New /.test(p.name) ? "" : p.name.replace(/[\s:,–-]*\b(episode|ep)\b.*$/i, "").trim());
const episodeOf = (p: Project) => /^(Episode \d+)/.exec(episodeName(p.name))?.[1] ?? "";

export function coverForm(p: Project): CoverForm {
  return { series: firstTitle(p), episode: episodeOf(p), position: "bottom", seconds: 1, ...readForms()[p.id]?.cover };
}
export function creditsForm(p: Project): CreditsForm {
  const n = Number(/\d+/.exec(episodeOf(p))?.[0] ?? 0);
  return { series: firstTitle(p), rows: ["Story", "Director", "Music"].map((role) => ({ role, name: "" })), ai: true, next: n ? `Next: Episode ${n + 1}` : "", roll: false, seconds: 0, ...readForms()[p.id]?.credits };
}
