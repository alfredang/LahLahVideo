// Posting one MP4 to YouTube, Instagram and TikTok together through the user's own social media
// software. The key, the address and every request live in Rust (src-tauri/src/socialpost.rs);
// this file holds the words, the rules and what an answer means, so they can be tested.
import { isDesktop } from "./platform";
import service from "./social-service.json";

/** The software's name, shown in Settings and nowhere else. It and the usual address live in social-service.json only (Rust reads the same file). */
export const POSTING_SERVICE_NAME = service.name;

export type Network = "youtube" | "instagram" | "tiktok";
export const NETWORKS: { id: Network; label: string }[] = [
  { id: "youtube", label: "YouTube" },
  { id: "instagram", label: "Instagram" },
  { id: "tiktok", label: "TikTok" },
];
export const networkName = (id: string) => NETWORKS.find((n) => n.id === id)?.label ?? id;

/** "YouTube, Instagram and TikTok" */
export function listNames(ids: readonly string[]): string {
  const names = ids.map(networkName);
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface SocialStatus {
  configured: boolean;
  baseUrl: string;
  profiles?: string[];
}

export interface PostRequest {
  path: string;
  title: string;
  description: string;
  profile: string;
  networks: Network[];
  /** ISO-8601; missing = now. */
  scheduled?: string;
  key: string;
}

export interface Answer {
  outcome: "answered" | "refused" | "unknown";
  error?: string | null;
  body?: any;
}

export type NetState = "posted" | "failed" | "waiting" | "scheduled";
export interface PostResult {
  state: "done" | "scheduled" | "waiting" | "refused" | "unknown";
  message: string;
  requestId?: string;
  networks: { id: string; state: NetState; url?: string; error?: string }[];
}

const link = (u: unknown) => (typeof u === "string" && /^https:\/\//.test(u) ? u : undefined);

/** What POST /api/upload said, network by network. */
export function readAnswer(a: Answer, asked: readonly Network[]): PostResult {
  if (a.outcome !== "answered") return { state: a.outcome, message: a.error || "Something went wrong.", networks: [] };
  const b = a.body ?? {};
  const requestId = typeof b.request_id === "string" ? b.request_id : undefined;
  if (b.status === "scheduled") return { state: "scheduled", message: "It will be posted at the time you chose.", requestId, networks: asked.map((id) => ({ id, state: "scheduled" })) };
  if (!b.results) return { state: "waiting", message: "This one was already sent. Asking how it went…", requestId, networks: asked.map((id) => ({ id, state: "waiting" })) };
  const networks = asked.map((id) => {
    const r = b.results[id];
    return !r ? { id, state: "waiting" as const } : r.success ? { id, state: "posted" as const, url: link(r.url) } : { id, state: "failed" as const, error: String(r.error ?? "No reason given.") };
  });
  return finish(networks, requestId);
}

/** What GET /api/uploadposts/status said. */
export function readStatus(v: any): PostResult {
  const networks = Object.entries((v?.platforms ?? {}) as Record<string, any>).map(([id, t]) => {
    const state: NetState = t.status === "published" ? "posted" : t.status === "failed" ? "failed" : v.status === "scheduled" ? "scheduled" : "waiting";
    return { id, state, url: link(t.url), ...(t.error ? { error: String(t.error) } : {}) };
  });
  if (v?.status === "scheduled") return { state: "scheduled", message: "It will be posted at the time you chose.", requestId: v.request_id, networks };
  return finish(networks, v?.request_id);
}

function finish(networks: PostResult["networks"], requestId?: string): PostResult {
  const of = (s: NetState) => networks.filter((n) => n.state === s).map((n) => n.id);
  const waiting = of("waiting");
  const failed = of("failed");
  const posted = of("posted");
  if (waiting.length || !networks.length) return { state: "waiting", message: `Still sending to ${listNames(waiting) || "the networks"}.`, requestId, networks };
  const message = [posted.length ? `Posted to ${listNames(posted)}.` : "", failed.length ? `${listNames(failed)} did not take it.` : ""].filter(Boolean).join(" ");
  return { state: "done", message, requestId, networks };
}

export const newPostKey = () => `lahlah-${crypto.randomUUID()}`;

/**
 * The key that stops a double post. It stays the same until we know how the last try ended: after a
 * broken connection the video may be public already, and the same key makes a second try harmless.
 * Only a clear answer (posted, failed, refused) earns a new one.
 */
export const keepKey = (r: PostResult) => r.state === "unknown" || r.state === "waiting";

/** What still has to be chosen before posting. Null = ready. */
export function notReady(r: { title: string; profile: string; networks: readonly Network[]; when?: string }, now = Date.now()): string | null {
  const n = [...r.title.trim()].length;
  if (!n) return "Type a title.";
  if (n > 100) return "The title is over 100 characters.";
  if (!r.profile) return "Choose a profile.";
  if (!r.networks.length) return "Tick at least one network.";
  if (r.when !== undefined) {
    const t = new Date(r.when).getTime();
    if (!r.when || Number.isNaN(t)) return "Choose a day and time.";
    if (t < now + 60_000) return "Choose a time in the future.";
  }
  return null;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const socialpost = {
  status: () => (isDesktop ? call<SocialStatus>("socialpost_status") : Promise.resolve(null)),
  configure: (baseUrl: string, apiKey: string) => call<SocialStatus>("socialpost_configure", { baseUrl, apiKey }),
  forget: () => call<SocialStatus>("socialpost_forget"),
  profiles: () => call<string[]>("socialpost_profiles"),
  result: async (requestId: string) => readStatus(await call<any>("socialpost_result", { requestId })),
  cancel: () => call<void>("socialpost_cancel"),
  /** Public. Call it only from the button under the full summary of what goes where. */
  async publish(request: PostRequest, onProgress: (f: number) => void) {
    const { listen } = await import("@tauri-apps/api/event");
    const off = await listen<number>("socialpost-progress", (e) => onProgress(e.payload));
    try {
      return readAnswer(await call<Answer>("socialpost_publish", { request }), request.networks);
    } finally {
      off();
    }
  },
};
