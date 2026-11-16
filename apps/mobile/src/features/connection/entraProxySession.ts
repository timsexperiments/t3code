import type { ProxyAuthEntraConfiguration } from "@t3tools/contracts";
import {
  AuthRequest,
  TokenError,
  ResponseType,
  exchangeCodeAsync,
  refreshAsync,
  type TokenResponse,
} from "expo-auth-session";

import { ProxySignInRequiredError } from "./proxyAuthErrors";

export interface EntraProxySession {
  readonly kind: "entra-application-proxy";
  readonly origin: string;
  readonly configuration: ProxyAuthEntraConfiguration;
  readonly sessionCookieName: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresAt: number;
}

function endpoints(configuration: ProxyAuthEntraConfiguration) {
  const base = `https://login.microsoftonline.com/${configuration.tenantId}/oauth2/v2.0`;
  return { authorizationEndpoint: `${base}/authorize`, tokenEndpoint: `${base}/token` };
}
const scopes = (configuration: ProxyAuthEntraConfiguration) => [
  configuration.scope,
  "openid",
  "profile",
  "offline_access",
];

function sessionFromToken(
  input: {
    readonly origin: string;
    readonly configuration: ProxyAuthEntraConfiguration;
    readonly sessionCookieName: string;
  },
  token: TokenResponse,
  previousRefreshToken?: string,
): EntraProxySession {
  const expiresAt = (token.issuedAt + (token.expiresIn ?? 0)) * 1000;
  if (
    token.tokenType.toLowerCase() !== "bearer" ||
    !token.accessToken ||
    /[\r\n]/u.test(token.accessToken) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    throw new Error("Microsoft did not return a usable proxy session. Sign in again.");
  }
  const refreshToken = token.refreshToken ?? previousRefreshToken;
  return {
    kind: "entra-application-proxy",
    ...input,
    accessToken: token.accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt,
  };
}

export async function signInToEntraProxy(input: {
  readonly origin: string;
  readonly configuration: ProxyAuthEntraConfiguration;
  readonly sessionCookieName: string;
  readonly callbackUrl: string;
}) {
  const request = new AuthRequest({
    clientId: input.configuration.clientId,
    redirectUri: input.callbackUrl,
    responseType: ResponseType.Code,
    scopes: scopes(input.configuration),
    usePKCE: true,
  });
  const discovery = endpoints(input.configuration);
  const response = await request.promptAsync(discovery);
  if (response.type === "cancel" || response.type === "dismiss")
    return { kind: "cancelled" } as const;
  if (response.type !== "success" || !response.params.code || !request.codeVerifier) {
    throw new Error(
      "Microsoft sign-in could not complete. Check your account's access policy and try again.",
    );
  }
  // The native registration is a public client. No client secret is stored in the app.
  const token = await exchangeCodeAsync(
    {
      clientId: input.configuration.clientId,
      redirectUri: input.callbackUrl,
      code: response.params.code,
      scopes: scopes(input.configuration),
      extraParams: { code_verifier: request.codeVerifier },
    },
    discovery,
  );
  return { kind: "ready", session: sessionFromToken(input, token) } as const;
}

export async function refreshEntraProxySession(
  session: EntraProxySession,
): Promise<EntraProxySession> {
  if (!session.refreshToken) throw new ProxySignInRequiredError();
  try {
    const token = await refreshAsync(
      {
        clientId: session.configuration.clientId,
        refreshToken: session.refreshToken,
        scopes: scopes(session.configuration),
      },
      endpoints(session.configuration),
    );
    return sessionFromToken(session, token, session.refreshToken);
  } catch (error) {
    if (
      error instanceof TokenError &&
      ["invalid_grant", "interaction_required", "login_required", "consent_required"].includes(
        error.params.error ?? "",
      )
    ) {
      throw new ProxySignInRequiredError();
    }
    // oxlint-disable-next-line preserve-caught-error -- provider error payloads may contain credentials; expose a static failure only
    throw new Error("Could not renew the proxy session. Check your connection and try again.");
  }
}
