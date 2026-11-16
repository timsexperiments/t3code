import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState, Platform, View } from "react-native";
import { WebView } from "react-native-webview";
import { requireNativeModule } from "expo";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ProxyBrowserSignInSheet } from "./ProxyBrowserSignInSheet";
import { proxyAuthenticatedFetch, clearProxyTransport } from "./proxyAuthNetwork";
import { clearProxySession } from "./proxyAuthStore";
import { browserSessionOrigin, checkBrowserSession } from "./browserSession";

import { registerProxyAuthRecovery } from "./proxyAuthRecovery";

const session = requireNativeModule<{
  updateBrowserSession(origin: string, clear: boolean): Promise<void>;
}>("T3NativeControls");

const supported = Platform.OS === "ios" || Platform.OS === "android";

type SignInResult = "ready" | "cancelled";
const BrowserSessionContext = createContext<{
  ensureSession: (address: string, embedded?: boolean) => Promise<SignInResult>;
  signIn: (origin: string, embedded?: boolean) => Promise<SignInResult>;
  knownOrigins: ReadonlySet<string>;
  remember: (origin: string) => void;
} | null>(null);

async function check(
  origin: string,
  signal?: AbortSignal,
  credentials: "include" | "omit" = "include",
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timeout = setTimeout(abort, 10_000);
  try {
    return await checkBrowserSession({
      origin,
      credentials,
      synchronizeCookies: (url) => session.updateBrowserSession(url, false),
      fetch: proxyAuthenticatedFetch,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

interface PendingSignIn {
  readonly id: number;
  readonly embedded: boolean;
  readonly origin: string;
  readonly resolve: Array<(result: SignInResult) => void>;
}

export function EnvironmentBrowserSessionProvider(props: { readonly children: ReactNode }) {
  const [request, setRequest] = useState<PendingSignIn | null>(null);
  const pending = useRef<PendingSignIn | null>(null);
  const nextId = useRef(0);
  const mounted = useRef(true);
  const [knownOrigins, setKnownOrigins] = useState<ReadonlySet<string>>(() => new Set());

  const remember = (origin: string) => {
    setKnownOrigins((current) => (current.has(origin) ? current : new Set([...current, origin])));
  };

  const finish = (completed: PendingSignIn, result: SignInResult) => {
    if (pending.current !== completed) return;
    if (result === "ready") remember(completed.origin);
    pending.current = null;
    setRequest(null);
    completed.resolve.forEach((resolve) => resolve(result));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels a pending native sign-in when the app tree unmounts
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.resolve.forEach((resolve) => resolve("cancelled"));
      pending.current = null;
    };
  }, []);

  const signIn = (address: string, embedded = false): Promise<SignInResult> => {
    const target = browserSessionOrigin(address);
    if (!mounted.current || !supported || target === null) return Promise.resolve("cancelled");
    const active = pending.current;
    if (active) {
      return active.origin === target
        ? new Promise((resolve) => active.resolve.push(resolve))
        : Promise.resolve("cancelled");
    }
    return new Promise((resolve) => {
      const next = { id: nextId.current++, embedded, origin: target, resolve: [resolve] };
      pending.current = next;
      setRequest(next);
    });
  };

  const recoverSession = useEffectEvent(async (origin: string) => {
    if (
      AppState.currentState !== "active" ||
      (pending.current && pending.current.origin !== origin)
    )
      return "deferred" as const;
    return signIn(origin);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connection discovery requests foreground sign-in after gateway expiry
  useEffect(() => registerProxyAuthRecovery((origin) => recoverSession(origin)), []);

  const ensureSession = async (address: string, embedded = false): Promise<SignInResult> => {
    const target = browserSessionOrigin(address);
    if (!supported || target === null) return "ready";
    const result = await check(target);
    if (!mounted.current) return "cancelled";
    // Pairing and reconnect own network errors and protocol compatibility checks.
    if (result.kind !== "sign-in-required") return "ready";
    remember(target);
    return signIn(target, embedded);
  };

  return (
    <BrowserSessionContext value={{ ensureSession, signIn, knownOrigins, remember }}>
      {props.children}
      {request ? (
        request.embedded ? (
          <BrowserSignInSheet
            key={request.id}
            origin={request.origin}
            onFinish={(result) => finish(request, result)}
          />
        ) : (
          <ProxyBrowserSignInSheet
            key={request.id}
            origin={request.origin}
            verify={async () => (await check(request.origin)).kind === "ready"}
            onFinish={(result) => finish(request, result)}
            onEmbedded={() => {
              const next = { ...request, id: nextId.current++, embedded: true };
              pending.current = next;
              setRequest(next);
            }}
          />
        )
      ) : null}
    </BrowserSessionContext>
  );
}

export function useEnvironmentBrowserSession() {
  const value = useContext(BrowserSessionContext);
  if (value === null) throw new Error("Environment browser session provider is missing.");
  return value;
}

function BrowserSignInSheet(props: {
  readonly origin: string;
  readonly onFinish: (result: SignInResult) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeCheck = useRef<AbortController | null>(null);
  const closed = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts native verification when its sheet unmounts
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      activeCheck.current?.abort();
    };
  }, []);

  const close = () => {
    closed.current = true;
    activeCheck.current?.abort();
    props.onFinish("cancelled");
  };

  const verify = async (manual: boolean) => {
    if (closed.current) return;
    activeCheck.current?.abort();
    const controller = new AbortController();
    activeCheck.current = controller;
    setBusy(true);
    setError(null);
    const result = await check(props.origin, controller.signal);
    if (closed.current || controller.signal.aborted) return;
    activeCheck.current = null;
    setBusy(false);
    if (result.kind === "ready") {
      closed.current = true;
      props.onFinish("ready");
    } else if (result.kind === "unavailable") {
      setError(result.message);
    } else if (manual) {
      setError(
        "Complete the website's sign-in below. We'll continue automatically when it finishes.",
      );
    }
  };

  return (
    <Sheet title="Sign in to environment" onClose={close}>
      <View className="flex-1">
        <View className="gap-2 px-4 pb-3 pt-16">
          <AppText selectable>{props.origin}</AppText>
          <AppText>Sign in below. The connection will continue automatically.</AppText>
          {error ? <ErrorBanner message={error} /> : null}
          <Button label="Check sign-in" loading={busy} onPress={() => void verify(true)} />
        </View>
        <WebView
          source={{ uri: props.origin }}
          // Verification widgets require srcdoc frames as well as HTTPS pages.
          originWhitelist={["https://*", "about:blank", "about:srcdoc"]}
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          setSupportMultipleWindows={false}
          onLoadEnd={(event) => {
            if (browserSessionOrigin(event.nativeEvent.url) === props.origin) void verify(false);
          }}
          onError={() =>
            setError("The sign-in page could not load. Check your connection and retry.")
          }
          style={{ flex: 1 }}
        />
      </View>
    </Sheet>
  );
}

export function EnvironmentBrowserSignIn(props: {
  readonly address: string;
  readonly onSignedIn?: () => void;
  readonly onSignedOut?: () => void;
}) {
  const { signIn, knownOrigins, remember } = useEnvironmentBrowserSession();
  const origin = browserSessionOrigin(props.address);
  const [busy, setBusy] = useState(false);
  const known = origin !== null && knownOrigins.has(origin);
  const rememberDetectedOrigin = useEffectEvent(remember);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- detects protected saved hosts even when a valid cookie already exists
  useEffect(() => {
    if (!supported || origin === null || known) return;
    const controller = new AbortController();
    void check(origin, controller.signal, "omit").then((result) => {
      if (!controller.signal.aborted && result.kind === "sign-in-required") {
        rememberDetectedOrigin(origin);
      }
    });
    return () => controller.abort();
  }, [origin, known]);

  if (origin === null || !supported || !known) return null;

  const clearSession = async () => {
    setBusy(true);
    try {
      await clearProxySession(origin);
      await clearProxyTransport(origin);
      await session.updateBrowserSession(origin, true);
      props.onSignedOut?.();
    } catch {
      Dialog.alert("Could not sign out", "The website session could not be cleared. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const openSignIn = async (embedded = false) => {
    setBusy(true);
    try {
      const result = await signIn(origin, embedded);
      if (result === "ready") props.onSignedIn?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel="Environment sign-in options"
      title="Environment sign-in"
      actions={[
        {
          id: "signin",
          title: "Sign in",
          image: "person.crop.circle",
          attributes: { disabled: busy },
        },
        {
          id: "embedded",
          title: "Use in-app sign-in",
          image: "globe",
          attributes: { disabled: busy },
        },
        {
          id: "signout",
          title: "Sign out",
          image: "rectangle.portrait.and.arrow.right",
          attributes: { destructive: true, disabled: busy },
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (busy) return;
        if (nativeEvent.event === "signin") void openSignIn();
        if (nativeEvent.event === "embedded") void openSignIn(true);
        if (nativeEvent.event === "signout")
          Dialog.confirm({
            title: "Sign out of environment?",
            message:
              "This turns off the connection and clears its sign-in session. Other environments on the same domain may also need to sign in again. Your T3 pairing is kept.",
            confirmText: "Sign out",
            destructive: true,
            onConfirm: () => void clearSession(),
          });
      }}
    >
      <ListRowLayout
        label="Environment sign-in"
        icon="globe"
        disabled={busy}
        accessory={
          <SymbolView
            name="ellipsis"
            size={18}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        }
      />
    </Menu>
  );
}
