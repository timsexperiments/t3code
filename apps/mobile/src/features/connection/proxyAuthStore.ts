import { ProxyAuthEntraConfiguration } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";
import * as SecureStore from "expo-secure-store";

import { ProxySignInRequiredError } from "./proxyAuthErrors";
import type { EntraProxySession } from "./entraProxySession";
import { refreshEntraProxySession } from "./entraProxySession";

const StoredSession = Schema.Struct({
  kind: Schema.Literal("entra-application-proxy"),
  origin: Schema.String,
  configuration: ProxyAuthEntraConfiguration,
  sessionCookieName: Schema.String,
  accessToken: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~+/=-]{1,16384}$/)),
  refreshToken: Schema.optionalKey(Schema.String),
  expiresAt: Schema.Number,
});
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(StoredSession));
const cached = new Map<string, EntraProxySession | null>();
const reads = new Map<string, Promise<EntraProxySession | null>>();
const renewals = new Map<string, Promise<EntraProxySession>>();
const writes = new Map<string, Promise<void>>();
const invalidRenewals = new Set<string>();
const generations = new Map<string, number>();
const key = (origin: string) => `t3code.proxy-auth.${Base64Url.encode(origin)}`;

function write(origin: string, operation: () => Promise<void>) {
  const pending = (writes.get(origin) ?? Promise.resolve()).catch(() => undefined).then(operation);
  writes.set(origin, pending);
  void pending
    .finally(() => {
      if (writes.get(origin) === pending) writes.delete(origin);
    })
    .catch(() => undefined);
  return pending;
}

async function persist(session: EntraProxySession, generation: number) {
  await write(session.origin, async () => {
    if (generation !== (generations.get(session.origin) ?? 0)) return;
    await SecureStore.setItemAsync(key(session.origin), JSON.stringify(session));
    if (generation === (generations.get(session.origin) ?? 0)) cached.set(session.origin, session);
  });
}

export async function saveProxySession(session: EntraProxySession) {
  const generation = (generations.get(session.origin) ?? 0) + 1;
  generations.set(session.origin, generation);
  cached.delete(session.origin);
  invalidRenewals.delete(session.origin);
  await persist(session, generation);
}

export async function clearProxySession(origin: string) {
  generations.set(origin, (generations.get(origin) ?? 0) + 1);
  cached.set(origin, null);
  invalidRenewals.delete(origin);
  await write(origin, () => SecureStore.deleteItemAsync(key(origin)));
}

async function load(origin: string): Promise<EntraProxySession | null> {
  if (cached.has(origin)) return cached.get(origin) ?? null;
  const active = reads.get(origin);
  if (active) return active;
  const generation = generations.get(origin) ?? 0;
  const read = (async () => {
    await writes.get(origin);
    const encoded = await SecureStore.getItemAsync(key(origin));
    let session: EntraProxySession | null = null;
    try {
      if (encoded) session = decode(encoded);
      if (session?.origin !== origin) session = null;
    } catch {
      /* Invalid cache data never authorizes a request. */
    }
    if (generation !== (generations.get(origin) ?? 0)) return null;
    cached.set(origin, session);
    return session;
  })();
  reads.set(origin, read);
  try {
    return await read;
  } finally {
    if (reads.get(origin) === read) reads.delete(origin);
  }
}

/** No interactive UI during reconnect or background work; the next user action can sign in. */
export async function readProxySession(origin: string): Promise<EntraProxySession | null> {
  const session = await load(origin);
  if (!session) return null;
  if (invalidRenewals.has(origin)) throw new ProxySignInRequiredError();
  if (session.expiresAt > Date.now() + 60_000) return session;
  const active = renewals.get(origin);
  if (active) return active;
  const generation = generations.get(origin) ?? 0;
  const renewal = (async () => {
    try {
      const next = await refreshEntraProxySession(session);
      if (generation !== (generations.get(origin) ?? 0)) throw new ProxySignInRequiredError();
      await persist(next, generation);
      if (generation !== (generations.get(origin) ?? 0)) throw new ProxySignInRequiredError();
      return next;
    } catch (error) {
      if (error instanceof ProxySignInRequiredError) {
        if (generation === (generations.get(origin) ?? 0)) invalidRenewals.add(origin);
        throw error;
      }
      throw error;
    }
  })();
  renewals.set(origin, renewal);
  try {
    return await renewal;
  } finally {
    if (renewals.get(origin) === renewal) renewals.delete(origin);
  }
}

/** HTTP discovery/ticket acquisition loads the secure session before the synchronous WS dial. */
export function peekProxySession(origin: string): EntraProxySession | null {
  const session = cached.get(origin);
  return session && session.expiresAt > Date.now() ? session : null;
}

/** Viewer transport selection must survive expiry; each native dial renews the credential. */
export function hasProxySession(origin: string): boolean {
  return cached.get(origin) != null;
}
