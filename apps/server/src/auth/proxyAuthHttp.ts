import { EnvironmentHttpApi, ProxyAuthState } from "@t3tools/contracts";
import { DpopPublicJwk } from "@t3tools/shared/dpopCommon";
import * as ByteSize from "effect/ByteSize";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as ProxyAuth from "./ProxyAuth.ts";
import * as ProxyAuthGateway from "./ProxyAuthGateway.ts";
import { renderErrorPage } from "./mcpOAuthHtml.ts";

const BROWSER_COOKIE = "__Secure-t3_proxy_signin";
const PAGE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
  // Safari sends Origin: null for form POSTs under no-referrer; keep same-origin approval verifiable.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const callbackHeaders = (redirectUri: string) => ({
  ...PAGE_HEADERS,
  // Form navigation policies also cover redirects to the native app callback.
  "content-security-policy": PAGE_HEADERS["content-security-policy"].replace(
    "form-action 'self';",
    `form-action 'self' ${new URL(redirectUri).protocol};`,
  ),
});
// Bind the public origin to the native request and browser approval, not a rewritten backend Host.
const AuthorizationParams = Schema.Struct({
  origin: Schema.String,
  state: ProxyAuthState,
  redirect_uri: Schema.String,
  public_key: Schema.String,
});
const DecisionParams = Schema.Struct({ request_id: ProxyAuthState, origin: Schema.String });
const decodeAuthorization = Schema.decodeUnknownSync(AuthorizationParams);
const decodePublicKey = Schema.decodeUnknownSync(Schema.fromJsonString(DpopPublicJwk));
const escape = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? "",
  );
const errorPage = (message: string, status = 400) =>
  HttpServerResponse.text(
    renderErrorPage(message, "Close this page and start sign-in again in T3 Code."),
    {
      status,
      contentType: "text/html; charset=utf-8",
      headers: PAGE_HEADERS,
    },
  );

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "proxyAuth",
  Effect.fnUntraced(function* (handlers) {
    const auth = yield* ProxyAuth.ProxyAuth;
    const gateway = yield* ProxyAuthGateway.ProxyAuthGateway;
    return handlers
      .handleRaw("authorize", ({ request }) =>
        Effect.gen(function* () {
          const bootstrap = yield* gateway.resolve(request.headers).pipe(Effect.result);
          if (Result.isFailure(bootstrap)) return errorPage(bootstrap.failure.message, 503);
          if (bootstrap.success === null)
            return errorPage("This gateway does not yet support native sign-in handoff.", 501);
          const parsed = Result.try(() => {
            const url = new URL(request.url, "https://localhost");
            const params = decodeAuthorization(Object.fromEntries(url.searchParams));
            if (params.public_key.length > 1024) throw new Error();
            return {
              origin: params.origin,
              state: params.state,
              redirectUri: params.redirect_uri,
              publicKey: decodePublicKey(
                Result.getOrThrow(Base64Url.decodeString(params.public_key)),
              ),
            };
          });
          if (Result.isFailure(parsed)) return errorPage("Invalid proxy sign-in request.");
          const begun = yield* auth.begin(parsed.success).pipe(Effect.result);
          if (Result.isFailure(begun)) return errorPage(begun.failure.message);
          const { requestId, browserSecret } = begun.success;
          const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect T3 Code</title><style>:root{color-scheme:light dark;font-family:system-ui}body{max-width:28rem;margin:15vh auto;padding:1.5rem}button{font:inherit;padding:.7rem 1rem}</style><h1>Connect T3 Code?</h1><p>Allow the app on your device to access <strong>${escape(parsed.success.origin)}</strong> through your gateway?</p><p>Continue only if you started sign-in in T3 Code. Your T3 pairing and permissions are unchanged.</p><form method="post" action="/oauth/proxy/approve"><input type="hidden" name="request_id" value="${escape(requestId)}"><input type="hidden" name="origin" value="${escape(parsed.success.origin)}"><button type="submit">Continue to T3 Code</button></form><p>To cancel, close this page.</p></html>`;
          return yield* HttpServerResponse.text(html, {
            contentType: "text/html; charset=utf-8",
            headers: callbackHeaders(parsed.success.redirectUri),
          }).pipe(
            HttpServerResponse.setCookie(BROWSER_COOKIE, Redacted.value(browserSecret), {
              httpOnly: true,
              secure: true,
              sameSite: "strict",
              path: "/oauth/proxy",
              maxAge: Duration.minutes(5),
            }),
            Effect.orDie,
          );
        }),
      )
      .handleRaw("approve", ({ request }) =>
        Effect.gen(function* () {
          const secret = request.cookies[BROWSER_COOKIE];
          const bootstrap = yield* gateway.resolve(request.headers).pipe(Effect.result);
          if (Result.isFailure(bootstrap)) return errorPage(bootstrap.failure.message, 503);
          const credential = bootstrap.success;
          if (!secret || credential === null)
            return errorPage("Proxy sign-in expired. Start again.", 403);
          const params = yield* HttpServerRequest.schemaBodyUrlParams(DecisionParams).pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(2048)),
            Effect.result,
          );
          if (Result.isFailure(params)) return errorPage("Invalid proxy approval.");
          if (request.headers.origin !== params.success.origin)
            return errorPage("Proxy approval must come from this environment.", 403);
          const approved = yield* auth
            .approve({
              requestId: params.success.request_id,
              origin: params.success.origin,
              browserSecret: Redacted.make(secret),
              credential,
            })
            .pipe(Effect.result);
          if (Result.isFailure(approved)) return errorPage(approved.failure.message);
          return yield* HttpServerResponse.redirect(approved.success, {
            status: 303,
            headers: callbackHeaders(approved.success),
          }).pipe(
            HttpServerResponse.setCookie(BROWSER_COOKIE, "", {
              httpOnly: true,
              secure: true,
              sameSite: "strict",
              path: "/oauth/proxy",
              maxAge: Duration.seconds(0),
            }),
            Effect.orDie,
          );
        }),
      );
  }),
);
