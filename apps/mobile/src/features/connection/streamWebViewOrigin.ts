import type { DeviceHubAccess } from "@t3tools/client-runtime/device/hub-access";
import type { PlatformOSType } from "react-native";

export function iosStreamWebViewOrigin(
  platform: PlatformOSType,
  access: Pick<DeviceHubAccess, "httpBase" | "wsBase">,
): string | null {
  if (platform !== "ios") return null;
  const http = new URL(access.httpBase);
  const ws = new URL(access.wsBase);
  if (
    http.protocol !== "https:" ||
    ws.protocol !== "wss:" ||
    http.host !== ws.host ||
    http.username ||
    http.password ||
    ws.username ||
    ws.password
  ) {
    return null;
  }
  // The sign-in sheet and the viewer use WKWebView's default cookie store. Load the inline
  // viewer under the environment's origin so WebKit sends its cookies as first-party.
  return `${http.origin}/`;
}
