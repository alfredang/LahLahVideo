import { describe, expect, it } from "vitest";
import { addMediaToTimeline, clipInRun, clipsOnTrack, continuousRuns, mainTrack, newProject, setSpeed, setTransition, splitClip } from "./project";
import { typedValue } from "./typed";
import { MediaItem, Project } from "./types";

const media: MediaItem = { id: "m1", name: "a.mp4", kind: "video", url: "a.mp4", duration: 12, width: 1280, height: 720, hasAudio: true };
const main = (p: Project) => clipsOnTrack(p, mainTrack(p).id);

function splitAt4And8() {
  let p: Project = { ...newProject(), media: [media] };
  p = addMediaToTimeline(p, media).project;
  for (const t of [4, 8]) p = splitClip(p, main(p).find((c) => t > c.start && t < c.start + c.duration)!.id, t).project;
  return p;
}

describe("continuous runs (one player element across a split)", () => {
  it("joins what a split leaves behind", () => {
    const p = splitAt4And8();
    const runs = continuousRuns(main(p));
    expect(main(p)).toHaveLength(3);
    expect(runs).toHaveLength(1);
    expect(clipInRun(runs[0], 5).start).toBe(4);
    expect(clipInRun(runs[0], 8).start).toBe(8);
    expect(clipInRun(runs[0], 99).start).toBe(8);
  });
  it("breaks at a jump, a speed change or a transition", () => {
    const p = splitAt4And8();
    const [a, b, c] = main(p);
    expect(continuousRuns([a, { ...b, inPoint: b.inPoint + 1 }, c])).toHaveLength(3);
    expect(continuousRuns(main(setSpeed(p, b.id, 2)))).toHaveLength(3);
    expect(continuousRuns(main(setTransition(p, b.id, "crossfade", 0.5)))).toHaveLength(2);
    expect(continuousRuns([a, { ...b, mediaId: "other" }, c])).toHaveLength(3);
  });
});

describe("typing a slider value", () => {
  it("reads numbers with units and keeps them in range", () => {
    expect(typedValue("85%", 100, 0, 2)).toBeCloseTo(0.85);
    expect(typedValue("1,5 s", 1, 0, 5)).toBe(1.5);
    expect(typedValue("-90", 1, -180, 180)).toBe(-90);
    expect(typedValue("999", 100, 0, 2)).toBe(2);
    expect(typedValue("abc", 1, 0, 1)).toBeNull();
  });
});
