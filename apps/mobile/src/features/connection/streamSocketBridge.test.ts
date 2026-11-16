import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { EncodedSocketEvent, openEncodedWebSocket } from "../../native/encodedWebSocket";
import { createStreamSocketBridge, type StreamSocketDelivery } from "./streamSocketBridge";

const url = "wss://environment.example/api/preview-stream/ws?wsTicket=ticket";
function fixture() {
  const sockets: Array<{
    emit: (event: EncodedSocketEvent) => void;
    send: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];
  const openSocket = vi.fn<typeof openEncodedWebSocket>((input) => {
    const socket = {
      emit: input.onEvent,
      send: vi.fn(() => true),
      dispose: vi.fn(),
      close: vi.fn(),
    };
    sockets.push(socket);
    return socket;
  });
  const readHeaders = vi.fn<() => Promise<Record<string, string>>>(async () => ({
    Authorization: "Bearer native-only",
  }));
  const deliveries: StreamSocketDelivery[] = [];
  const bridge = createStreamSocketBridge({
    wsBase: "wss://environment.example/api/preview-stream",
    readHeaders,
    openSocket,
    deliver: (d) => deliveries.push(d),
  });
  const request = (action: object) =>
    bridge.receive(JSON.stringify({ type: "stream-socket", id: 0, ...action }));
  const open = async () => {
    request({ action: "open", url });
    await Promise.resolve();
    return sockets[0]!;
  };
  const ack = (delivery: StreamSocketDelivery) =>
    request({ action: "ack", id: delivery.id, sequence: delivery.sequence });
  return { bridge, sockets, openSocket, readHeaders, deliveries, request, open, ack };
}

beforeEach(() => vi.clearAllMocks());

it.each([
  "wss://other.example/api/preview-stream/ws",
  "wss://environment.example/api/preview-stream-other/ws",
  "wss://environment.example/api/preview-stream/../admin",
  "wss://environment.example/api/preview-stream/%2f..%2fadmin",
  "wss://user:password@environment.example/api/preview-stream/ws",
  "wss://environment.example/api/preview-stream/ws#fragment",
  "ws://environment.example/api/preview-stream/ws",
])("refuses a socket outside the native viewer's destination: %s", async (url) => {
  const f = fixture();
  f.request({ action: "open", url });
  await Promise.resolve();
  expect(f.readHeaders).not.toHaveBeenCalled();
  expect(f.openSocket).not.toHaveBeenCalled();
  expect(f.deliveries).toEqual([
    { id: 0, sequence: 0, event: { kind: "close", code: 1008, failed: true } },
  ]);
});

it("keeps credentials native, preserves frame order and advances only for the matching receipt", async () => {
  const f = fixture();
  const socket = await f.open();
  expect(f.openSocket).toHaveBeenCalledWith({
    url,
    headers: { Authorization: "Bearer native-only" },
    onEvent: expect.any(Function),
  });
  socket.emit({ kind: "open" });
  socket.emit({ kind: "message", encoding: "base64", data: "AQID" });
  socket.emit({ kind: "message", encoding: "text", data: "control" });
  expect(f.deliveries).toHaveLength(1);
  f.request({ action: "ack", sequence: 99 });
  expect(f.deliveries).toHaveLength(1);
  f.ack(f.deliveries[0]!);
  f.ack(f.deliveries[1]!);
  expect(f.deliveries.map((d) => d.event)).toEqual([
    { kind: "open" },
    { kind: "message", encoding: "base64", data: "AQID" },
    { kind: "message", encoding: "text", data: "control" },
  ]);
  expect(JSON.stringify(f.deliveries)).not.toContain("native-only");
  f.request({ action: "send", encoding: "text", data: "ack" });
  expect(socket.send).toHaveBeenCalledWith("ack", "text");
  f.bridge.dispose();
  expect(socket.dispose).toHaveBeenCalled();
});

it("bounds a stalled viewer by closing rather than dropping encoded video frames", async () => {
  const f = fixture();
  const socket = await f.open();
  socket.emit({ kind: "open" });
  for (let i = 0; i < 8; i++)
    socket.emit({ kind: "message", encoding: "base64", data: "A".repeat(512 * 1024) });
  expect(socket.dispose).toHaveBeenCalledOnce();
  expect(f.deliveries).toHaveLength(1);
  f.ack(f.deliveries[0]!);
  expect(f.deliveries[1]?.event).toEqual({ kind: "close", code: 1013, failed: false });
  f.ack(f.deliveries[1]!);
  f.request({ action: "send", encoding: "text", data: "late" });
  expect(socket.send).not.toHaveBeenCalled();
});

it("cancels a pending credential read when the viewer closes", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<Record<string, string>>();
  f.readHeaders.mockReturnValueOnce(pending.promise);
  f.request({ action: "open", url });
  f.request({ action: "close" });
  f.ack(f.deliveries[0]!);
  pending.resolve({ Authorization: "Bearer stale" });
  await pending.promise;
  expect(f.openSocket).not.toHaveBeenCalled();
  expect(f.deliveries[0]?.event).toEqual({ kind: "close", code: 1000, failed: false });
});

it("does not dial after unmount or retain native error details", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<Record<string, string>>();
  f.readHeaders.mockReturnValueOnce(pending.promise);
  f.request({ action: "open", url });
  f.bridge.dispose();
  pending.resolve({ Authorization: "Bearer stale" });
  await pending.promise;
  expect(f.openSocket).not.toHaveBeenCalled();
  expect(f.deliveries).toEqual([]);
  const denied = fixture();
  denied.readHeaders.mockRejectedValueOnce(new Error("private refresh token"));
  denied.request({ action: "open", url });
  await Promise.resolve();
  expect(denied.deliveries[0]?.event).toEqual({ kind: "close", code: 4401, failed: true });
});

it("caps owned sockets and ignores malformed or unrelated requests", async () => {
  const f = fixture();
  expect(f.bridge.receive('{"type":"status"}')).toBe(false);
  expect(f.bridge.receive("invalid")).toBe(false);
  f.request({ action: "open", id: -1, url });
  for (let id = 0; id < 9; id++) f.request({ action: "open", id, url });
  await Promise.resolve();
  expect(f.openSocket).toHaveBeenCalledTimes(8);
  expect(f.deliveries[0]?.event).toEqual({ kind: "close", code: 1008, failed: true });
  f.bridge.dispose();
  expect(f.sockets.every((socket) => socket.dispose.mock.calls.length === 1)).toBe(true);
});

it("preserves a queued server close reason when the viewer also closes", async () => {
  const f = fixture();
  const socket = await f.open();
  socket.emit({ kind: "open" });
  const closing = {
    kind: "close",
    code: 4407,
    failed: false,
    reason: '{"kind":"chrome-unavailable"}',
  } as const;
  socket.emit(closing);
  f.request({ action: "close" });
  f.ack(f.deliveries[0]!);
  expect(f.deliveries[1]?.event).toEqual(closing);
  f.ack(f.deliveries[1]!);
  socket.emit({ kind: "message", encoding: "text", data: "late" });
  expect(f.deliveries).toHaveLength(2);
});
