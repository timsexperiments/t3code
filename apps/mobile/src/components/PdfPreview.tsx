import { useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { FilePreviewLoading, FilePreviewNotice } from "../features/files/FilePreviewFeedback";
import { useEnvironmentMediaSource } from "../native/useEnvironmentMediaSource";
import { Button } from "./ui/Button";

export function PdfPreview(props: { readonly uri: string }) {
  const [error, setError] = useState<string | null>(null);
  const document = useEnvironmentMediaSource(props.uri);
  if (document.failed)
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-card">
        <FilePreviewNotice title="Could not load PDF">
          The document session could not be renewed.
        </FilePreviewNotice>
        <Button label="Try again" onPress={document.retry} />
      </View>
    );
  if (document.source === null)
    return <FilePreviewLoading message="Loading PDF..." background="card" />;
  return (
    <View className="flex-1 bg-card">
      {error ? <FilePreviewNotice title="Could not load PDF">{error}</FilePreviewNotice> : null}
      <WebView
        source={document.source}
        sharedCookiesEnabled
        originWhitelist={["*"]}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        startInLoadingState
        onError={(event) =>
          setError(event.nativeEvent.description || "The PDF could not be loaded.")
        }
        onHttpError={(event) =>
          setError(`The server returned HTTP ${event.nativeEvent.statusCode}.`)
        }
        renderLoading={() => <FilePreviewLoading message="Loading PDF..." background="card" />}
        style={{ flex: 1, backgroundColor: "transparent" }}
      />
    </View>
  );
}
