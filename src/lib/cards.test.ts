import { describe, expect, it } from "vitest";
import { AI_LINE, coverLayout, creditsLayout, creditsSeconds, episodeCardLayout, hasCredits, Measure, parseCredits, wrapText } from "./cards";
import { safeArea } from "./quality";
import { ASPECTS, AspectId } from "./types";

// Wide enough to be pessimistic: every character 0.6 of the font size, CJK a full square.
const measure: Measure = (t, font) => {
  const size = Number(/(\d+)px/.exec(font)![1]);
  return [...t].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.6), 0) * size;
};
const shapes = Object.keys(ASPECTS) as AspectId[];
const inside = (l: { h: number; w: number; top: number; bottom: number; lines: { width: number }[] }, a: AspectId) => {
  const s = safeArea(a);
  expect(l.top).toBeGreaterThanOrEqual(l.h * s.top - 0.5);
  expect(l.bottom).toBeLessThanOrEqual(l.h * (1 - s.bottom) + 0.5);
  for (const x of l.lines) expect(x.width).toBeLessThanOrEqual(l.w * 0.84 + 0.5);
};
const row = (role: string, name: string) => ({ role, name });

describe("cover and card layout", () => {
  it("keeps every cover inside the safe area, in every shape", () => {
    for (const a of shapes) for (const position of ["top", "middle", "bottom"] as const) {
      for (const series of ["The Last Cup", "The Extraordinarily Long And Winding Story Of A Kopitiam Heiress Who Came Back", "最后一杯咖啡的故事", "Donaudampfschifffahrtsgesellschaftskapitaen"]) {
        const l = coverLayout({ series, episode: "Episode 12", position }, a, measure);
        inside(l, a);
        expect(l.lines[0]).toMatchObject({ text: "Episode 12", pill: expect.any(String) });
      }
    }
  });

  it("moves the words with the position", () => {
    const y = (position: "top" | "middle" | "bottom") => coverLayout({ series: "The Last Cup", episode: "Episode 1", position }, "9:16", measure).top;
    expect(y("top")).toBeLessThan(y("middle"));
    expect(y("middle")).toBeLessThan(y("bottom"));
  });

  it("leaves out what is empty", () => {
    expect(coverLayout({ series: "The Last Cup", episode: " ", position: "top" }, "9:16", measure).lines.every((x) => !x.pill)).toBe(true);
    expect(coverLayout({ series: "", episode: "", position: "top" }, "9:16", measure).lines).toEqual([]);
  });

  it("splits an episode name into number and title", () => {
    const l = episodeCardLayout("Episode 2: One Cup", "The Last Cup", "9:16", measure);
    expect(l.lines.map((x) => x.text)).toEqual(["Episode 2", "One Cup", "The Last Cup"]);
    expect(episodeCardLayout("Episode 2", "The Last Cup", "9:16", measure).lines.map((x) => x.text)).toEqual(["Episode 2", "The Last Cup"]);
    for (const a of shapes) inside(episodeCardLayout("Episode 2: A very long episode name that goes on and on", "The Last Cup", a, measure), a);
  });

  it("wraps without losing a letter", () => {
    const font = "700 100px x";
    for (const t of ["You pour coffee. That is all you do.", "三位顾客离开了我们请把他们带回来", "Supercalifragilisticexpialidocious", "one\ntwo"]) {
      const lines = wrapText(t, font, 500, measure);
      expect(lines.join("").replace(/\s/g, "")).toBe(t.replace(/\s/g, ""));
      for (const l of lines) expect(measure(l, font)).toBeLessThanOrEqual(500);
    }
  });
});

describe("credits", () => {
  const spec = { series: "The Last Cup", rows: [row("Director", "Mei Lin"), row("", "Everyone at the kopitiam")], ai: true, next: "Next: Episode 2", roll: false };

  it("shows every line in order", () => {
    expect(creditsLayout(spec, "9:16", measure).lines.map((x) => x.text)).toEqual(["The Last Cup", "Director", "Mei Lin", "Everyone at the kopitiam", AI_LINE, "Next: Episode 2"]);
    expect(creditsLayout({ ...spec, ai: false, next: "" }, "9:16", measure).lines.map((x) => x.text)).not.toContain(AI_LINE);
  });

  it("shrinks a long card to fit, and lets a roll grow", () => {
    const rows = Array.from({ length: 24 }, (_, i) => row(`Role ${i}`, `Person ${i}`));
    for (const a of shapes) inside(creditsLayout({ ...spec, rows }, a, measure), a);
    const roll = creditsLayout({ ...spec, rows, roll: true }, "9:16", measure);
    expect(roll.top).toBe(1920);
    expect(roll.h - roll.bottom).toBeGreaterThanOrEqual(1919);
    expect(roll.h % 2).toBe(0);
    expect(creditsSeconds({ ...spec, rows, roll: true })).toBeGreaterThan(creditsSeconds({ ...spec, roll: true }));
  });

  it("reads credits from a command or a list", () => {
    const want = [row("Director", "Mei Lin"), row("Music", "Lo-fi loop, made in the app")];
    expect(parseCredits("Director: Mei Lin, Music: Lo-fi loop, made in the app")).toEqual(want);
    expect(parseCredits("Director: Mei Lin\nMusic: Lo-fi loop, made in the app\n")).toEqual(want);
    expect(parseCredits("Thank you for watching")).toEqual([row("", "Thank you for watching")]);
  });

  it("knows when there is nothing to show", () => {
    expect(hasCredits({ series: "", rows: [row("", " ")], ai: false, next: "", roll: false })).toBe(false);
    expect(hasCredits({ series: "", rows: [], ai: true, next: "", roll: false })).toBe(true);
  });
});
