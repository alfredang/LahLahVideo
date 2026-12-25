import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keepKey, listNames, newPostKey, notReady, readAnswer, readStatus, POSTING_SERVICE_NAME } from "./socialpost";

const all = ["youtube", "instagram", "tiktok"] as const;
const answered = (body: unknown) => readAnswer({ outcome: "answered", body }, all);

describe("posting to several networks", () => {
  it("reads one answer per network", () => {
    const r = answered({ success: true, request_id: "r1", status: "partial", results: { youtube: { success: true, url: "https://youtu.be/x" }, instagram: { success: true, url: "javascript:alert(1)" }, tiktok: { success: false, error: "No TikTok account connected" } } });
    expect(r).toMatchObject({ state: "done", requestId: "r1", message: "Posted to YouTube and Instagram. TikTok did not take it." });
    expect(r.networks).toEqual([
      { id: "youtube", state: "posted", url: "https://youtu.be/x" },
      { id: "instagram", state: "posted", url: undefined },
      { id: "tiktok", state: "failed", error: "No TikTok account connected" },
    ]);
  });

  it("understands scheduled, repeated and slow posts", () => {
    expect(answered({ success: true, request_id: "r1", status: "scheduled" }).state).toBe("scheduled");
    expect(answered({ success: true, request_id: "r1", deduped: true })).toMatchObject({ state: "waiting", requestId: "r1" });
    expect(readStatus({ request_id: "r1", status: "publishing", platforms: { youtube: { status: "published", url: "https://youtu.be/x" }, tiktok: { status: "pending" } } })).toMatchObject({ state: "waiting", message: "Still sending to TikTok." });
    expect(readStatus({ request_id: "r1", status: "published", platforms: { youtube: { status: "published", url: "https://youtu.be/x", error: null } } })).toEqual({ state: "done", message: "Posted to YouTube.", requestId: "r1", networks: [{ id: "youtube", state: "posted", url: "https://youtu.be/x" }] });
    expect(readStatus({ status: "failed", platforms: { tiktok: { status: "failed", error: "Too long" } } })).toMatchObject({ state: "done", message: "TikTok did not take it." });
    expect(readStatus({ status: "scheduled", platforms: { tiktok: { status: "pending" } } }).networks[0].state).toBe("scheduled");
  });

  it("keeps the same safety key until the outcome is known", () => {
    const refused = readAnswer({ outcome: "refused", error: "Profile not found" }, all);
    const unknown = readAnswer({ outcome: "unknown", error: "The connection broke" }, all);
    expect([refused.message, unknown.message]).toEqual(["Profile not found", "The connection broke"]);
    expect([keepKey(refused), keepKey(unknown), keepKey(answered({ request_id: "r", deduped: true }))]).toEqual([false, true, true]);
    expect(keepKey(answered({ request_id: "r", status: "failed", results: { youtube: { success: false, error: "x" }, instagram: { success: false }, tiktok: { success: false } } }))).toBe(false);
    expect(newPostKey()).not.toBe(newPostKey());
    expect(newPostKey().length).toBeGreaterThan(16);
  });

  it("asks for what is missing before anything can be posted", () => {
    const now = Date.parse("2027-01-01T00:00:00Z");
    const ok = { title: "The Last Cup", profile: "demo", networks: ["youtube"] as const };
    expect(notReady(ok, now)).toBeNull();
    expect(notReady({ ...ok, title: " " }, now)).toContain("title");
    expect(notReady({ ...ok, title: "x".repeat(101) }, now)).toContain("100");
    expect(notReady({ ...ok, profile: "" }, now)).toContain("profile");
    expect(notReady({ ...ok, networks: [] }, now)).toContain("network");
    expect(notReady({ ...ok, when: "" }, now)).toContain("day and time");
    expect(notReady({ ...ok, when: "2026-12-31T00:00:00Z" }, now)).toContain("future");
    expect(notReady({ ...ok, when: "2027-01-02T00:00:00Z" }, now)).toBeNull();
  });

  it("names the networks", () => {
    expect(listNames([])).toBe("");
    expect(listNames(["tiktok"])).toBe("TikTok");
    expect(listNames(all)).toBe("YouTube, Instagram and TikTok");
  });

  it("writes the software's name in one place, and never its future one", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx?|json)$/.test(f) && !/\.test\./.test(f));
    // Comments may name it; anything that can reach the screen may not.
    const code = (f: string) => readFileSync(join("src", f), "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
    const using = files.filter((f) => code(f).includes(POSTING_SERVICE_NAME) || code(f).includes("socialmediapost."));
    expect(using).toEqual([join("lib", "social-service.json")]);
    // Settings is the only screen that shows it.
    expect(files.filter((f) => code(f).includes("POSTING_SERVICE_NAME")).sort()).toEqual([join("components", "Social.tsx"), join("lib", "socialpost.ts")].sort());
    expect(code(join("components", "Social.tsx")).split("export function SocialSettings")[0].match(/POSTING_SERVICE_NAME/g)).toHaveLength(1);
    for (const f of files) expect(readFileSync(join("src", f), "utf8"), f).not.toContain(["LahLah", "Post"].join(" "));
  });

  it("publishes from one button only", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    const using = files.filter((f) => /socialpost\.publish\(|socialpost_publish/.test(readFileSync(join("src", f), "utf8")));
    expect(using.sort()).toEqual([join("components", "Social.tsx"), join("lib", "socialpost.ts")].sort());
  });
});
