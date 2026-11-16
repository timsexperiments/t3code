import { readProxySession } from "../features/connection/proxyAuthStore";

/** Native loaders share cookies; Entra's native flow also requires its bearer header. */
export async function environmentMediaSource(uri: string) {
  const source = { uri };
  if (!uri.startsWith("https://")) return source;
  const session = await readProxySession(new URL(uri).origin);
  return session
    ? { ...source, headers: { Authorization: `Bearer ${session.accessToken}` } }
    : source;
}
