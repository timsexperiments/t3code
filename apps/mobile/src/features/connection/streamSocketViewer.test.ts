import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createDeviceStreamClient } from "@t3tools/client-runtime/device/stream";
import { createPreviewStreamClient } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { openEncodedWebSocket } from "../../native/encodedWebSocket";
import { createStreamSocketBridge } from "./streamSocketBridge";
import { createStreamSocketTransport } from "./streamSocketBridge.browser";

class ViewerCloseEvent extends Event {
  readonly code: number;
  readonly reason: string;
  constructor(type: string, init: CloseEventInit) {
    super(type);
    this.code = init.code ?? 1000;
    this.reason = init.reason ?? "";
  }
}

const access = {
  httpBase: "https://environment.example/api/preview-stream",
  wsBase: "wss://environment.example/api/preview-stream",
  credentials: true,
  query: { wsTicket: "stream-ticket" },
};
const target = { access, threadId: "thread", tabId: "tab", maxWidth: 800, maxHeight: 600 };

beforeEach(() => vi.stubGlobal("CloseEvent", ViewerCloseEvent));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function transportFixture() {
  const nativeSockets: Array<
    Parameters<typeof openEncodedWebSocket>[0] & {
      send: ReturnType<typeof vi.fn>;
      dispose: ReturnType<typeof vi.fn>;
    }
  > = [];
  const started = Promise.withResolvers<(typeof nativeSockets)[number]>();
  const openSocket = vi.fn<typeof openEncodedWebSocket>((input) => {
    const socket = { ...input, send: vi.fn(() => true), close: vi.fn(), dispose: vi.fn() };
    nativeSockets.push(socket);
    started.resolve(socket);
    return socket;
  });
  const bridge = createStreamSocketBridge({
    wsBase: access.wsBase,
    openSocket,
    readHeaders: async () => ({ Authorization: "Bearer native-only" }),
    deliver: (delivery) => window.__t3ReceiveStreamSocket?.(delivery),
  });
  vi.stubGlobal("window", {
    ReactNativeWebView: { postMessage: (data: string) => bridge.receive(data) },
  });
  const connectSocket = createStreamSocketTransport();
  return { connectSocket, nativeSockets, bridge, opened: started.promise };
}

function setup() {
  const { connectSocket, nativeSockets, bridge } = transportFixture();
  const events = {
    onFrame: vi.fn(),
    onControl: vi.fn(),
    onViewport: vi.fn(),
    onConnectedChange: vi.fn(),
    onUnauthorized: vi.fn(),
  };
  const client = createPreviewStreamClient(target, events, connectSocket);
  return { client, events, nativeSockets, bridge };
}

it("runs the existing stream protocol through the native boundary, including ACK and control grants", async () => {
  const f = setup();
  await Promise.resolve();
  const socket = f.nativeSockets[0]!;
  expect(socket.headers).toEqual({ Authorization: "Bearer native-only" });
  expect(new URL(socket.url).searchParams.get("wsTicket")).toBe("stream-ticket");
  socket.onEvent({ kind: "open" });
  socket.onEvent({
    kind: "message",
    encoding: "text",
    data: JSON.stringify({
      type: "control",
      canOperate: true,
      controller: "unclaimed",
      generation: 1,
      dialog: null,
    }),
  });
  expect(f.client.send({ type: "reload" })).toBe(false);
  expect(f.client.send({ type: "takeControl" })).toBe(true);
  expect(socket.send).toHaveBeenCalledWith('{"type":"takeControl"}', "text");
  socket.onEvent({ kind: "message", encoding: "base64", data: "AQID" });
  const frame: unknown = f.events.onFrame.mock.lastCall?.[0];
  expect(frame).toBeInstanceOf(ArrayBuffer);
  if (!(frame instanceof ArrayBuffer)) throw new Error("Frame missing");
  expect(new Uint8Array(frame)).toEqual(Uint8Array.of(1, 2, 3));
  expect(socket.send).toHaveBeenCalledWith('{"type":"ack"}', "text");
  socket.onEvent({
    kind: "message",
    encoding: "text",
    data: JSON.stringify({
      type: "control",
      canOperate: true,
      controller: "you",
      generation: 2,
      dialog: null,
    }),
  });
  expect(f.client.send({ type: "reload" })).toBe(true);
  f.client.stop();
  expect(socket.dispose).toHaveBeenCalled();
  f.bridge.dispose();
});

it("reconnects through the same protocol after queue-pressure closure and stops pending retries", async () => {
  vi.useFakeTimers();
  const f = setup();
  await Promise.resolve();
  f.nativeSockets[0]!.onEvent({ kind: "open" });
  f.nativeSockets[0]!.onEvent({ kind: "close", code: 1013, failed: false });
  expect(f.events.onConnectedChange).toHaveBeenLastCalledWith(false);
  await vi.advanceTimersByTimeAsync(500);
  expect(f.nativeSockets).toHaveLength(2);
  f.nativeSockets[1]!.onEvent({ kind: "open" });
  f.client.stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.nativeSockets).toHaveLength(2);
  f.bridge.dispose();
});

it("delivers native device admission and screen metadata, then carries binary hardware controls", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("seed")),
  );
  const f = transportFixture();
  const events = {
    onStatus: vi.fn(),
    onScreen: vi.fn(),
    onUnauthorized: vi.fn(),
    onMjpegFallback: vi.fn(),
    onInputConnected: vi.fn(),
  };
  const client = createDeviceStreamClient(
    { access, platform: "ios", deviceId: "phone", preferMjpeg: true },
    { present: vi.fn(() => true) },
    events,
    { connectSocket: f.connectSocket },
  );
  client.start();
  const socket = await f.opened;
  socket.onEvent({ kind: "open" });
  socket.onEvent({
    kind: "message",
    encoding: "base64",
    data: Buffer.from([0x83]).toString("base64"),
  });
  const screen = { width: 200, height: 400, orientation: "portrait" };
  const bytes = Buffer.concat([Buffer.from([0x82]), Buffer.from(JSON.stringify(screen))]);
  socket.onEvent({ kind: "message", encoding: "base64", data: bytes.toString("base64") });
  expect(events.onInputConnected).toHaveBeenLastCalledWith(true, undefined);
  expect(events.onScreen).toHaveBeenCalledWith(screen);
  client.pressButton("home");
  const sent: unknown = socket.send.mock.lastCall?.[0];
  expect(socket.send.mock.lastCall?.[1]).toBe("base64");
  if (typeof sent !== "string") throw new Error("Control packet missing");
  const packet = Buffer.from(sent, "base64");
  expect(packet[0]).toBe(0x04);
  expect(JSON.parse(packet.subarray(1).toString())).toEqual({ button: "home" });
  client.stop();
  f.bridge.dispose();
});

it("sends only the selected byte range of a binary control buffer", async () => {
  const f = transportFixture();
  const socket = f.connectSocket("wss://environment.example/api/preview-stream/ws");
  const native = await f.opened;
  native.onEvent({ kind: "open" });
  const bytes = Uint8Array.of(99, 1, 2, 3, 88);
  socket.send(bytes.subarray(1, 4));
  expect(native.send).toHaveBeenCalledWith("AQID", "base64");
  socket.close();
  f.bridge.dispose();
});
