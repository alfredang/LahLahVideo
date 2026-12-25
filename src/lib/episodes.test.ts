import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFfmpegArgs, parseProbe } from "../export/ffmpeg";
import { addEpisodes, Episode, episodeFile, episodeName, episodeNumber, makeEpisode, mixedNotes, moveEpisode, parseM3u, seriesAspect, stitchEpisodes, toM3u } from "./episodes";
import { clipsOnTrack, mainTrack, totalDuration } from "./project";
import { MediaItem } from "./types";

const file = (name: string, o: Partial<MediaItem> = {}): MediaItem => ({ id: `m-${name}`, name, kind: "video", url: "", path: `/v/${name}`, duration: 60, width: 1080, height: 1920, fps: 30, hasAudio: true, ...o });
const eps = (...names: string[]) => names.map((n) => makeEpisode(file(n)));
const names = (l: Episode[]) => l.map((e) => e.media.name);
const card = (id: string): MediaItem => ({ id, name: `${id}.png`, kind: "image", url: "", path: `/c/${id}.png`, duration: 0, width: 1080, height: 1920 });

describe("episodes", () => {
  it("reads an episode name from the file name", () => {
    const cases: Record<string, string> = {
      "the-last-cup-ep02-one-cup.mp4": "Episode 2: One cup",
      "The Last Cup Ep 1.mp4": "Episode 1",
      "Episode 10 - Tomorrow 8PM final v2.mp4": "Episode 10: Tomorrow 8PM",
      "S01E03.mov": "Episode 3",
      "ep04_1080p.mp4": "Episode 4",
      "3.mp4": "Episode 3",
      "01 The jacket.mp4": "Episode 1: The jacket",
      "ep05.lahlah": "Episode 5",
      "holiday-reel.mp4": "Holiday",
      "Recap.mp4": "Recap",
    };
    for (const [f, want] of Object.entries(cases)) expect(episodeName(f), f).toBe(want);
    expect(episodeNumber("the-last-cup-ep02.mp4")).toBe(2);
    expect(episodeNumber("The Last Cup")).toBeUndefined();
  });

  it("sorts by number, and leaves an order someone made alone", () => {
    const list = addEpisodes([], eps("ep10.mp4", "ep2.mp4", "ep1.mp4"));
    expect(names(list)).toEqual(["ep1.mp4", "ep2.mp4", "ep10.mp4"]);
    expect(names(addEpisodes(list, eps("ep3.mp4")))).toEqual(["ep1.mp4", "ep2.mp4", "ep3.mp4", "ep10.mp4"]);
    const own = moveEpisode(list, 2, 0);
    expect(names(own)).toEqual(["ep10.mp4", "ep1.mp4", "ep2.mp4"]);
    expect(names(addEpisodes(own, eps("ep4.mp4", "ep3.mp4")))).toEqual(["ep10.mp4", "ep1.mp4", "ep2.mp4", "ep3.mp4", "ep4.mp4"]);
    expect(moveEpisode(list, 0, 5)).toBe(list);
    expect(moveEpisode(list, 1, 1)).toBe(list);
  });

  it("joins episodes with a marker at each start", () => {
    const p = stitchEpisodes(eps("ep1.mp4", "ep2.mp4", "ep3.mp4"), { name: "The Last Cup" });
    const main = clipsOnTrack(p, mainTrack(p).id);
    expect(main.map((c) => c.start)).toEqual([0, 60, 120]);
    expect(main.map((c) => c.label)).toEqual(["Episode 1", "Episode 2", "Episode 3"]);
    expect(p.markers?.map((m) => [m.t, m.label])).toEqual([[0, "Episode 1"], [60, "Episode 2"], [120, "Episode 3"]]);
    expect(p).toMatchObject({ name: "The Last Cup", aspect: "9:16", platform: "series", schema: "lahlah-project/1" });
  });

  it("puts a card before the episodes that have one", () => {
    const p = stitchEpisodes(eps("ep1.mp4", "ep2.mp4"), { name: "x", cards: [card("c1"), card("c2")], cardSeconds: 1.5 });
    const main = clipsOnTrack(p, mainTrack(p).id);
    expect(main.map((c) => [c.type, c.start])).toEqual([["image", 0], ["video", 1.5], ["image", 61.5], ["video", 63]]);
    expect(p.markers?.map((m) => m.t)).toEqual([0, 61.5]);
    expect(totalDuration(p)).toBe(123);
  });

  it("copes with mixed files and says so", () => {
    const list = [makeEpisode(file("ep1.mp4", { fps: 24 })), makeEpisode(file("ep2.mp4", { fps: 24, hasAudio: false })), makeEpisode(file("ep3.mp4", { width: 1920, height: 1080, fps: 30, duration: 90 }))];
    expect(seriesAspect(list)).toBe("9:16");
    expect(stitchEpisodes(list, { name: "x" }).fps).toBe(24);
    const notes = mixedNotes(list).join(" ");
    expect(notes).toContain("9:16 and 16:9");
    expect(notes).toContain("24 and 30 fps");
    expect(notes).toContain("Episode 2 has no sound");
    expect(mixedNotes(eps("ep1.mp4", "ep2.mp4"))).toEqual([]);
  });

  it("can use one file twice", () => {
    const m = file("ep1.mp4");
    const p = stitchEpisodes([makeEpisode(m), makeEpisode(m)], { name: "x" });
    expect(new Set(p.media.map((x) => x.id)).size).toBe(2);
  });

  it("writes a playlist other players can read, and reads it back", () => {
    const list = [makeEpisode(file("a.mp4"), "Episode 1: One Cup"), makeEpisode(file("b.mp4", { duration: 59.6 }), "Episode 2: 100% #real?")];
    const files = list.map((e, i) => episodeFile(e, i, list.length));
    expect(files).toEqual(["01 - Episode 1 - One Cup.mp4", "02 - Episode 2 - 100 real-.mp4"]);
    const text = toM3u("The Last Cup", list.map((e, i) => ({ file: files[i], name: e.name, duration: e.media.duration })));
    expect(text).toBe("#EXTM3U\n#PLAYLIST:The Last Cup\n#EXTINF:60,Episode 1: One Cup\n01 - Episode 1 - One Cup.mp4\n#EXTINF:60,Episode 2: 100% #real?\n02 - Episode 2 - 100 real-.mp4\n");
    expect(parseM3u("\uFEFF" + text.replace(/\n/g, "\r\n"))).toEqual({ title: "The Last Cup", items: [{ file: files[0], name: "Episode 1: One Cup" }, { file: files[1], name: "Episode 2: 100% #real?" }] });
    expect(parseM3u("a.mp4\nb.mp4").items).toEqual([{ file: "a.mp4", name: undefined }, { file: "b.mp4", name: undefined }]);
    expect(episodeFile(list[0], 99, 100)).toMatch(/^100 - /);
  });

  const bin = process.env.LAHLAH_FFMPEG;
  it.skipIf(!bin)("joins mixed sizes, frame rates and a silent episode with a real ffmpeg", () => {
    const dir = join(tmpdir(), "lahlah-episodes-test");
    mkdirSync(dir, { recursive: true });
    const ff = (a: string[]) => execFileSync(bin!, ["-hide_banner", "-loglevel", "error", "-y", ...a], { stdio: "pipe" });
    const at = (n: string) => join(dir, n);
    ff(["-f", "lavfi", "-i", "testsrc2=s=720x1280:r=24:d=2", "-f", "lavfi", "-i", "sine=f=440:d=2", "-c:v", "libx264", "-c:a", "aac", "-shortest", at("ep1.mp4")]);
    ff(["-f", "lavfi", "-i", "smptebars=s=1920x1080:r=30:d=2", "-c:v", "libx264", at("ep2.mp4")]);
    ff(["-f", "lavfi", "-i", "testsrc=s=1080x1920:r=25:d=2", "-f", "lavfi", "-i", "sine=f=220:r=22050:d=2", "-ac", "1", "-c:v", "libx264", "-c:a", "aac", "-shortest", at("ep3.mp4")]);
    ff(["-f", "lavfi", "-i", "color=c=black:s=1080x1920", "-frames:v", "1", at("card.png")]);
    const list = [
      makeEpisode(file("ep1.mp4", { path: at("ep1.mp4"), duration: 2, width: 720, height: 1280, fps: 24 })),
      makeEpisode(file("ep2.mp4", { path: at("ep2.mp4"), duration: 2, width: 1920, height: 1080, fps: 30, hasAudio: false })),
      makeEpisode(file("ep3.mp4", { path: at("ep3.mp4"), duration: 2, fps: 25 })),
    ];
    const cards = list.map((_, i) => ({ ...card(`c${i}`), path: at("card.png") }));
    const p = stitchEpisodes(list, { name: "Mixed", cards, cardSeconds: 1 });
    const out = at("out.mp4");
    const { args, duration } = buildFfmpegArgs({ project: p, opts: { width: 270, height: 480, fps: p.fps, output: out, preset: "ultrafast" }, rasters: {}, pathOf: (m) => m.path! });
    execFileSync(bin!, args, { stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
    const info = (f: string, extra: string[] = []) => {
      try {
        return String(execFileSync(bin!, ["-hide_banner", "-i", f, ...extra], { stdio: ["ignore", "pipe", "pipe"] }));
      } catch (e: any) {
        return String(e.stderr);
      }
    };
    const probe = parseProbe(info(out));
    expect(duration).toBe(9);
    expect(Math.abs((probe.duration ?? 0) - 9)).toBeLessThan(0.2);
    expect(probe).toMatchObject({ width: 270, height: 480, hasAudio: true });
    // Sound where an episode has it, silence under the silent one.
    const loudness = (from: number) => {
      const r = execFileSync(bin!, ["-hide_banner", "-loglevel", "error", "-ss", String(from), "-t", "1", "-i", out, "-vn", "-ac", "1", "-f", "s16le", "-"], { stdio: "pipe" });
      let peak = 0;
      for (let i = 0; i + 1 < r.length; i += 2) peak = Math.max(peak, Math.abs(r.readInt16LE(i)));
      return peak;
    };
    expect(loudness(1.5)).toBeGreaterThan(1000);
    expect(loudness(4.5)).toBeLessThan(50);
    expect(loudness(7.5)).toBeGreaterThan(1000);
  }, 120_000);
});
