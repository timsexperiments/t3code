import { beforeEach, expect, it, vi } from "vite-plus/test";

const io = vi.hoisted(() => ({
  cached: vi.fn<(key: string) => Promise<string | null>>(),
  write: vi.fn<(source: string, key: string) => Promise<void>>(),
  download: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("expo-image", () => ({
  Image: { getCachePathAsync: io.cached, writeToCacheAsync: io.write },
}));
vi.mock("./attachmentDownload", () => ({ downloadAttachmentForPreview: io.download }));

import { cacheEnvironmentImage } from "./environmentImage";

const uri = "https://environment.example/api/assets/signed-capability/photo.png";
beforeEach(() => {
  io.cached.mockReset();
  io.write.mockReset().mockResolvedValue();
  io.download
    .mockReset()
    .mockResolvedValue({ uri: "file:///temporary/photo", dispose: io.dispose });
  io.dispose.mockReset();
});

it("reuses the native cache across refreshed signed URLs with the same content key", async () => {
  io.cached.mockResolvedValue("/native-cache/photo");
  const signal = new AbortController().signal;
  expect(await cacheEnvironmentImage({ uri, cacheKey: "content-key" }, signal)).toBe(
    "file:///native-cache/photo",
  );
  expect(
    await cacheEnvironmentImage(
      { uri: uri.replace("signed-capability", "new-capability"), cacheKey: "content-key" },
      signal,
    ),
  ).toBe("file:///native-cache/photo");
  expect(io.download).not.toHaveBeenCalled();
});

it("downloads once through the authenticated transport and disposes the temporary file after seeding the native cache", async () => {
  io.cached.mockResolvedValueOnce(null).mockResolvedValueOnce("file:///native-cache/photo");
  const signal = new AbortController().signal;
  expect(await cacheEnvironmentImage({ uri, cacheKey: "content-key" }, signal)).toBe(
    "file:///native-cache/photo",
  );
  expect(io.download).toHaveBeenCalledWith(expect.objectContaining({ url: uri, signal }));
  expect(io.write).toHaveBeenCalledWith(
    "file:///temporary/photo",
    "t3-authenticated-image:content-key",
  );
  expect(io.dispose).toHaveBeenCalledTimes(1);
});

it("releases the downloaded file when native caching fails", async () => {
  io.cached.mockResolvedValue(null);
  io.write.mockRejectedValue(new Error("Disk full"));
  await expect(cacheEnvironmentImage({ uri }, new AbortController().signal)).rejects.toThrow(
    "Disk full",
  );
  expect(io.dispose).toHaveBeenCalledTimes(1);
});

it.each([
  "file:///photo.png",
  "http://localhost:14599/api/assets/local-capability/photo.png",
  "data:image/png;base64,AA",
  "https://public.example/photo.png",
])("leaves ordinary image %s on its normal loader", async (uri) => {
  expect(await cacheEnvironmentImage({ uri }, new AbortController().signal)).toBe(uri);
  expect(io.cached).not.toHaveBeenCalled();
  expect(io.download).not.toHaveBeenCalled();
});
