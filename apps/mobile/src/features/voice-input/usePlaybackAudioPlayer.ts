import { useReleasingSharedObjectWithLifecycle } from "expo";
import { createAudioPlayer } from "expo-audio";
import { useEffect, useEffectEvent } from "react";
import { disposeAudioPlayer } from "../../lib/audioSession";
import { environmentMediaSource } from "../../lib/environmentMediaSource";

export function usePlaybackAudioPlayer(uri: string | null, onSourceError?: () => void) {
  const remote = uri?.startsWith("https://") === true;
  // Keep the native ref alive until any pending activation and release finish.
  const player = useReleasingSharedObjectWithLifecycle(
    {
      factory: () => createAudioPlayer(remote ? null : uri, { updateInterval: 500 }),
      release: disposeAudioPlayer,
    },
    [uri],
  );
  const failed = useEffectEvent(() => onSourceError?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the proxy credential before loading a remote source into the native player
  useEffect(() => {
    if (!remote || uri === null) return;
    const controller = new AbortController();
    void environmentMediaSource(uri)
      .then((source) => {
        if (!controller.signal.aborted) player.replace(source);
      })
      .catch(() => {
        if (!controller.signal.aborted) failed();
      });
    return () => controller.abort();
  }, [player, uri, remote]);
  return player;
}
