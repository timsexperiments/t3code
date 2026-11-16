import * as NodeVM from "node:vm";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { injectMcpAppCsp, MCP_APP_MAX_HTML_BYTES } from "@t3tools/shared/mcpApp";

const native = vi.hoisted(() => ({ read: vi.fn(), fetch: vi.fn() }));
vi.mock("../features/connection/proxyAuthStore", () => ({ readProxySession: native.read }));
vi.mock("../features/connection/proxyAuthNetwork", () => ({
  proxyAuthenticatedStreamFetch: native.fetch,
}));

import { loadMcpAppDocument, mcpAppOuterDocument } from "./mcpAppDocument";

const uri = "https://environment.example/api/assets/signed/app.html";
beforeEach(() => {
  native.read.mockReset().mockResolvedValue({ accessToken: "native-only-token" });
  native.fetch.mockReset();
});

it("preserves captured CSP and split UTF-8 while loading through the authenticated transport", async () => {
  const html = injectMcpAppCsp("<p>App 🦊</p>", { resourceDomains: ["https://cdn.example"] });
  const bytes = new TextEncoder().encode(html);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  native.fetch.mockResolvedValue(new Response(body, { headers: { "content-type": "text/html" } }));
  const signal = new AbortController().signal;
  expect(await loadMcpAppDocument(uri, signal)).toEqual({ kind: "html", html });
  expect(native.fetch).toHaveBeenCalledWith(uri, { signal, credentials: "include" });
});

it.each(["file:///app.html", "http://localhost/app.html"])(
  "keeps ordinary documents on native navigation for %s",
  async (uri) => {
    expect(await loadMcpAppDocument(uri, new AbortController().signal)).toEqual({
      kind: "url",
      uri,
    });
    expect(native.read).not.toHaveBeenCalled();
    expect(native.fetch).not.toHaveBeenCalled();
  },
);

it("keeps cookie sessions on native navigation", async () => {
  native.read.mockResolvedValue(null);
  expect(await loadMcpAppDocument(uri, new AbortController().signal)).toEqual({ kind: "url", uri });
  expect(native.fetch).not.toHaveBeenCalled();
});

it("cancels an oversized stream rather than retaining an unbounded document", async () => {
  const canceled = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MCP_APP_MAX_HTML_BYTES + 256 * 1024 + 1));
    },
    cancel: canceled,
  });
  native.fetch.mockResolvedValue(new Response(body, { headers: { "content-type": "text/html" } }));
  await expect(loadMcpAppDocument(uri, new AbortController().signal)).rejects.toThrow("too large");
  expect(canceled).toHaveBeenCalledOnce();
});

it("does not navigate after cancellation during credential loading", async () => {
  const pending = Promise.withResolvers<null>();
  native.read.mockReturnValue(pending.promise);
  const controller = new AbortController();
  const loading = loadMcpAppDocument(uri, controller.signal);
  controller.abort();
  pending.resolve(null);
  await expect(loading).rejects.toThrow();
  expect(native.fetch).not.toHaveBeenCalled();
});

it("cancels a pending document stream when its view is disposed", async () => {
  const reading = Promise.withResolvers<void>();
  const canceled = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    pull() {
      reading.resolve();
    },
    cancel: canceled,
  });
  native.fetch.mockResolvedValue(new Response(body, { headers: { "content-type": "text/html" } }));
  const controller = new AbortController();
  const loading = loadMcpAppDocument(uri, controller.signal);
  await reading.promise;
  controller.abort();
  await expect(loading).rejects.toThrow();
  expect(canceled).toHaveBeenCalledOnce();
});

it("refuses an identity-provider redirect as an app document", async () => {
  const response = new Response("<p>Sign in</p>", { headers: { "content-type": "text/html" } });
  Object.defineProperty(response, "url", { value: "https://login.example/authorize" });
  native.fetch.mockResolvedValue(response);
  await expect(loadMcpAppDocument(uri, new AbortController().signal)).rejects.toThrow(
    "could not be loaded",
  );
});

it("keeps untrusted HTML inside the opaque frame and authenticates bridge messages by frame identity", () => {
  const html = injectMcpAppCsp(
    "</script><script>window.escaped=true</script><p>App</p>",
    undefined,
  );
  const messages: unknown[] = [];
  let onLoad = () => {};
  let onMessage = (_event: { source: unknown; data: unknown }) => {};
  const frame = {
    srcdoc: "",
    contentWindow: {},
    addEventListener(_event: string, listener: () => void) {
      onLoad = listener;
    },
  };
  const window = {
    ReactNativeWebView: { postMessage: (value: string) => messages.push(JSON.parse(value)) },
    addEventListener(_event: string, listener: typeof onMessage) {
      onMessage = listener;
    },
  };
  const outer = mcpAppOuterDocument({ kind: "html", html }, "", "outer-secret");
  expect(outer.match(/<script>/g)).toHaveLength(1);
  expect(outer).toContain('sandbox="allow-scripts allow-forms"');
  const script = outer.match(/<script>([\s\S]*)<\/script>/)?.[1];
  if (!script) throw new Error("Outer script missing");
  NodeVM.runInNewContext(script, {
    window,
    document: { getElementById: () => frame, activeElement: null },
    navigator: { userActivation: { isActive: false } },
  });
  expect(frame.srcdoc).toBe(html);
  expect(Reflect.get(window, "escaped")).toBeUndefined();
  expect(frame.srcdoc).not.toContain("outer-secret");
  expect(frame.srcdoc).not.toContain("native-only-token");
  onMessage({ source: window, data: "foreign" });
  expect(messages).toEqual([]);
  onMessage({ source: frame.contentWindow, data: "app" });
  expect(messages).toEqual([{ secret: "outer-secret", active: false, message: "app" }]);
  onLoad();
  onLoad();
  expect(messages.at(-1)).toMatchObject({ message: { t3: "navigated" } });
  const count = messages.length;
  onMessage({ source: frame.contentWindow, data: "late" });
  expect(messages).toHaveLength(count);
});
