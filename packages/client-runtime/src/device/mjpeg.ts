import { DEVICE_MJPEG_STREAM_MEDIA_TYPE } from "@t3tools/contracts/device-stream";

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** Reads the Device Hub's length-delimited JPEG parts with bounded frame/header storage. */
export async function* readMjpegFrames(
  body: ReadableStream<Uint8Array>,
  contentType: string,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
  const match =
    mediaType === "multipart/x-mixed-replace" || mediaType === DEVICE_MJPEG_STREAM_MEDIA_TYPE
      ? /;\s*boundary\s*=\s*(?:"([^"\r\n]+)"|([^;\s]+))/i.exec(contentType)
      : null;
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary || !/^[\x20-\x7e]{1,70}$/.test(boundary)) {
    await body.cancel().catch(() => undefined);
    throw new Error("Invalid device video framing.");
  }
  const reader = body.getReader();
  const header = new Uint8Array(MAX_HEADER_BYTES);
  let headerSize = 0;
  let frame: Uint8Array<ArrayBuffer> | null = null;
  let frameSize = 0;
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) {
        const tail = new TextDecoder().decode(header.subarray(0, headerSize)).trim();
        if (frame !== null || (tail !== "" && tail !== `--${boundary}--`))
          throw new Error("Incomplete device video frame.");
        return;
      }
      let offset = 0;
      while (offset < next.value.length) {
        signal.throwIfAborted();
        if (frame !== null) {
          const count = Math.min(frame.length - frameSize, next.value.length - offset);
          frame.set(next.value.subarray(offset, offset + count), frameSize);
          frameSize += count;
          offset += count;
          if (frameSize === frame.length) {
            const completed = frame;
            frame = null;
            frameSize = 0;
            yield completed;
          }
          continue;
        }
        if (headerSize === header.length) throw new Error("Device video headers are too large.");
        header[headerSize++] = next.value[offset++]!;
        if (
          headerSize >= 2 &&
          header[headerSize - 2] === 13 &&
          header[headerSize - 1] === 10 &&
          new TextDecoder().decode(header.subarray(0, headerSize)).trim() === `--${boundary}--`
        )
          return;
        if (
          headerSize < 4 ||
          header[headerSize - 4] !== 13 ||
          header[headerSize - 3] !== 10 ||
          header[headerSize - 2] !== 13 ||
          header[headerSize - 1] !== 10
        )
          continue;
        const lines = new TextDecoder()
          .decode(header.subarray(0, headerSize - 4))
          .replace(/^\r\n/, "")
          .split("\r\n");
        if (lines.shift() !== `--${boundary}`) throw new Error("Invalid device video boundary.");
        const lengths = lines.filter((line) => /^content-length:/i.test(line));
        const length = Number(/^content-length:\s*(\d+)\s*$/i.exec(lengths[0] ?? "")?.[1]);
        if (
          lengths.length !== 1 ||
          !Number.isSafeInteger(length) ||
          length <= 0 ||
          length > MAX_FRAME_BYTES
        )
          throw new Error("Invalid device video frame size.");
        const types = lines.filter((line) => /^content-type:/i.test(line));
        if (types.length !== 1 || !/^content-type:\s*image\/jpeg\s*$/i.test(types[0] ?? ""))
          throw new Error("Invalid device video content.");
        frame = new Uint8Array(length);
        headerSize = 0;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
