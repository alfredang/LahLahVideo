// Covers, episode cards and end credits, drawn on canvas. The layout is pure (text measuring is
// passed in), so the tests can hold it to the safe area; drawing only follows the layout.
import { safeArea } from "./quality";
import { ASPECTS, AspectId } from "./types";

const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = "Inter, Arial, sans-serif";
const INK = "#ffffff";
const SOFT = "#c3c3cc";
const EMBER = "#e8743b";
const ON_EMBER = "#1a1a1e";

export type Measure = (text: string, font: string) => number;

export interface CardLine {
  text: string;
  font: string;
  size: number;
  color: string;
  /** Middle of the line, from the top of the picture. */
  y: number;
  width: number;
  /** Filled label behind the words. */
  pill?: string;
}

export interface CardLayout {
  w: number;
  h: number;
  lines: CardLine[];
  /** Top and bottom of the words. */
  top: number;
  bottom: number;
}

interface Block {
  text: string;
  family: string;
  weight: number;
  size: number;
  /** Shrinks to this before it wraps onto more than maxLines. */
  min?: number;
  maxLines?: number;
  color?: string;
  pill?: boolean;
  /** Space above. */
  gap: number;
}

/** Break words to a width. Chinese, Japanese and Korean break between characters; long words are cut. */
export function wrapText(text: string, font: string, maxW: number, measure: Measure): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const part of para.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+|\s+/g) ?? []) {
      if (measure((line + part).trim(), font) <= maxW) {
        line += part;
        continue;
      }
      if (line.trim()) out.push(line.trim());
      line = part.trim() ? part : "";
      while (line && measure(line, font) > maxW && [...line].length > 1) {
        let n = [...line].length - 1;
        while (n > 1 && measure([...line].slice(0, n).join(""), font) > maxW) n--;
        out.push([...line].slice(0, n).join(""));
        line = [...line].slice(n).join("");
      }
    }
    if (line.trim()) out.push(line.trim());
  }
  return out;
}

const fontOf = (b: Block, size: number) => `${b.weight} ${Math.round(size)}px ${b.family}`;

/** Lay blocks out top to bottom from y = 0, at scale k. */
function flow(blocks: Block[], maxW: number, k: number, measure: Measure): { lines: CardLine[]; height: number } {
  const lines: CardLine[] = [];
  let y = 0;
  for (const b of blocks) {
    if (!b.text.trim()) continue;
    let size = b.size * k;
    const min = (b.min ?? b.size) * k;
    let rows = wrapText(b.text, fontOf(b, size), maxW, measure);
    while (b.maxLines && rows.length > b.maxLines && size > min) {
      size = Math.max(min, size * 0.92);
      rows = wrapText(b.text, fontOf(b, size), maxW, measure);
    }
    const lineH = size * (b.pill ? 1.75 : 1.16);
    if (lines.length) y += b.gap * k;
    for (const text of rows) {
      const font = fontOf(b, size);
      lines.push({ text, font, size, color: b.pill ? ON_EMBER : (b.color ?? INK), y: y + lineH / 2, width: measure(text, font), ...(b.pill ? { pill: EMBER } : {}) });
      y += lineH;
    }
  }
  return { lines, height: y };
}

/** Fit blocks inside a height, shrinking all of them together when there are too many. */
function fit(blocks: Block[], maxW: number, maxH: number, measure: Measure) {
  let k = 1;
  let r = flow(blocks, maxW, k, measure);
  while (r.height > maxH && k > 0.2) {
    k *= 0.93;
    r = flow(blocks, maxW, k, measure);
  }
  return r;
}

const place = (r: { lines: CardLine[]; height: number }, w: number, h: number, top: number): CardLayout => ({ w, h, lines: r.lines.map((l) => ({ ...l, y: l.y + top })), top, bottom: top + r.height });

export type CoverPosition = "top" | "middle" | "bottom";

export interface CoverSpec {
  series: string;
  episode: string;
  position: CoverPosition;
}

export function coverLayout(s: CoverSpec, aspect: AspectId, measure: Measure): CardLayout {
  const { w, h } = ASPECTS[aspect];
  const base = Math.min(w, h) / 1080;
  const safe = safeArea(aspect);
  const room = h * (1 - safe.top - safe.bottom);
  const r = fit(
    [
      { text: s.episode, family: SANS, weight: 700, size: 46 * base, pill: true, gap: 0 },
      { text: s.series, family: SERIF, weight: 700, size: 148 * base, min: 84 * base, maxLines: 3, gap: 26 * base },
    ],
    w * 0.84,
    room,
    measure,
  );
  // A little air, so the words do not sit on the very edge of the safe area.
  const air = Math.min(h * 0.02, (room - r.height) / 2);
  const top = s.position === "top" ? h * safe.top + air : s.position === "bottom" ? h * (1 - safe.bottom) - air - r.height : h * safe.top + (room - r.height) / 2;
  return place(r, w, h, top);
}

/** "Episode 2: One Cup" -> a card that says EPISODE 2 and One Cup. */
export function episodeCardLayout(name: string, series: string, aspect: AspectId, measure: Measure): CardLayout {
  const { w, h } = ASPECTS[aspect];
  const base = Math.min(w, h) / 1080;
  const safe = safeArea(aspect);
  const room = h * (1 - safe.top - safe.bottom);
  const cut = /^([^:]{1,24}):\s*(.+)$/.exec(name);
  const r = fit(
    [
      ...(cut ? [{ text: cut[1], family: SANS, weight: 700, size: 46 * base, pill: true, gap: 0 }] : []),
      { text: cut ? cut[2] : name, family: SERIF, weight: 700, size: 128 * base, min: 80 * base, maxLines: 3, gap: 26 * base },
      { text: series, family: SANS, weight: 500, size: 42 * base, color: SOFT, gap: 34 * base },
    ],
    w * 0.84,
    room,
    measure,
  );
  return place(r, w, h, h * safe.top + (room - r.height) / 2);
}

export interface CreditRow {
  role: string;
  name: string;
}

export interface CreditsSpec {
  series: string;
  rows: CreditRow[];
  ai: boolean;
  next: string;
  roll: boolean;
}

/** A role nobody has been named for is not shown. */
const named = (rows: CreditRow[]) => rows.filter((r) => r.name.trim());

export const AI_LINE = "Made with AI";

/** "Director: Mei Lin, Music: Lo-fi loop" (or one per line) -> rows. */
export function parseCredits(text: string): CreditRow[] {
  return text
    .split(/\n|;|,(?=[^,:]+:)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^([^:]+):\s*(.*)$/.exec(s);
      return m ? { role: m[1].trim(), name: m[2].trim() } : { role: "", name: s };
    });
}

/**
 * A card is one screen. A roll is the same words on a taller picture with a black screen above and
 * below them, so sliding the picture up brings them in from the bottom and out at the top.
 */
export function creditsLayout(s: CreditsSpec, aspect: AspectId, measure: Measure): CardLayout {
  const { w, h } = ASPECTS[aspect];
  const base = Math.min(w, h) / 1080;
  const safe = safeArea(aspect);
  const room = h * (1 - safe.top - safe.bottom);
  const blocks: Block[] = [
    { text: s.series, family: SERIF, weight: 700, size: 104 * base, min: 72 * base, maxLines: 2, gap: 0 },
    ...named(s.rows).flatMap((r, i): Block[] => [
      { text: r.role, family: SANS, weight: 500, size: 38 * base, color: SOFT, gap: (i ? 34 : 70) * base },
      { text: r.name, family: SANS, weight: 700, size: 58 * base, gap: (r.role ? 2 : i ? 34 : 70) * base },
    ]),
    { text: s.ai ? AI_LINE : "", family: SANS, weight: 500, size: 38 * base, color: SOFT, gap: 72 * base },
    { text: s.next, family: SANS, weight: 700, size: 46 * base, pill: true, gap: 72 * base },
  ];
  if (!s.roll) {
    const r = fit(blocks, w * 0.84, room, measure);
    return place(r, w, h, h * safe.top + (room - r.height) / 2);
  }
  const r = flow(blocks, w * 0.84, 1, measure);
  return place(r, w, Math.round((r.height + 2 * h) / 2) * 2, h);
}

export const hasCredits = (s: CreditsSpec) => !!(s.series.trim() || s.next.trim() || s.ai || named(s.rows).length);

/** Seconds to read the credits comfortably. */
export function creditsSeconds(s: CreditsSpec): number {
  const rows = named(s.rows).length;
  return s.roll ? Math.min(30, Math.round(6 + rows * 0.9)) : Math.min(12, Math.round(3 + rows * 0.6));
}

// ---------------- drawing ----------------

let probe: CanvasRenderingContext2D | null = null;
export const measureText: Measure = (text, font) => {
  probe ??= document.createElement("canvas").getContext("2d")!;
  probe.font = font;
  return probe.measureText(text).width;
};

function drawLines(g: CanvasRenderingContext2D, l: CardLayout, shadow: boolean) {
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const line of l.lines) {
    g.font = line.font;
    if (line.pill) {
      const ph = line.size * 1.7;
      g.fillStyle = line.pill;
      g.beginPath();
      g.roundRect(l.w / 2 - line.width / 2 - line.size * 0.65, line.y - ph / 2, line.width + line.size * 1.3, ph, ph / 2);
      g.fill();
    }
    g.save();
    if (shadow && !line.pill) {
      g.shadowColor = "rgba(0, 0, 0, 0.65)";
      g.shadowBlur = line.size * 0.22;
    }
    g.fillStyle = line.color;
    g.fillText(line.text, l.w / 2, line.y + line.size * 0.04);
    g.restore();
  }
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#000000";
  g.fillRect(0, 0, w, h);
  return { c, g };
}

export function drawCover(s: CoverSpec, aspect: AspectId, picture: CanvasImageSource & { width: number; height: number } | null): HTMLCanvasElement {
  const l = coverLayout(s, aspect, measureText);
  const { c, g } = canvas(l.w, l.h);
  if (picture) {
    const k = Math.max(l.w / picture.width, l.h / picture.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(picture, (l.w - picture.width * k) / 2, (l.h - picture.height * k) / 2, picture.width * k, picture.height * k);
  } else {
    const bg = g.createLinearGradient(0, 0, 0, l.h);
    bg.addColorStop(0, "#34343b");
    bg.addColorStop(1, "#141418");
    g.fillStyle = bg;
    g.fillRect(0, 0, l.w, l.h);
  }
  if (picture && l.lines.length) {
    // Darken the picture behind the words only, and let it fade out above and below them.
    const soft = l.h * 0.16;
    const a = Math.max(0, l.top - soft);
    const b = Math.min(l.h, l.bottom + soft);
    const shade = g.createLinearGradient(0, a, 0, b);
    const edge = (y: number) => Math.min(1, Math.max(0, (y - a) / (b - a)));
    shade.addColorStop(0, "rgba(0, 0, 0, 0)");
    shade.addColorStop(edge(l.top), "rgba(0, 0, 0, 0.55)");
    shade.addColorStop(edge(l.bottom), "rgba(0, 0, 0, 0.55)");
    shade.addColorStop(1, "rgba(0, 0, 0, 0)");
    g.fillStyle = shade;
    g.fillRect(0, a, l.w, b - a);
  }
  drawLines(g, l, true);
  return c;
}

function drawPlain(l: CardLayout) {
  const { c, g } = canvas(l.w, l.h);
  drawLines(g, l, false);
  return c;
}

export const drawEpisodeCard = (name: string, series: string, aspect: AspectId) => drawPlain(episodeCardLayout(name, series, aspect, measureText));
export const drawCredits = (s: CreditsSpec, aspect: AspectId) => drawPlain(creditsLayout(s, aspect, measureText));
