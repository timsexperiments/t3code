import { proxyAuthenticatedStreamFetch } from "../features/connection/proxyAuthNetwork";
import { environmentMediaSource } from "./environmentMediaSource";
import { readProxyDocument } from "./readProxyDocument";

/** Android WebView forwards loadUrl headers across redirects. Fetch protected documents natively. */
export async function environmentDocumentSource(uri: string, signal: AbortSignal) {
  const source = await environmentMediaSource(uri);
  signal.throwIfAborted();
  if (!("headers" in source)) return source;
  const response = await proxyAuthenticatedStreamFetch(uri, {
    credentials: "include",
    redirect: "error",
    signal,
  });
  const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (
    !response.ok ||
    (response.url && new URL(response.url).origin !== new URL(uri).origin) ||
    (mime !== "text/html" && mime !== "image/svg+xml")
  ) {
    await response.body?.cancel();
    throw new Error("The document could not be loaded. Check the gateway and try again.");
  }
  const content = await readProxyDocument(response, signal);
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const policy =
    response.headers.get("content-security-policy") ??
    (mime === "image/svg+xml" ? "default-src 'none'; style-src 'unsafe-inline'" : "");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escape(policy)}">`;
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(content);
  const html = doctype
    ? `${doctype[0]}${meta}${content.slice(doctype[0].length)}`
    : `<!doctype html>${meta}${content}`;
  // A meta CSP cannot enforce sandbox. The opaque iframe preserves the asset route's
  // sandbox even after its response headers have been consumed by native fetch.
  const sandboxPolicy = policy
    .split(";")
    .map((value) => value.trim())
    .find((value) => /^sandbox(?:\s|$)/i.test(value));
  const allowed = new Set(sandboxPolicy?.toLowerCase().split(/\s+/).slice(1));
  const sandbox =
    mime === "image/svg+xml"
      ? ""
      : ["allow-scripts", "allow-forms", "allow-popups", "allow-downloads"]
          .filter((value) => !sandboxPolicy || allowed.has(value))
          .join(" ");
  return {
    baseUrl: uri,
    html: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,iframe{margin:0;border:0;width:100%;height:100%}</style><iframe sandbox="${sandbox}" srcdoc="${escape(html)}"></iframe>`,
  };
}
