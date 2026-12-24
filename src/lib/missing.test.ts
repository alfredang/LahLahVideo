import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = new Set<string>();
vi.mock("./platform", () => ({
  isDesktop: true,
  filesMissing: vi.fn(async (paths: string[]) => paths.filter((p) => !disk.has(p))),
  ffmpegThumb: vi.fn(async (p: string) => `thumb:${p}`),
  pickMediaPaths: vi.fn(),
  refreshUrls: (m: any) => ({ ...m, url: `asset:${m.path}` }),
  mediaFromPath: vi.fn(async (path: string, origin: string) => ({
    id: "new", name: path.split("/").pop(), kind: path.endsWith(".mp3") ? "audio" : "video", path, url: `asset:${path}`, duration: 50, thumb: `thumb:${path}`, origin,
  })),
}));

import { store } from "./store";
import { checkMissing, missingPaths, movedFolder, movedPath, relinkTo } from "./missing";

const item = (id: string, path: string) => ({ id, name: path.split("/").pop()!, kind: "video" as const, url: `asset:${path}`, duration: 50, path, thumb: "old", origin: "handoff" as const });

function open(paths: string[]) {
  const s = store.get();
  const project = { ...s.project, media: paths.map((p, i) => item(`m${i}`, p)) };
  store.set({ ...s, project, past: [project], future: [], ui: { ...s.ui, dirty: false } });
}

describe("missing files", () => {
  beforeEach(async () => {
    disk.clear();
    open([]);
    await checkMissing();
  });

  it("works out which folder moved", () => {
    expect(movedFolder("/iOS/lahlahvideo/.video/test.mp4", "/iOS/lahlahvideoapp/.video/test.mp4")).toEqual({ from: "/iOS/lahlahvideo/", to: "/iOS/lahlahvideoapp/" });
    expect(movedFolder("C:\\a\\clips\\1.mp4", "D:\\b\\clips\\1.mp4")).toEqual({ from: "C:\\a\\", to: "D:\\b\\" });
    expect(movedFolder("/a/1.mp4", "/a/renamed.mp4")).toBeNull();
    expect(movedPath("/iOS/lahlahvideoapp/x.mp4", { from: "/iOS/lahlahvideo/", to: "/z/" })).toBeNull();
  });

  it("reports only the files that are gone", async () => {
    disk.add("/new/a.mp4");
    open(["/new/a.mp4", "/old/b.mp4"]);
    await checkMissing();
    expect([...missingPaths()]).toEqual(["/old/b.mp4"]);
  });

  it("finds every clip that moved with the folder, keeps ids, and survives undo", async () => {
    open(["/old/v/1.mp4", "/old/v/2.mp4", "/elsewhere/3.mp4"]);
    await checkMissing();
    disk.add("/new/v/1.mp4").add("/new/v/2.mp4");
    expect(await relinkTo("m0", "/new/v/1.mp4")).toBe(2);
    const { project, past, ui } = store.get();
    for (const p of [project, past[0]]) {
      expect(p.media.map((m) => [m.id, m.path])).toEqual([["m0", "/new/v/1.mp4"], ["m1", "/new/v/2.mp4"], ["m2", "/elsewhere/3.mp4"]]);
    }
    expect(project.media[1].url).toBe("asset:/new/v/2.mp4");
    expect(ui.dirty).toBe(true);
    expect([...missingPaths()]).toEqual(["/elsewhere/3.mp4"]);
  });

  it("refuses a different kind of file", async () => {
    open(["/old/1.mp4"]);
    await expect(relinkTo("m0", "/new/song.mp3")).rejects.toThrow("a video");
    expect(store.get().project.media[0].path).toBe("/old/1.mp4");
  });

  it("reloads a file that came back, without marking the project as changed", async () => {
    open(["/drive/1.mp4"]);
    await checkMissing();
    disk.add("/drive/1.mp4");
    await checkMissing();
    expect(missingPaths().size).toBe(0);
    expect(store.get().project.media[0].url).toMatch(/^asset:\/drive\/1\.mp4\?v=/);
    expect(store.get().ui.dirty).toBe(false);
  });
});
