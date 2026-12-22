import { describe, expect, it } from "vitest";
import { addMediaToTimeline, clipEnd, clipsOnTrack, detachAudio, isLocked, jumpPoint, layoutTransform, mainTrack, nearestAspect, newProject, pasteAttributes, pasteClip, removeGaps, splitClip, toggleMarker, trackOf, updateClip } from "./project";
import { hashtags, youtubeTitle } from "./social";
import { isThemePref, resolveTheme } from "./theme";
import { peaks } from "./wave";
import { MediaItem, Project } from "./types";

const vid = (id: string, duration = 5): MediaItem => ({ id, name: id, kind: "video", url: "", duration, width: 1920, height: 1080, hasAudio: true });
const wav: MediaItem = { id: "w", name: "w.wav", kind: "audio", url: "", duration: 4 };

function two() {
  let p: Project = { ...newProject("T", "9:16"), media: [vid("a"), vid("b"), wav] };
  const a = addMediaToTimeline(p, p.media[0]);
  const b = addMediaToTimeline(a.project, p.media[1]);
  return { p: b.project, a: a.clip.id, b: b.clip.id };
}
const clip = (p: Project, id: string) => p.clips.find((c) => c.id === id)!;

describe("editing tools", () => {
  it("adds a marker, removes it on a second press, and jumps between cuts and markers", () => {
    let p = toggleMarker(two().p, 2);
    expect(p.markers).toHaveLength(1);
    expect(jumpPoint(p, 0, 1)).toBe(2);
    expect(jumpPoint(p, 2, 1)).toBe(5);
    expect(jumpPoint(p, 10, 1)).toBeUndefined();
    p = toggleMarker(p, 2.01);
    expect(p.markers).toHaveLength(0);
  });

  it("pastes between main-track clips without overlaps", () => {
    const { p, a } = two();
    const r = pasteClip(p, clip(p, a), 5);
    const main = clipsOnTrack(r.project, mainTrack(p).id);
    expect(main).toHaveLength(3);
    expect(main.map((c) => c.start)).toEqual([0, 5, 10]);
    expect(main[1].id).toBe(r.clip!.id);
  });

  it("pastes the look and leaves the timing alone", () => {
    const { p, a, b } = two();
    const styled = updateClip(p, a, (c) => ({ adjust: { ...c.adjust, blur: 0.5 }, volume: 0.3 }));
    const q = pasteAttributes(styled, b, clip(styled, a));
    expect(clip(q, b).adjust.blur).toBe(0.5);
    expect(clip(q, b).volume).toBe(0.3);
    expect(clip(q, b).start).toBe(5);
  });

  it("separates the sound once, muting the video", () => {
    const { p, a } = two();
    const r = detachAudio(p, a);
    expect(clip(r.project, a).muted).toBe(true);
    expect(r.clip).toMatchObject({ type: "audio", mediaId: "a", start: 0, duration: 5 });
    expect(trackOf(r.project, r.clip!)?.type).toBe("audio");
    expect(detachAudio(r.project, a).clip).toBeUndefined();
  });

  it("closes gaps on a free track", () => {
    const { p } = two();
    const r = addMediaToTimeline(p, wav, { at: 3 });
    const cut = splitClip(r.project, r.clip.id, 5);
    const moved = updateClip(cut.project, cut.rightId!, { start: 9 });
    const q = removeGaps(moved, r.clip.trackId);
    const [x, y] = clipsOnTrack(q, r.clip.trackId);
    expect(x.start).toBe(0);
    expect(y.start).toBeCloseTo(clipEnd(x));
  });

  it("knows locked tracks, and finds the layout and canvas that fit", () => {
    const { p, a } = two();
    const q = { ...p, tracks: p.tracks.map((t) => (t.type === "main" ? { ...t, locked: true } : t)) };
    expect(isLocked(q, clip(q, a))).toBe(true);
    expect(isLocked(p, clip(p, a))).toBe(false);
    expect(layoutTransform(p, clip(p, a), "fill").scale).toBeCloseTo((16 / 9) ** 2, 2);
    expect(layoutTransform(p, clip(p, a), "tr").x).toBeGreaterThan(0);
    expect(layoutTransform(p, clip(p, a), "tr").y).toBeLessThan(0);
    expect(nearestAspect(3840, 2160)).toBe("16:9");
    expect(nearestAspect(886, 1920)).toBe("9:16");
  });
});

describe("theme, sharing and waveforms", () => {
  it("resolves the theme", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(isThemePref("sepia")).toBe(false);
  });
  it("prepares the words for YouTube", () => {
    expect(hashtags("Kopi time #kopi #储蓄 #kopi")).toEqual(["kopi", "储蓄"]);
    expect(youtubeTitle("<b>Hi")).toBe("bHi");
    expect(youtubeTitle(" ")).toBe("Untitled video");
    expect([...youtubeTitle("é".repeat(140))]).toHaveLength(100);
  });
  it("finds waveform peaks", () => {
    expect(peaks(new Float32Array([0, 0, 0.25, -0.25, 1, 0]), 3)).toEqual([0, 0.5, 1]);
    expect(peaks(new Float32Array(4), 2)).toEqual([0, 0]);
  });
});
