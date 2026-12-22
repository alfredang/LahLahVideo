// Real waveforms for audio clips: one picture per sound file, made once and used as a CSS mask.
import { useEffect, useState } from "react";
import { MediaItem } from "./types";
import { ffmpegWave, isDesktop } from "./platform";

const made = new Map<string, Promise<string | undefined>>();
const MAX_BROWSER_BYTES = 60 * 1024 * 1024;

/** Loudest sample per column, 0..1, scaled so quiet recordings still show their shape. */
export function peaks(samples: Float32Array, columns: number): number[] {
  const out: number[] = [];
  const step = samples.length / columns;
  let top = 0;
  for (let i = 0; i < columns; i++) {
    let m = 0;
    const end = Math.min(samples.length, Math.max(Math.floor((i + 1) * step), Math.floor(i * step) + 1));
    for (let j = Math.floor(i * step); j < end; j++) m = Math.max(m, Math.abs(samples[j]));
    out.push(m);
    top = Math.max(top, m);
  }
  return top > 0 ? out.map((v) => Math.sqrt(v / top)) : out;
}

async function browserWave(m: MediaItem): Promise<string | undefined> {
  const buf = await (await fetch(m.url)).arrayBuffer();
  if (buf.byteLength > MAX_BROWSER_BYTES) return undefined;
  const audio = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(buf);
  const w = Math.round(Math.min(6000, Math.max(300, audio.duration * 25)));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = 80;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  peaks(audio.getChannelData(0), w).forEach((v, x) => {
    const h = Math.max(1, v * 78);
    ctx.fillRect(x, (80 - h) / 2, 1, h);
  });
  return c.toDataURL("image/png");
}

export function useWave(m: MediaItem | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!m) return;
    let live = true;
    const key = m.path ?? m.url;
    if (!made.has(key)) made.set(key, (isDesktop && m.path ? ffmpegWave(m.path, m.duration) : browserWave(m)).catch(() => undefined));
    void made.get(key)!.then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [m?.path, m?.url]);
  return url;
}
