import { NativeEventEmitter, Platform, TurboModuleRegistry, type TurboModule } from "react-native";

// Keep the pinned React Native socket boundary here. Its normal WebSocket wrapper decodes
// binary events in Hermes, which a WebView relay would immediately have to encode again.
interface NativeSocketModule extends TurboModule {
  connect(
    url: string,
    protocols: string[],
    options: { headers: Record<string, string> },
    id: number,
  ): void;
  send(data: string, id: number): void;
  sendBinary(data: string, id: number): void;
  close(code: number, reason: string, id: number): void;
  addListener(event: string): void;
  removeListeners(count: number): void;
}

const native = TurboModuleRegistry.getEnforcing<NativeSocketModule>("WebSocketModule");
// React Native's WebSocket wrapper allocates nonnegative IDs; keep this adapter disjoint.
let nextId = -1;

export type EncodedSocketEvent =
  | { readonly kind: "open" }
  | { readonly kind: "message"; readonly encoding: "text" | "base64"; readonly data: string }
  | {
      readonly kind: "close";
      readonly code: number;
      readonly failed: boolean;
      readonly reason?: string;
    };

/** Relays native-encoded binary messages without copying frame bytes through Hermes. */
export function openEncodedWebSocket(input: {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly onEvent: (event: EncodedSocketEvent) => void;
}) {
  const id = nextId--;
  const emitter = new NativeEventEmitter(Platform.OS === "ios" ? native : null);
  const subscriptions: Array<{ remove(): void }> = [];
  let opened = false;
  let closing = false;
  let disposed = false;
  const removeListeners = () => {
    for (const subscription of subscriptions) subscription.remove();
    subscriptions.length = 0;
  };
  const finish = (code: number, failed: boolean, reason?: string) => {
    if (disposed) return;
    disposed = true;
    removeListeners();
    if (failed && !closing) {
      closing = true;
      try {
        native.close(1000, "", id);
      } catch {
        // The native transport may already have removed a failed connection.
      }
    }
    input.onEvent({ kind: "close", code, failed, ...(reason ? { reason } : {}) });
  };
  const listen = (name: string, receive: (event: object) => void) => {
    subscriptions.push(
      emitter.addListener(name, (event: unknown) => {
        if (
          !disposed &&
          typeof event === "object" &&
          event !== null &&
          "id" in event &&
          event.id === id
        )
          receive(event);
      }),
    );
  };
  listen("websocketOpen", () => {
    if (opened || closing) return;
    opened = true;
    input.onEvent({ kind: "open" });
  });
  listen("websocketMessage", (event) => {
    if (
      !opened ||
      closing ||
      !("type" in event) ||
      !("data" in event) ||
      typeof event.data !== "string"
    )
      return;
    if (event.type === "binary" || event.type === "text")
      input.onEvent({
        kind: "message",
        encoding: event.type === "binary" ? "base64" : "text",
        data: event.data,
      });
  });
  listen("websocketClosed", (event) => {
    const code =
      "code" in event &&
      typeof event.code === "number" &&
      Number.isInteger(event.code) &&
      event.code >= 1000 &&
      event.code <= 4999
        ? event.code
        : 1006;
    const reason =
      "reason" in event && typeof event.reason === "string" && event.reason.length <= 4096
        ? event.reason
        : undefined;
    finish(code, false, reason);
  });
  listen("websocketFailed", () => finish(1006, true));
  try {
    native.connect(input.url, [], { headers: input.headers }, id);
  } catch {
    finish(1006, true);
  }
  const close = (code = 1000, reason = "") => {
    if (disposed || closing) return;
    closing = true;
    try {
      native.close(code, reason, id);
    } catch {
      finish(1006, true);
    }
  };
  return {
    send(data: string, encoding: "text" | "base64") {
      if (!opened || closing || disposed) return false;
      try {
        if (encoding === "base64") native.sendBinary(data, id);
        else native.send(data, id);
        return true;
      } catch {
        finish(1006, true);
        return false;
      }
    },
    close,
    dispose() {
      close();
      disposed = true;
      removeListeners();
    },
  };
}
