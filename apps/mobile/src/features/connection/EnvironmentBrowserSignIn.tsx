import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { registerProxyAuthRecovery } from "./proxyAuthRecovery";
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
import { fetch as nativeFetch } from "expo/fetch";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SymbolView } from "../../components/ui/AppSymbol";
import { browserSessionOrigin, checkBrowserSession } from "./browserSession";

const session = requireNativeModule<{
  updateBrowserSession(origin: string, clear: boolean): Promise<void>;
}>("T3NativeControls");

const supported = Platform.OS === "ios";

type SignInResult = "ready" | "cancelled";
const BrowserSessionContext = createContext<{
  ensureSession: (address: string) => Promise<SignInResult>;
  signIn: (origin: string) => Promise<SignInResult>;
  knownOrigins: ReadonlySet<string>;
  remember: (origin: string) => void;
} | null>(null);

async function check(
  origin: string,
  signal?: AbortSignal,
  credentials: "include" | "omit" = "include",
  resolve?: MessageResolver,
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
      ...(resolve === undefined ? {} : { resolve }),
      synchronizeCookies: (url) => session.updateBrowserSession(url, false),
      fetch: nativeFetch,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

export function useReconnectWithBrowserSession() {
  const { ensureSession } = useEnvironmentBrowserSession();
  const gt = useGT();
  const m = useMessages();
  const pending = useRef(false);
  const [checkingSession, setCheckingSession] = useState(false);

  const reconnect = async (address: string | null, onReady: () => void) => {
    if (pending.current) return;
    if (address === null) {
      onReady();
      return;
    }

    pending.current = true;
    setCheckingSession(true);
    await ensureSession(address)
      .then((result) => {
        if (result === "ready") onReady();
      })
      .catch((error: unknown) => {
        Dialog.alert(
          gt`Could not reconnect`,
          errorDisplayMessage(error, m) ?? gt`Check the environment and try again.`,
        );
      })
      .finally(() => {
        pending.current = false;
        setCheckingSession(false);
      });
  };

  return { checkingSession, reconnect };
}

interface PendingSignIn {
  readonly id: number;
  readonly origin: string;
  readonly resolve: Array<(result: SignInResult) => void>;
}

export function EnvironmentBrowserSessionProvider(props: {
  readonly children: ReactNode;
  readonly onRecovered?: (origin: string) => void;
}) {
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

  const signIn = (address: string): Promise<SignInResult> => {
    const target = browserSessionOrigin(address);
    if (!mounted.current || !supported || target === null) return Promise.resolve("cancelled");
    const active = pending.current;
    if (active) {
      return active.origin === target
        ? new Promise((resolve) => active.resolve.push(resolve))
        : Promise.resolve("cancelled");
    }
    return new Promise((resolve) => {
      const next = { id: nextId.current++, origin: target, resolve: [resolve] };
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
    const result = await signIn(origin);
    if (result === "ready" && mounted.current) props.onRecovered?.(origin);
    return result;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connection discovery requests foreground sign-in after cookie expiry
  useEffect(() => registerProxyAuthRecovery((origin) => recoverSession(origin)), []);

  const ensureSession = async (address: string): Promise<SignInResult> => {
    const target = browserSessionOrigin(address);
    if (!supported || target === null) return "ready";
    const result = await check(target);
    if (!mounted.current) return "cancelled";
    // Pairing and reconnect own network errors and protocol compatibility checks.
    if (result.kind !== "sign-in-required") return "ready";
    remember(target);
    return signIn(target);
  };

  return (
    <BrowserSessionContext value={{ ensureSession, signIn, knownOrigins, remember }}>
      {props.children}
      {request ? (
        <BrowserSignInSheet
          key={request.id}
          origin={request.origin}
          onFinish={(result) => finish(request, result)}
        />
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
  const gt = useGT();
  const m = useMessages();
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
    const result = await check(props.origin, controller.signal, "include", m);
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
        gt`Complete the website's sign-in below. We'll continue automatically when it finishes.`,
      );
    }
  };

  return (
    <Sheet title={gt`Sign in to environment`} onClose={close}>
      <View className="flex-1">
        <View className="gap-2 px-4 pb-3 pt-16">
          <AppText selectable>{props.origin}</AppText>
          <AppText>
            <T>Sign in below. The connection will continue automatically.</T>
          </AppText>
          {error ? <ErrorBanner message={error} /> : null}
          <Button label={gt`Check sign-in`} loading={busy} onPress={() => void verify(true)} />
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
            setError(gt`The sign-in page could not load. Check your connection and retry.`)
          }
          style={{ flex: 1 }}
        />
      </View>
    </Sheet>
  );
}

export function EnvironmentBrowserSignIn(props: {
  readonly address: string;
  readonly connectionFailed?: boolean;
  readonly onSignedIn?: () => void;
  readonly onSignedOut?: () => void;
}) {
  const { signIn, knownOrigins, remember } = useEnvironmentBrowserSession();
  const origin = browserSessionOrigin(props.address);
  const gt = useGT();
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

  if (origin === null || !supported || (!known && !props.connectionFailed)) return null;

  const clearSession = async () => {
    setBusy(true);
    await Promise.resolve()
      .then(() => session.updateBrowserSession(origin, true))
      .then(() => props.onSignedOut?.())
      .catch(() => {
        Dialog.alert(
          gt`Could not sign out`,
          gt`The website session could not be cleared. Try again.`,
        );
      })
      .finally(() => setBusy(false));
  };

  const openSignIn = async () => {
    setBusy(true);
    await Promise.resolve()
      .then(() => signIn(origin))
      .then((result) => {
        if (result === "ready") props.onSignedIn?.();
      })
      .finally(() => setBusy(false));
  };

  if (!known) {
    return (
      <Button label={gt`Sign in to environment`} loading={busy} onPress={() => void openSignIn()} />
    );
  }

  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`Environment sign-in options`}
      title={gt`Environment sign-in`}
      actions={[
        {
          id: "signin",
          title: gt`Sign in`,
          image: "person.crop.circle",
          attributes: { disabled: busy },
        },
        {
          id: "signout",
          title: gt`Sign out`,
          image: "rectangle.portrait.and.arrow.right",
          attributes: { destructive: true, disabled: busy },
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (busy) return;
        if (nativeEvent.event === "signin") void openSignIn();
        if (nativeEvent.event === "signout")
          Dialog.confirm({
            title: gt`Sign out of environment?`,
            message: gt`This turns off the connection and clears its sign-in session. Other environments on the same domain may also need to sign in again. Your T3 pairing is kept.`,
            confirmText: gt`Sign out`,
            destructive: true,
            onConfirm: () => void clearSession(),
          });
      }}
    >
      <ListRowLayout
        label={gt`Environment sign-in`}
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
