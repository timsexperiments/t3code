import { p256 } from "@noble/curves/nist";
import { proxyAuthPublicKey } from "@t3tools/shared/proxyAuthHandoff";
import * as Base64Url from "effect/encoding/Base64Url";
import { requireNativeModule } from "expo";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import { getRandomBytes } from "expo-crypto";
import { openAuthSessionAsync } from "expo-web-browser";

import { browserSessionOrigin } from "./browserSession";
import { openProxyAuthHandoff } from "./proxyAuthCrypto";
import { signInToEntraProxy } from "./entraProxySession";
import { saveProxySession, clearProxySession } from "./proxyAuthStore";
import { clearProxyTransport } from "./proxyAuthNetwork";

const native = requireNativeModule<{
  updateBrowserSession(origin: string, clear: boolean): Promise<void>;
  installProxyAccessCookie(origin: string, token: string, expiresAt: number): Promise<void>;
}>("T3NativeControls");
const readExpiry = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ exp: Schema.Number })),
);

/** Does not create a T3 session. Callers must still use the existing pairing/connection flow. */
export async function signInToProxy(input: {
  readonly address: string;
  readonly callbackUrl: string;
  readonly isCurrent?: () => boolean;
}) {
  const origin = browserSessionOrigin(input.address);
  if (origin === null) throw new Error("Proxy sign-in requires an HTTPS environment.");
  const state = Base64Url.encode(getRandomBytes(32));
  let privateKey: Uint8Array;
  do {
    privateKey = getRandomBytes(32);
  } while (!p256.utils.isValidPrivateKey(privateKey));
  try {
    const authorize = new URL("/oauth/proxy/authorize", origin);
    authorize.searchParams.set("origin", origin);
    authorize.searchParams.set("state", state);
    authorize.searchParams.set(
      "public_key",
      Base64Url.encode(JSON.stringify(proxyAuthPublicKey(privateKey))),
    );
    authorize.searchParams.set("redirect_uri", input.callbackUrl);
    const result = await openAuthSessionAsync(authorize.href, input.callbackUrl);
    if (input.isCurrent?.() === false) return { kind: "cancelled" } as const;
    if (result.type !== "success") return { kind: "cancelled" } as const;
    const returned = new URL(result.url);
    const expected = new URL(input.callbackUrl);
    if (
      returned.protocol !== expected.protocol ||
      returned.host !== expected.host ||
      returned.pathname !== expected.pathname ||
      returned.search !== expected.search
    ) {
      throw new Error("Proxy sign-in returned to an unexpected callback.");
    }
    const response = new URLSearchParams(returned.hash.slice(1));
    const envelope = response.get("response");
    if (!envelope) throw new Error("Proxy sign-in did not return a response.");
    const payload = await openProxyAuthHandoff({
      compactJwe: envelope,
      privateKey,
      origin,
      state,
      now: Date.now(),
    });
    privateKey.fill(0);
    if (payload.credential.kind === "cloudflare-access") {
      const body = payload.credential.token.split(".")[1];
      if (!body) throw new Error("The gateway returned an invalid session.");
      let expiresAt: number;
      try {
        expiresAt = readExpiry(Result.getOrThrow(Base64Url.decodeString(body))).exp * 1000;
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new Error();
      } catch {
        throw new Error("The gateway session is invalid or expired. Sign in again.");
      }
      if (input.isCurrent?.() === false) return { kind: "cancelled" } as const;
      await clearProxySession(origin);
      await clearProxyTransport(origin);
      await native.installProxyAccessCookie(origin, payload.credential.token, expiresAt);
    } else {
      const signedIn = await signInToEntraProxy({
        origin,
        configuration: payload.credential.configuration,
        sessionCookieName: payload.credential.sessionCookieName,
        callbackUrl: input.callbackUrl,
      });
      if (signedIn.kind === "cancelled") return signedIn;
      if (input.isCurrent?.() === false) return { kind: "cancelled" } as const;
      await clearProxyTransport(origin);
      await native.updateBrowserSession(origin, true);
      await saveProxySession(signedIn.session);
    }
    return { kind: "ready" } as const;
  } finally {
    privateKey.fill(0);
  }
}
