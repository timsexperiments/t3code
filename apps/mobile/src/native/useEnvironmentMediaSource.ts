import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { useId } from "react";

import { environmentMediaSource } from "../lib/environmentMediaSource";
import { environmentDocumentSource } from "../lib/environmentDocument";

const sources = Atom.family(
  (key: {
    readonly uri: string;
    readonly owner: string;
    readonly revision: number;
    readonly document: boolean;
  }) =>
    Atom.make(
      Effect.tryPromise({
        try: (signal) =>
          key.document
            ? environmentDocumentSource(key.uri, signal)
            : environmentMediaSource(key.uri),
        catch: () => new Error("The document session could not be renewed. Try again."),
      }),
    ),
);

const noSource = Atom.make(
  AsyncResult.initial<Awaited<ReturnType<typeof environmentMediaSource>>, Error>(),
);

/** Each document opens with a fresh gateway credential, without exposing it to its scripts. */
function useEnvironmentSource(uri: string | null, revision: number, document: boolean) {
  const owner = useId();
  const atom = uri === null ? noSource : sources({ uri, owner, revision, document });
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  return {
    source: AsyncResult.isSuccess(result) && !result.waiting ? result.value : null,
    failed: AsyncResult.isFailure(result) && !result.waiting,
    retry,
  };
}

export function useEnvironmentMediaSource(uri: string | null, revision = 0) {
  return useEnvironmentSource(uri, revision, false);
}

export function useEnvironmentDocumentSource(uri: string | null) {
  return useEnvironmentSource(uri, 0, true);
}
