// Direct YouTube upload. Sign-in, tokens and the upload itself live in Rust (src-tauri/src/youtube.rs).
import { useEffect, useState } from "react";
import { isDesktop } from "./platform";
import { Privacy } from "./social";

export interface YoutubeStatus {
  configured: boolean;
  connected: boolean;
  clientId: string;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const youtube = {
  status: () => call<YoutubeStatus>("youtube_status"),
  configure: (clientId: string, clientSecret: string) => call<YoutubeStatus>("youtube_configure", { clientId, clientSecret }),
  connect: () => call<YoutubeStatus>("youtube_connect"),
  disconnect: () => call<YoutubeStatus>("youtube_disconnect"),
  cancel: () => call<void>("youtube_cancel"),
  async upload(request: { path: string; title: string; description: string; tags: string[]; privacy: Privacy; madeForKids: boolean }, onProgress: (f: number) => void) {
    const { listen } = await import("@tauri-apps/api/event");
    const off = await listen<number>("youtube-progress", (e) => onProgress(e.payload));
    try {
      return await call<{ id: string; url: string }>("youtube_upload", { request });
    } finally {
      off();
    }
  },
};

export function useYoutube(): [YoutubeStatus | null, (s: YoutubeStatus) => void] {
  const [s, set] = useState<YoutubeStatus | null>(null);
  useEffect(() => {
    if (isDesktop) youtube.status().then(set).catch(() => set(null));
  }, []);
  return [s, set];
}
