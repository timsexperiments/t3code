import { ProxySignInRequiredError } from "./proxyAuthErrors";

type RecoveryResult = "ready" | "cancelled" | "deferred";
let recover: ((origin: string) => Promise<RecoveryResult>) | undefined;

export function registerProxyAuthRecovery(handler: NonNullable<typeof recover>) {
  recover = handler;
  return () => {
    if (recover === handler) recover = undefined;
  };
}

/** Only connection discovery opens UI. Media and sign-in verification never do. */
export function withProxyAuthRecovery(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  const attempted = new Set<string>();
  const pending = new Map<string, Promise<RecoveryResult>>();
  return async (resource, init) => {
    const url = new URL(
      typeof resource === "string"
        ? resource
        : resource instanceof URL
          ? resource.href
          : resource.url,
    );
    if (
      url.protocol !== "https:" ||
      url.pathname !== "/.well-known/t3/environment" ||
      init?.credentials === "omit"
    )
      return fetch(resource, init);
    let response: Response | undefined;
    let failure: unknown;
    try {
      response = await fetch(resource, init);
    } catch (error) {
      if (!(error instanceof ProxySignInRequiredError)) throw error;
      failure = error;
    }
    const html = response?.headers.get("content-type")?.split(";", 1)[0]?.trim();
    const needsSignIn =
      failure instanceof ProxySignInRequiredError ||
      (response !== undefined &&
        (response.ok || response.status === 401 || response.status === 403) &&
        (html === "text/html" || html === "application/xhtml+xml"));
    if (!needsSignIn) {
      if (response?.ok) attempted.delete(url.origin);
    } else if (recover && !init?.signal?.aborted) {
      let recovery = pending.get(url.origin);
      if (!recovery && !attempted.has(url.origin)) {
        attempted.add(url.origin);
        recovery = recover(url.origin).finally(() => pending.delete(url.origin));
        pending.set(url.origin, recovery);
      }
      if (recovery) {
        const result = await recovery;
        if (result === "deferred") attempted.delete(url.origin);
        if (result === "ready" && !init?.signal?.aborted) {
          attempted.delete(url.origin);
          return fetch(resource, init);
        }
      }
    }
    if (response) return response;
    throw failure;
  };
}
