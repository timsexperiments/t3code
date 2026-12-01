import { browserSessionOrigin, isGatewaySignInResponse } from "./browserSession";

type RecoveryResult = "ready" | "cancelled" | "deferred";
let recover: ((origin: string) => Promise<RecoveryResult>) | undefined;

export function registerProxyAuthRecovery(handler: NonNullable<typeof recover>) {
  recover = handler;
  return () => {
    if (recover === handler) recover = undefined;
  };
}

function isConnectionRequest(path: string): boolean {
  return (
    path === "/.well-known/t3/environment" ||
    path === "/api/auth/session" ||
    path === "/oauth/token" ||
    path === "/api/auth/websocket-ticket" ||
    path.startsWith("/api/auth/websocket-ticket/")
  );
}

export function withProxyAuthRecovery(
  fetch: typeof globalThis.fetch,
  fetchConnection: typeof globalThis.fetch = fetch,
): typeof globalThis.fetch {
  const attempted = new Map<string, string>();
  const pending = new Set<string>();

  return async (resource, init) => {
    const address =
      typeof resource === "string"
        ? resource
        : resource instanceof URL
          ? resource.href
          : resource.url;
    const origin = browserSessionOrigin(address);
    const credentials =
      init?.credentials ?? (resource instanceof Request ? resource.credentials : undefined);
    if (!origin || credentials === "omit") return fetch(resource, init);
    const { pathname } = new URL(address);
    if (!isConnectionRequest(pathname)) return fetch(resource, init);

    const response = await fetchConnection(resource, { ...init, redirect: "manual" });
    if (!isGatewaySignInResponse(response)) {
      if (response.ok && !pending.has(origin) && attempted.get(origin) === pathname) {
        attempted.delete(origin);
      }
      return response;
    }

    const handler = recover;
    if (handler && !init?.signal?.aborted && !attempted.has(origin) && !pending.has(origin)) {
      attempted.set(origin, pathname);
      pending.add(origin);
      // The HTTP deadline cannot cover interactive sign-in. Recovery starts a fresh connection.
      void handler(origin).then(
        (result) => {
          pending.delete(origin);
          if (result === "deferred") attempted.delete(origin);
        },
        () => {
          pending.delete(origin);
          attempted.delete(origin);
        },
      );
    }
    return response;
  };
}
