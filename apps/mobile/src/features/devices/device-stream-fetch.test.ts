import { afterEach, expect, it, vi } from "vite-plus/test";
import { createDeviceStreamFetch } from "./device-stream-fetch";
const base = "https://host.example/api/devices";
afterEach(() => vi.unstubAllGlobals());
it("adds gateway authentication only to owned requests and preserves WebRTC content headers", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const request = createDeviceStreamFetch(base, { Authorization: "Bearer native-token" });
  await request(base + "/vendor/serve-sim/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
    credentials: "include",
  });
  const options = fetch.mock.calls[0]?.[1];
  expect(options?.redirect).toBe("manual");
  expect(new Headers(options?.headers).get("authorization")).toBe("Bearer native-token");
  expect(new Headers(options?.headers).get("content-type")).toBe("application/json");
});
it.each([
  "https://other.example/api/devices/api",
  "https://host.example/api/devices-other/api",
  "https://host.example/api/devices/../admin",
  "https://user:pass@host.example/api/devices/api",
  "http://host.example/api/devices/api",
])("refuses a foreign destination %s", async (url) => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(
    createDeviceStreamFetch(base, { Authorization: "Bearer native-token" })(url),
  ).rejects.toThrow("left");
  expect(fetch).not.toHaveBeenCalled();
});
it.each([
  new Response(null, { status: 302, headers: { location: "https://login.example/" } }),
  new Response("<p>Sign in</p>", { headers: { "content-type": "text/html" } }),
])("maps gateway sign-in to the existing unauthorized path", async (response) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  const result = await createDeviceStreamFetch(base, { Authorization: "Bearer native-token" })(
    base + "/vendor/serve-sim/api",
  );
  expect(result.status).toBe(401);
});
