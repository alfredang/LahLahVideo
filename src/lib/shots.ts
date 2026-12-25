// Clips named by shot ("ep01-shot-02.mp4", "S01-SH03", "Shot 10") go on the timeline in shot
// order. A file dialog hands them over as shot-1, shot-10, shot-2, or in the order they were clicked.

export interface ShotNumber {
  episode: number;
  scene: number;
  shot: number;
}

const find = (re: RegExp, s: string) => {
  const m = re.exec(s);
  return m ? Number(m[1]) : undefined;
};

/** The shot a file name points at, or null when it carries no number we can trust. */
export function readShot(file: string): ShotNumber | null {
  const s = file.replace(/\.[a-z][a-z0-9]{1,4}$/i, "");
  const episode = find(/(?:^|[^a-z])(?:(?:episode|ep)[\s._-]*|e)(\d{1,3})(?!\d)/i, s);
  const scene = find(/(?:^|[^a-z])(?:(?:scene|sc)[\s._-]*|s)(\d{1,3})(?!\d)/i, s);
  let shot = find(/(?:^|[^a-z])(?:shot|sh|clip)[\s._-]*(\d{1,3})(?!\d)/i, s);
  // "01 rainy window.png", "2.mp4"
  if (episode === undefined && scene === undefined) shot ??= find(/^(\d{1,3})(?=[\s._-]|$)/, s);
  if (episode === undefined && scene === undefined && shot === undefined) return null;
  return { episode: episode ?? 0, scene: scene ?? 0, shot: shot ?? 0 };
}

/** Sort the numbered files among themselves. Files without a number stay exactly where they were. */
export function inShotOrder<T extends { name: string }>(items: T[]): T[] {
  const numbered = items.flatMap((item) => {
    const n = readShot(item.name);
    return n ? [{ item, n }] : [];
  });
  if (numbered.length < 2) return items;
  const slots = new Set(numbered.map((x) => x.item));
  numbered.sort((a, b) => a.n.episode - b.n.episode || a.n.scene - b.n.scene || a.n.shot - b.n.shot || a.item.name.localeCompare(b.item.name, "en", { numeric: true }));
  let i = 0;
  return items.map((item) => (slots.has(item) ? numbered[i++].item : item));
}
