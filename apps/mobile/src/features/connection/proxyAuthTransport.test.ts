import { expect, it, vi } from "vite-plus/test";
import { createProxyAuthFetch } from "./proxyAuthTransport";
import type { EntraProxySession } from "./entraProxySession";

const origin = "https://host.example.test";
const session: EntraProxySession = {
  kind: "entra-application-proxy",
  origin,
  sessionCookieName: "t3_session_test",
  configuration: {
    kind: "entra-application-proxy",
    tenantId: "11111111-1111-4111-8111-111111111111",
    clientId: "22222222-2222-4222-8222-222222222222",
    scope: "api://resource/user_impersonation",
  },
  accessToken: "entra-gateway-token",
  expiresAt: 1_900_000_000_000,
};
const setup = () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ ok: true }));
  const readSession = vi.fn(async (target: string) => (target === origin ? session : null));
  const installSessionCookie = vi.fn(async (_origin: string, _name: string, _token: string) => {});
  return {
    nativeFetch: fetch,
    readSession,
    installSessionCookie,
    ...createProxyAuthFetch({ fetch, readSession, installSessionCookie }),
  };
};

it("sends Entra in Authorization while preserving T3's credential in its own scoped cookie", async () => {
  const nativeFetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async (_resource, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer entra-gateway-token");
      expect([...headers.values()].join(" ")).not.toContain("t3-client-token");
      expect(init?.credentials).toBe("include");
      return Response.json({ ok: true });
    });
  const install = vi.fn(async (target: string, name: string, token: string) => {
    expect(target).toBe(origin);
    expect(name).toBe("t3_session_test");
    expect(token).toBe("t3-client-token");
  });
  const transport = createProxyAuthFetch({
    fetch: nativeFetch,
    readSession: async () => session,
    installSessionCookie: install,
  });
  await transport.fetch(`${origin}/api/auth/websocket-ticket`, {
    headers: { authorization: "Bearer t3-client-token", "x-other": "kept" },
  });
  expect(install).toHaveBeenCalledTimes(1);
});

it("does not consult gateway credentials for an anonymous probe", async () => {
  const nativeFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({}));
  const readSession = vi.fn(async () => session);
  const transport = createProxyAuthFetch({
    fetch: nativeFetch,
    readSession,
    installSessionCookie: async () => {},
  });
  await transport.fetch(`${origin}/.well-known/t3/environment`, { credentials: "omit" });
  expect(readSession).not.toHaveBeenCalled();
  expect(nativeFetch).toHaveBeenCalledWith(`${origin}/.well-known/t3/environment`, {
    credentials: "omit",
  });
});

it("leaves another origin untouched", async () => {
  const nativeFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({}));
  const transport = createProxyAuthFetch({
    fetch: nativeFetch,
    readSession: async (target) => (target === origin ? session : null),
    installSessionCookie: async () => {},
  });
  const init = { headers: { authorization: "Bearer other-t3-token" } };
  await transport.fetch("https://other.example.test/api", init);
  expect(nativeFetch).toHaveBeenCalledWith("https://other.example.test/api", init);
});

it("installs a given T3 cookie once, and reinstalls after explicit sign-out", async () => {
  const setupResult = setup();
  const call = () =>
    setupResult.fetch(`${origin}/api/test`, { headers: { authorization: "Bearer t3-token" } });
  await call();
  await call();
  expect(setupResult.installSessionCookie).toHaveBeenCalledTimes(1);
  await setupResult.clear(origin);
  await call();
  expect(setupResult.installSessionCookie).toHaveBeenCalledTimes(2);
});

it("does not make the API request if the cookie could not be installed", async () => {
  const nativeFetch = vi.fn<typeof globalThis.fetch>();
  const transport = createProxyAuthFetch({
    fetch: nativeFetch,
    readSession: async () => session,
    installSessionCookie: async () => {
      throw new Error("Keychain unavailable");
    },
  });
  await expect(
    transport.fetch(`${origin}/api`, { headers: { authorization: "Bearer t3-token" } }),
  ).rejects.toThrow("Keychain unavailable");
  expect(nativeFetch).not.toHaveBeenCalled();
});

it("drains a native cookie write before clearing and does not send the stale request", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const setupResult = setup();
  setupResult.installSessionCookie.mockImplementation(async () => {
    started.resolve();
    await release.promise;
  });
  const request = setupResult.fetch(`${origin}/api/test`, {
    headers: { authorization: "Bearer t3-token" },
  });
  const rejected = expect(request).rejects.toThrow("Sign in to this environment again");
  await started.promise;
  let cleared = false;
  const clear = setupResult.clear(origin).then(() => {
    cleared = true;
  });
  await Promise.resolve();
  expect(cleared).toBe(false);
  release.resolve();
  await clear;
  await rejected;
  expect(setupResult.nativeFetch).not.toHaveBeenCalled();
});

it("does not install a cookie when sign-out wins an in-flight session read", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<EntraProxySession>();
  const setupResult = setup();
  setupResult.readSession.mockImplementation(() => {
    started.resolve();
    return release.promise;
  });
  const request = setupResult.fetch(`${origin}/api/test`, {
    headers: { authorization: "Bearer t3-token" },
  });
  const rejected = expect(request).rejects.toThrow("Sign in to this environment again");
  await started.promise;
  await setupResult.clear(origin);
  release.resolve(session);
  await rejected;
  expect(setupResult.installSessionCookie).not.toHaveBeenCalled();
  expect(setupResult.nativeFetch).not.toHaveBeenCalled();
});

it("rejects proof-bound T3 credentials instead of stripping their proof binding", async () => {
  const nativeFetch = vi.fn<typeof globalThis.fetch>();
  const transport = createProxyAuthFetch({
    fetch: nativeFetch,
    readSession: async () => session,
    installSessionCookie: async () => {},
  });
  await expect(
    transport.fetch(`${origin}/api`, { headers: { authorization: "DPoP t3-token" } }),
  ).rejects.toThrow("cannot carry");
  expect(nativeFetch).not.toHaveBeenCalled();
});
