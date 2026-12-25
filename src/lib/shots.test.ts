import { describe, expect, it } from "vitest";
import { inShotOrder, readShot } from "./shots";

const order = (...names: string[]) => inShotOrder(names.map((name) => ({ name }))).map((x) => x.name);

describe("shot order", () => {
  it("reads the names people and tools give their clips", () => {
    expect(readShot("ep01-shot-02.mp4")).toEqual({ episode: 1, scene: 0, shot: 2 });
    expect(readShot("ep01-shot-02 (1).mp4")).toEqual({ episode: 1, scene: 0, shot: 2 });
    expect(readShot("S01-SH03.mp4")).toEqual({ episode: 0, scene: 1, shot: 3 });
    expect(readShot("s2sh11.mov")).toEqual({ episode: 0, scene: 2, shot: 11 });
    expect(readShot("Shot 10.mp4")?.shot).toBe(10);
    expect(readShot("shot_7_final.mp4")?.shot).toBe(7);
    expect(readShot("Scene 2 Shot 4.mp4")).toEqual({ episode: 0, scene: 2, shot: 4 });
    expect(readShot("S03.mp4")?.scene).toBe(3);
    expect(readShot("01 rainy window.png")?.shot).toBe(1);
    expect(readShot("2.mp4")?.shot).toBe(2);
  });

  it("does not read a number into other names", () => {
    for (const name of ["kopi.mp4", "IMG_4821.MOV", "2026-12-25 kopi.mp4", "1080p-final.mp4", "720p.mp4", "screenshot.png", "kopi v2.mp4"]) expect(readShot(name), name).toBeNull();
  });

  it("puts shots in number order, not alphabetical or dialog order", () => {
    expect(order("ep01-shot-10.mp4", "ep01-shot-01.mp4", "ep01-shot-02.mp4")).toEqual(["ep01-shot-01.mp4", "ep01-shot-02.mp4", "ep01-shot-10.mp4"]);
    expect(order("shot-1.mp4", "shot-10.mp4", "shot-2.mp4")).toEqual(["shot-1.mp4", "shot-2.mp4", "shot-10.mp4"]);
    expect(order("S02-SH01.mp4", "S01-SH03.mp4", "S01-SH01.mp4")).toEqual(["S01-SH01.mp4", "S01-SH03.mp4", "S02-SH01.mp4"]);
    expect(order("ep02-shot-01.mp4", "ep01-shot-08.mp4")).toEqual(["ep01-shot-08.mp4", "ep02-shot-01.mp4"]);
    expect(order("shot 2 take 10.mp4", "shot 2 take 9.mp4", "Shot 1.mp4")).toEqual(["Shot 1.mp4", "shot 2 take 9.mp4", "shot 2 take 10.mp4"]);
  });

  it("leaves files without a number where they were", () => {
    expect(order("kopi.mp4", "ah ma.mp4", "tin.mp4")).toEqual(["kopi.mp4", "ah ma.mp4", "tin.mp4"]);
    expect(order("title.png", "shot-3.mp4", "shot-1.mp4", "end.png")).toEqual(["title.png", "shot-1.mp4", "shot-3.mp4", "end.png"]);
    const one = [{ name: "b.mp4" }, { name: "shot-1.mp4" }];
    expect(inShotOrder(one)).toBe(one);
  });
});
