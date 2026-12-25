import { describe, expect, it } from "vitest";
import { COVER, coverClip, CREDITS, creditsClip, putCover, putCredits, removeCover, removeCredits } from "./bookends";
import { addCaption, addMediaToTimeline, clipEnd, clipsOnTrack, interpolateKeyframes, mainTrack, newProject, totalDuration, totalMain, updateClip } from "./project";
import { checkProject } from "./quality";
import { MediaItem, Project } from "./types";

const shot = (i: number, duration: number): MediaItem => ({ id: `m${i}`, name: `shot-${i}.mp4`, kind: "video", url: "", path: `/v/${i}.mp4`, duration, width: 1080, height: 1920, hasAudio: true });
const song = (duration: number): MediaItem => ({ id: "song", name: "music.mp3", kind: "audio", url: "", path: "/v/m.mp3", duration });
const pic = (id: string, height = 1920): MediaItem => ({ id, name: `${id}.png`, kind: "image", url: "", path: `/c/${id}.png`, duration: 0, width: 1080, height });

/** Two shots (8 s), a caption at 5 s, a marker at 3 s, and music cut to the picture from a longer or shorter song. */
function episode(songLength = 30): Project {
  let p = newProject("Ep 1");
  for (const m of [shot(1, 3), shot(2, 5)]) p = addMediaToTimeline({ ...p, media: [...p.media, m] }, m).project;
  const s = song(songLength);
  const r = addMediaToTimeline({ ...p, media: [...p.media, s] }, s, { trackId: "t_music", at: 0 });
  p = updateClip(r.project, r.clip.id, { duration: 8 });
  p = addCaption(p, 5, 7, "Kindness. Cute.");
  return { ...p, markers: [{ id: "k", t: 3, color: "#fff" }] };
}
const mainOf = (p: Project) => clipsOnTrack(p, mainTrack(p).id);
const text = (p: Project) => p.clips.find((c) => c.type === "text")!;
const music = (p: Project) => p.clips.find((c) => c.audioRole === "music")!;

describe("cover card", () => {
  it("goes in front and keeps words, markers and music in step", () => {
    const { project: p, clip } = putCover(episode(), pic("cover"), 1);
    expect(mainOf(p).map((c) => [c.label ?? "shot", c.start])).toEqual([[COVER, 0], ["shot", 1], ["shot", 4]]);
    expect(clip.id).toBe(coverClip(p)!.id);
    expect(text(p).start).toBe(6);
    expect(p.markers![0].t).toBe(4);
    expect([music(p).start, clipEnd(music(p))]).toEqual([0, 9]);
  });

  it("does not stretch a song past its end", () => {
    expect(clipEnd(music(putCover(episode(8), pic("cover"), 1).project))).toBe(8);
  });

  it("replaces the old cover, and comes off cleanly", () => {
    const start = episode();
    const twice = putCover(putCover(start, pic("one"), 1).project, pic("two"), 2.5).project;
    expect(mainOf(twice)).toHaveLength(3);
    expect(twice.media.some((m) => m.id === "one")).toBe(false);
    expect(text(twice).start).toBe(7.5);
    const off = removeCover(twice);
    expect(coverClip(off)).toBeUndefined();
    expect(text(off).start).toBe(5);
    expect(clipEnd(music(off))).toBe(8);
    expect(removeCover(start)).toBe(start);
  });
});

describe("end credits", () => {
  it("adds a card after the last shot, with the music under it", () => {
    const { project: p, clip } = putCredits(episode(), pic("credits"), 5);
    expect(mainOf(p).map((c) => c.label ?? "shot")).toEqual(["shot", "shot", CREDITS]);
    expect([clip.start, clip.duration, clip.transform.scale, clip.keyframes]).toEqual([8, 5, 1, undefined]);
    expect(clipEnd(music(p))).toBe(13);
    expect(music(p).fadeOut).toBeGreaterThan(0);
  });

  it("rolls a tall picture from below the frame to above it", () => {
    const { clip } = putCredits(episode(), pic("credits", 1920 * 3), 9);
    expect(clip.transform.scale).toBe(3);
    // The picture is three screens tall: its first screen (black) at the start, its last at the end.
    expect(interpolateKeyframes(clip, 0).y).toBe(1);
    expect(interpolateKeyframes(clip, 4.5).y).toBeCloseTo(0);
    expect(interpolateKeyframes(clip, 9).y).toBe(-1);
  });

  it("replaces the old credits, shorter or longer", () => {
    const long = putCredits(episode(), pic("one"), 9).project;
    const short = putCredits(long, pic("two"), 4).project;
    expect(mainOf(short)).toHaveLength(3);
    expect(totalMain(short)).toBe(12);
    expect(totalDuration(short)).toBe(12);
    expect(short.media.some((m) => m.id === "one")).toBe(false);
    expect(creditsClip(removeCredits(short))).toBeUndefined();
  });

  it("leaves music alone when it stopped earlier", () => {
    const p = episode();
    const early = updateClip(p, music(p).id, { duration: 4 });
    expect(clipEnd(music(putCredits(early, pic("c"), 5).project))).toBe(4);
  });

  it("does not trip the quality check", () => {
    const p = putCover(putCredits(episode(), pic("credits", 5000), 14).project, pic("cover"), 0.4).project;
    const flagged = checkProject(p, "microdrama").filter((x) => x.level !== "ok").map((x) => x.id);
    for (const id of ["long-shots", "slivers", "bars", "sharpness", "gaps", "overhang", "hook"]) expect(flagged, id).not.toContain(id);
  });
});
