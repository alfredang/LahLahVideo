// The quality check: what can be measured on the timeline before a video goes out. Pure.
// It cannot see the picture or hear the sound, so WATCH_ONCE lists what a person has to judge.
import { isCard } from "./bookends";
import { AspectId, Clip, Project } from "./types";
import { canvasSize, clipEnd, clipsOnTrack, continuousRuns, fmtTime, interpolateKeyframes, isLocked, layoutMain, mainTrack, mediaOf, round3, setAspect, totalDuration, totalMain, touch, trackOf } from "./project";

export type ProfileId = "microdrama" | "short" | "youtube" | "advert" | "training" | "series";

export interface Profile {
  id: ProfileId;
  label: string;
  /** Shapes that suit it, best one first. */
  shapes: AspectId[];
  why: string;
  /** Sensible length in seconds. Advice, except for what `limit` says. */
  length: [number, number];
  tooLong: string;
  tooShort: string;
  /** The length a course asks for, shown as advice. */
  target?: [number, number];
  /** Longest first shot before a viewer scrolls on. */
  hook?: number;
  longestShot?: number;
}

export const PROFILES: Profile[] = [
  {
    id: "microdrama", label: "Micro drama episode", shapes: ["9:16"], why: "Episodes are watched full screen on a phone held upright.",
    length: [45, 180], tooLong: "Tighten the shots, or split the story into two episodes.", tooShort: "There is hardly room for a hook, a turn and a cliffhanger.",
    target: [55, 65], hook: 3, longestShot: 10,
  },
  {
    id: "short", label: "TikTok, Reels or Shorts", shapes: ["9:16"], why: "These feeds play full screen on a phone held upright.",
    // support.google.com/youtube/answer/15424877 (read 25 Dec 2026): square or vertical, up to three minutes.
    length: [10, 180], tooLong: "YouTube counts a vertical video as a Short only up to 3 minutes. Trim it, or make it a full YouTube video.", tooShort: "Viewers may miss the point. Hold the best shot a little longer.",
  },
  {
    id: "youtube", label: "YouTube video", shapes: ["16:9"], why: "YouTube shows square and vertical videos of up to 3 minutes as Shorts.",
    // support.google.com/youtube/answer/71673 (read 25 Dec 2026): 15 minutes until the account is verified.
    length: [60, 900], tooLong: "YouTube takes videos over 15 minutes only from a verified account. Verify yours first, or trim it.", tooShort: "Under a minute suits Shorts better.",
  },
  {
    id: "advert", label: "Advert", shapes: ["9:16", "4:5", "1:1", "16:9"], why: "",
    length: [6, 60], tooLong: "Most adverts say one thing and stop. Cut to the offer sooner.", tooShort: "Give people time to read the offer.",
    hook: 3,
  },
  {
    id: "training", label: "Training or explainer", shapes: ["16:9"], why: "Learners mostly watch on a laptop or a classroom screen.",
    length: [30, 600], tooLong: "Split it into shorter lessons, one idea each.", tooShort: "Check that every step is shown.",
  },
  {
    id: "series", label: "Episodes joined together", shapes: ["9:16", "16:9", "1:1", "4:5"], why: "",
    length: [0, 900], tooLong: "YouTube takes videos over 15 minutes only from a verified account. Verify yours first, or keep the episodes as a playlist.", tooShort: "",
  },
];

export const profileById = (id: ProfileId): Profile => PROFILES.find((x) => x.id === id)!;

/** What the video is for: the project's own answer, else a guess from the canvas. */
export function profileOf(p: Pick<Project, "platform" | "aspect">): ProfileId {
  const s = (p.platform ?? "").toLowerCase().replace(/[\s_-]/g, "");
  if (s === "microdrama") return "microdrama";
  if (/^(short|shorts|youtubeshorts|tiktok|reels|instagram)$/.test(s)) return "short";
  if (s === "youtube") return "youtube";
  if (/^(advert|ad|ads)$/.test(s)) return "advert";
  if (/^(training|explainer)$/.test(s)) return "training";
  if (s === "series") return "series";
  return p.aspect === "16:9" ? "youtube" : p.aspect === "9:16" ? "short" : "advert";
}

/** Remember the answer in the project file's existing `platform` field, in the hand-off's own words. */
export const setProfile = (p: Project, id: ProfileId): Project => (profileOf(p) === id && p.platform ? p : { ...p, platform: id === "short" ? "tiktok" : id, updatedAt: Date.now() });

export type Level = "fix" | "look" | "ok";

export interface CheckItem {
  id: string;
  level: Level;
  title: string;
  detail: string;
  /** Seconds to jump to. */
  t?: number;
  clipId?: string;
  fix?: { label: string; run: (p: Project) => Project };
}

export interface CheckOptions {
  /** Paths of media files that cannot be found (src/lib/missing.ts). */
  missing?: ReadonlySet<string>;
  /** Drawn size of a caption in canvas pixels. The app measures it; without it the size is estimated. */
  textBox?: (c: Clip) => { w: number; h: number };
}

export const WATCH_ONCE = [
  { id: "match", label: "Faces and clothes match across the cuts" },
  { id: "strange", label: "No strange hands, faces or garbled text" },
  { id: "sound", label: "Every word is clear on a phone speaker" },
  { id: "ending", label: "The ending lands" },
];

const SLIVER = 0.5;
/** Caption characters a second. Chinese, Japanese and Korean characters count double. */
const READING_SPEED = 20;
/** Music louder than this can cover people talking in the clips themselves. */
const LOUD_MUSIC = 0.35;
const EDGE = 0.05;

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const secs = (v: number) => `${Number(v.toFixed(1))} s`;
const places = (clips: Clip[]) => {
  const at = clips.slice(0, 3).map((c) => fmtTime(c.start));
  return `At ${at.join(", ")}${clips.length > 3 ? ` and ${clips.length - 3} more` : ""}.`;
};
const readLength = (s: string) => [...s].reduce((n, ch) => n + (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(ch) ? 2 : 1), 0);
const quote = (s: string) => {
  const line = s.replace(/\s+/g, " ").trim();
  return `“${line.length > 32 ? `${line.slice(0, 31).trimEnd()}…` : line}”`;
};
const typeName: Record<Clip["type"], string> = { video: "video", image: "photo", audio: "sound", text: "text", sticker: "sticker" };

function estimateBox(p: Project, c: Clip) {
  const s = c.text!;
  const max = canvasSize(p).w * 0.88;
  const w = readLength(s.content) * s.size * 0.55;
  const lines = s.content.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil((readLength(l) * s.size * 0.55) / max)), 0);
  return { w: Math.min(w, max), h: lines * s.size * 1.2 + s.size * 0.24 };
}

/** Where captions stay clear of the app's own buttons (tall video) or a TV's edge. Fractions of the height. */
export const safeArea = (aspect: AspectId) => (aspect === "9:16" ? { top: 0.1, bottom: 0.2 } : { top: 0.05, bottom: 0.05 });

/** How far a caption has to move, as a fraction of the height, to sit inside the safe area. 0 = it already does. */
function captionShift(p: Project, c: Clip, box: NonNullable<CheckOptions["textBox"]>): number {
  const vs = interpolateKeyframes(c, c.duration / 2);
  const h = (box(c).h * vs.scale) / canvasSize(p).h;
  const { top, bottom } = safeArea(p.aspect);
  const mid = 0.5 + vs.y;
  if (h > 1 - top - bottom) return (1 + top - bottom) / 2 - mid;
  const over = mid + h / 2 - (1 - bottom);
  if (over > 0.003) return -over;
  const under = top - (mid - h / 2);
  return under > 0.003 ? under : 0;
}

export function captionsIntoSafeArea(p: Project, box: NonNullable<CheckOptions["textBox"]> = (c) => estimateBox(p, c)): Project {
  const tracks = new Set(p.tracks.filter((t) => t.type === "caption" && !t.locked).map((t) => t.id));
  return touch({
    ...p,
    clips: p.clips.map((c) => {
      const d = tracks.has(c.trackId) && c.text ? captionShift(p, c, box) : 0;
      if (!d) return c;
      const keyframes = c.keyframes?.map((k) => (k.y === undefined ? k : { ...k, y: round3(k.y + d) }));
      return { ...c, transform: { ...c.transform, y: round3(c.transform.y + d) }, ...(keyframes ? { keyframes } : {}) };
    }),
  });
}

/** Music, text, stickers and overlays may be cut off where the picture stops. Speech may not. */
const canTrim = (p: Project, c: Clip, end: number) => c.start < end - 0.1 && c.audioRole !== "vo" && !isLocked(p, c);
const hangsOver = (p: Project, end: number) => p.clips.filter((c) => c.trackId !== mainTrack(p).id && clipEnd(c) > end + EDGE);

export function trimToPicture(p: Project): Project {
  const end = totalMain(p);
  const ids = new Set(hangsOver(p, end).filter((c) => canTrim(p, c, end)).map((c) => c.id));
  return touch({ ...p, clips: p.clips.map((c) => (ids.has(c.id) ? { ...c, duration: round3(end - c.start) } : c)) });
}

/** Check a project for one kind of video. Things to fix come first, then things to look at, then what passed. */
export function checkProject(p: Project, profileId: ProfileId, opts: CheckOptions = {}): CheckItem[] {
  if (!p.clips.length) return [];
  const prof = profileById(profileId);
  const items: CheckItem[] = [];
  const add = (id: string, level: Level, title: string, detail = "", more: Partial<CheckItem> = {}) => items.push({ id, level, title, detail, ...more });
  const on = (c?: Clip): Partial<CheckItem> => (c ? { t: c.start, clipId: c.id } : {});
  const box = opts.textBox ?? ((c: Clip) => estimateBox(p, c));
  const name = (c: Clip) => quote(c.label ?? mediaOf(p, c)?.name ?? c.text?.content ?? typeName[c.type]);
  const track = mainTrack(p);
  const main = clipsOnTrack(p, track.id);
  // The cover, episode cards and credits are not shots, so the rules for shots skip them.
  const story = main.filter((c) => !isCard(c));
  const { w: W, h: H } = canvasSize(p);
  const total = totalDuration(p);

  // ---------- shape and length ----------
  const want = prof.shapes[0];
  if (prof.shapes.includes(p.aspect)) add("shape", "ok", `The shape is right: ${p.aspect}`);
  else add("shape", "fix", `The shape is ${p.aspect}, not ${want}`, prof.why, { fix: { label: `Make it ${want}`, run: (q) => setAspect(q, want) } });

  const [min, max] = prof.length;
  const told = round3(total - main.filter(isCard).reduce((t, c) => t + c.duration, 0));
  // Micro drama is made to a set length; for the rest, length is advice.
  const strict: Level = profileId === "microdrama" ? "fix" : "look";
  const aim = prof.target && `The course target is ${prof.target[0]} to ${prof.target[1]} seconds.`;
  if (total > max + EDGE) add("length", strict, `It is long: ${fmtTime(total)}`, [prof.tooLong, aim].filter(Boolean).join(" "));
  else if (total < min - EDGE) add("length", strict, `It is short: ${fmtTime(total)}`, [prof.tooShort, aim].filter(Boolean).join(" "));
  else if (prof.target && (told < prof.target[0] - EDGE || told > prof.target[1] + EDGE)) add("length", "look", `It runs ${fmtTime(told)}${told < total ? " without the cover and credits" : ""}`, `That works for a micro drama. ${aim}`);
  else add("length", "ok", `The length is fine: ${fmtTime(total)}`);

  // ---------- picture ----------
  const lost = p.clips.filter((c) => c.mediaId && (!mediaOf(p, c) || opts.missing?.has(mediaOf(p, c)!.path ?? "")));
  if (lost.length) add("missing", "fix", `${many(lost.length, "clip")} cannot be found`, `${name(lost[0])} was moved, renamed or deleted. Click Find file… in the player and show where it is now.`, on(lost[0]));
  else if (p.clips.some((c) => c.mediaId)) add("missing", "ok", "Every file is where it should be");

  if (!main.length) add("picture", "fix", "There is no picture", "The main track is empty, so the video is black. Put your clips on Main video.");
  else if (track.hidden) add("picture", "fix", `${track.name} is hidden`, "The video exports black. Click the eye beside the track to show it.", on(main[0]));
  else {
    const gaps = main.filter((c, i) => c.start > (i ? clipEnd(main[i - 1]) : 0) + EDGE);
    if (gaps.length) add("gaps", "fix", `${many(gaps.length, "black gap")} between shots`, places(gaps), { ...on(gaps[0]), fix: { label: "Close the gaps", run: layoutMain } });
    else add("gaps", "ok", "No black gaps between shots");

    const end = totalMain(p);
    const over = hangsOver(p, end);
    const trims = over.filter((c) => canTrim(p, c, end));
    const stay = over.filter((c) => !trims.includes(c));
    if (trims.length) add("overhang", "fix", `${many(trims.length, "clip")} ${trims.length === 1 ? "runs" : "run"} past the last shot`, `${name(trims[0])} goes on over a black screen for ${secs(clipEnd(trims[0]) - end)}.`, { t: end, clipId: trims[0].id, fix: { label: "Trim to the last shot", run: trimToPicture } });
    if (stay.length) add("past-end", "fix", `${many(stay.length, "clip plays", "clips play")} on after the last shot`, `${name(stay[0])} plays over a black screen. Move it earlier, or hold the last shot longer.`, { t: end, clipId: stay[0].id });
    if (!over.length) add("overhang", "ok", "Everything ends with the last shot");

    // Cuts that carry straight on in the same recording look like one shot.
    const shots = continuousRuns(story).map((run) => ({ first: run[0], length: clipEnd(run[run.length - 1]) - run[0].start }));
    if (prof.hook && shots.length) {
      if (shots[0].length > prof.hook + EDGE) add("hook", "look", `The first shot lasts ${secs(shots[0].length)}`, `Cut away within ${prof.hook} seconds, or people scroll on.`, on(shots[0].first));
      else add("hook", "ok", `The first shot is quick: ${secs(shots[0].length)}`);
    }
    if (prof.longestShot && shots.length) {
      const long = shots.filter((s) => s.length > prof.longestShot! + EDGE);
      if (long.length) add("long-shots", "look", `${many(long.length, "shot")} over ${prof.longestShot} seconds`, `${places(long.map((s) => s.first))} Cut in a close-up or a reaction.`, on(long[0].first));
      else add("long-shots", "ok", `No shot is over ${prof.longestShot} seconds`);
    }
    const tiny = shots.filter((s) => s.length < SLIVER - 0.01).map((s) => s.first);
    if (tiny.length) add("slivers", "look", `${many(tiny.length, "shot")} shorter than half a second`, `${places(tiny)} Often a leftover from a cut. Delete it if you did not mean it.`, on(tiny[0]));
    else add("slivers", "ok", "No leftover slivers");

    const sized = story.flatMap((c) => {
      const m = mediaOf(p, c);
      if (!m?.width || !m.height) return [];
      const { l, t, r, b } = c.transform.crop;
      const vs = interpolateKeyframes(c, c.duration / 2);
      const cw = m.width * (1 - l - r);
      const ch = m.height * (1 - t - b);
      const zoom = Math.min(W / cw, H / ch) * vs.scale;
      const fw = (cw * zoom) / W;
      const fh = (ch * zoom) / H;
      const upright = c.transform.rotation % 180 === 0;
      const bars = upright && (0.5 + vs.x - fw / 2 > 0.01 || 0.5 + vs.x + fw / 2 < 0.99 || 0.5 + vs.y - fh / 2 > 0.01 || 0.5 + vs.y + fh / 2 < 0.99);
      return [{ c, m, zoom, bars }];
    });
    if (sized.length) {
      const soft = sized.filter((x) => x.zoom > 1.1);
      if (soft.length) add("sharpness", "look", `${many(soft.length, "clip")} may look soft`, `${name(soft[0].c)} is ${soft[0].m.width} × ${soft[0].m.height} and is stretched to fill ${W} × ${H}. Make or download it larger if your video tool can.`, on(soft[0].c));
      else add("sharpness", "ok", "Clips are large enough for the canvas");
      const bars = sized.filter((x) => x.bars);
      if (bars.length) add("bars", "look", `${many(bars.length, "clip does", "clips do")} not fill the frame`, `${name(bars[0].c)} shows ${p.background.type === "blur" ? "blurred edges" : "plain bars"}. To fill the frame, open Inspector › Video › Layout and click Fill.`, on(bars[0].c));
      else add("bars", "ok", "Every clip fills the frame");
    }
  }

  // ---------- captions ----------
  const shown = p.tracks.filter((t) => t.type === "caption" && !t.hidden);
  const byTrack = shown.map((t) => clipsOnTrack(p, t.id).filter((c) => c.text?.content.trim()));
  const caps = byTrack.flat().sort((a, b) => a.start - b.start);
  // Joined episodes carry their captions in the picture already.
  if (!caps.length && profileId === "series") add("captions", "ok", "Captions come with the episodes");
  else if (!caps.length) add("captions", "look", "There are no captions", "Many people watch with the sound off. Open Captions to type them or import an SRT file.");
  else {
    add("captions", "ok", `It has captions: ${caps.length}`);
    const out = caps.filter((c) => captionShift(p, c, box) !== 0);
    const movable = out.some((c) => !isLocked(p, c));
    if (out.length) {
      const why = p.aspect === "9:16" ? "The app puts its own buttons and text over the top 10% and the bottom 20%." : "They sit too close to the edge of the picture.";
      add("caption-place", "fix", `${many(out.length, "caption")} outside the safe area`, why, { ...on(out[0]), ...(movable ? { fix: { label: "Move into the safe area", run: (q: Project) => captionsIntoSafeArea(q, opts.textBox) } } : {}) });
    } else add("caption-place", "ok", "Captions sit in the safe area");
    const fast = caps.filter((c) => readLength(c.text!.content.trim()) / c.duration > READING_SPEED);
    if (fast.length) add("caption-speed", "look", `${many(fast.length, "caption")} too fast to read`, `${name(fast[0])} shows for ${secs(fast[0].duration)}. Shorten the words or keep it up longer.`, on(fast[0]));
    else add("caption-speed", "ok", "Captions stay up long enough to read");
    const clash = byTrack.flatMap((list) => list.filter((c, i) => i > 0 && c.start < clipEnd(list[i - 1]) - EDGE));
    if (clash.length) add("caption-overlap", "fix", `${many(clash.length, "caption")} on top of another`, `${places(clash)} Trim the one before it.`, on(clash[0]));
    else add("caption-overlap", "ok", "Captions do not overlap");
  }

  // ---------- sound ----------
  const level = (c: Clip) => (c.muted || trackOf(p, c)?.muted || trackOf(p, c)?.hidden ? 0 : c.volume * (trackOf(p, c)?.volume ?? 1));
  const heard = p.clips.filter((c) => {
    const m = mediaOf(p, c);
    return m && (m.kind === "audio" || (m.kind === "video" && m.hasAudio)) && level(c) > 0;
  });
  if (!heard.length) add("sound", "fix", "There is no sound", "Add music or a voice-over under Audio, or unmute your clips.");
  else add("sound", "ok", "It has sound");
  const off = p.tracks.filter((t) => t.muted && !t.hidden && p.clips.some((c) => c.trackId === t.id && (c.type === "audio" || c.type === "video")));
  if (off.length) add("muted", "look", `${off.map((t) => t.name).join(" and ")} ${off.length === 1 ? "is" : "are"} muted`, "Nobody will hear it. Open the Mixer to turn it back on.");
  const hidden = p.tracks.filter((t) => t.hidden && t.type !== "main" && p.clips.some((c) => c.trackId === t.id));
  if (hidden.length) add("hidden", "look", `${hidden.map((t) => t.name).join(" and ")} ${hidden.length === 1 ? "is" : "are"} hidden`, "Hidden tracks are left out of the exported video.");

  const music = heard.filter((c) => c.audioRole === "music");
  const under = (c: Clip) => music.find((m) => m.start < clipEnd(c) - EDGE && clipEnd(m) > c.start + EDGE);
  const voice = heard.find((c) => c.audioRole === "vo" && under(c));
  if (voice && !p.ducking) add("ducking", "fix", "Music plays at full level under the voice", "The words get lost, most of all on a phone speaker.", { ...on(voice), fix: { label: "Lower music under voice-over", run: (q) => ({ ...q, ducking: true, updatedAt: Date.now() }) } });
  else if (voice) add("ducking", "ok", "Music drops under the voice");
  const maybe = heard.find((c) => c.type === "audio" && (c.audioRole ?? "sfx") === "sfx" && c.duration >= 1.5 && !/music/i.test(trackOf(p, c)?.name ?? "") && under(c));
  if (maybe) add("role", "look", `Is ${name(maybe)} a voice?`, "It is marked Sound effect, so the music stays loud over it. If someone speaks, open Inspector › Audio and set This sound is to Voice-over.", on(maybe));
  const talk = heard.find((c) => c.type === "video" && under(c) && level(under(c)!) > LOUD_MUSIC);
  if (talk) add("music-level", "look", "Music may cover people talking in your clips", "Music is lowered only under voice-over clips. If your shots have speech, turn Music down in the Mixer.", on(talk));

  // support.google.com/youtube/answer/14328491 (read 25 Dec 2026).
  add("ai-label", "look", "Switch on the AI label when you upload", "YouTube asks you to say when AI made or changed something that looks real. Check for the same switch on TikTok and Instagram.");

  const rank: Record<Level, number> = { fix: 0, look: 1, ok: 2 };
  return items.sort((a, b) => rank[a.level] - rank[b.level]);
}

export function countChecks(items: CheckItem[]) {
  const n = (l: Level) => items.filter((x) => x.level === l).length;
  return { fix: n("fix"), look: n("look"), ok: n("ok") };
}

/** "2 to fix, 3 to look at" */
export function summary(items: CheckItem[]): string {
  const { fix, look } = countChecks(items);
  if (!items.length) return "Nothing to check yet";
  return `${fix ? `${fix} to fix` : "Nothing to fix"}${look ? `, ${look} to look at` : ""}`;
}
