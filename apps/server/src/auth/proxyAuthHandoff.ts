import type { ProxyAuthHandoffPayload } from "@t3tools/contracts";
import type { DpopPublicJwk } from "@t3tools/shared/dpopCommon";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import { CompactEncrypt, importJWK } from "jose";

/** Called only after approving the handoff; this creates no T3 session or scope grant. */
export async function sealProxyAuthHandoff(input: {
  readonly payload: ProxyAuthHandoffPayload;
  readonly publicKey: DpopPublicJwk;
}): Promise<string> {
  try {
    const key = await importJWK(input.publicKey, "ECDH-ES");
    return await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(input.payload)))
      .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM", typ: "t3-proxy-auth+jwe" })
      .setKeyManagementParameters({
        apu: Result.getOrThrow(Base64Url.decode(input.payload.state)),
        apv: new TextEncoder().encode(input.payload.origin),
      })
      .encrypt(key);
  } catch {
    throw new Error("Could not complete proxy sign-in. Start sign-in again.");
  }
}
