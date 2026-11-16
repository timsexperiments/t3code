import type { File } from "expo-file-system";

import { proxyAuthenticatedStreamFetch } from "../features/connection/proxyAuthNetwork";

/** Expo's standalone downloader does not share Android's native cookie jar. */
export async function downloadRemoteFile(
  url: string,
  destination: Pick<File, "create" | "writableStream">,
  options: { readonly signal: AbortSignal; readonly expectedMediaType?: "image" },
): Promise<void> {
  const response = await proxyAuthenticatedStreamFetch(url, {
    credentials: "include",
    signal: options.signal,
  });
  if (
    !response.ok ||
    !response.body ||
    (options.expectedMediaType === "image" &&
      !response.headers.get("content-type")?.toLowerCase().startsWith("image/"))
  ) {
    await response.body?.cancel();
    throw new Error("Could not download the file. Check the connection and try again.");
  }
  try {
    destination.create();
    await response.body.pipeTo(destination.writableStream(), { signal: options.signal });
  } catch (cause) {
    if (!response.body.locked) await response.body.cancel().catch(() => undefined);
    throw cause;
  }
}
