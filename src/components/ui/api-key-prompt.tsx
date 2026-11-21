import { useRef } from "react"
import { KeyRoundIcon } from "lucide-react"
import { openSettings } from "@/lib/settings-dialog"
import type { SettingsSection } from "@/lib/settings-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

interface ApiKeyPromptProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  service: string
  description?: string
  /** Settings section the "Open settings" button opens. Defaults to "api-keys". */
  settingsSection?: SettingsSection
}

export function ApiKeyPrompt({
  open,
  onOpenChange,
  service,
  description,
  settingsSection = "api-keys",
}: ApiKeyPromptProps) {
  // Settings opens once this dialog has closed, so the two never fight over focus.
  const settingsAfterClose = useRef(false)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[420px]"
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          if (!settingsAfterClose.current) return
          settingsAfterClose.current = false
          e.preventDefault()
          openSettings(settingsSection)
        }}
      >
        <DialogHeader>
          <div className="mx-auto mb-3 flex size-14 items-center justify-center rounded-full bg-control text-muted-foreground">
            <KeyRoundIcon className="size-6" strokeWidth={1.5} />
          </div>
          <DialogTitle className="text-center">{service} API key required</DialogTitle>
          <DialogDescription className="text-center">
            {description ?? `To use this feature, add your ${service} API key in settings.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-col gap-2 sm:flex-col">
          <Button
            className="w-full"
            onClick={() => {
              settingsAfterClose.current = true
              onOpenChange(false)
            }}
          >
            Open settings
          </Button>
          <Button
            variant="ghost"
            className="w-full text-muted-foreground"
            onClick={() => onOpenChange(false)}
          >
            Not now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
