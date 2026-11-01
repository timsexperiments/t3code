import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Platform, View } from "react-native";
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
import { loadPreferences, updatePreferences } from "../../persistence/imperative";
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
      fetch,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

interface PendingSignIn {
  readonly id: number;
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
    void updatePreferences((current) => ({
      environmentBrowserSignInOrigins: [
        ...new Set([...(current.environmentBrowserSignInOrigins ?? []), origin]),
      ],
    })).catch(() => undefined);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the per-host website sign-in hint from device preferences
  useEffect(() => {
    let active = true;
    void loadPreferences()
      .then((preferences) => {
        if (active)
          setKnownOrigins(
            (current) =>
              new Set([...current, ...(preferences.environmentBrowserSignInOrigins ?? [])]),
          );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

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

  const ensureSession = async (address: string): Promise<SignInResult> => {
    const target = browserSessionOrigin(address);
    if (!supported || target === null) return "ready";
    const result = await check(target);
    if (!mounted.current) return "cancelled";
    if (result.kind === "ready") return "ready";
    if (result.kind === "unavailable") throw new Error(result.message);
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

// Detect older saved connections too, without clearing the user's existing session.
export function useDetectEnvironmentBrowserSignIn(address: string | null) {
  const { knownOrigins, remember } = useEnvironmentBrowserSession();
  const origin = address === null ? null : browserSessionOrigin(address);
  const known = origin !== null && knownOrigins.has(origin);
  const rememberDetectedOrigin = useEffectEvent(remember);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks an expanded saved host anonymously so pre-existing cookies do not hide its sign-in controls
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
}

export function EnvironmentBrowserSignIn(props: {
  readonly address: string;
  readonly recovery?: boolean;
  readonly onSignedIn?: () => void;
  readonly onSignedOut?: () => void;
}) {
  const { signIn, knownOrigins } = useEnvironmentBrowserSession();
  const origin = browserSessionOrigin(props.address);
  const [busy, setBusy] = useState(false);
  if (origin === null || !supported || (!props.recovery && !knownOrigins.has(origin))) return null;

  const clearSession = async () => {
    setBusy(true);
    try {
      await session.updateBrowserSession(origin, true);
      props.onSignedOut?.();
    } catch {
      Dialog.alert("Could not sign out", "The website session could not be cleared. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const openSignIn = async () => {
    setBusy(true);
    try {
      const result = await signIn(origin);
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
          id: "signout",
          title: "Sign out",
          image: "rectangle.portrait.and.arrow.right",
          attributes: { destructive: true, disabled: busy },
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (busy) return;
        if (nativeEvent.event === "signin") void openSignIn();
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
