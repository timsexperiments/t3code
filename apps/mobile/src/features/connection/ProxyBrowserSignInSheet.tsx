import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";
import * as Linking from "expo-linking";

import { Sheet } from "../../components/ui/Sheet";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { signInToProxy } from "./proxyAuthSession";

export function ProxyBrowserSignInSheet(props: {
  readonly origin: string;
  readonly verify: () => Promise<boolean>;
  readonly onFinish: (result: "ready" | "cancelled") => void;
  readonly onEmbedded: () => void;
}) {
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const closed = useRef(false);
  const running = useRef(false);
  const [recovering, setRecovering] = useState(false);
  const open = async () => {
    if (closed.current || running.current) return;
    running.current = true;
    try {
      const result = await signInToProxy({
        address: props.origin,
        callbackUrl: Linking.createURL("proxy-auth/callback"),
        isCurrent: () => !closed.current,
      });
      if (closed.current) return;
      if (result.kind === "cancelled") {
        props.onFinish("cancelled");
        return;
      }
      const ready = await props.verify();
      if (closed.current) return;
      if (ready) props.onFinish("ready");
      else {
        setRecovering(true);
        setError(
          "The gateway has not allowed this connection yet. Sign in again or check its access policy.",
        );
      }
    } catch {
      if (!closed.current) {
        setRecovering(true);
        setError(
          "Sign-in could not complete. Check that this environment is running an updated T3 Code server, then try again.",
        );
      }
    } finally {
      running.current = false;
      if (!closed.current) setBusy(false);
    }
  };
  const start = useEffectEvent(open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ignores browser completion after the native sign-in sheet unmounts
  useEffect(() => {
    closed.current = false;
    // oxlint-disable-next-line react/set-state-in-effect -- browser completion updates recovery UI asynchronously
    void start();
    return () => {
      closed.current = true;
    };
  }, []);
  if (!recovering) return null;
  return (
    <Sheet
      title="Sign in to environment"
      onClose={() => {
        closed.current = true;
        props.onFinish("cancelled");
      }}
    >
      <View className="gap-3 px-4 pb-6 pt-16">
        <AppText selectable>{props.origin}</AppText>
        <AppText>
          Finish signing in in your browser. This connection will continue automatically.
        </AppText>
        {error ? <ErrorBanner message={error} /> : null}
        <Button
          label="Open browser"
          loading={busy}
          onPress={() => {
            setBusy(true);
            setError(null);
            void open();
          }}
        />
        {!busy ? <Button label="Use in-app sign-in" onPress={props.onEmbedded} /> : null}
      </View>
    </Sheet>
  );
}
