import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi, type ProxyAuthEntraConfiguration } from "@t3tools/contracts";
import { proxyAuthPublicKey } from "@t3tools/shared/proxyAuthHandoff";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Base64Url from "effect/encoding/Base64Url";
import { compactDecrypt, importJWK } from "jose";

import * as ProxyAuth from "./ProxyAuth.ts";
import * as ProxyAuthHttp from "./proxyAuthHttp.ts";
import { ProxyAuthGateway, proxyAuthBootstrap } from "./ProxyAuthGateway.ts";

class ProxyTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.proxyAuth) {}
const routes = (entra: ProxyAuthEntraConfiguration | null) =>
  HttpApiBuilder.layer(ProxyTestApi).pipe(
    Layer.provide(
      ProxyAuthHttp.layer.pipe(
        Layer.provide(ProxyAuth.layer),
        Layer.provide(
          Layer.succeed(ProxyAuthGateway, {
            resolve: (headers) =>
              Effect.succeed(
                proxyAuthBootstrap({
                  cloudflareAssertion: headers["cf-access-jwt-assertion"],
                  entra,
                  sessionCookieName: "t3_session_test",
                }),
              ),
          }),
        ),
      ),
    ),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );
const origin = "https://environment.example.test";
const state = Base64Url.encode(new Uint8Array(32).fill(7));
const url = new URL("/oauth/proxy/authorize", origin);
url.search = new URLSearchParams({
  origin,
  state,
  redirect_uri: "t3code://proxy-auth/callback",
  public_key: Base64Url.encode(JSON.stringify(proxyAuthPublicKey(new Uint8Array(32).fill(1)))),
}).toString();
const request = (address: string, init?: RequestInit) =>
  new Request(address, {
    ...init,
    headers: {
      host: "environment.example.test",
      "x-forwarded-proto": "https",
      "cf-access-jwt-assertion": "gateway-secret",
      ...init?.headers,
    },
  });
type Handler = (request: Request) => Effect.Effect<Response>;
const withHandler = <A, E>(
  use: (handler: Handler) => Effect.Effect<A, E>,
  entra: ProxyAuthEntraConfiguration | null = null,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes(entra), { disableLogger: true })),
    (web) => use((request) => Effect.promise(() => web.handler(request, Context.empty()))),
    (web) => Effect.promise(() => web.dispose()),
  );
const begin = (handler: Handler, headers?: Record<string, string>) =>
  Effect.gen(function* () {
    const response = yield* handler(request(url.href, headers ? { headers } : undefined));
    expect(response.status).toBe(200);
    const html = yield* Effect.promise(() => response.text());
    const requestId = html.match(/name="request_id" value="([A-Za-z0-9_-]+)"/)?.[1];
    if (!requestId) throw new Error("Approval form missing");
    const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie) throw new Error("Browser binding cookie missing");
    return { response, html, requestId, cookie };
  });
const approve = (input: { requestId: string; cookie?: string; origin?: string }) =>
  request(`${origin}/oauth/proxy/approve`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: input.origin ?? origin,
      ...(input.cookie ? { cookie: input.cookie } : {}),
    },
    body: new URLSearchParams({ request_id: input.requestId, origin }),
  });

it.effect("requires explicit browser approval and returns only encrypted credentials", () =>
  withHandler((handler) =>
    Effect.gen(function* () {
      const pending = yield* begin(handler);
      expect(pending.html).toContain("Continue to T3 Code");
      expect(pending.html).not.toContain("gateway-secret");
      expect(pending.response.headers.get("location")).toBeNull();
      expect(pending.response.headers.get("cache-control")).toBe("no-store");
      expect(pending.response.headers.get("referrer-policy")).toBe("same-origin");
      expect(pending.response.headers.get("content-security-policy")).toContain(
        "form-action 'self' t3code:",
      );
      expect(pending.response.headers.get("set-cookie")).toContain("HttpOnly");
      expect(pending.response.headers.get("set-cookie")).toContain("Secure");
      const response = yield* handler(approve(pending));
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toMatch(
        /^t3code:\/\/proxy-auth\/callback#response=/,
      );
      expect(response.headers.get("location")).not.toContain("gateway-secret");
      const replay = yield* handler(approve(pending));
      expect(replay.status).toBe(400);
    }),
  ),
);

it.effect("rejects cross-origin approval and a missing browser cookie", () =>
  withHandler((handler) =>
    Effect.gen(function* () {
      const pending = yield* begin(handler);
      const crossOrigin = yield* handler(
        approve({ ...pending, origin: "https://attacker.example.test" }),
      );
      expect(crossOrigin.status).toBe(403);
      const opaqueOrigin = yield* handler(approve({ ...pending, origin: "null" }));
      expect(opaqueOrigin.status).toBe(403);
      const noCookie = yield* handler(approve({ requestId: pending.requestId }));
      expect(noCookie.status).toBe(403);
      const valid = yield* handler(approve(pending));
      expect(valid.status).toBe(303);
    }),
  ),
);

it.effect("never redirects an invalid client callback", () =>
  withHandler((handler) =>
    Effect.gen(function* () {
      const invalid = new URL(url);
      invalid.searchParams.set("redirect_uri", "https://attacker.example.test/collect");
      const response = yield* handler(request(invalid.href));
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
    }),
  ),
);

it.effect("keeps the public origin bound when a proxy rewrites backend Host and scheme", () =>
  withHandler((handler) =>
    Effect.gen(function* () {
      const pending = yield* begin(handler, {
        host: "internal-server:14599",
        "x-forwarded-proto": "http",
      });
      expect(pending.html).toContain(origin);
      expect(pending.html).not.toContain("internal-server");
      const decision = approve(pending);
      decision.headers.set("host", "internal-server:14599");
      decision.headers.set("x-forwarded-proto", "http");
      const response = yield* handler(decision);
      expect(response.status).toBe(303);
    }),
  ),
);

it.effect("cannot approve a declared foreign origin from the environment's browser page", () =>
  withHandler((handler) =>
    Effect.gen(function* () {
      const foreign = new URL(url);
      foreign.searchParams.set("origin", "https://attacker.example.test");
      const response = yield* handler(request(foreign.href));
      expect(response.status).toBe(200);
      const html = yield* Effect.promise(() => response.text());
      const requestId = html.match(/name="request_id" value="([A-Za-z0-9_-]+)"/)?.[1];
      const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
      if (!requestId || !cookie) throw new Error("Browser-bound approval missing");
      const decision = approve({ requestId, cookie });
      decision.headers.set("origin", origin);
      const forged = yield* handler(decision);
      // Matching the real browser Origin to a forged form field still cannot change the pending origin.
      expect(forged.status).toBe(400);
      const browserForm = request(`${origin}/oauth/proxy/approve`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin, cookie },
        body: new URLSearchParams({
          request_id: requestId,
          origin: "https://attacker.example.test",
        }),
      });
      expect((yield* handler(browserForm)).status).toBe(403);
    }),
  ),
);

it.effect("reports unsupported gateways without issuing a handoff", () =>
  withHandler((handler) =>
    Effect.gen(function* () {
      const response = yield* handler(
        request(url.href, { headers: { "cf-access-jwt-assertion": "" } }),
      );
      expect(response.status).toBe(501);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("location")).toBeNull();
    }),
  ),
);

it.effect(
  "hands configured Entra registration back through the same browser-bound encrypted approval",
  () => {
    const configuration: ProxyAuthEntraConfiguration = {
      kind: "entra-application-proxy",
      tenantId: "11111111-1111-4111-8111-111111111111",
      clientId: "22222222-2222-4222-8222-222222222222",
      scope: "api://proxy-resource/user_impersonation",
    };
    return withHandler(
      (handler) =>
        Effect.gen(function* () {
          const pending = yield* begin(handler, { "cf-access-jwt-assertion": "" });
          const decision = approve(pending);
          decision.headers.delete("cf-access-jwt-assertion");
          const response = yield* handler(decision);
          expect(response.status).toBe(303);
          const location = response.headers.get("location");
          if (!location) throw new Error("Native callback missing");
          const envelope = new URLSearchParams(new URL(location).hash.slice(1)).get("response");
          if (!envelope) throw new Error("Encrypted handoff missing");
          const privateKey = new Uint8Array(32).fill(1);
          const key = yield* Effect.promise(() =>
            importJWK(
              {
                ...proxyAuthPublicKey(privateKey),
                d: Base64Url.encode(privateKey),
              },
              "ECDH-ES",
            ),
          );
          const opened = yield* Effect.promise(() => compactDecrypt(envelope, key));
          expect(JSON.parse(new TextDecoder().decode(opened.plaintext))).toMatchObject({
            origin,
            state,
            credential: {
              kind: "entra-configuration",
              configuration,
              sessionCookieName: "t3_session_test",
            },
          });
          expect(response.headers.get("set-cookie")).not.toContain("t3_session_test");
          expect(pending.html).not.toContain(configuration.clientId);
        }),
      configuration,
    );
  },
);
