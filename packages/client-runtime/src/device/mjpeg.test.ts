import { DEVICE_MJPEG_STREAM_MEDIA_TYPE } from "@t3tools/contracts/device-stream";
import { expect, it, vi } from "vite-plus/test";
import { readMjpegFrames } from "./mjpeg.ts";

const encoder = new TextEncoder();
const part = (value: string) =>
  `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${encoder.encode(value).length}\r\n\r\n${value}\r\n`;
const type = 'multipart/x-mixed-replace; boundary="frame"';
const body = (bytes: Uint8Array, size = bytes.length) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += size)
        controller.enqueue(bytes.subarray(offset, offset + size));
      controller.close();
    },
  });
const collect = async (stream: ReadableStream<Uint8Array>, contentType = type) => {
  const frames: Uint8Array[] = [];
  for await (const frame of readMjpegFrames(stream, contentType, new AbortController().signal))
    frames.push(frame);
  return frames.map((frame) => new TextDecoder().decode(frame));
};

it.each([1, 2, 3, 7, 64, 1024])(
  "reassembles headers and multiple frames across %i-byte chunks",
  async (size) => {
    const bytes = encoder.encode(part("first 🦊") + part("second") + "--frame--\r\n\r\n");
    expect(await collect(body(bytes, size))).toEqual(["first 🦊", "second"]);
  },
);

it.each([
  "Content-Length: 0",
  "Content-Length: -1",
  "Content-Length: 16777217",
  "Content-Length: 999999999999999999999",
  "Content-Length: bad",
  "Content-Length: 4\r\nContent-Length: bad",
  "Content-Length: 4\r\nContent-Length: 4",
])("rejects invalid framing before allocating a frame: %s", async (length) => {
  const stream = body(
    encoder.encode(`--frame\r\nContent-Type: image/jpeg\r\n${length}\r\n\r\nbody`),
  );
  await expect(collect(stream)).rejects.toThrow("frame size");
});

it.each(["text/html", "multipart/x-mixed-replace", "multipart/x-mixed-replace; badboundary=frame"])(
  "rejects a non-MJPEG response: %s",
  async (contentType) => {
    await expect(collect(body(new Uint8Array()), contentType)).rejects.toThrow("framing");
  },
);

it("rejects wrong part types and oversized or incomplete headers/bodies", async () => {
  await expect(
    collect(body(encoder.encode(part("abc").replace("image/jpeg", "text/html")))),
  ).rejects.toThrow("content");
  await expect(
    collect(
      body(encoder.encode("--other\r\nContent-Length: 3\r\nContent-Type: image/jpeg\r\n\r\nabc")),
    ),
  ).rejects.toThrow("boundary");
  await expect(collect(body(encoder.encode("x".repeat(16 * 1024 + 1))))).rejects.toThrow("headers");
  await expect(
    collect(
      body(encoder.encode("--frame\r\nContent-Length: 9\r\nContent-Type: image/jpeg\r\n\r\nabc")),
    ),
  ).rejects.toThrow("Incomplete");
});

it("cancels a stalled reader when its viewer is disposed", async () => {
  const cancel = vi.fn();
  const reading = Promise.withResolvers<void>();
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      reading.resolve();
    },
    cancel,
  });
  const abort = new AbortController();
  const iterator = readMjpegFrames(stream, type, abort.signal);
  const next = iterator.next();
  await reading.promise;
  abort.abort();
  await expect(next).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
  expect(stream.locked).toBe(false);
});

it("applies consumer backpressure and releases the reader after the first frame", async () => {
  const cancel = vi.fn();
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) =>
    controller.enqueue(encoder.encode(part("one"))),
  );
  const stream = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
  const iterator = readMjpegFrames(stream, type, new AbortController().signal);
  const first = await iterator.next();
  expect(new TextDecoder().decode(first.value)).toBe("one");
  expect(pull).toHaveBeenCalledOnce();
  await iterator.return(undefined);
  expect(cancel).toHaveBeenCalledOnce();
  expect(stream.locked).toBe(false);
});

it("reads the negotiated raw media type without changing frame bytes", async () => {
  expect(
    await collect(
      body(encoder.encode(part("JPEG"))),
      DEVICE_MJPEG_STREAM_MEDIA_TYPE + ";boundary=frame",
    ),
  ).toEqual(["JPEG"]);
});
