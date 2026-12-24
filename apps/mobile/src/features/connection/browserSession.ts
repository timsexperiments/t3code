import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";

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

export function isGatewaySignInResponse(response: Response): boolean {
  const challenge = response.headers.get("www-authenticate");
  if (challenge && /^Cloudflare-Access(?:\s|$)/i.test(challenge)) {
    return response.status >= 300 && response.status < 500;
  }
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  return (
    (response.ok || response.status === 401 || response.status === 403) &&
    (type === "text/html" || type === "application/xhtml+xml")
  );
}

export async function checkBrowserSession(input: {
  readonly origin: string;
  readonly synchronizeCookies: (origin: string) => Promise<void>;
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal;
  readonly credentials?: "include" | "omit";
  readonly resolve?: MessageResolver;
}): Promise<BrowserSessionCheck> {
  const m = input.resolve ?? mSource;
  try {
    if (input.credentials !== "omit") await input.synchronizeCookies(input.origin);
    const response = await input.fetch(`${input.origin}/.well-known/t3/environment`, {
      credentials: input.credentials ?? "include",
      cache: "no-store",
      redirect: "manual",
      signal: input.signal,
    });
    if (isGatewaySignInResponse(response)) {
      return { kind: "sign-in-required" };
    }
    if (!response.ok) {
      return {
        kind: "unavailable",
        message: m(msg("The environment returned HTTP {status}. Check the host and try again."), {
          status: response.status,
        }),
      };
    }
    if (response.url && browserSessionOrigin(response.url) !== input.origin) {
      return {
        kind: "unavailable",
        message: m(msg("Sign-in did not return to this environment.")),
      };
    }
    try {
      decodeDescriptor(await response.json());
      return { kind: "ready" };
    } catch {
      return {
        kind: "unavailable",
        message: m(msg("This address did not return a T3 Code environment.")),
      };
    }
  } catch {
    return {
      kind: "unavailable",
      message: m(
        msg("Could not reach the environment. Check your connection and the host address."),
      ),
    };
  }
}
