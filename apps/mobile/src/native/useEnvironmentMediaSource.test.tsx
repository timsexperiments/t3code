import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const media = vi.hoisted(() => ({
  read: vi.fn<(uri: string) => Promise<{ uri: string; headers?: { Authorization: string } }>>(),
}));
vi.mock("../lib/environmentMediaSource", () => ({ environmentMediaSource: media.read }));
vi.mock("../lib/environmentDocument", () => ({ environmentDocumentSource: media.read }));
import { useEnvironmentMediaSource } from "./useEnvironmentMediaSource";

function Viewer({ uri }: { uri: string }) {
  const document = useEnvironmentMediaSource(uri);
  return (
    <>
      <output>
        {document.failed ? "failed" : document.source ? JSON.stringify(document.source) : "loading"}
      </output>
      <button onClick={document.retry}>Retry</button>
    </>
  );
}

beforeEach(() => media.read.mockReset());

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (key: string) =>
    act(async () => {
      root.render(
        <RegistryContext.Provider value={registry}>
          <Viewer key={key} uri="https://host.example/document.html" />
        </RegistryContext.Provider>,
      );
    });
  return {
    container,
    render,
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

it("waits for gateway renewal and retries a failed credential read", async () => {
  media.read.mockRejectedValueOnce(new Error("Sign in required"));
  const renewal = Promise.withResolvers<Awaited<ReturnType<typeof media.read>>>();
  media.read.mockReturnValueOnce(renewal.promise);
  using screen = setup();
  await screen.render("first");
  expect(screen.container.querySelector("output")?.textContent).toBe("failed");
  await act(async () => screen.container.querySelector("button")?.click());
  expect(screen.container.querySelector("output")?.textContent).toBe("loading");
  await act(async () =>
    renewal.resolve({
      uri: "https://host.example/document.html",
      headers: { Authorization: "Bearer renewed" },
    }),
  );
  expect(screen.container.querySelector("output")?.textContent).toContain("Bearer renewed");
});

it("does not reuse the previous document's credential when the viewer is reopened", async () => {
  media.read.mockResolvedValueOnce({
    uri: "https://host.example/document.html",
    headers: { Authorization: "Bearer first" },
  });
  media.read.mockResolvedValueOnce({
    uri: "https://host.example/document.html",
    headers: { Authorization: "Bearer second" },
  });
  using screen = setup();
  await screen.render("first");
  expect(screen.container.querySelector("output")?.textContent).toContain("Bearer first");
  await screen.render("second");
  expect(screen.container.querySelector("output")?.textContent).toContain("Bearer second");
});
