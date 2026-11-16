import { expect, it } from "vite-plus/test";
import { compactDecrypt, importJWK } from "jose";
import { proxyAuthPublicKey } from "@t3tools/shared/proxyAuthHandoff";
import * as Base64Url from "effect/encoding/Base64Url";

import { sealProxyAuthHandoff } from "./proxyAuthHandoff.ts";

it("seals gateway credentials to the initiating device using standard JOSE", async () => {
  const privateKey = new Uint8Array(32).fill(3);
  const publicKey = proxyAuthPublicKey(privateKey);
  const payload = {
    version: 1 as const,
    origin: "https://host.example.test",
    state: Base64Url.encode(new Uint8Array(32).fill(1)),
    expiresAt: 1_800_000_060_000,
    credential: { kind: "cloudflare-access" as const, token: "sensitive-gateway-token" },
  };
  const envelope = await sealProxyAuthHandoff({ payload, publicKey });
  expect(envelope).not.toContain(payload.credential.token);
  const key = await importJWK({ ...publicKey, d: Base64Url.encode(privateKey) }, "ECDH-ES");
  const { plaintext, protectedHeader } = await compactDecrypt(envelope, key);
  expect(protectedHeader.alg).toBe("ECDH-ES");
  expect(protectedHeader.enc).toBe("A256GCM");
  expect(JSON.parse(new TextDecoder().decode(plaintext))).toEqual(payload);
});
