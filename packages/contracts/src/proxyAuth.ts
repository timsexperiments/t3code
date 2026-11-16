import * as Schema from "effect/Schema";

export const ProxyAuthState = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));

export const ProxyAuthEntraConfiguration = Schema.Struct({
  kind: Schema.Literal("entra-application-proxy"),
  tenantId: Schema.String.check(
    Schema.isPattern(
      /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    ),
  ),
  clientId: Schema.String.check(
    Schema.isPattern(
      /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    ),
  ),
  scope: Schema.String.check(
    Schema.isPattern(/^(?:https:\/\/|api:\/\/)[^\s?#]{1,500}\/[^\s/?#]+$/),
  ),
});
export type ProxyAuthEntraConfiguration = typeof ProxyAuthEntraConfiguration.Type;

/** Gateway credentials only. A successful proxy sign-in never replaces T3 pairing or grants. */
export const ProxyAuthHandoffPayload = Schema.Struct({
  version: Schema.Literal(1),
  origin: Schema.String,
  state: ProxyAuthState,
  expiresAt: Schema.Number,
  credential: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("cloudflare-access"), token: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("entra-configuration"),
      configuration: ProxyAuthEntraConfiguration,
      sessionCookieName: Schema.String.check(Schema.isPattern(/^t3_session(?:_[A-Za-z0-9_]+)?$/)),
    }),
  ]),
});
export type ProxyAuthHandoffPayload = typeof ProxyAuthHandoffPayload.Type;
