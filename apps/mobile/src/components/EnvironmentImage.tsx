import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { useEffect, useEffectEvent } from "react";

import { cacheEnvironmentImage, isEnvironmentImageUrl } from "../lib/environmentImage";

const sourceFamily = Atom.family((source: { readonly uri: string; readonly cacheKey?: string }) =>
  Atom.make(
    Effect.tryPromise({
      try: (signal) => cacheEnvironmentImage(source, signal),
      catch: () => new Error("The environment image could not be loaded."),
    }),
  ),
);

function CachedEnvironmentImage(
  props: ImageProps & { readonly remote: ImageSource & { uri: string } },
) {
  const result = useAtomValue(
    sourceFamily({
      uri: props.remote.uri,
      ...(props.remote.cacheKey ? { cacheKey: props.remote.cacheKey } : {}),
    }),
  );
  const failed = AsyncResult.isFailure(result);
  const reportFailure = useEffectEvent(() =>
    props.onError?.({ error: "The environment image could not be loaded." }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports an asynchronous authenticated download failure through the image's existing error handling
  useEffect(() => {
    if (failed) reportFailure();
  }, [failed]);
  const { remote, ...imageProps } = props;
  return (
    <Image
      {...imageProps}
      source={AsyncResult.isSuccess(result) ? { ...remote, uri: result.value } : null}
    />
  );
}

/** Keeps local icons and public images on the normal native loader. */
export function EnvironmentImage(props: ImageProps) {
  const source = props.source;
  const uri =
    typeof source === "string"
      ? source
      : typeof source === "object" && source !== null && "uri" in source
        ? source.uri
        : undefined;
  if (typeof uri !== "string" || !isEnvironmentImageUrl(uri)) return <Image {...props} />;
  const remote =
    typeof source === "object" && source !== null && "uri" in source ? { ...source, uri } : { uri };
  return <CachedEnvironmentImage key={uri} {...props} remote={remote} />;
}
