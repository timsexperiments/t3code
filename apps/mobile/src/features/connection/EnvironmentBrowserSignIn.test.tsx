import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { currentState: "active" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo/fetch", () => ({
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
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
  useReconnectWithBrowserSession,
} from "./EnvironmentBrowserSignIn";

function Harness(props: { expandedAddress?: string; connectionFailed?: boolean }) {
  const [inspect, setInspect] = useState(false);
  const { ensureSession } = useEnvironmentBrowserSession();
  const { reconnect, checkingSession } = useReconnectWithBrowserSession();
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
      <button
        disabled={checkingSession}
        onClick={() => {
          void reconnect("https://host.example.test", () => setResult("reconnected"));
        }}
      >
        Reconnect
      </button>
      <output>{result}</output>
      <button onClick={() => setInspect(true)}>Inspect environment</button>
      {props.expandedAddress || inspect ? (
        <EnvironmentBrowserSignIn
          address={props.expandedAddress ?? "https://host.example.test"}
          connectionFailed={props.connectionFailed ?? false}
        />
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

function setup(
  options: {
    expandedAddress?: string;
    connectionFailed?: boolean;
    onRecovered?: (origin: string) => void;
  } = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <EnvironmentBrowserSessionProvider onRecovered={options.onRecovered}>
        <Harness {...options} />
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

it("reconnects a saved environment only after browser sign-in succeeds", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("Login", { headers: { "content-type": "text/html" } }))
    .mockResolvedValueOnce(new Response("Login", { headers: { "content-type": "text/html" } }))
    .mockResolvedValue(Response.json(descriptor));
  vi.stubGlobal("fetch", fetch);
  using screen = setup();
  await act(async () => button(screen.container, "Reconnect").click());
  expect(button(screen.container, "Reconnect").disabled).toBe(true);
  await act(async () => button(screen.container, "Cancel sign-in").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("not connected");
  expect(button(screen.container, "Reconnect").disabled).toBe(false);
  await act(async () => button(screen.container, "Reconnect").click());
  await act(async () => button(screen.container, "Finish website sign-in").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("reconnected");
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
    using screen = setup({ expandedAddress: "https://host.example.test" });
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

it("opens manual sign-in for a failed HTTPS environment when gateway detection is inconclusive", async () => {
  const detection = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockReturnValue(detection.promise));
  using screen = setup({
    expandedAddress: "https://host.example.test",
    connectionFailed: true,
  });
  await act(async () => button(screen.container, "Sign in to environment").click());
  expect(screen.container.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => detection.reject(new TypeError("Offline")));
});

it("requests a fresh connection after foreground sign-in finishes", async () => {
  const { withProxyAuthRecovery } = await import("./proxyAuthRecovery");
  const onRecovered = vi.fn();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { "www-authenticate": "Cloudflare-Access" },
      }),
    )
    .mockResolvedValue(Response.json(descriptor));
  vi.stubGlobal("fetch", fetch);
  using screen = setup({ onRecovered });
  await act(async () => {
    const response = await withProxyAuthRecovery(fetch)(
      "https://host.example.test/api/auth/websocket-ticket",
      { method: "POST" },
    );
    expect(response.status).toBe(302);
  });
  expect(onRecovered).not.toHaveBeenCalled();
  await act(async () => button(screen.container, "Finish website sign-in").click());
  expect(onRecovered).toHaveBeenCalledExactlyOnceWith("https://host.example.test");
  expect(screen.container.querySelector('[role="dialog"]')).toBeNull();
});
