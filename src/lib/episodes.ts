// A series: finished episodes in order, joined into one video or kept as a playlist. Pure.
import { EPISODE_CARD } from "./bookends";
import { matchClipFrameRate } from "./fps";
import { addMediaToTimeline, nearestAspect, newProject, touch, uid, updateClip } from "./project";
import { safeFileName } from "./projectio";
import { inShotOrder, readShot } from "./shots";
import { AspectId, MediaItem, Project } from "./types";

export interface Episode {
  id: string;
  /** "Episode 2: One Cup". What the list, the episode card and the playlist show. */
  name: string;
  media: MediaItem;
}

const EPISODE = /(?:^|[^a-z])(?:(?:episode|ep)[\s._-]*|e)(\d{1,3})(?!\d)/i;
/** Words that say which export it was, not what happens in it. */
const NOISE = /\b(final|draft|export(ed)?|edit(ed)?|copy|render|lahlah|v\d+|\d{3,4}p|4k|vertical|shorts?|reels?|tiktok)\b/gi;

/** "the-last-cup-ep02-one-cup.mp4" -> "Episode 2: One cup" */
export function episodeName(file: string): string {
  const s = file.replace(/\.[a-z][a-z0-9]{1,6}$/i, "");
  const tidy = (t: string) => {
    const words = t.replace(/[._-]+/g, " ").replace(NOISE, " ").replace(/\(\s*\d*\s*\)/g, " ").replace(/\s+/g, " ").trim();
    return words.replace(/^[^\p{L}\p{N}]+/u, "").replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  };
  const ep = EPISODE.exec(s);
  const lead = ep ? null : /^(\d{1,3})(?=[\s._-]|$)/.exec(s);
  const hit = ep ?? lead;
  if (!hit) return tidy(s) || s;
  const rest = tidy(s.slice(hit.index + hit[0].length));
  return `Episode ${Number(hit[1])}${/\p{L}{2}/u.test(rest) ? `: ${rest}` : ""}`;
}

export const makeEpisode = (media: MediaItem, name = episodeName(media.name)): Episode => ({ id: uid("ep"), name, media });

const byNumber = (list: Episode[]) => {
  const order = inShotOrder(list.map((e) => ({ name: e.media.name, e })));
  return order.map((x) => x.e);
};

/** New episodes go in by number. Once someone has dragged the list into their own order, new ones go last. */
export function addEpisodes(list: Episode[], more: Episode[]): Episode[] {
  const own = byNumber(list).some((e, i) => e !== list[i]);
  return own ? [...list, ...byNumber(more)] : byNumber([...list, ...more]);
}

export const sortEpisodes = byNumber;

export function moveEpisode(list: Episode[], from: number, to: number): Episode[] {
  if (from === to || !list[from] || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [e] = next.splice(from, 1);
  next.splice(to, 0, e);
  return next;
}

export const episodesLength = (list: Episode[]) => list.reduce((t, e) => t + e.media.duration, 0);

const and = (l: (string | number)[]) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`);

/** Things worth knowing before joining: they are all handled, but the person should not be surprised. */
export function mixedNotes(list: Episode[]): string[] {
  if (list.length < 2) return [];
  const out: string[] = [];
  const shapes = new Set(list.flatMap(({ media: m }) => (m.width && m.height ? [nearestAspect(m.width, m.height)] : [])));
  if (shapes.size > 1) out.push(`The shapes differ (${and([...shapes])}). The video takes the shape most of it has, and the others get blurred edges.`);
  const rates = new Set(list.flatMap(({ media: m }) => (m.fps ? [Math.round(m.fps)] : [])));
  if (rates.size > 1) out.push(`The frame rates differ (${and([...rates])} fps). They are matched for you.`);
  const quiet = list.filter((e) => e.media.hasAudio === false);
  if (quiet.length) out.push(`${and(quiet.map((e) => e.name.split(":")[0]))} ${quiet.length === 1 ? "has" : "have"} no sound.`);
  return out;
}

/** The canvas shape most of the running time has. */
export function seriesAspect(list: Episode[]): AspectId {
  const time = new Map<AspectId, number>();
  for (const { media: m } of list) if (m.width && m.height) {
    const a = nearestAspect(m.width, m.height);
    time.set(a, (time.get(a) ?? 0) + m.duration);
  }
  return [...time].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "9:16";
}

/**
 * One project with every episode end to end on the main track, a marker at the start of each, and,
 * when `cards` has a picture for an episode, that card in front of it. Size, frame rate and missing
 * sound need nothing special: the export fits every clip to the canvas and fills silence.
 */
export function stitchEpisodes(list: Episode[], o: { name: string; cards?: (MediaItem | undefined)[]; cardSeconds?: number }): Project {
  let p: Project = { ...newProject(o.name, seriesAspect(list)), platform: "series" };
  const markers: NonNullable<Project["markers"]> = [];
  let end = 0;
  const add = (m: MediaItem, label: string, duration?: number) => {
    const r = addMediaToTimeline({ ...p, media: [...p.media, m] }, m);
    p = updateClip(r.project, r.clip.id, { label, ...(duration ? { duration } : {}) });
    end = p.clips.reduce((t, c) => Math.max(t, c.start + c.duration), 0);
  };
  list.forEach((e, i) => {
    markers.push({ id: uid("mk"), t: end, color: "#e8743b", label: e.name });
    const card = o.cards?.[i];
    if (card) add(card, EPISODE_CARD, o.cardSeconds ?? 2);
    // The same file may be in the list twice; each use needs its own media id.
    add(p.media.some((m) => m.id === e.media.id) ? { ...e.media, id: uid("med") } : e.media, e.name);
  });
  return matchClipFrameRate(touch({ ...p, markers })).project;
}

// ---------------- playlist folder ----------------

/** "01 - Episode 1 - One Cup.mp4". No # or %, which players read as a comment or a code. */
export function episodeFile(e: Episode, i: number, count: number): string {
  const n = String(i + 1).padStart(Math.max(2, String(count).length), "0");
  return `${n} - ${safeFileName(e.name.replace(/\s*:\s*/g, " - ").replace(/[#%]/g, ""))}.mp4`;
}

/** An extended M3U playlist (UTF-8), with file names relative to its own folder. */
export function toM3u(title: string, list: { file: string; name: string; duration: number }[]): string {
  const line = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
  return ["#EXTM3U", `#PLAYLIST:${line(title)}`, ...list.flatMap((x) => [`#EXTINF:${Math.round(x.duration)},${line(x.name)}`, x.file]), ""].join("\n");
}

export function parseM3u(text: string): { title?: string; items: { file: string; name?: string }[] } {
  const items: { file: string; name?: string }[] = [];
  let title: string | undefined;
  let name: string | undefined;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const s = raw.trim();
    if (!s) continue;
    if (s.startsWith("#PLAYLIST:")) title = s.slice(10).trim();
    else if (s.startsWith("#EXTINF:")) name = s.slice(s.indexOf(",") + 1).trim() || undefined;
    else if (!s.startsWith("#")) {
      items.push({ file: s, name });
      name = undefined;
    }
  }
  return { title, items };
}

/** The episode number in a clip's file name, for a cover's "Episode 1". */
export function episodeNumber(name: string): number | undefined {
  return readShot(name)?.episode || (EPISODE.exec(name) ? Number(EPISODE.exec(name)![1]) : undefined);
}

