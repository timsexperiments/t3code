import { expect, it, vi } from "vite-plus/test";
import { browserSessionOrigin, checkBrowserSession } from "./browserSession";

const origin = "https://host.example.test";
const descriptor = {
  environmentId: "environment-1",
  label: "Test host",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "2.2.0",
  capabilities: { repositoryIdentity: true },
};

it("keeps credentials and pairing tokens out of the browser origin", () => {
  expect(browserSessionOrigin(`${origin}/pair?token=secret#token=other`)).toBe(origin);
  expect(browserSessionOrigin("https://user:password@host.example.test")).toBeNull();
  expect(browserSessionOrigin("http://localhost:3773")).toBeNull();
  expect(browserSessionOrigin("javascript:alert(1)")).toBeNull();
});

it.each([200, 401, 403])("recognizes an HTML login gate with HTTP %s", async (status) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    new Response("Sign in", {
      status,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
  );
  expect(await checkBrowserSession({ origin, synchronizeCookies: async () => {}, fetch })).toEqual({
    kind: "sign-in-required",
  });
});

it.each([404, 500, 502, 503])(
  "does not open browser sign-in for an HTML HTTP %s error",
  async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response("Unavailable", {
        status,
        headers: { "content-type": "text/html" },
      }),
    );
    expect(
      await checkBrowserSession({ origin, synchronizeCookies: async () => {}, fetch }),
    ).toMatchObject({ kind: "unavailable" });
  },
);

it("verifies the native cookie session and detects expiry on a later connection", async () => {
  let synchronized = false;
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
    expect(synchronized).toBe(true);
    expect(init?.credentials).toBe("include");
    expect(init?.cache).toBe("no-store");
    return Response.json(descriptor);
  });
  const input = {
    origin,
    synchronizeCookies: async () => {
      synchronized = true;
    },
    fetch,
  };
  expect(await checkBrowserSession(input)).toEqual({ kind: "ready" });
  fetch.mockResolvedValueOnce(
    new Response("Sign in again", { headers: { "content-type": "text/html" } }),
  );
  expect(await checkBrowserSession(input)).toEqual({ kind: "sign-in-required" });
});

it.each([{}, { ok: true }, { ...descriptor, environmentId: undefined }])(
  "does not accept unrelated JSON as a successful sign-in",
  async (body) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body));
    expect(
      await checkBrowserSession({ origin, synchronizeCookies: async () => {}, fetch }),
    ).toMatchObject({ kind: "unavailable" });
  },
);

it("does not trust a descriptor returned by a different origin", async () => {
  const response = Response.json(descriptor);
  Object.defineProperty(response, "url", { value: "https://identity.example.test/profile" });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  expect(
    await checkBrowserSession({ origin, synchronizeCookies: async () => {}, fetch }),
  ).toMatchObject({ kind: "unavailable" });
});

it("reports network and cookie-store failures without treating them as login gates", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("Offline"));
  expect(
    await checkBrowserSession({ origin, synchronizeCookies: async () => {}, fetch }),
  ).toMatchObject({ kind: "unavailable" });
  expect(
    await checkBrowserSession({
      origin,
      synchronizeCookies: async () => {
        throw new Error("Cookie store unavailable");
      },
      fetch,
    }),
  ).toMatchObject({ kind: "unavailable" });
});

it("detects a login gate without reading or clearing an existing cookie session", async () => {
  const synchronizeCookies = vi.fn(async () => {});
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response("Sign in", { headers: { "content-type": "text/html" } }));
  expect(
    await checkBrowserSession({ origin, synchronizeCookies, fetch, credentials: "omit" }),
  ).toEqual({ kind: "sign-in-required" });
  expect(synchronizeCookies).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith(
    `${origin}/.well-known/t3/environment`,
    expect.objectContaining({ credentials: "omit" }),
  );
});
