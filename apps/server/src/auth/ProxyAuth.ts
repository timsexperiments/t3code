import { ProxyAuthState, type ProxyAuthHandoffPayload } from "@t3tools/contracts";
import { DpopPublicJwk } from "@t3tools/shared/dpopCommon";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";

import { sealProxyAuthHandoff } from "./proxyAuthHandoff.ts";
import { timingSafeEqualBase64Url } from "./utils.ts";

const MAX_PENDING = 64;
const APPROVAL_TTL_MS = 5 * 60_000;
const CALLBACK_SCHEMES = new Set(["t3code:", "t3code-dev:", "t3code-preview:"]);
const isState = Schema.is(ProxyAuthState);
const isPublicKey = Schema.is(DpopPublicJwk);

export class ProxyAuthError extends Schema.TaggedError<ProxyAuthError>()("ProxyAuthError", {
  message: Schema.String,
}) {}

interface Authorization {
  readonly origin: string;
  readonly state: string;
  readonly redirectUri: string;
  readonly publicKey: DpopPublicJwk;
}
interface PendingApproval extends Authorization {
  readonly browserSecret: Redacted.Redacted<string>;
  readonly expiresAt: number;
}

type GatewayCredential = ProxyAuthHandoffPayload["credential"];

export class ProxyAuth extends Context.Service<
  ProxyAuth,
  {
    readonly begin: (input: Authorization) => Effect.Effect<
      {
        readonly requestId: string;
        readonly browserSecret: Redacted.Redacted<string>;
      },
      ProxyAuthError
    >;
    readonly approve: (input: {
      readonly requestId: string;
      readonly origin: string;
      readonly browserSecret: Redacted.Redacted<string>;
      readonly credential: Redacted.Redacted<GatewayCredential>;
    }) => Effect.Effect<string, ProxyAuthError>;
  }
>()("t3/auth/ProxyAuth") {}

const make = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const randomBytes = crypto
    .randomBytes(32)
    .pipe(
      Effect.mapError(
        () => new ProxyAuthError({ message: "Could not start proxy sign-in. Try again." }),
      ),
    );
  const pending = yield* Ref.make<ReadonlyMap<string, PendingApproval>>(new Map());
  const begin: ProxyAuth["Service"]["begin"] = Effect.fn("ProxyAuth.begin")(function* (input) {
    const valid = (() => {
      try {
        const origin = new URL(input.origin);
        const callback = new URL(input.redirectUri);
        return (
          origin.protocol === "https:" &&
          origin.origin === input.origin &&
          CALLBACK_SCHEMES.has(callback.protocol) &&
          callback.host === "proxy-auth" &&
          callback.pathname === "/callback" &&
          !callback.username &&
          !callback.password &&
          !callback.search &&
          !callback.hash &&
          isState(input.state) &&
          isPublicKey(input.publicKey)
        );
      } catch {
        return false;
      }
    })();
    if (!valid) return yield* new ProxyAuthError({ message: "Invalid proxy sign-in request." });
    const now = yield* Clock.currentTimeMillis;
    const requestId = Base64Url.encode(yield* randomBytes);
    const browserSecret = Redacted.make(Base64Url.encode(yield* randomBytes));
    const accepted = yield* Ref.modify(pending, (current) => {
      const next = new Map([...current].filter(([, request]) => request.expiresAt > now));
      if (next.size >= MAX_PENDING) return [false, next];
      const { kty, crv, x, y } = input.publicKey;
      next.set(requestId, {
        ...input,
        publicKey: { kty, crv, x, y },
        browserSecret,
        expiresAt: now + APPROVAL_TTL_MS,
      });
      return [true, next];
    });
    if (!accepted)
      return yield* new ProxyAuthError({
        message: "Too many pending sign-ins. Try again shortly.",
      });
    return { requestId, browserSecret };
  });
  const approve: ProxyAuth["Service"]["approve"] = Effect.fn("ProxyAuth.approve")(
    function* (input) {
      const now = yield* Clock.currentTimeMillis;
      // Consume before encrypting, so concurrent approvals cannot reuse the same request.
      const request = yield* Ref.modify(pending, (current) => {
        const entry = current.get(input.requestId);
        if (
          !entry ||
          entry.expiresAt <= now ||
          entry.origin !== input.origin ||
          !timingSafeEqualBase64Url(
            Redacted.value(entry.browserSecret),
            Redacted.value(input.browserSecret),
          )
        ) {
          return [undefined, current];
        }
        const next = new Map(current);
        next.delete(input.requestId);
        return [entry, next];
      });
      if (!request)
        return yield* new ProxyAuthError({
          message: "Proxy sign-in expired or was already completed. Start again.",
        });
      const credential = Redacted.value(input.credential);
      if (
        credential.kind === "cloudflare-access" &&
        (!credential.token || credential.token.length > 16_384 || /[\r\n]/u.test(credential.token))
      ) {
        return yield* new ProxyAuthError({
          message: "The gateway did not provide a usable credential.",
        });
      }
      const response = yield* Effect.tryPromise({
        try: () =>
          sealProxyAuthHandoff({
            publicKey: request.publicKey,
            payload: {
              version: 1,
              origin: request.origin,
              state: request.state,
              expiresAt: now + 60_000,
              credential,
            },
          }),
        catch: () =>
          new ProxyAuthError({ message: "Could not complete proxy sign-in. Start again." }),
      });
      const redirect = new URL(request.redirectUri);
      redirect.hash = new URLSearchParams({ response }).toString();
      return redirect.href;
    },
  );
  return ProxyAuth.of({ begin, approve });
});

export const layer = Layer.effect(ProxyAuth, make);
