import { beforeEach, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({ source: vi.fn(), fetch: vi.fn() }));
vi.mock("./environmentMediaSource", () => ({ environmentMediaSource: native.source }));
vi.mock("../features/connection/proxyAuthNetwork", () => ({
  proxyAuthenticatedStreamFetch: native.fetch,
}));
import { environmentDocumentSource } from "./environmentDocument";

const uri = "https://host.example/document.html";
beforeEach(() => {
  native.source
    .mockReset()
    .mockResolvedValue({ uri, headers: { Authorization: "Bearer native-only" } });
  native.fetch.mockReset();
});

it("fetches protected HTML without redirects and never gives the WebView its bearer", async () => {
  native.fetch.mockResolvedValue(
    new Response('<!doctype html><p title="</iframe>">Document</p>', {
      headers: {
        "content-type": "text/html",
        "content-security-policy": "sandbox allow-scripts; connect-src 'none'",
      },
    }),
  );
  const signal = new AbortController().signal;
  const result = await environmentDocumentSource(uri, signal);
  expect(native.fetch).toHaveBeenCalledWith(uri, {
    credentials: "include",
    redirect: "error",
    signal,
  });
  expect(result).not.toHaveProperty("headers");
  if (!("html" in result)) throw new Error("Expected captured document");
  expect(result.html).not.toContain("native-only");
  expect(result.html.match(/<iframe /g)).toHaveLength(1);
  expect(result.html.match(/<\/iframe>/g)).toHaveLength(1);
  expect(result.html).toContain('sandbox="allow-scripts"');
  expect(result.html).not.toContain("allow-same-origin");
  expect(result.html).toContain("connect-src 'none'");
  expect(result.baseUrl).toBe(uri);
});

it("preserves a server policy that disables scripts even for an HTML document", async () => {
  native.fetch.mockResolvedValue(
    new Response("<script>throw new Error()</script>", {
      headers: { "content-type": "text/html", "content-security-policy": "sandbox" },
    }),
  );
  const result = await environmentDocumentSource(uri, new AbortController().signal);
  if (!("html" in result)) throw new Error("Expected captured document");
  expect(result.html).toContain('sandbox=""');
  expect(result.html).not.toContain("allow-scripts");
});

it("keeps SVG scripts and external resources disabled", async () => {
  native.fetch.mockResolvedValue(
    new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', {
      headers: { "content-type": "image/svg+xml" },
    }),
  );
  const result = await environmentDocumentSource(uri, new AbortController().signal);
  if (!("html" in result)) throw new Error("Expected captured document");
  expect(result.html).toContain('sandbox=""');
  expect(result.html).toContain("default-src 'none'");
});

it("leaves ordinary and cookie documents on their existing native URL loader", async () => {
  native.source.mockResolvedValue({ uri });
  expect(await environmentDocumentSource(uri, new AbortController().signal)).toEqual({ uri });
  expect(native.fetch).not.toHaveBeenCalled();
});

it("rejects a redirect response even if the native transport unexpectedly follows it", async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }), {
    headers: { "content-type": "text/html" },
  });
  Object.defineProperty(response, "url", { value: "https://other.example/login" });
  native.fetch.mockResolvedValue(response);
  await expect(environmentDocumentSource(uri, new AbortController().signal)).rejects.toThrow(
    "could not be loaded",
  );
  expect(cancel).toHaveBeenCalledOnce();
});

it("does not request a document after closing during credential renewal", async () => {
  const renewal = Promise.withResolvers<{ uri: string }>();
  native.source.mockReturnValue(renewal.promise);
  const controller = new AbortController();
  const result = environmentDocumentSource(uri, controller.signal);
  controller.abort();
  renewal.resolve({ uri });
  await expect(result).rejects.toThrow();
  expect(native.fetch).not.toHaveBeenCalled();
});
