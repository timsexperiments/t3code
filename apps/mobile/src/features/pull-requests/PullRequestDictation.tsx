import { useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View, type TextInputSelectionChangeEvent } from "react-native";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import {
  ComposerDictationError,
  ComposerDictationRow,
  ComposerDictationStartAction,
  useDictationAccessibilityFocus,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";

/**
 * Dictation for a pull request text field, on the thread composer's voice session. The caller
 * forwards `onSelectionChange` from its input, makes the input read-only while
 * `voice.freezesEditor`, and blocks submit while `voice.blocksSubmission`. The draft is read from
 * `value` as captured when recording starts, which is only correct because the input is frozen.
 */
export function usePullRequestDictation(input: {
  /** Unique per field, so a recording lands where it started. */
  readonly ownerKey: string;
  /** Names the field in the global dictation pill. */
  readonly label: string;
  readonly value: string;
  readonly onChangeValue: (value: string) => void;
  readonly disabled: boolean;
}) {
  const resolveMessage = useMessages();
  // Survives blur, so tapping the mic keeps the caret. Without one, dictation appends.
  const [caret, setCaret] = useState<ComposerEditorSelection | null>(null);
  const length = input.value.length;
  const voice = useVoiceInputController({
    ownerKey: input.ownerKey,
    label: input.label,
    readDraftMessage: () => input.value,
    selection: caret
      ? { start: Math.min(caret.start, length), end: Math.min(caret.end, length) }
      : { start: length, end: length },
    disabled: input.disabled,
    onChangeDraftMessage: input.onChangeValue,
    onChangeSelection: setCaret,
  });
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
  );
  const focus = useDictationAccessibilityFocus();
  return {
    voice,
    presentation,
    focus,
    disabled: input.disabled,
    dictating: presentation.statusKind === "active",
    error: voice.state.phase === "error" ? voice.state.error : null,
    onSelectionChange: (event: TextInputSelectionChangeEvent) =>
      setCaret(event.nativeEvent.selection),
  };
}

type PullRequestDictation = ReturnType<typeof usePullRequestDictation>;

/** Wraps a sheet's text input in a card with the dictation controls below it. */
export function PullRequestDictatedField(props: {
  readonly dictation: PullRequestDictation;
  readonly children: ReactNode;
}) {
  return (
    <View className="overflow-hidden rounded-[20px] bg-grouped-card">
      {props.children}
      <ComposerDictationError
        error={props.dictation.error}
        onDismiss={props.dictation.voice.cancel}
      />
      <View className="flex-row justify-end px-1">
        <PullRequestDictationControls dictation={props.dictation} />
      </View>
    </View>
  );
}

/** The mic button, or while dictating, the dictation row filling its parent. */
export function PullRequestDictationControls(props: { readonly dictation: PullRequestDictation }) {
  const { voice, presentation, focus, disabled, dictating } = props.dictation;
  if (!dictating) {
    return (
      <ComposerDictationStartAction
        ref={focus.startRef}
        state={voice.state}
        isAvailable={voice.isAvailable}
        disabled={disabled}
        onStart={voice.start}
        onCancel={voice.cancel}
      />
    );
  }
  return (
    <View className="min-w-0 flex-1">
      <ComposerDictationRow
        voice={voice}
        presentation={presentation}
        focus={focus}
        disabled={disabled}
      />
    </View>
  );
}
