import { decryptProxyAuthHandoff } from "@t3tools/shared/proxyAuthHandoff";
import { AESEncryptionKey, AESSealedData, aesDecryptAsync } from "expo-crypto";

export function openProxyAuthHandoff(
  input: Omit<Parameters<typeof decryptProxyAuthHandoff>[0], "decryptAesGcm">,
) {
  return decryptProxyAuthHandoff({
    ...input,
    decryptAesGcm: async ({ key, iv, ciphertext, tag, additionalData }) => {
      const imported = await AESEncryptionKey.import(key);
      return aesDecryptAsync(AESSealedData.fromParts(iv, ciphertext, tag), imported, {
        additionalData,
      });
    },
  });
}
