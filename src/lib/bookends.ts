// The cover card in front of a video and the end credits behind it. Each is one picture clip on the
// main track, so it plays, exports and opens on the phone like any other clip. Pure.
import { addMediaToTimeline, canvasSize, clipEnd, clipsOnTrack, mainTrack, mediaOf, round3, totalMain, touch, updateClip } from "./project";
import { Clip, MediaItem, Project } from "./types";

export const COVER = "Cover";
export const CREDITS = "End credits";
export const EPISODE_CARD = "Episode card";
const NEAR = 0.3;

const onMain = (p: Project, label: string) => clipsOnTrack(p, mainTrack(p).id).find((c) => c.type === "image" && c.label === label);
export const coverClip = (p: Project) => onMain(p, COVER);
export const creditsClip = (p: Project) => onMain(p, CREDITS);
/** A cover, an episode card or the credits: not a shot of the story. */
export const isCard = (c: Clip) => c.type === "image" && (c.label === COVER || c.label === CREDITS || c.label === EPISODE_CARD);

/** How much longer a sound clip can play before its file runs out. */
function spare(p: Project, c: Clip) {
  const m = mediaOf(p, c);
  return m ? Math.max(0, (m.duration - c.inPoint) / c.speed - c.duration) : 0;
}

/** Drop the old card and any media only it used. */
function without(p: Project, old: Clip | undefined): Project {
  if (!old) return p;
  const clips = p.clips.filter((c) => c.id !== old.id);
  return { ...p, clips, media: p.media.filter((m) => m.id !== old.mediaId || clips.some((c) => c.mediaId === m.id)) };
}

/** Move everything beside the main track by d seconds, so words and sound stay with their shots. */
function shift(p: Project, d: number): Project {
  const main = mainTrack(p).id;
  return {
    ...p,
    markers: p.markers?.map((m) => ({ ...m, t: Math.max(0, round3(m.t + d)) })),
    clips: p.clips.map((c) => {
      if (c.trackId === main) return c;
      // Music that opens the video keeps opening it, and runs on to the same end if the song is long enough.
      if (c.audioRole === "music" && c.start < 0.05) return { ...c, duration: round3(Math.max(0.1, c.duration + Math.min(d, spare(p, c)))) };
      return { ...c, start: Math.max(0, round3(c.start + d)) };
    }),
  };
}

export function removeCover(p: Project): Project {
  const old = coverClip(p);
  return old ? touch(shift(without(p, old), -old.duration)) : p;
}

/** Put a cover card in front of the first shot, or replace the one that is there. */
export function putCover(p: Project, media: MediaItem, seconds: number): { project: Project; clip: Clip } {
  let q = removeCover(p);
  q = shift(q, seconds);
  const r = addMediaToTimeline({ ...q, media: [...q.media, media] }, media);
  const project = updateClip(r.project, r.clip.id, { start: -1, duration: seconds, label: COVER });
  return { project, clip: project.clips.find((c) => c.id === r.clip.id)! };
}

export const removeCredits = (p: Project): Project => {
  const old = creditsClip(p);
  return old ? touch(without(p, old)) : p;
};

/** Add the credits after the last shot, or replace the ones that are there. A picture taller than the canvas rolls. */
export function putCredits(p: Project, media: MediaItem, seconds: number): { project: Project; clip: Clip } {
  const old = creditsClip(p);
  const before = old ? totalMain(p) : -1;
  let q = removeCredits(p);
  const end = totalMain(q);
  const r = addMediaToTimeline({ ...q, media: [...q.media, media] }, media);
  const { w, h } = canvasSize(p);
  const tall = ((media.height ?? h) * w) / (media.width ?? w) / h;
  const roll = tall > 1.01;
  const y = round3((tall - 1) / 2);
  q = updateClip(r.project, r.clip.id, (c) => ({
    duration: seconds,
    label: CREDITS,
    transform: { ...c.transform, scale: roll ? tall : 1 },
    ...(roll ? { keyframes: [{ t: 0, y }, { t: seconds, y: -y }] } : { fadeIn: Math.min(0.4, seconds / 4) }),
  }));
  // Music that ran to the end of the picture carries on under the credits, and fades out with them.
  const stop = totalMain(q);
  q = {
    ...q,
    clips: q.clips.map((c) => {
      const ended = Math.abs(clipEnd(c) - end) < NEAR || Math.abs(clipEnd(c) - before) < NEAR;
      if (c.audioRole !== "music" || !ended) return c;
      const duration = round3(Math.max(0.1, Math.min(stop - c.start, c.duration + spare(q, c))));
      return { ...c, duration, fadeOut: Math.max(c.fadeOut, Math.min(1.5, duration / 2)) };
    }),
  };
  q = touch(q);
  return { project: q, clip: q.clips.find((c) => c.id === r.clip.id)! };
}
