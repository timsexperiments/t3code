import { useLayoutEffect, useRef, type RefObject } from "react";
import type { WebView } from "react-native-webview";
import { openEncodedWebSocket } from "../../native/encodedWebSocket";
import { ProxySignInRequiredError } from "./proxyAuthErrors";
import { readProxySession } from "./proxyAuthStore";
import { createStreamSocketBridge } from "./streamSocketBridge";

/** Owns native sockets for a generated, navigation-locked stream viewer. */
export function useStreamSocketBridge(
  webView: RefObject<WebView<object> | null>,
  socketBase: string | null,
) {
  const socketBridge = useRef<ReturnType<typeof createStreamSocketBridge> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels viewer-owned native sockets and pending credential reads on replacement or unmount
  useLayoutEffect(() => {
    if (socketBase === null) return;
    const origin = new URL(socketBase);
    origin.protocol = "https:";
    const bridge = createStreamSocketBridge({
      wsBase: socketBase,
      openSocket: openEncodedWebSocket,
      readHeaders: async () => {
        const session = await readProxySession(origin.origin);
        if (!session) throw new ProxySignInRequiredError();
        return { Authorization: `Bearer ${session.accessToken}` };
      },
      deliver: (delivery) => {
        const view = webView.current;
        if (!view) throw new Error("The stream viewer is unavailable.");
        view.injectJavaScript(
          `window.__t3ReceiveStreamSocket?.(${JSON.stringify(delivery)});true;`,
        );
      },
    });
    socketBridge.current = bridge;
    return () => {
      socketBridge.current = null;
      bridge.dispose();
    };
  }, [socketBase, webView]);
  return socketBridge;
}
