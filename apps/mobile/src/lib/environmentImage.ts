import { Image } from "expo-image";

export function isEnvironmentImageUrl(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" && url.pathname.startsWith("/api/assets/");
  } catch {
    return false;
  }
}

/** Native image loaders use separate HTTP clients; seed their existing disk cache via authenticated fetch. */
export async function cacheEnvironmentImage(
  input: { readonly uri: string; readonly cacheKey?: string },
  signal: AbortSignal,
): Promise<string> {
  if (!isEnvironmentImageUrl(input.uri)) return input.uri;
  signal.throwIfAborted();
  // Older native loaders can cache a gateway's HTTP 200 sign-in page under the image key.
  const cacheKey = `t3-authenticated-image:${input.cacheKey ?? input.uri}`;
  const cached = await Image.getCachePathAsync(cacheKey);
  if (cached) return cached.startsWith("file:") ? cached : `file://${cached}`;
  const { downloadAttachmentForPreview } = await import("./attachmentDownload");
  const downloaded = await downloadAttachmentForPreview({
    url: input.uri,
    attachment: { name: "environment-image", mimeType: "image/*" },
    signal,
  });
  if (!downloaded) {
    signal.throwIfAborted();
    throw new Error("The image could not be downloaded.");
  }
  try {
    signal.throwIfAborted();
    await Image.writeToCacheAsync(downloaded.uri, cacheKey);
    signal.throwIfAborted();
    const path = await Image.getCachePathAsync(cacheKey);
    if (!path) throw new Error("The image could not be cached.");
    return path.startsWith("file:") ? path : `file://${path}`;
  } finally {
    downloaded.dispose();
  }
}
