import { CompactEncrypt, importJWK } from "jose";
import * as Result from "effect/Result";
import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import { decryptProxyAuthHandoff, proxyAuthPublicKey } from "./proxyAuthHandoff.ts";

const origin = "https://environment.example.test";
const state = Base64Url.encode(new Uint8Array(32).fill(7));
const privateKey = new Uint8Array(32).fill(1);
const now = 1_800_000_000_000;
const payload = {
  version: 1,
  origin,
  state,
  expiresAt: now + 30_000,
  credential: { kind: "cloudflare-access", token: "gateway-secret" },
};

const encrypt = async (body: unknown = payload) =>
  new CompactEncrypt(new TextEncoder().encode(JSON.stringify(body)))
    .setProtectedHeader({
      alg: "ECDH-ES",
      enc: "A256GCM",
      typ: "t3-proxy-auth+jwe",
    })
    .setKeyManagementParameters({
      apu: Result.getOrThrow(Base64Url.decode(state)),
      apv: new TextEncoder().encode(origin),
    })
    .encrypt(await importJWK(proxyAuthPublicKey(privateKey), "ECDH-ES"));

const decrypt = (
  compactJwe: string,
  overrides: Partial<Parameters<typeof decryptProxyAuthHandoff>[0]> = {},
) =>
  decryptProxyAuthHandoff({
    compactJwe,
    privateKey,
    origin,
    state,
    now,
    decryptAesGcm: async ({ key, iv, ciphertext, tag, additionalData }) => {
      const combined = new Uint8Array(ciphertext.length + tag.length);
      combined.set(ciphertext);
      combined.set(tag, ciphertext.length);
      const imported = await crypto.subtle.importKey("raw", new Uint8Array(key), "AES-GCM", false, [
        "decrypt",
      ]);
      return new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: new Uint8Array(iv),
            additionalData: new Uint8Array(additionalData),
          },
          imported,
          combined,
        ),
      );
    },
    ...overrides,
  });

describe("proxy auth browser handoff", () => {
  it("decrypts a standard JOSE envelope without needing gateway access for a code exchange", async () => {
    const jwe = await encrypt();
    expect(jwe).not.toContain("gateway-secret");
    expect(await decrypt(jwe)).toEqual(payload);
  });

  it("also transports an Entra credential without changing the handshake", async () => {
    const body = {
      ...payload,
      credential: {
        kind: "entra-configuration",
        configuration: {
          kind: "entra-application-proxy",
          tenantId: "11111111-1111-4111-8111-111111111111",
          clientId: "22222222-2222-4222-8222-222222222222",
          scope: "api://resource/user_impersonation",
        },
        sessionCookieName: "t3_session_test",
      },
    };
    expect(await decrypt(await encrypt(body))).toEqual(body);
  });

  it.each([
    { state: Base64Url.encode(new Uint8Array(32).fill(8)) },
    { origin: "https://another-environment.example.test" },
    { origin: "http://environment.example.test" },
    { origin: `${origin}/path` },
    { privateKey: new Uint8Array(32).fill(2) },
  ])("rejects a callback for a different request, device, or origin: %j", async (overrides) => {
    await expect(decrypt(await encrypt(), overrides)).rejects.toThrow("invalid or expired");
  });

  it.each([
    { ...payload, version: 2 },
    { ...payload, state: Base64Url.encode(new Uint8Array(32).fill(8)) },
    { ...payload, origin: "https://another-environment.example.test" },
    { ...payload, expiresAt: now - 30_000 },
    { ...payload, expiresAt: now - 30_001 },
    { ...payload, expiresAt: now + 90_001 },
    { ...payload, credential: { kind: "cloudflare-access", token: "" } },
    { ...payload, credential: { kind: "cloudflare-access", token: "secret\r\nInjected: true" } },
  ])("rejects invalid or expired credential payloads", async (body) => {
    await expect(decrypt(await encrypt(body))).rejects.toThrow("invalid or expired");
  });

  it.each([-30_000, 29_999])("allows small phone/server clock differences: %dms", async (skew) => {
    const envelope = await encrypt({ ...payload, expiresAt: now + 60_000 });
    expect(await decrypt(envelope, { now: now + skew })).toMatchObject({ origin });
  });

  it("rejects altered ciphertext and never includes credentials in its errors", async () => {
    const jwe = await encrypt();
    const parts = jwe.split(".");
    parts[3] = "AAAA";
    await expect(decrypt(parts.join("."))).rejects.toThrow(
      /^The proxy sign-in response is invalid or expired\. Start sign-in again\.$/,
    );
    await expect(decrypt("gateway-secret")).rejects.toThrow(
      /^The proxy sign-in response is invalid or expired\. Start sign-in again\.$/,
    );
  });
});
