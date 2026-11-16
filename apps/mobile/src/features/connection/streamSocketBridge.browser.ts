import type { StreamSocket } from "@t3tools/client-runtime/device/hub-access";
import type { StreamSocketDelivery, StreamSocketRequest } from "./streamSocketBridge";

declare global {
  interface Window {
    __t3ReceiveStreamSocket?: (delivery: StreamSocketDelivery) => void;
  }
}

/** Socket transport for our bundled, navigation-locked viewer, with credentials kept native. */
export function createStreamSocketTransport() {
  const sockets = new Map<number, ViewerSocket>();
  let nextId = 0;
  const post = (request: StreamSocketRequest) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- The native WebView bridge takes one string.
    window.ReactNativeWebView.postMessage(JSON.stringify(request));
  };
  class ViewerSocket extends EventTarget implements StreamSocket {
    binaryType: BinaryType = "arraybuffer";
    readyState: StreamSocket["readyState"] = 0;
    constructor(
      readonly id: number,
      url: string,
    ) {
      super();
      sockets.set(id, this);
      post({ type: "stream-socket", action: "open", id, url });
    }
    send(data: unknown) {
      if (this.readyState !== 1) throw new Error("The stream socket is not open.");
      if (typeof data === "string") {
        post({ type: "stream-socket", action: "send", id: this.id, encoding: "text", data });
        return;
      }
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : null;
      if (!bytes) throw new Error("Unsupported stream input.");
      // Device control packets are small. Video stays native-encoded in the reverse direction.
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      post({
        type: "stream-socket",
        action: "send",
        id: this.id,
        encoding: "base64",
        data: btoa(binary),
      });
    }
    close() {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      post({ type: "stream-socket", action: "close", id: this.id });
    }
    receive(delivery: StreamSocketDelivery) {
      const event = delivery.event;
      if (event.kind === "open") {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      } else if (event.kind === "message") {
        if (this.readyState !== 1) return;
        let data: string | ArrayBuffer = event.data;
        if (event.encoding === "base64") {
          const raw = atob(data);
          const bytes = new Uint8Array(raw.length);
          for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
          data = bytes.buffer;
        }
        this.dispatchEvent(new MessageEvent("message", { data }));
      } else {
        this.readyState = 3;
        sockets.delete(this.id);
        if (event.failed) this.dispatchEvent(new Event("error"));
        this.dispatchEvent(
          new CloseEvent("close", { code: event.code, reason: event.reason ?? "" }),
        );
      }
    }
  }
  window.__t3ReceiveStreamSocket = (delivery) => {
    try {
      sockets.get(delivery.id)?.receive(delivery);
    } finally {
      post({ type: "stream-socket", action: "ack", id: delivery.id, sequence: delivery.sequence });
    }
  };
  return (url: string): StreamSocket => new ViewerSocket(nextId++, url);
}
