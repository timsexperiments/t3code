import { useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View, type TextInputSelectionChangeEvent } from "react-native";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import {
  ComposerDictationCancelAction,
  ComposerDictationError,
  ComposerDictationPrimaryAction,
  ComposerDictationStartAction,
  ComposerDictationStatus,
  ComposerDictationToolbar,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";

/**
 * Dictation for a pull request text field, through the same recorder and transcription settings
 * as the thread composer. The field stays read-only while dictating, so the transcript lands at
 * the caret the field last reported, or at the end when it has none.
 */
export function usePullRequestDictation(input: {
  /** Names this field to dictation, so a recording started here lands here. */
  readonly ownerKey: string;
  /** Shown by the global dictation pill when this field is off screen. */
  readonly label: string;
  readonly value: string;
  readonly onChangeValue: (value: string) => void;
  readonly disabled: boolean;
}) {
  const resolveMessage = useMessages();
  // Kept through blur: tapping the mic must not lose where the user left the caret.
  const [caret, setCaret] = useState<ComposerEditorSelection | null>(null);
  const length = input.value.length;
  const selection = caret
    ? { start: Math.min(caret.start, length), end: Math.min(caret.end, length) }
    : { start: length, end: length };
  const voice = useVoiceInputController({
    ownerKey: input.ownerKey,
    label: input.label,
    readDraftMessage: () => input.value,
    selection,
    disabled: input.disabled,
    onChangeDraftMessage: input.onChangeValue,
    onChangeSelection: setCaret,
  });
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
  );
  return {
    voice,
    presentation,
    disabled: input.disabled,
    dictating: presentation.statusKind === "active",
    error: voice.state.phase === "error" ? voice.state.error : null,
    onSelectionChange: (event: TextInputSelectionChangeEvent) =>
      setCaret(event.nativeEvent.selection),
  };
}

export type PullRequestDictation = ReturnType<typeof usePullRequestDictation>;

/** A sheet's text field card, with the dictation controls under the text. */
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

/** The mic button, or while dictating, the cancel / waveform / finish row that fills its parent. */
export function PullRequestDictationControls(props: { readonly dictation: PullRequestDictation }) {
  const { voice, presentation, disabled } = props.dictation;
  if (!props.dictation.dictating) {
    return (
      <ComposerDictationStartAction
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
      <ComposerDictationToolbar showsDictation>
        <View className="h-11 flex-row items-center">
          <ComposerDictationCancelAction presentation={presentation} onCancel={voice.cancel} />
          <ComposerDictationStatus
            audioLevels={voice.audioLevels}
            elapsedSeconds={voice.elapsedSeconds}
            phase={voice.state.phase}
            presentation={presentation}
          />
          <ComposerDictationPrimaryAction
            state={voice.state}
            presentation={presentation}
            isAvailable={voice.isAvailable}
            disabled={disabled}
            onStart={voice.start}
            onConfirm={voice.stop}
            onCancel={voice.cancel}
          />
        </View>
      </ComposerDictationToolbar>
    </View>
  );
}
