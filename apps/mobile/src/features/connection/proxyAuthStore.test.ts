import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { EntraProxySession } from "./entraProxySession";

const io = vi.hoisted(() => ({
  get: vi.fn<(key: string) => Promise<string | null>>(),
  set: vi.fn<(key: string, value: string) => Promise<void>>(),
  remove: vi.fn<(key: string) => Promise<void>>(),
  refresh: vi.fn<(session: EntraProxySession) => Promise<EntraProxySession>>(),
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: io.get,
  setItemAsync: io.set,
  deleteItemAsync: io.remove,
}));
vi.mock("./entraProxySession", () => ({ refreshEntraProxySession: io.refresh }));

const now = 1_800_000_000_000;
const configuration = {
  kind: "entra-application-proxy" as const,
  tenantId: "11111111-1111-4111-8111-111111111111",
  clientId: "22222222-2222-4222-8222-222222222222",
  scope: "api://resource/user_impersonation",
};
const makeSession = (patch: Partial<EntraProxySession> = {}): EntraProxySession => ({
  kind: "entra-application-proxy",
  origin: "https://host.example.test",
  configuration,
  sessionCookieName: "t3_session_test",
  accessToken: "entra-token",
  refreshToken: "refresh-token",
  expiresAt: now + 3_600_000,
  ...patch,
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.resetModules();
  io.get.mockReset().mockResolvedValue(null);
  io.set.mockReset().mockResolvedValue();
  io.remove.mockReset().mockResolvedValue();
  io.refresh.mockReset();
});

afterEach(() => vi.useRealTimers());

it("reuses a valid securely stored session without refreshing", async () => {
  const session = makeSession();
  io.get.mockResolvedValue(JSON.stringify(session));
  const store = await import("./proxyAuthStore");
  expect(await store.readProxySession(session.origin)).toEqual(session);
  expect(await store.readProxySession(session.origin)).toEqual(session);
  expect(io.get).toHaveBeenCalledTimes(1);
  expect(io.refresh).not.toHaveBeenCalled();
});

it("single-flights renewal and persists the replacement refresh token", async () => {
  const expired = makeSession({ expiresAt: now - 1 });
  io.get.mockResolvedValue(JSON.stringify(expired));
  const pending = Promise.withResolvers<EntraProxySession>();
  const started = Promise.withResolvers<void>();
  io.refresh.mockImplementation(() => {
    started.resolve();
    return pending.promise;
  });
  const store = await import("./proxyAuthStore");
  const first = store.readProxySession(expired.origin);
  await started.promise;
  const second = store.readProxySession(expired.origin);
  const next = makeSession({ accessToken: "new-token", refreshToken: "new-refresh-token" });
  pending.resolve(next);
  expect(await first).toEqual(next);
  expect(await second).toEqual(next);
  expect(io.refresh).toHaveBeenCalledTimes(1);
  expect(io.set).toHaveBeenCalledWith(expect.any(String), JSON.stringify(next));
});

it("does not restore a session when sign-out wins an in-flight refresh", async () => {
  const expired = makeSession({ expiresAt: now - 1 });
  io.get.mockResolvedValue(JSON.stringify(expired));
  const pending = Promise.withResolvers<EntraProxySession>();
  const started = Promise.withResolvers<void>();
  io.refresh.mockImplementation(() => {
    started.resolve();
    return pending.promise;
  });
  const store = await import("./proxyAuthStore");
  const read = store.readProxySession(expired.origin);
  const rejected = expect(read).rejects.toThrow("Sign in to this environment again");
  await started.promise;
  await store.clearProxySession(expired.origin);
  pending.resolve(makeSession());
  await rejected;
  expect(await store.readProxySession(expired.origin)).toBeNull();
  expect(io.set).not.toHaveBeenCalled();
});

it("does not let a stored-session read restore credentials after sign-out", async () => {
  const pending = Promise.withResolvers<string | null>();
  const started = Promise.withResolvers<void>();
  io.get.mockImplementation(() => {
    started.resolve();
    return pending.promise;
  });
  const store = await import("./proxyAuthStore");
  const read = store.readProxySession("https://host.example.test");
  await started.promise;
  await store.clearProxySession("https://host.example.test");
  pending.resolve(JSON.stringify(makeSession()));
  expect(await read).toBeNull();
  expect(await store.readProxySession("https://host.example.test")).toBeNull();
});

it("deletes after an already-started secure-store write so sign-out wins on disk", async () => {
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const operations: string[] = [];
  io.set.mockImplementation(async () => {
    started.resolve();
    await pending.promise;
    operations.push("save");
  });
  io.remove.mockImplementation(async () => {
    operations.push("delete");
  });
  const store = await import("./proxyAuthStore");
  const save = store.saveProxySession(makeSession());
  await started.promise;
  const clear = store.clearProxySession("https://host.example.test");
  pending.resolve();
  await save;
  await clear;
  expect(operations).toEqual(["save", "delete"]);
  expect(await store.readProxySession("https://host.example.test")).toBeNull();
});

it("does not overwrite a newer interactive sign-in with an older refresh", async () => {
  const expired = makeSession({ expiresAt: now - 1 });
  io.get.mockResolvedValue(JSON.stringify(expired));
  const pending = Promise.withResolvers<EntraProxySession>();
  const started = Promise.withResolvers<void>();
  io.refresh.mockImplementation(() => {
    started.resolve();
    return pending.promise;
  });
  const store = await import("./proxyAuthStore");
  const read = store.readProxySession(expired.origin);
  const rejected = expect(read).rejects.toThrow("Sign in to this environment again");
  await started.promise;
  const newLogin = makeSession({ accessToken: "new-account-token" });
  await store.saveProxySession(newLogin);
  pending.resolve(makeSession({ accessToken: "old-refreshed-token" }));
  await rejected;
  expect(await store.readProxySession(expired.origin)).toEqual(newLogin);
  expect(io.set).toHaveBeenCalledTimes(1);
});

it("requires interaction after a rejected refresh without repeatedly contacting Microsoft", async () => {
  const { ProxySignInRequiredError } = await import("./proxyAuthErrors");
  const expired = makeSession({ expiresAt: now - 1 });
  io.get.mockResolvedValue(JSON.stringify(expired));
  io.refresh.mockRejectedValue(new ProxySignInRequiredError());
  const store = await import("./proxyAuthStore");
  await expect(store.readProxySession(expired.origin)).rejects.toThrow(
    "Sign in to this environment again",
  );
  await expect(store.readProxySession(expired.origin)).rejects.toThrow(
    "Sign in to this environment again",
  );
  expect(io.refresh).toHaveBeenCalledTimes(1);
  const signedIn = makeSession({ accessToken: "interactive-token" });
  await store.saveProxySession(signedIn);
  expect(await store.readProxySession(expired.origin)).toEqual(signedIn);
});

it("allows a later retry after a temporary refresh failure", async () => {
  const expired = makeSession({ expiresAt: now - 1 });
  io.get.mockResolvedValue(JSON.stringify(expired));
  io.refresh
    .mockRejectedValueOnce(new Error("Network unavailable"))
    .mockResolvedValueOnce(makeSession());
  const store = await import("./proxyAuthStore");
  await expect(store.readProxySession(expired.origin)).rejects.toThrow("Network unavailable");
  expect(await store.readProxySession(expired.origin)).toEqual(makeSession());
  expect(io.refresh).toHaveBeenCalledTimes(2);
});

it.each(["invalid json", JSON.stringify(makeSession({ origin: "https://other.example.test" }))])(
  "does not accept invalid or differently scoped stored credentials",
  async (encoded) => {
    io.get.mockResolvedValue(encoded);
    const store = await import("./proxyAuthStore");
    expect(await store.readProxySession("https://host.example.test")).toBeNull();
  },
);

it("keeps the native viewer transport selected while its token expires and is renewed", async () => {
  const session = makeSession({ expiresAt: now + 1000 });
  const store = await import("./proxyAuthStore");
  await store.saveProxySession(session);
  expect(store.hasProxySession(session.origin)).toBe(true);
  vi.setSystemTime(now + 1001);
  expect(store.peekProxySession(session.origin)).toBeNull();
  expect(store.hasProxySession(session.origin)).toBe(true);
  const renewed = makeSession({ accessToken: "renewed-token" });
  io.refresh.mockResolvedValueOnce(renewed);
  expect(await store.readProxySession(session.origin)).toEqual(renewed);
  await store.clearProxySession(session.origin);
  expect(store.hasProxySession(session.origin)).toBe(false);
});
