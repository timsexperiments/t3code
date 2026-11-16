import { requireNativeModule } from "expo";
import { fetch as streamingFetch } from "expo/fetch";
import type * as Socket from "effect/socket/Socket";

import { createProxyAuthFetch } from "./proxyAuthTransport";
import { readProxySession, peekProxySession } from "./proxyAuthStore";

const native = requireNativeModule<{
  installProxySessionCookie(origin: string, name: string, token: string): Promise<void>;
}>("T3NativeControls");

const transport = createProxyAuthFetch({
  fetch: globalThis.fetch,
  readSession: readProxySession,
  installSessionCookie: (origin, name, token) =>
    native.installProxySessionCookie(origin, name, token),
});
export const proxyAuthenticatedFetch = transport.fetch;
const streamingTransport = createProxyAuthFetch({
  fetch: streamingFetch,
  readSession: readProxySession,
  installSessionCookie: (origin, name, token) =>
    native.installProxySessionCookie(origin, name, token),
});
export const proxyAuthenticatedStreamFetch = streamingTransport.fetch;
export async function clearProxyTransport(origin: string) {
  await Promise.all([transport.clear(origin), streamingTransport.clear(origin)]);
}

export const proxyWebSocketConstructor: Socket.WebSocketConstructor["Service"] = (url, options) => {
  const address = new URL(url);
  address.protocol = address.protocol === "wss:" ? "https:" : "http:";
  const session = peekProxySession(address.origin);
  const config = typeof options === "object" && !Array.isArray(options) ? options : undefined;
  const protocols = config
    ? config.protocols
    : typeof options === "string" || Array.isArray(options)
      ? options
      : undefined;
  const headers = {
    ...config?.headers,
    ...(session ? { Authorization: `Bearer ${session.accessToken}` } : {}),
  };
  // React Native supports handshake headers, but lib.dom's constructor type omits that argument.
  const socket: unknown = Reflect.construct(WebSocket, [url, protocols, { headers }]);
  if (!(socket instanceof WebSocket)) throw new Error("Could not create the native socket.");
  return socket;
};
