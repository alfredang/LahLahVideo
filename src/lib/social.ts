// Where a finished video can go, and the words that go with it. Pure, so it can be tested.
import { EXPORT_PRESETS } from "../export/ffmpeg";
import { SOCIAL_NAME } from "./socialpost";
import { AspectId } from "./types";

export type DestId = "mp4" | "youtube" | "shorts" | "tiktok" | "reels" | "social";
export type Privacy = "private" | "unlisted" | "public";

export interface Destination {
  id: DestId;
  label: string;
  hint: string;
  /** Undefined keeps the canvas as it is. */
  aspect?: AspectId;
  /** Page where the person finishes the upload, for sites without direct upload. */
  page?: string;
  site?: "YouTube" | "TikTok" | "Instagram";
  /** What to do once the page is open. */
  steps?: string;
}

const aspectOf = (id: string) => EXPORT_PRESETS.find((x) => x.id === id)!.aspect;

export const DESTINATIONS: Destination[] = [
  { id: "mp4", label: "Download MP4", hint: "Save to this computer" },
  { id: "youtube", label: "YouTube", hint: "Wide, 16:9", aspect: aspectOf("youtube"), site: "YouTube", page: "https://studio.youtube.com/", steps: "Press Create › Upload videos, then drag the file in." },
  { id: "shorts", label: "YouTube Shorts", hint: "Vertical, 9:16", aspect: aspectOf("shorts"), site: "YouTube", page: "https://studio.youtube.com/", steps: "Press Create › Upload videos, then drag the file in." },
  { id: "tiktok", label: "TikTok", hint: "Vertical, 9:16", aspect: aspectOf("tiktok"), site: "TikTok", page: "https://www.tiktok.com/upload", steps: "Drag the file onto the upload page, then paste your caption." },
  { id: "reels", label: "Instagram Reels", hint: "Vertical, 9:16", aspect: aspectOf("reels"), site: "Instagram", page: "https://www.instagram.com/", steps: "Press Create (+) › Post, drag the file in, then paste your caption." },
  { id: "social", label: SOCIAL_NAME, hint: "All three at once" },
];

export const isYoutube = (id: DestId) => id === "youtube" || id === "shorts";

/** "#kopi #savings" in the text become YouTube tags. */
export function hashtags(text: string): string[] {
  return [...new Set([...text.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]))].slice(0, 30);
}

/** YouTube allows 100 characters and no angle brackets in a title. */
export function youtubeTitle(title: string): string {
  const t = [...title.replace(/[<>]/g, "").trim()].slice(0, 100).join("");
  return t || "Untitled video";
}
