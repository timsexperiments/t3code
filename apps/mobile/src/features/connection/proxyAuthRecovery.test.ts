import { expect, it, vi } from "vite-plus/test";
import { registerProxyAuthRecovery, withProxyAuthRecovery } from "./proxyAuthRecovery";
import { ProxySignInRequiredError } from "./proxyAuthErrors";

const url = "https://host.example.test/.well-known/t3/environment";
const login = () => new Response("Sign in", { headers: { "content-type": "text/html" } });

it("coalesces expired-cookie reconnects and retries both after sign-in", async () => {
  const completion = Promise.withResolvers<"ready">();
  const recover = vi.fn(() => completion.promise);
  const unregister = registerProxyAuthRecovery(recover);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(login())
    .mockResolvedValueOnce(login())
    .mockImplementation(async () => Response.json({ environmentId: "host" }));
  const request = withProxyAuthRecovery(fetch);
  try {
    const first = request(url);
    const second = request(url);
    await Promise.resolve();
    expect(recover).toHaveBeenCalledTimes(1);
    completion.resolve("ready");
    expect((await first).headers.get("content-type")).toContain("application/json");
    expect((await second).headers.get("content-type")).toContain("application/json");
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally {
    unregister();
  }
});

it("does not reopen cancelled sign-in on every retry, but rearms after a healthy connection", async () => {
  const recover = vi.fn(async () => "cancelled" as const);
  const unregister = registerProxyAuthRecovery(recover);
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => login());
  const request = withProxyAuthRecovery(fetch);
  try {
    await request(url);
    await request(url);
    expect(recover).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValueOnce(Response.json({ environmentId: "host" }));
    await request(url);
    await request(url);
    expect(recover).toHaveBeenCalledTimes(2);
  } finally {
    unregister();
  }
});

it("defers background recovery and handles expired native tokens on the next foreground retry", async () => {
  const recover = vi
    .fn<() => Promise<"deferred" | "ready">>()
    .mockResolvedValueOnce("deferred")
    .mockResolvedValue("ready");
  const unregister = registerProxyAuthRecovery(recover);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValueOnce(new ProxySignInRequiredError())
    .mockRejectedValueOnce(new ProxySignInRequiredError())
    .mockResolvedValue(Response.json({}));
  const request = withProxyAuthRecovery(fetch);
  try {
    await expect(request(url)).rejects.toBeInstanceOf(ProxySignInRequiredError);
    expect((await request(url)).ok).toBe(true);
    expect(recover).toHaveBeenCalledTimes(2);
  } finally {
    unregister();
  }
});

it("does not launch sign-in for media, credential-free probes, or network failures", async () => {
  const recover = vi.fn(async () => "ready" as const);
  const unregister = registerProxyAuthRecovery(recover);
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => login());
  const request = withProxyAuthRecovery(fetch);
  try {
    await request("https://host.example.test/api/image");
    await request(url, { credentials: "omit" });
    fetch.mockRejectedValueOnce(new TypeError("Offline"));
    await expect(request(url)).rejects.toThrow("Offline");
    expect(recover).not.toHaveBeenCalled();
  } finally {
    unregister();
  }
});
