import { CloudIcon } from "lucide-react"
import { ApiKeyPrompt } from "@/components/ui/api-key-prompt"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { signIn } from "@/engine/cloud"
import { useUiStore } from "@/stores/ui-store"

/** The engine asks for a missing key, or a sign-in, through ui-store. This shows the ask. */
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
      <Dialog open={prompt === "cloud"} onOpenChange={close}>
        <DialogContent className="sm:max-w-[420px]" showCloseButton={false}>
          <DialogHeader>
            <div className="mx-auto mb-3 flex size-14 items-center justify-center rounded-full bg-control text-text-3">
              <CloudIcon className="size-6" strokeWidth={1.5} />
            </div>
            <DialogTitle className="text-center">Sign in to Hark Cloud</DialogTitle>
            <DialogDescription className="text-center">
              Sermon summaries are written by Hark Cloud. They need a free Hark Cloud account.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col gap-2 sm:flex-col">
            <Button
              className="w-full"
              onClick={() => {
                close(false)
                void signIn()
              }}
            >
              Sign in
            </Button>
            <Button variant="ghost" className="w-full text-text-3" onClick={() => close(false)}>
              Not now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
