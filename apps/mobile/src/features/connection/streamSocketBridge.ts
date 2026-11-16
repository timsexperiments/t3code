import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import type { EncodedSocketEvent, openEncodedWebSocket } from "../../native/encodedWebSocket";

const Id = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));
const Request = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("stream-socket"),
    action: Schema.Literal("open"),
    id: Id,
    url: Schema.String.check(Schema.isMaxLength(8192)),
  }),
  Schema.Struct({
    type: Schema.Literal("stream-socket"),
    action: Schema.Literal("send"),
    id: Id,
    encoding: Schema.Literals(["text", "base64"]),
    data: Schema.String.check(Schema.isMaxLength(1024 * 1024)),
  }),
  Schema.Struct({ type: Schema.Literal("stream-socket"), action: Schema.Literal("close"), id: Id }),
  Schema.Struct({
    type: Schema.Literal("stream-socket"),
    action: Schema.Literal("ack"),
    id: Id,
    sequence: Id,
  }),
]);
export type StreamSocketRequest = typeof Request.Type;
export interface StreamSocketDelivery {
  readonly id: number;
  readonly sequence: number;
  readonly event: EncodedSocketEvent;
}
const decode = Schema.decodeUnknownOption(Request);
const MAX_SOCKETS = 8;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const MAX_QUEUED_EVENTS = 64;

type Entry = {
  readonly id: number;
  readonly queue: Array<{ event: EncodedSocketEvent; bytes: number }>;
  transport?: ReturnType<typeof openEncodedWebSocket>;
  queuedBytes: number;
  sequence: number;
  inFlight: number | null;
  ending: boolean;
  deliveredClose: boolean;
};

/** Only the generated, navigation-locked stream viewer gets this bridge; never app HTML. */
export function createStreamSocketBridge(input: {
  readonly wsBase: string;
  readonly readHeaders: () => Promise<Record<string, string>>;
  readonly openSocket: typeof openEncodedWebSocket;
  readonly deliver: (delivery: StreamSocketDelivery) => void;
}) {
  const base = new URL(input.wsBase);
  const prefix = `${base.pathname.replace(/\/$/, "")}/`;
  const entries = new Map<number, Entry>();
  let disposed = false;
  const forget = (entry: Entry) => {
    entry.transport?.dispose();
    entry.queue.length = 0;
    entry.queuedBytes = 0;
    if (entries.get(entry.id) === entry) entries.delete(entry.id);
  };
  const pump = (entry: Entry) => {
    if (disposed || entries.get(entry.id) !== entry || entry.inFlight !== null) return;
    const next = entry.queue.shift();
    if (!next) return;
    entry.queuedBytes -= next.bytes;
    entry.inFlight = ++entry.sequence;
    entry.deliveredClose = next.event.kind === "close";
    try {
      input.deliver({ id: entry.id, sequence: entry.inFlight, event: next.event });
    } catch {
      forget(entry);
    }
  };
  const enqueue = (entry: Entry, event: EncodedSocketEvent) => {
    if (disposed || entries.get(entry.id) !== entry || entry.ending) return;
    const bytes = event.kind === "message" ? event.data.length * 2 : 128;
    if (entry.queuedBytes + bytes > MAX_QUEUED_BYTES || entry.queue.length >= MAX_QUEUED_EVENTS) {
      // Encoded video frames cannot be dropped independently. Reconnect through the existing
      // stream client to acquire a fresh keyframe instead of keeping an unbounded queue.
      entry.transport?.dispose();
      entry.queue.length = 0;
      entry.queuedBytes = 128;
      entry.ending = true;
      entry.queue.push({ event: { kind: "close", code: 1013, failed: false }, bytes: 128 });
    } else {
      entry.ending = event.kind === "close";
      entry.queuedBytes += bytes;
      entry.queue.push({ event, bytes });
    }
    pump(entry);
  };
  const allowed = (value: string) => {
    try {
      const url = new URL(value);
      return (
        base.protocol === "wss:" &&
        url.protocol === "wss:" &&
        url.origin === base.origin &&
        !url.username &&
        !url.password &&
        !url.hash &&
        url.pathname.startsWith(prefix) &&
        !/%(?:2f|5c)/i.test(url.pathname)
      );
    } catch {
      return false;
    }
  };
  const open = async (entry: Entry, url: string) => {
    try {
      const headers = await input.readHeaders();
      if (disposed || entries.get(entry.id) !== entry || entry.ending) return;
      entry.transport = input.openSocket({
        url,
        headers,
        onEvent: (event) => enqueue(entry, event),
      });
    } catch {
      enqueue(entry, { kind: "close", code: 4401, failed: true });
    }
  };
  return {
    receive(data: string) {
      let value: unknown;
      try {
        value = JSON.parse(data);
      } catch {
        return false;
      }
      if (
        typeof value !== "object" ||
        value === null ||
        !("type" in value) ||
        value.type !== "stream-socket"
      )
        return false;
      const parsed = decode(value);
      if (Option.isNone(parsed) || disposed) return true;
      const request = parsed.value;
      if (request.action === "open") {
        if (entries.has(request.id)) return true;
        if (entries.size >= MAX_SOCKETS || !allowed(request.url)) {
          input.deliver({
            id: request.id,
            sequence: 0,
            event: { kind: "close", code: 1008, failed: true },
          });
          return true;
        }
        const entry: Entry = {
          id: request.id,
          queue: [],
          queuedBytes: 0,
          sequence: 0,
          inFlight: null,
          ending: false,
          deliveredClose: false,
        };
        entries.set(request.id, entry);
        void open(entry, request.url);
        return true;
      }
      const entry = entries.get(request.id);
      if (!entry) return true;
      switch (request.action) {
        case "send":
          if (!entry.ending) entry.transport?.send(request.data, request.encoding);
          break;
        case "close":
          if (entry.ending) break;
          entry.transport?.dispose();
          entry.queue.length = 0;
          entry.queuedBytes = 0;
          if (!entry.ending) enqueue(entry, { kind: "close", code: 1000, failed: false });
          break;
        case "ack":
          if (entry.inFlight !== request.sequence) break;
          entry.inFlight = null;
          if (entry.deliveredClose) forget(entry);
          else pump(entry);
          break;
      }
      return true;
    },
    dispose() {
      disposed = true;
      for (const entry of entries.values()) forget(entry);
    },
  };
}
