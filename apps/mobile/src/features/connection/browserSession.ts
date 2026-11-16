import { ProxySignInRequiredError } from "./proxyAuthErrors";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

export type BrowserSessionCheck =
  | { readonly kind: "ready" }
  | { readonly kind: "sign-in-required" }
  | { readonly kind: "unavailable"; readonly message: string };

export function browserSessionOrigin(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

export async function checkBrowserSession(input: {
  readonly origin: string;
  readonly synchronizeCookies: (origin: string) => Promise<void>;
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal;
  readonly credentials?: "include" | "omit";
}): Promise<BrowserSessionCheck> {
  try {
    if (input.credentials !== "omit") await input.synchronizeCookies(input.origin);
    const response = await input.fetch(`${input.origin}/.well-known/t3/environment`, {
      credentials: input.credentials ?? "include",
      cache: "no-store",
      redirect: "follow",
      signal: input.signal,
    });
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (
      (response.ok || response.status === 401 || response.status === 403) &&
      (contentType === "text/html" || contentType === "application/xhtml+xml")
    ) {
      return { kind: "sign-in-required" };
    }
    if (!response.ok) {
      return {
        kind: "unavailable",
        message: `The environment returned HTTP ${response.status}. Check the host and try again.`,
      };
    }
    if (response.url && browserSessionOrigin(response.url) !== input.origin) {
      return { kind: "unavailable", message: "Sign-in did not return to this environment." };
    }
    try {
      decodeDescriptor(await response.json());
      return { kind: "ready" };
    } catch {
      return { kind: "unavailable", message: "This address did not return a T3 Code environment." };
    }
  } catch (error) {
    if (error instanceof ProxySignInRequiredError) return { kind: "sign-in-required" };
    return {
      kind: "unavailable",
      message: "Could not reach the environment. Check your connection and the host address.",
    };
  }
}
