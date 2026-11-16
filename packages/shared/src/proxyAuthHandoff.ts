import { ProxyAuthHandoffPayload, ProxyAuthState } from "@t3tools/contracts";
import { p256 } from "@noble/curves/nist";
import { sha256 } from "@noble/hashes/sha2";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { DpopPublicJwk } from "./dpopCommon.ts";

const ProtectedHeader = Schema.Struct({
  alg: Schema.Literal("ECDH-ES"),
  enc: Schema.Literal("A256GCM"),
  typ: Schema.Literal("t3-proxy-auth+jwe"),
  epk: DpopPublicJwk,
  apu: ProxyAuthState,
  apv: Schema.String,
});

const decodeJsonHeader = Schema.decodeUnknownSync(Schema.fromJsonString(ProtectedHeader), {
  onExcessProperty: "error",
});
const decodeJsonPayload = Schema.decodeUnknownSync(Schema.fromJsonString(ProxyAuthHandoffPayload));
const decodeBytes = (value: string) => Result.getOrThrow(Base64Url.decode(value));
const encodeBytes = (value: Uint8Array) => Base64Url.encode(value);
const CLOCK_TOLERANCE_MS = 30_000;

export function proxyAuthPublicKey(privateKey: Uint8Array): DpopPublicJwk {
  const publicKey = p256.getPublicKey(privateKey, false);
  return {
    kty: "EC",
    crv: "P-256",
    x: encodeBytes(publicKey.slice(1, 33)),
    y: encodeBytes(publicKey.slice(33)),
  };
}

const uint32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};
const concat = (...parts: ReadonlyArray<Uint8Array>) => {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};
const lengthPrefixed = (bytes: Uint8Array) => concat(uint32(bytes.length), bytes);

/**
 * Decrypts a standard ECDH-ES/A256GCM JWE using the platform's AES-GCM implementation.
 * A code exchange alone cannot bootstrap gateway access: the proxy blocks that first request too.
 * Encrypting to an ephemeral device key keeps even an intercepted app callback confidential.
 */
export async function decryptProxyAuthHandoff(input: {
  readonly compactJwe: string;
  readonly privateKey: Uint8Array;
  readonly origin: string;
  readonly state: string;
  readonly now: number;
  readonly decryptAesGcm: (input: {
    readonly key: Uint8Array;
    readonly iv: Uint8Array;
    readonly ciphertext: Uint8Array;
    readonly tag: Uint8Array;
    readonly additionalData: Uint8Array;
  }) => Promise<Uint8Array>;
}): Promise<ProxyAuthHandoffPayload> {
  try {
    if (input.compactJwe.length > 32_768) throw new Error();
    const parts = input.compactJwe.split(".");
    if (parts.length !== 5) throw new Error();
    const [encodedHeader, encryptedKey, encodedIv, encodedCiphertext, encodedTag] = parts;
    if (!encodedHeader || encryptedKey !== "" || !encodedIv || !encodedCiphertext || !encodedTag) {
      throw new Error();
    }
    const header = decodeJsonHeader(new TextDecoder().decode(decodeBytes(encodedHeader)));
    const origin = new URL(input.origin);
    if (origin.protocol !== "https:" || origin.origin !== input.origin) throw new Error();
    if (header.apu !== input.state || header.apv !== Base64Url.encode(input.origin))
      throw new Error();
    const x = decodeBytes(header.epk.x);
    const y = decodeBytes(header.epk.y);
    if (x.length !== 32 || y.length !== 32) throw new Error();
    const sharedSecret = p256
      .getSharedSecret(input.privateKey, concat(new Uint8Array([4]), x, y), false)
      .slice(1, 33);
    // RFC 7518 §4.6.2: Concat KDF, SHA-256, a single round for a 256-bit content key.
    const key = sha256(
      concat(
        uint32(1),
        sharedSecret,
        lengthPrefixed(new TextEncoder().encode("A256GCM")),
        lengthPrefixed(decodeBytes(header.apu)),
        lengthPrefixed(decodeBytes(header.apv)),
        uint32(256),
      ),
    );
    const iv = decodeBytes(encodedIv);
    const tag = decodeBytes(encodedTag);
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const plaintext = await input.decryptAesGcm({
      key,
      iv,
      tag,
      ciphertext: decodeBytes(encodedCiphertext),
      additionalData: new TextEncoder().encode(encodedHeader),
    });
    const payload = decodeJsonPayload(new TextDecoder().decode(plaintext));
    if (
      payload.origin !== input.origin ||
      payload.state !== input.state ||
      !Number.isSafeInteger(payload.expiresAt) ||
      // Phone and server clocks can differ slightly even when both synchronize automatically.
      payload.expiresAt <= input.now - CLOCK_TOLERANCE_MS ||
      payload.expiresAt > input.now + 60_000 + CLOCK_TOLERANCE_MS ||
      (payload.credential.kind === "cloudflare-access" &&
        (!payload.credential.token || /[\r\n]/u.test(payload.credential.token)))
    )
      throw new Error();
    return payload;
  } catch {
    // Parsing and crypto errors may contain input. Never expose a credential in an error report.
    throw new Error("The proxy sign-in response is invalid or expired. Start sign-in again.");
  }
}
