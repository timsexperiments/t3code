import { afterEach, expect, it, vi } from "vite-plus/test";
import { createDeviceStreamClient } from "./stream.ts";
const access = {
  httpBase: "https://host.example/api/devices",
  wsBase: "wss://host.example/api/devices",
  credentials: false,
  query: { wsTicket: "ticket" },
};
const target = {
  access,
  platform: "ios",
  deviceId: "phone",
  preferMjpeg: true,
  videoOnly: true,
} as const;
const bytes = new TextEncoder().encode(
  "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\nJPEG\r\n",
);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function setup(fetch: typeof globalThis.fetch, present: () => boolean) {
  const events = {
    onStatus: vi.fn(),
    onScreen: vi.fn(),
    onUnauthorized: vi.fn(),
    onMjpegFallback: vi.fn(),
    onCanvasVideo: vi.fn(),
    onInputConnected: vi.fn(),
  };
  const client = createDeviceStreamClient(target, { present }, events, { fetch });
  return { client, events };
}
it("renders MJPEG through the authenticated fetch transport without an unauthenticated image request", async () => {
  vi.useFakeTimers();
  const painted = Promise.withResolvers<void>();
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
      },
      cancel,
    }),
    { headers: { "content-type": "multipart/x-mixed-replace;boundary=frame" } },
  );
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  const bitmap = { width: 200, height: 400, close: vi.fn() };
  const decode = vi.fn(async (blob: Blob) => {
    expect(new TextDecoder().decode(await blob.arrayBuffer())).toBe("JPEG");
    return bitmap;
  });
  vi.stubGlobal("createImageBitmap", decode);
  const present = vi.fn(() => {
    painted.resolve();
    return true;
  });
  const f = setup(fetch, present);
  f.client.start();
  await painted.promise;
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/vendor/serve-sim/helper/phone/stream.mjpeg?wsTicket=ticket"),
    expect.objectContaining({ credentials: "same-origin", signal: expect.any(AbortSignal) }),
  );
  expect(f.events.onMjpegFallback).not.toHaveBeenCalled();
  expect(f.events.onCanvasVideo).toHaveBeenCalledOnce();
  expect(f.events.onStatus).toHaveBeenLastCalledWith("streaming", undefined);
  expect(present).toHaveBeenCalledWith(bitmap, 200, 400);
  expect(bitmap.close).toHaveBeenCalledOnce();
  f.client.stop();
  expect(cancel).toHaveBeenCalledOnce();
});
it("releases a decoded bitmap without painting when the viewer is disposed during decoding", async () => {
  vi.useFakeTimers();
  const started = Promise.withResolvers<void>();
  const decoding = Promise.withResolvers<{ width: number; height: number; close: () => void }>();
  const closed = Promise.withResolvers<void>();
  const cancel = vi.fn();
  const fetch: typeof globalThis.fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
        },
        cancel,
      }),
      { headers: { "content-type": "multipart/x-mixed-replace;boundary=frame" } },
    );
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(() => {
      started.resolve();
      return decoding.promise;
    }),
  );
  const present = vi.fn(() => true);
  const f = setup(fetch, present);
  f.client.start();
  await started.promise;
  f.client.stop();
  decoding.resolve({ width: 200, height: 400, close: () => closed.resolve() });
  await closed.promise;
  expect(present).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
});
it("uses the existing unauthorized path when the gateway refuses a video request", async () => {
  vi.useFakeTimers();
  const refused = Promise.withResolvers<void>();
  const f = setup(
    async () => new Response(null, { status: 401 }),
    () => true,
  );
  f.events.onUnauthorized.mockImplementation(() => refused.resolve());
  f.client.start();
  await refused.promise;
  expect(f.events.onUnauthorized).toHaveBeenCalledOnce();
  expect(f.events.onMjpegFallback).not.toHaveBeenCalled();
  f.client.stop();
});
