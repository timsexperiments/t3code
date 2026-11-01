import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo", () => ({ requireNativeModule: () => ({ updateBrowserSession: async () => {} }) }));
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
  useEnvironmentBrowserSession,
} from "./EnvironmentBrowserSignIn";

function Harness() {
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

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <EnvironmentBrowserSessionProvider>
        <Harness />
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
