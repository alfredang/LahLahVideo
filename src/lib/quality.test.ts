import { describe, expect, it } from "vitest";
import { captionsIntoSafeArea, CheckItem, checkProject, CheckOptions, profileOf, ProfileId, PROFILES, setProfile, summary, trimToPicture } from "./quality";
import { addCaption, addMediaToTimeline, addText, clipEnd, layoutMain, newProject, setAspect, splitClip, totalMain, trimClip, updateClip } from "./project";
import { putCover, putCredits } from "./bookends";
import { AspectId, Clip, MediaItem, Project } from "./types";

const shot = (i: number, duration: number, o: Partial<MediaItem> = {}): MediaItem => ({ id: `m${i}`, name: `shot-${i}.mp4`, kind: "video", url: "", path: `/v/shot-${i}.mp4`, duration, width: 1080, height: 1920, hasAudio: false, ...o });
const sound = (id: string, duration: number): MediaItem => ({ id, name: `${id}.wav`, kind: "audio", url: "", path: `/v/${id}.wav`, duration });

function build(lengths: number[], o: { aspect?: AspectId; media?: Partial<MediaItem> } = {}): Project {
  let p = newProject("Ep 1", o.aspect ?? "9:16");
  lengths.forEach((d, i) => {
    const m = shot(i + 1, d, o.media);
    p = addMediaToTimeline({ ...p, media: [...p.media, m] }, m).project;
  });
  return p;
}
function addSound(p: Project, id: string, role: Clip["audioRole"], at: number, duration: number): Project {
  const m = sound(id, duration);
  const r = addMediaToTimeline({ ...p, media: [...p.media, m] }, m, { trackId: role === "music" ? "t_music" : "t_voice", at });
  return updateClip(r.project, r.clip.id, { audioRole: role });
}
/** A 60-second episode with nothing wrong. */
const good = () => {
  let p = build([3, 8, 8, 8, 8, 10, 10, 5]);
  p = addSound(p, "music", "music", 0, 60);
  p = addSound(p, "voice", "vo", 5, 4);
  return captionsIntoSafeArea(addCaption(p, 5, 8, "You pour coffee."));
};
const run = (p: Project, id: string, profile: ProfileId = "microdrama", opts?: CheckOptions): CheckItem => {
  const hit = checkProject(p, profile, opts).find((x) => x.id === id);
  if (!hit) throw new Error(`no ${id} check`);
  return hit;
};
const has = (p: Project, id: string, profile: ProfileId = "microdrama") => checkProject(p, profile).some((x) => x.id === id);

describe("quality check", () => {
  it("passes a finished episode, apart from the AI label reminder", () => {
    const items = checkProject(good(), "microdrama");
    expect(items.filter((x) => x.level !== "ok").map((x) => x.id)).toEqual(["ai-label"]);
    expect(summary(items)).toBe("Nothing to fix, 1 to look at");
  });

  it("has nothing to say about an empty timeline", () => {
    expect(checkProject(newProject(), "short")).toEqual([]);
    expect(summary([])).toBe("Nothing to check yet");
  });

  it("puts problems first and counts them", () => {
    const items = checkProject(build([20]), "microdrama");
    const levels = items.map((x) => x.level);
    expect(levels).toEqual([...levels].sort((a, b) => ["fix", "look", "ok"].indexOf(a) - ["fix", "look", "ok"].indexOf(b)));
    expect(summary(items)).toMatch(/^\d+ to fix, \d+ to look at$/);
  });

  it("checks the shape for each kind of video", () => {
    expect(run(good(), "shape").level).toBe("ok");
    const wide = setAspect(good(), "16:9");
    const item = run(wide, "shape");
    expect(item.level).toBe("fix");
    expect(item.fix!.run(wide).aspect).toBe("9:16");
    expect(run(wide, "shape", "youtube").level).toBe("ok");
    expect(run(good(), "shape", "youtube").level).toBe("fix");
    expect(run(setAspect(good(), "1:1"), "shape", "advert").level).toBe("ok");
  });

  it("checks the length", () => {
    expect(run(good(), "length").level).toBe("ok");
    expect(run(build([10, 10, 10]), "length").level).toBe("fix");
    expect(run(build([100, 100]), "length").level).toBe("fix");
    const advice = run(build([50, 50]), "length");
    expect(advice.level).toBe("look");
    expect(advice.detail).toContain("55 to 65 seconds");
    expect(run(build([100, 100]), "length", "short")).toMatchObject({ level: "look" });
    expect(run(build([100, 80]), "length", "short").level).toBe("ok");
    expect(run(build([901]), "length", "youtube").detail).toContain("15 minutes");
    expect(run(build([5]), "length", "advert").level).toBe("look");
    expect(run(build([20]), "length", "advert").level).toBe("ok");
    expect(run(build([300, 301]), "length", "training").level).toBe("look");
  });

  it("finds missing files", () => {
    expect(run(good(), "missing").level).toBe("ok");
    const item = run(good(), "missing", "microdrama", { missing: new Set(["/v/shot-2.mp4"]) });
    expect(item).toMatchObject({ level: "fix", t: 3, title: "1 clip cannot be found" });
    expect(item.detail).toContain("shot-2.mp4");
    const p = good();
    expect(run({ ...p, media: p.media.filter((m) => m.id !== "m3") }, "missing").level).toBe("fix");
  });

  it("finds a video with no picture", () => {
    expect(has(good(), "picture")).toBe(false);
    expect(run(addSound(newProject(), "music", "music", 0, 60), "picture").level).toBe("fix");
    const p = good();
    expect(run({ ...p, tracks: p.tracks.map((t) => (t.type === "main" ? { ...t, hidden: true } : t)) }, "picture").level).toBe("fix");
  });

  it("finds and closes black gaps on the main track", () => {
    expect(run(good(), "gaps").level).toBe("ok");
    const p = good();
    const gappy = { ...p, clips: p.clips.map((c) => (c.trackId === "t_main" && c.start >= 11 ? { ...c, start: c.start + 2 } : c)) };
    const item = run(gappy, "gaps");
    expect(item).toMatchObject({ level: "fix", t: 13 });
    expect(run(item.fix!.run(gappy), "gaps").level).toBe("ok");
    expect(layoutMain(gappy).clips.map((c) => c.start)).toEqual(p.clips.map((c) => c.start));
  });

  it("trims what hangs past the last shot, but never cuts off speech", () => {
    expect(run(good(), "overhang").level).toBe("ok");
    let p = good();
    p = updateClip(p, p.clips.find((c) => c.audioRole === "music")!.id, { duration: 66 });
    p = addText(p, "The end", { at: 58, duration: 5 }).project;
    const item = run(p, "overhang");
    expect(item).toMatchObject({ level: "fix", t: 60, title: "2 clips run past the last shot" });
    const fixed = trimToPicture(p);
    expect(Math.max(...fixed.clips.map(clipEnd))).toBe(totalMain(p));
    expect(run(fixed, "overhang").level).toBe("ok");

    const voice = addSound(good(), "late", "vo", 58, 6);
    expect(run(voice, "past-end").fix).toBeUndefined();
    expect(trimToPicture(voice).clips).toEqual(voice.clips);
    expect(run(addCaption(good(), 62, 64, "Too late"), "past-end").level).toBe("fix");
  });

  it("wants a quick first shot in a micro drama", () => {
    expect(run(good(), "hook").level).toBe("ok");
    expect(run(build([4, 8]), "hook").level).toBe("look");
    expect(has(build([4, 8]), "hook", "youtube")).toBe(false);
    // A split that carries straight on is still the same shot.
    const p = build([6, 8]);
    expect(run(splitClip(p, p.clips[0].id, 2).project, "hook").title).toContain("6 s");
  });

  it("finds long shots in a micro drama", () => {
    expect(run(good(), "long-shots").level).toBe("ok");
    expect(run(build([3, 12, 8, 11]), "long-shots")).toMatchObject({ level: "look", t: 3, title: "2 shots over 10 seconds" });
    expect(has(build([3, 12]), "long-shots", "training")).toBe(false);
  });

  it("finds slivers left by a cut", () => {
    expect(run(good(), "slivers").level).toBe("ok");
    expect(run(build([3, 0.3, 8]), "slivers")).toMatchObject({ level: "look", t: 3 });
    const p = build([6, 8]);
    const cut = splitClip(p, p.clips[0].id, 0.3).project;
    expect(run(cut, "slivers").level).toBe("ok"); // plays on without a visible cut
    expect(run(trimClip(cut, cut.clips.find((c) => c.inPoint > 0)!.id, "start", 2), "slivers").level).toBe("look");
  });

  it("finds small clips and clips that do not fill the frame", () => {
    expect(run(good(), "sharpness").level).toBe("ok");
    expect(run(good(), "bars").level).toBe("ok");
    const small = run(build([3, 8], { media: { width: 720, height: 1280 } }), "sharpness");
    expect(small).toMatchObject({ level: "look", title: "2 clips may look soft" });
    expect(small.detail).toContain("720 × 1280");
    const wide = build([3], { media: { width: 1920, height: 1080 } });
    expect(run(wide, "bars")).toMatchObject({ level: "look", title: "1 clip does not fill the frame" });
    expect(run(updateClip(wide, wide.clips[0].id, (c) => ({ transform: { ...c.transform, scale: 3.2 } })), "bars").level).toBe("ok");
    expect(has(build([3], { media: { width: undefined, height: undefined } }), "bars")).toBe(false);
  });

  it("checks captions: there, in place, readable, apart", () => {
    expect(run(build([3]), "captions").level).toBe("look");
    const p = good();
    expect(run(p, "captions").level).toBe("ok");

    const low = updateClip(p, p.clips.find((c) => c.type === "text")!.id, (c) => ({ transform: { ...c.transform, y: 0.45 } }));
    const place = run(low, "caption-place");
    expect(place).toMatchObject({ level: "fix", t: 5 });
    expect(run(place.fix!.run(low), "caption-place").level).toBe("ok");
    const high = updateClip(p, p.clips.find((c) => c.type === "text")!.id, (c) => ({ transform: { ...c.transform, y: -0.48 }, keyframes: [{ t: 0, y: -0.48 }] }));
    expect(run(captionsIntoSafeArea(high), "caption-place").level).toBe("ok");
    // A wide video only needs the edges kept clear.
    expect(run(captionsIntoSafeArea(addCaption(build([60], { aspect: "16:9" }), 0, 3, "Hi")), "caption-place", "youtube").level).toBe("ok");

    expect(run(p, "caption-speed").level).toBe("ok");
    expect(run(addCaption(p, 20, 20.8, "Three customers left us, bring yours back"), "caption-speed").level).toBe("look");
    expect(run(addCaption(p, 20, 21, "三位顾客离开了我们请把他们带回来"), "caption-speed").level).toBe("look");

    expect(run(p, "caption-overlap").level).toBe("ok");
    expect(run(addCaption(p, 7, 9, "Overlap"), "caption-overlap")).toMatchObject({ level: "fix", t: 7 });
    expect(run(addCaption(p, 8, 10, "Next"), "caption-overlap").level).toBe("ok");
  });

  it("uses the measured caption size when it has one", () => {
    const p = updateClip(good(), good().clips[0].id, {});
    expect(run(p, "caption-place", "microdrama", { textBox: () => ({ w: 900, h: 60 }) }).level).toBe("ok");
    expect(run(p, "caption-place", "microdrama", { textBox: () => ({ w: 900, h: 600 }) }).level).toBe("fix");
  });

  it("leaves locked captions alone", () => {
    const p = addCaption(build([60]), 0, 3, "Hi");
    const low = { ...p, clips: p.clips.map((c) => (c.type === "text" ? { ...c, transform: { ...c.transform, y: 0.45 } } : c)), tracks: p.tracks.map((t) => (t.type === "caption" ? { ...t, locked: true } : t)) };
    expect(run(low, "caption-place").fix).toBeUndefined();
    expect(captionsIntoSafeArea(low).clips).toEqual(low.clips);
  });

  it("checks the sound", () => {
    expect(run(good(), "sound").level).toBe("ok");
    expect(run(build([3]), "sound").level).toBe("fix");
    const p = good();
    const mute = (type: string) => ({ ...p, tracks: p.tracks.map((t) => (t.type === type ? { ...t, muted: true } : t)) });
    expect(run(mute("audio"), "sound").level).toBe("fix");
    expect(run(mute("audio"), "muted").title).toBe("Music and Voice-over & SFX are muted");
    expect(has(p, "muted")).toBe(false);
    expect(run({ ...p, tracks: p.tracks.map((t) => (t.type === "caption" ? { ...t, hidden: true } : t)) }, "hidden").level).toBe("look");
    expect(has(p, "hidden")).toBe(false);
  });

  it("checks that music gives way to the voice", () => {
    const p = good();
    expect(run(p, "ducking").level).toBe("ok");
    const loud = { ...p, ducking: false };
    const item = run(loud, "ducking");
    expect(item).toMatchObject({ level: "fix", t: 5 });
    expect(item.fix!.run(loud).ducking).toBe(true);
    expect(has(build([3]), "ducking")).toBe(false);
    // A voice file dropped on the track starts as a sound effect, and music ignores those.
    expect(run(addSound(p, "line-2", "sfx", 20, 4), "role").level).toBe("look");
    expect(has(p, "role")).toBe(false);
    const talk = addSound(build([30, 30], { media: { hasAudio: true } }), "music", "music", 0, 60);
    expect(run(talk, "music-level").level).toBe("look");
    expect(has(updateClip(talk, talk.clips.find((c) => c.type === "audio")!.id, { volume: 0.2 }), "music-level")).toBe(false);
  });

  it("measures the story without its cover and credits, and knows joined episodes", () => {
    const pic = (id: string): MediaItem => ({ id, name: `${id}.png`, kind: "image", url: "", path: `/${id}.png`, duration: 0, width: 1080, height: 1920 });
    const dressed = putCredits(putCover(good(), pic("cover"), 1).project, pic("credits"), 6).project;
    expect(run(dressed, "length").level).toBe("ok");
    expect(run(putCredits(build([30, 20]), pic("credits"), 12).project, "length").title).toContain("without the cover and credits");
    const joined = build([60, 60, 60, 60], { aspect: "16:9" });
    const flagged = checkProject(joined, "series").filter((x) => x.level !== "ok").map((x) => x.id);
    for (const id of ["shape", "length", "captions", "long-shots", "hook"]) expect(flagged).not.toContain(id);
    expect(run(build([900, 60]), "length", "series").detail).toContain("playlist");
  });

  it("knows what a video is for", () => {
    expect(profileOf({ aspect: "9:16" })).toBe("short");
    expect(profileOf({ aspect: "16:9" })).toBe("youtube");
    expect(profileOf({ aspect: "1:1" })).toBe("advert");
    expect(profileOf({ aspect: "16:9", platform: "microdrama" })).toBe("microdrama");
    expect(profileOf({ aspect: "16:9", platform: "youtube-shorts" })).toBe("short");
    for (const x of PROFILES) expect(profileOf(setProfile(newProject(), x.id)), x.id).toBe(x.id);
    const reels = { ...newProject(), platform: "reels" };
    expect(setProfile(reels, "short")).toBe(reels);
  });
});
