import type { EntraProxySession } from "./entraProxySession";
import { ProxySignInRequiredError } from "./proxyAuthErrors";

/** Keeps the proxy's bearer header separate from T3's existing host-scoped session cookie. */
export function createProxyAuthFetch(input: {
  readonly fetch: typeof globalThis.fetch;
  readonly readSession: (origin: string) => Promise<EntraProxySession | null>;
  readonly installSessionCookie: (origin: string, name: string, token: string) => Promise<void>;
}) {
  const installed = new Map<string, { name: string; token: string; pending: Promise<void> }>();
  const generations = new Map<string, number>();
  const authenticatedFetch: typeof globalThis.fetch = async (resource, init) => {
    if (init?.credentials === "omit" || init?.signal?.aborted) return input.fetch(resource, init);
    const url = new URL(
      typeof resource === "string"
        ? resource
        : resource instanceof URL
          ? resource.href
          : resource.url,
    );
    if (url.protocol !== "https:") return input.fetch(resource, init);
    const generation = generations.get(url.origin) ?? 0;
    const session = await input.readSession(url.origin);
    if (generation !== (generations.get(url.origin) ?? 0)) throw new ProxySignInRequiredError();
    if (!session) return input.fetch(resource, init);
    const headers = new Headers(resource instanceof Request ? resource.headers : undefined);
    if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    const authorization = headers.get("authorization");
    if (authorization) {
      if (!authorization.startsWith("Bearer "))
        throw new Error("This proxy cannot carry this T3 authentication method.");
      const token = authorization.slice(7);
      if (!token || /[\r\n;,]/u.test(token))
        throw new Error("The T3 session credential is invalid.");
      const previous = installed.get(url.origin);
      if (!previous || previous.token !== token || previous.name !== session.sessionCookieName) {
        const pending = (previous?.pending ?? Promise.resolve())
          .catch(() => undefined)
          .then(() => {
            if (generation !== (generations.get(url.origin) ?? 0))
              throw new ProxySignInRequiredError();
            return input.installSessionCookie(url.origin, session.sessionCookieName, token);
          });
        const entry = { name: session.sessionCookieName, token, pending };
        installed.set(url.origin, entry);
        void pending.catch(() => {
          if (installed.get(url.origin) === entry) installed.delete(url.origin);
        });
        await pending;
      } else await previous.pending;
    }
    if (generation !== (generations.get(url.origin) ?? 0)) throw new ProxySignInRequiredError();
    // Standard Authorization is stripped on cross-origin redirects by the native HTTP stacks.
    // T3 stays in the native cookie jar, whose domain rules prevent forwarding it to the IdP.
    headers.set("authorization", `Bearer ${session.accessToken}`);
    return input.fetch(resource, { ...init, headers, credentials: "include" });
  };
  return {
    fetch: authenticatedFetch,
    // Drain native writes before the caller clears cookies, so a pending write cannot undo sign-out.
    clear: async (origin: string) => {
      generations.set(origin, (generations.get(origin) ?? 0) + 1);
      const previous = installed.get(origin);
      installed.delete(origin);
      await previous?.pending.catch(() => undefined);
    },
  };
}
