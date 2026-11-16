import { expect, it } from "vite-plus/test";
import * as Redacted from "effect/Redacted";
import {
  ProxyAuthEntraConfiguration,
  ServerSettings,
  ServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  AuthAccessWriteScope,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";

import { proxyAuthBootstrap } from "./ProxyAuthGateway.ts";

const decodeSettings = Schema.decodeSync(ServerSettings);
const encodeSettings = Schema.encodeSync(ServerSettings);
const decodePatch = Schema.decodeSync(ServerSettingsPatch);
const isEntra = Schema.is(ProxyAuthEntraConfiguration);

const entra = {
  kind: "entra-application-proxy" as const,
  tenantId: "11111111-1111-4111-8111-111111111111",
  clientId: "22222222-2222-4222-8222-222222222222",
  scope: "api://resource/user_impersonation",
};

it("uses a Cloudflare assertion without treating it as a T3 grant", () => {
  const result = proxyAuthBootstrap({
    cloudflareAssertion: "access-token",
    entra: null,
    sessionCookieName: "t3_session_test",
  });
  expect(result && Redacted.value(result)).toEqual({
    kind: "cloudflare-access",
    token: "access-token",
  });
});
it("hands back public Entra registration metadata, not a fabricated gateway token", () => {
  const result = proxyAuthBootstrap({
    cloudflareAssertion: undefined,
    entra,
    sessionCookieName: "t3_session_test",
  });
  expect(result && Redacted.value(result)).toEqual({
    kind: "entra-configuration",
    configuration: entra,
    sessionCookieName: "t3_session_test",
  });
});
it("does not guess an Entra tenant or scope when the registration is not configured", () => {
  expect(
    proxyAuthBootstrap({
      cloudflareAssertion: undefined,
      entra: null,
      sessionCookieName: "t3_session_test",
    }),
  ).toBeNull();
});
it("round-trips registration settings and allows disabling the integration", () => {
  const initial = decodeSettings({});
  const patch = decodePatch({ proxyAuthentication: entra });
  const enabled = applyServerSettingsPatch(initial, patch);
  expect(decodeSettings(encodeSettings(enabled)).proxyAuthentication).toEqual(entra);
  expect(
    applyServerSettingsPatch(enabled, { proxyAuthentication: null }).proxyAuthentication,
  ).toBeNull();
  expect(requiredScopesForServerSettingsPatch(patch)).toEqual([AuthAccessWriteScope]);
});
it.each([
  { ...entra, tenantId: "../common" },
  { ...entra, tenantId: "attacker.example.test" },
  { ...entra, clientId: "arbitrary-client" },
  { ...entra, scope: "openid profile" },
])("rejects malformed or overly broad registration metadata", (configuration) => {
  expect(isEntra(configuration)).toBe(false);
});
