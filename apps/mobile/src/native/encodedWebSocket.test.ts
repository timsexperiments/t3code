import { beforeEach, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  connect: vi.fn(),
  send: vi.fn(),
  sendBinary: vi.fn(),
  close: vi.fn(),
  listeners: new Map<string, Set<(event: unknown) => void>>(),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  TurboModuleRegistry: { getEnforcing: () => native },
  NativeEventEmitter: class {
    addListener(name: string, receive: (event: unknown) => void) {
      const listeners = native.listeners.get(name) ?? new Set();
      native.listeners.set(name, listeners);
      listeners.add(receive);
      return { remove: () => listeners.delete(receive) };
    }
  },
}));
import { openEncodedWebSocket, type EncodedSocketEvent } from "./encodedWebSocket";

beforeEach(() => {
  vi.clearAllMocks();
  native.listeners.clear();
});
const emit = (name: string, event: unknown) => {
  for (const receive of native.listeners.get(name) ?? []) receive(event);
};
const open = () => {
  const events: EncodedSocketEvent[] = [];
  const socket = openEncodedWebSocket({
    url: "wss://host.example/stream",
    headers: { Authorization: "Bearer native-only" },
    onEvent: (event) => events.push(event),
  });
  const id: unknown = native.connect.mock.lastCall?.[3];
  if (typeof id !== "number") throw new Error("Native socket ID missing");
  return { socket, events, id };
};
const listenerCount = () =>
  [...native.listeners.values()].reduce((count, listeners) => count + listeners.size, 0);

it("keeps socket IDs separate and passes encoded frames unchanged only to their owner", () => {
  const first = open();
  const second = open();
  expect(first.id).toBeLessThan(0);
  expect(second.id).not.toBe(first.id);
  expect(native.connect).toHaveBeenCalledWith(
    "wss://host.example/stream",
    [],
    { headers: { Authorization: "Bearer native-only" } },
    first.id,
  );
  expect(first.socket.send("early", "text")).toBe(false);
  emit("websocketOpen", { id: first.id });
  const data = "AQID";
  emit("websocketMessage", { id: first.id, type: "binary", data });
  emit("websocketMessage", { id: first.id, type: "text", data: "control" });
  emit("websocketMessage", { id: first.id, type: "blob", data: {} });
  emit("websocketMessage", null);
  emit("websocketMessage", { id: 0, type: "text", data: "another native socket" });
  expect(first.events).toEqual([
    { kind: "open" },
    { kind: "message", encoding: "base64", data },
    { kind: "message", encoding: "text", data: "control" },
  ]);
  expect(second.events).toEqual([]);
  expect(first.socket.send(data, "base64")).toBe(true);
  expect(native.sendBinary).toHaveBeenCalledWith(data, first.id);
  expect(first.socket.send("ack", "text")).toBe(true);
  expect(native.send).toHaveBeenCalledWith("ack", first.id);
  first.socket.dispose();
  second.socket.dispose();
  expect(listenerCount()).toBe(0);
});

it("preserves refusal codes and removes listeners without exposing native error details", () => {
  const first = open();
  emit("websocketClosed", { id: first.id, code: 4401 });
  emit("websocketFailed", { id: first.id, message: "private native URL" });
  expect(first.events).toEqual([{ kind: "close", code: 4401, failed: false }]);
  const second = open();
  emit("websocketFailed", { id: second.id, message: "private native URL" });
  expect(second.events).toEqual([{ kind: "close", code: 1006, failed: true }]);
  expect(listenerCount()).toBe(0);
});

it("closes once and ignores frames after closing or disposal", () => {
  const { socket, events, id } = open();
  emit("websocketOpen", { id });
  socket.close();
  socket.close();
  emit("websocketMessage", { id, type: "text", data: "late" });
  expect(socket.send("late", "text")).toBe(false);
  socket.dispose();
  socket.dispose();
  expect(native.close).toHaveBeenCalledOnce();
  expect(events).toEqual([{ kind: "open" }]);
  expect(listenerCount()).toBe(0);
});

it("cleans up a failed native dial", () => {
  native.connect.mockImplementationOnce(() => {
    throw new Error("private native URL");
  });
  const { socket, events } = open();
  expect(events).toEqual([{ kind: "close", code: 1006, failed: true }]);
  expect(socket.send("ignored", "text")).toBe(false);
  expect(listenerCount()).toBe(0);
});

it("cancels a dial before it opens and ignores late native events", () => {
  const { socket, events, id } = open();
  socket.dispose();
  emit("websocketOpen", { id });
  emit("websocketMessage", { id, type: "binary", data: "AQID" });
  expect(events).toEqual([]);
  expect(native.close).toHaveBeenCalledWith(1000, "", id);
  expect(listenerCount()).toBe(0);
});

it("releases a native connection when a send fails", () => {
  const { socket, events, id } = open();
  emit("websocketOpen", { id });
  native.send.mockImplementationOnce(() => {
    throw new Error("private transport detail");
  });
  expect(socket.send("ack", "text")).toBe(false);
  expect(events).toEqual([{ kind: "open" }, { kind: "close", code: 1006, failed: true }]);
  expect(native.close).toHaveBeenCalledWith(1000, "", id);
  expect(listenerCount()).toBe(0);
});

it("preserves bounded server close metadata used by the stream setup UI", () => {
  const { events, id } = open();
  const reason = JSON.stringify({ kind: "chrome-unavailable" });
  emit("websocketClosed", { id, code: 4407, reason });
  expect(events).toEqual([{ kind: "close", code: 4407, failed: false, reason }]);
});
