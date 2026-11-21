import { ApiKeyPrompt } from "@/components/ui/api-key-prompt"
import { useUiStore } from "@/stores/ui-store"

/** The engine asks for a missing key through ui-store. This shows the ask. */
export function KeyPrompts() {
  const prompt = useUiStore((s) => s.keyPrompt)
  const close = (open: boolean) => {
    if (!open) useUiStore.getState().setKeyPrompt(null)
  }
  return (
    <>
      <ApiKeyPrompt
        open={prompt === "deepgram"}
        onOpenChange={close}
        service="Deepgram"
        description="Live transcription with Deepgram needs an API key. Add it in settings, or switch to on-device Whisper."
      />
      <ApiKeyPrompt
        open={prompt === "openrouter"}
        onOpenChange={close}
        service="OpenRouter"
        settingsSection="api-keys"
        description="Sermon summaries go through OpenRouter and need its API key. Add it in settings."
      />
    </>
  )
}
