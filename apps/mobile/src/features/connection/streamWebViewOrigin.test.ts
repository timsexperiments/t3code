import { expect, it } from "vite-plus/test";
import { iosStreamWebViewOrigin } from "./streamWebViewOrigin";

it.each(["preview-stream", "device-hub"])(
  "uses the iOS HTTPS environment origin for %s",
  (path) => {
    const access = {
      httpBase: `https://protected.example.test:8443/api/${path}`,
      wsBase: `wss://protected.example.test:8443/api/${path}`,
    };
    expect(iosStreamWebViewOrigin("ios", access)).toBe("https://protected.example.test:8443/");
    expect(iosStreamWebViewOrigin("android", access)).toBeNull();
  },
);

it.each([
  { httpBase: "http://192.168.4.28:3773/api/preview-stream", wsBase: "ws://192.168.4.28:3773" },
  { httpBase: "https://environment.test", wsBase: "wss://different.test" },
  { httpBase: "https://environment.test", wsBase: "wss://environment.test:8443" },
  { httpBase: "https://environment.test", wsBase: "ws://environment.test" },
  { httpBase: "https://user:pass@environment.test", wsBase: "wss://environment.test" },
])("keeps the existing viewer origin for %j", (access) => {
  expect(iosStreamWebViewOrigin("ios", access)).toBeNull();
});
