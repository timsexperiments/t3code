import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const oauth = vi.hoisted(() => ({ prompt: vi.fn(), exchange: vi.fn(), refresh: vi.fn() }));
vi.mock("expo-auth-session", () => ({
  AuthRequest: class {
    codeVerifier = "pkce-verifier";
    promptAsync = oauth.prompt;
  },
  TokenError: class extends Error {
    constructor(readonly params: { error: string }) {
      super(params.error);
    }
  },
  ResponseType: { Code: "code" },
  exchangeCodeAsync: oauth.exchange,
  refreshAsync: oauth.refresh,
}));

import { TokenError } from "expo-auth-session";
import { signInToEntraProxy, refreshEntraProxySession } from "./entraProxySession";

const now = 1_800_000_000_000;
const input = {
  origin: "https://environment.example",
  configuration: {
    kind: "entra-application-proxy",
    tenantId: "11111111-1111-4111-8111-111111111111",
    clientId: "22222222-2222-4222-8222-222222222222",
    scope: "api://resource/user_impersonation",
  },
  sessionCookieName: "t3_session_test",
  callbackUrl: "t3code-dev://proxy-auth/callback",
} satisfies Parameters<typeof signInToEntraProxy>[0];
const token = {
  tokenType: "Bearer",
  accessToken: "access-token",
  refreshToken: "refresh-token",
  issuedAt: now / 1000,
  expiresIn: 3600,
};
const session = {
  kind: "entra-application-proxy",
  ...input,
  accessToken: token.accessToken,
  refreshToken: token.refreshToken,
  expiresAt: now + 3_600_000,
} satisfies Parameters<typeof refreshEntraProxySession>[0];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  oauth.prompt.mockReset().mockResolvedValue({ type: "success", params: { code: "auth-code" } });
  oauth.exchange.mockReset().mockResolvedValue(token);
  oauth.refresh.mockReset().mockResolvedValue(token);
});
afterEach(() => vi.useRealTimers());

it.each(["cancel", "dismiss"])("leaves the saved connection alone on %s", async (type) => {
  oauth.prompt.mockResolvedValue({ type });
  expect(await signInToEntraProxy(input)).toEqual({ kind: "cancelled" });
  expect(oauth.exchange).not.toHaveBeenCalled();
});

it.each([
  { tokenType: "DPoP" },
  { accessToken: "" },
  { accessToken: "unsafe\r\nheader" },
  { issuedAt: now / 1000 - 3600 },
  { expiresIn: undefined },
])("refuses unusable issued tokens: %j", async (patch) => {
  oauth.exchange.mockResolvedValue({ ...token, ...patch });
  await expect(signInToEntraProxy(input)).rejects.toThrow("usable proxy session");
});

it("retains a refresh token when Microsoft does not rotate it", async () => {
  oauth.refresh.mockResolvedValue({ ...token, refreshToken: undefined, accessToken: "renewed" });
  expect(await refreshEntraProxySession(session)).toMatchObject({
    accessToken: "renewed",
    refreshToken: "refresh-token",
  });
});

it("uses the rotated refresh token for the next renewal", async () => {
  oauth.refresh.mockResolvedValue({ ...token, refreshToken: "rotated" });
  const renewed = await refreshEntraProxySession(session);
  await refreshEntraProxySession(renewed);
  expect(oauth.refresh).toHaveBeenLastCalledWith(
    expect.objectContaining({ refreshToken: "rotated" }),
    expect.any(Object),
  );
});

it.each(["invalid_grant", "interaction_required", "login_required", "consent_required"])(
  "requires interactive sign-in after %s",
  async (error) => {
    oauth.refresh.mockRejectedValue(new TokenError({ error }));
    await expect(refreshEntraProxySession(session)).rejects.toThrow(
      "Sign in to this environment again.",
    );
  },
);

it("does not expose a provider's raw renewal error", async () => {
  oauth.refresh.mockRejectedValue(new Error("sensitive provider response"));
  await expect(refreshEntraProxySession(session)).rejects.toThrow(
    "Could not renew the proxy session. Check your connection and try again.",
  );
});
