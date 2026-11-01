import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import * as Preferences from "../../persistence/imperative";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo", () => ({ requireNativeModule: () => ({ updateBrowserSession: async () => {} }) }));
vi.mock("../../persistence/imperative", () => ({
  loadPreferences: vi.fn(async () => ({})),
  updatePreferences: vi.fn(async () => {}),
}));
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
  useDetectEnvironmentBrowserSignIn,
} from "./EnvironmentBrowserSignIn";

function Harness(props: { expandedAddress?: string }) {
  useDetectEnvironmentBrowserSignIn(props.expandedAddress ?? null);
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
      <EnvironmentBrowserSignIn address="https://host.example.test" />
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
  await act(async () => button(screen.container, "Finish website sign-in").click());
  await act(async () => button(screen.container, "Cancel sign-in").click());
  await act(async () => verification.resolve(Response.json(descriptor)));
  expect(screen.container.querySelector("output")?.textContent).toBe("cancelled");
});

it("keeps website controls hidden for a public HTTPS environment", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(descriptor)),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  expect(screen.container.querySelector("output")?.textContent).toBe("ready");
  expect(screen.container.querySelector('[aria-label="Environment sign-in options"]')).toBeNull();
});

it("remembers a detected login gate without forgetting other hosts", async () => {
  let saved: Preferences.Preferences = {
    environmentBrowserSignInOrigins: ["https://other.example.test"],
  };
  using _save = vi.spyOn(Preferences, "updatePreferences").mockImplementation(async (transform) => {
    saved = { ...saved, ...transform(saved) };
    return saved;
  });
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("Login", { headers: { "content-type": "text/html" } })),
  );
  using screen = setup();
  await act(async () => button(screen.container, "Connect").click());
  await act(async () => button(screen.container, "Cancel sign-in").click());
  expect(
    screen.container.querySelector('[aria-label="Environment sign-in options"]'),
  ).not.toBeNull();
  expect(saved.environmentBrowserSignInOrigins).toEqual([
    "https://other.example.test",
    "https://host.example.test",
  ]);
});

it("restores website management for a host that needed sign-in in an earlier app session", async () => {
  const loaded = Promise.withResolvers<Preferences.Preferences>();
  using _load = vi.spyOn(Preferences, "loadPreferences").mockReturnValueOnce(loaded.promise);
  using screen = setup();
  expect(screen.container.querySelector('[aria-label="Environment sign-in options"]')).toBeNull();
  await act(async () =>
    loaded.resolve({ environmentBrowserSignInOrigins: ["https://host.example.test"] }),
  );
  expect(
    screen.container.querySelector('[aria-label="Environment sign-in options"]'),
  ).not.toBeNull();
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
