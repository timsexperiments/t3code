import { readProxyDocument } from "./readProxyDocument";

import { proxyAuthenticatedStreamFetch } from "../features/connection/proxyAuthNetwork";
import { readProxySession } from "../features/connection/proxyAuthStore";

export type McpAppDocument =
  | { readonly kind: "url"; readonly uri: string }
  | { readonly kind: "html"; readonly html: string };

/** A sandboxed iframe cannot add a native gateway bearer header to its navigation.
 * Its declared external resources keep their own authentication; the app never receives this bearer.
 */
export async function loadMcpAppDocument(
  uri: string,
  signal: AbortSignal,
): Promise<McpAppDocument> {
  signal.throwIfAborted();
  if (!uri.startsWith("https://")) return { kind: "url", uri };
  const origin = new URL(uri).origin;
  const session = await readProxySession(origin);
  signal.throwIfAborted();
  if (!session) return { kind: "url", uri };
  const response = await proxyAuthenticatedStreamFetch(uri, { signal, credentials: "include" });
  if (
    !response.ok ||
    (response.url && new URL(response.url).origin !== origin) ||
    !response.headers.get("content-type")?.toLowerCase().startsWith("text/html")
  ) {
    await response.body?.cancel();
    throw new Error("The app document could not be loaded.");
  }
  return { kind: "html", html: await readProxyDocument(response, signal) };
}
// The secret belongs to the trusted outer page, never the opaque app document.
export function mcpAppOuterDocument(document: McpAppDocument, allow: string, secret: string) {
  const attribute = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;display:block;width:100%;height:100%}</style></head>
<body><iframe id="app" sandbox="allow-scripts allow-forms" allow="${attribute(allow)}"></iframe>
<script>(function(){var frame=document.getElementById("app"),secret=${JSON.stringify(secret)},loads=0,live=true;
var send=function(m){var u=navigator.userActivation;window.ReactNativeWebView.postMessage(JSON.stringify({secret:secret,active:!!(u&&u.isActive)&&document.activeElement===frame,message:m}));};
frame.addEventListener("load",function(){loads+=1;if(loads>1&&live){live=false;send({t3:"navigated"});}});
window.addEventListener("message",function(e){if(live&&e.source===frame.contentWindow)send(e.data);});
window.__t3McpAppReceive=function(m){live&&frame.contentWindow&&frame.contentWindow.postMessage(m,"*");};
frame.${document.kind === "html" ? "srcdoc" : "src"}=${JSON.stringify(document.kind === "html" ? document.html : document.uri).replace(/</g, "\\u003c")};})();</script></body></html>`;
}
