import { beforeEach, expect, it, vi } from "vite-plus/test";

const sessions = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../features/connection/proxyAuthStore", () => ({ readProxySession: sessions.read }));

import { environmentMediaSource } from "./environmentMediaSource";

beforeEach(() => {
  sessions.read.mockReset().mockResolvedValue(null);
});

it("uses the refreshed session of the video's own origin", async () => {
  sessions.read.mockResolvedValue({ accessToken: "refreshed-token" });
  expect(await environmentMediaSource("https://host.example/api/assets/video.mp4")).toEqual({
    uri: "https://host.example/api/assets/video.mp4",
    headers: { Authorization: "Bearer refreshed-token" },
  });
  expect(sessions.read).toHaveBeenCalledWith("https://host.example");
});

it("keeps cookie-authenticated videos on the native cookie jar", async () => {
  expect(await environmentMediaSource("https://other.example/video.mp4")).toEqual({
    uri: "https://other.example/video.mp4",
  });
});

it.each(["file:///cache/video.mp4", "http://localhost/video.mp4"])(
  "preserves local playback without reading proxy credentials for %s",
  async (uri) => {
    expect(await environmentMediaSource(uri)).toEqual({ uri });
    expect(sessions.read).not.toHaveBeenCalled();
  },
);

it("does not load the player with expired credentials when renewal requires sign-in", async () => {
  sessions.read.mockRejectedValue(new Error("Sign in required"));
  await expect(environmentMediaSource("https://host.example/video.mp4")).rejects.toThrow(
    "Sign in required",
  );
});
