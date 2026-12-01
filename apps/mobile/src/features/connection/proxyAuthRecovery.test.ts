import { expect, it, vi } from "vite-plus/test";
import { registerProxyAuthRecovery, withProxyAuthRecovery } from "./proxyAuthRecovery";

const url = "https://host.example.test/.well-known/t3/environment";
const login = () => new Response("Sign in", { headers: { "content-type": "text/html" } });

it("returns a gateway challenge promptly and opens one sign-in while it is pending", async () => {
  const completion = Promise.withResolvers<"ready">();
  const recover = vi.fn(() => completion.promise);
  const unregister = registerProxyAuthRecovery(recover);
  const connect = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(null, {
        status: 302,
        headers: {
          "www-authenticate":
            'Cloudflare-Access resource_metadata="https://host.example.test/resource"',
        },
      }),
  );
  const request = withProxyAuthRecovery(vi.fn<typeof fetch>(), connect);
  const ticket = "https://host.example.test/api/auth/websocket-ticket/rpc";
  try {
    expect((await request(url)).status).toBe(302);
    expect((await request(ticket, { method: "POST" })).status).toBe(302);
    expect(recover).toHaveBeenCalledExactlyOnceWith("https://host.example.test");
    expect(connect).toHaveBeenLastCalledWith(ticket, { method: "POST", redirect: "manual" });
  } finally {
    completion.resolve("ready");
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

it("defers recovery while inactive and can prompt again on a foreground retry", async () => {
  const recover = vi
    .fn<() => Promise<"deferred" | "ready">>()
    .mockResolvedValueOnce("deferred")
    .mockResolvedValue("ready");
  const unregister = registerProxyAuthRecovery(recover);
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => login());
  const request = withProxyAuthRecovery(fetch);
  try {
    await request(url);
    await request(url);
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
