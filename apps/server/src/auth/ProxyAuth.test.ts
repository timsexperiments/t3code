import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Duration from "effect/Duration";
import * as Base64Url from "effect/encoding/Base64Url";
import { proxyAuthPublicKey } from "@t3tools/shared/proxyAuthHandoff";

import * as ProxyAuth from "./ProxyAuth.ts";

const authorization = {
  origin: "https://host.example.test",
  state: Base64Url.encode(new Uint8Array(32).fill(7)),
  redirectUri: "t3code://proxy-auth/callback",
  publicKey: proxyAuthPublicKey(new Uint8Array(32).fill(1)),
};
const credential = Redacted.make({ kind: "cloudflare-access" as const, token: "gateway-secret" });

it.effect("requires the browser binding and consumes approval exactly once", () =>
  Effect.gen(function* () {
    const auth = yield* ProxyAuth.ProxyAuth;
    const pending = yield* auth.begin(authorization);
    const input = { ...pending, origin: authorization.origin, credential };
    const wrongBrowser = yield* auth
      .approve({ ...input, browserSecret: Redacted.make("different-browser") })
      .pipe(Effect.flip);
    expect(wrongBrowser.message).toContain("expired or was already completed");
    const callback = yield* auth.approve(input);
    expect(callback).toMatch(/^t3code:\/\/proxy-auth\/callback#response=/);
    expect(callback).not.toContain("gateway-secret");
    const replay = yield* auth.approve(input).pipe(Effect.flip);
    expect(replay.message).toContain("expired or was already completed");
  }).pipe(Effect.provide(ProxyAuth.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect("does not let a different environment approve a pending request", () =>
  Effect.gen(function* () {
    const auth = yield* ProxyAuth.ProxyAuth;
    const pending = yield* auth.begin(authorization);
    yield* auth
      .approve({ ...pending, origin: "https://other.example.test", credential })
      .pipe(Effect.flip);
    const callback = yield* auth.approve({ ...pending, origin: authorization.origin, credential });
    expect(callback).toContain("response=");
  }).pipe(Effect.provide(ProxyAuth.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect("expires approvals without consuming a T3 pairing credential", () =>
  Effect.gen(function* () {
    const auth = yield* ProxyAuth.ProxyAuth;
    const pending = yield* auth.begin(authorization);
    yield* TestClock.adjust(Duration.minutes(5));
    const error = yield* auth
      .approve({ ...pending, origin: authorization.origin, credential })
      .pipe(Effect.flip);
    expect(error.message).toContain("expired or was already completed");
  }).pipe(Effect.provide(ProxyAuth.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect.each([
  { redirectUri: "https://attacker.example.test/steal" },
  { redirectUri: "another-app://proxy-auth/callback" },
  { redirectUri: "t3code://proxy-auth/callback?other=1" },
  { redirectUri: "t3code://proxy-auth/callback#other" },
  { redirectUri: "t3code://user@proxy-auth/callback" },
  { origin: "http://host.example.test" },
  { origin: `${authorization.origin}/path` },
  { state: "not-random" },
])("rejects invalid callback and request metadata: %j", (overrides) =>
  Effect.gen(function* () {
    const auth = yield* ProxyAuth.ProxyAuth;
    const error = yield* auth.begin({ ...authorization, ...overrides }).pipe(Effect.flip);
    expect(error.message).toBe("Invalid proxy sign-in request.");
  }).pipe(Effect.provide(ProxyAuth.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect("uses only the public key fields at the service boundary", () =>
  Effect.gen(function* () {
    const auth = yield* ProxyAuth.ProxyAuth;
    const publicKey = { ...authorization.publicKey, d: "must-not-be-imported-as-a-private-key" };
    const pending = yield* auth.begin({ ...authorization, publicKey });
    const callback = yield* auth.approve({ ...pending, origin: authorization.origin, credential });
    expect(callback).toContain("response=");
    expect(callback).not.toContain(publicKey.d);
  }).pipe(Effect.provide(ProxyAuth.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect("bounds pending approvals and reclaims expired capacity", () =>
  Effect.gen(function* () {
    const auth = yield* ProxyAuth.ProxyAuth;
    for (let index = 0; index < 64; index++) yield* auth.begin(authorization);
    const full = yield* auth.begin(authorization).pipe(Effect.flip);
    expect(full.message).toContain("Too many pending sign-ins");
    yield* TestClock.adjust(Duration.minutes(5));
    const next = yield* auth.begin(authorization);
    expect(next.requestId).toHaveLength(43);
  }).pipe(Effect.provide(ProxyAuth.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);
