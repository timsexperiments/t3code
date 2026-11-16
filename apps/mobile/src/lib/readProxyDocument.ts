import { MCP_APP_MAX_HTML_BYTES } from "@t3tools/shared/mcpApp";

/** Bounds native document capture before transferring bytes into a WebView. */
export async function readProxyDocument(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The document could not be loaded.");
  // Match the capture limit, allowing room for stored CSP and the server's theme/cookie bootstraps.
  const limit = MCP_APP_MAX_HTML_BYTES + 256 * 1024;
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let size = 0;
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new Error("The document is too large to preview.");
      chunks.push(decoder.decode(next.value, { stream: true }));
    }
    signal.throwIfAborted();
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    signal.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
