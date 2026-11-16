import type { ProxyAuthHandoffPayload, ProxyAuthEntraConfiguration } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";

type Bootstrap = ProxyAuthHandoffPayload["credential"];

/** Resolving a proxy credential never authenticates the request to T3. */
export function proxyAuthBootstrap(input: {
  readonly cloudflareAssertion: string | undefined;
  readonly entra: ProxyAuthEntraConfiguration | null | undefined;
  readonly sessionCookieName: string;
}): Redacted.Redacted<Bootstrap> | null {
  const token = input.cloudflareAssertion;
  if (token && token.length <= 16_384 && !/[\r\n]/u.test(token)) {
    return Redacted.make({ kind: "cloudflare-access", token });
  }
  return input.entra
    ? Redacted.make({
        kind: "entra-configuration",
        configuration: input.entra,
        sessionCookieName: input.sessionCookieName,
      })
    : null;
}

export class ProxyAuthGatewayError extends Schema.TaggedError<ProxyAuthGatewayError>()(
  "ProxyAuthGatewayError",
  {
    message: Schema.String,
  },
) {}

export class ProxyAuthGateway extends Context.Service<
  ProxyAuthGateway,
  {
    readonly resolve: (
      headers: Readonly<Record<string, string | undefined>>,
    ) => Effect.Effect<Redacted.Redacted<Bootstrap> | null, ProxyAuthGatewayError>;
  }
>()("t3/auth/ProxyAuthGateway") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return ProxyAuthGateway.of({
    resolve: Effect.fn("ProxyAuthGateway.resolve")(function* (headers) {
      const configuration = yield* settings.getSettings.pipe(
        Effect.mapError(
          () =>
            new ProxyAuthGatewayError({ message: "Proxy sign-in configuration is unavailable." }),
        ),
      );
      const descriptor = yield* auth.getDescriptor();
      return proxyAuthBootstrap({
        cloudflareAssertion: headers["cf-access-jwt-assertion"],
        entra: configuration.proxyAuthentication,
        sessionCookieName: descriptor.sessionCookieName,
      });
    }),
  });
});

export const layer = Layer.effect(ProxyAuthGateway, make);
