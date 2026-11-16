import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const proxy = vi.hoisted(() => ({
  signIn: vi.fn<() => Promise<{ kind: "ready" | "cancelled" }>>(),
}));
vi.mock("./proxyAuthSession", () => ({ signInToProxy: proxy.signIn }));
vi.mock("expo-linking", () => ({ createURL: () => "t3code://proxy-auth/callback" }));
vi.mock("./proxyAuthNetwork", () => ({
  proxyAuthenticatedFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
  clearProxyTransport: vi.fn(),
}));
vi.mock("./proxyAuthStore", () => ({ clearProxySession: vi.fn(async () => {}) }));
beforeEach(() => {
  proxy.signIn.mockReset().mockRejectedValue(new Error("Updated server required"));
});

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { currentState: "active" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo", () => ({ requireNativeModule: () => ({ updateBrowserSession: async () => {} }) }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn(), confirm: vi.fn() }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => (
    <div aria-label="Environment sign-in options">{children}</div>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("react-native-webview", () => ({
  WebView: (props: {
    source: { uri: string };
    onLoadEnd: (event: { nativeEvent: { url: string } }) => void;
  }) => (
    <button onClick={() => props.onLoadEnd({ nativeEvent: { url: props.source.uri } })}>
      Finish website sign-in
    </button>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children: ReactNode; onClose: () => void }) => (
    <div role="dialog">
      <button onClick={props.onClose}>Cancel sign-in</button>
      {props.children}
    </div>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <span role="alert">{message}</span>,
}));

import {
  EnvironmentBrowserSessionProvider,
  EnvironmentBrowserSignIn,
  useEnvironmentBrowserSession,
} from "./EnvironmentBrowserSignIn";

function Harness(props: { expandedAddress?: string }) {
  const [inspect, setInspect] = useState(false);
  const { ensureSession } = useEnvironmentBrowserSession();
  const [result, setResult] = useState("not connected");
  return (
    <>
      <button
        onClick={() => {
          void ensureSession("https://host.example.test").then(setResult);
        }}
      >
        Connect
      </button>
      <output>{result}</output>
      <button onClick={() => setInspect(true)}>Inspect environment</button>
      {props.expandedAddress || inspect ? (
        <EnvironmentBrowserSignIn address={props.expandedAddress ?? "https://host.example.test"} />
      ) : null}
    </>
  );
}

function button(container: HTMLElement, text: string) {
  const found = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === text,
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

function setup(expandedAddress?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <EnvironmentBrowserSessionProvider>
        <Harness expandedAddress={expandedAddress} />
      </EnvironmentBrowserSessionProvider>,
    ),
  );
  return {
    container,
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

const descriptor = {
  environmentId: "environment-1",
  label: "Host",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "2.2.0",
  capabilities: { repositoryIdentity: true },
};

it("opens gateway sign-in and resumes automatically after verifying the native session", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("Login", { headers: { "content-type": "text/html" } }))
    .mockResolvedValue(Response.json(descriptor));
  vi.stubGlobal("fetch", fetch);
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  expect(screen.container.querySelector('[role="dialog"]')).not.toBeNull();
  expect(screen.container.querySelector("output")?.textContent).toBe("not connected");
  await act(async () => button(screen.container, "Use in-app sign-in").click());
  await act(async () => button(screen.container, "Finish website sign-in").click());
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
  expect(screen.container.querySelector("output")?.textContent).toBe("ready");
});

it("cancels a pending login without continuing the connection", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("Login", { headers: { "content-type": "text/html" } })),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  await act(async () => button(screen.container, "Cancel sign-in").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("cancelled");
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
});

it("ignores verification that finishes after the user cancelled", async () => {
  const verification = Promise.withResolvers<Response>();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("Login", { headers: { "content-type": "text/html" } }))
    .mockReturnValueOnce(verification.promise);
  vi.stubGlobal("fetch", fetch);
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  await act(async () => button(screen.container, "Use in-app sign-in").click());
  await act(async () => button(screen.container, "Finish website sign-in").click());
  await act(async () => button(screen.container, "Cancel sign-in").click());
  await act(async () => verification.resolve(Response.json(descriptor)));
  expect(screen.container.querySelector("output")?.textContent).toBe("cancelled");
});

it("keeps recovery available after cancelling a detected login", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response("Login", { headers: { "content-type": "text/html" } }));
  vi.stubGlobal("fetch", fetch);
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  await act(async () => button(screen.container, "Cancel sign-in").click());
  await act(async () => button(screen.container, "Inspect environment").click());
  expect(
    screen.container.querySelector('[aria-label="Environment sign-in options"]'),
  ).not.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("leaves network and non-gateway failures to the existing connection workflow", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("Offline")),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("ready");
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
});

it.each([
  { body: "Login", contentType: "text/html", visible: true },
  { body: JSON.stringify(descriptor), contentType: "application/json", visible: false },
])(
  "discovers whether an older saved host needs website controls: $visible",
  async ({ body, contentType, visible }) => {
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValue(response.promise);
    vi.stubGlobal("fetch", fetch);
    using screen = setup("https://host.example.test");
    await act(async () =>
      response.resolve(new Response(body, { headers: { "content-type": contentType } })),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      "https://host.example.test/.well-known/t3/environment",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(
      screen.container.querySelector('[aria-label="Environment sign-in options"]') !== null,
    ).toBe(visible);
    expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
  },
);

it("resumes the existing connection after system-browser verification succeeds", async () => {
  proxy.signIn.mockResolvedValueOnce({ kind: "ready" });
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("Login", { headers: { "content-type": "text/html" } }))
      .mockResolvedValue(Response.json(descriptor)),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("ready");
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
});

it("leaves the connection cancelled when the system browser is dismissed", async () => {
  proxy.signIn.mockResolvedValueOnce({ kind: "cancelled" });
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("Login", { headers: { "content-type": "text/html" } })),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("cancelled");
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
});

it("opens the system browser without presenting an intermediate sheet", async () => {
  const completion = Promise.withResolvers<{ kind: "ready" | "cancelled" }>();
  proxy.signIn.mockReturnValueOnce(completion.promise);
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("Login", { headers: { "content-type": "text/html" } })),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  expect(proxy.signIn).toHaveBeenCalledTimes(1);
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
  expect(screen.container.querySelector("output")?.textContent).toBe("not connected");
  await act(async () => completion.resolve({ kind: "cancelled" }));
  expect(screen.container.querySelector("output")?.textContent).toBe("cancelled");
});

it("automatically signs in again when connection discovery encounters an expired cookie", async () => {
  const { withProxyAuthRecovery } = await import("./proxyAuthRecovery");
  proxy.signIn.mockResolvedValueOnce({ kind: "ready" });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("Login", { headers: { "content-type": "text/html" } }))
    .mockImplementation(async () => Response.json(descriptor));
  vi.stubGlobal("fetch", fetch);
  using screen = setup();
  let request: Promise<Response> | undefined;
  await act(async () => {
    request = withProxyAuthRecovery(fetch)("https://host.example.test/.well-known/t3/environment");
  });
  const response = await request;
  expect(proxy.signIn).toHaveBeenCalledTimes(1);
  expect(response?.headers.get("content-type")).toContain("application/json");
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
});
