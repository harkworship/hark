import { XIcon } from "lucide-react"
import { loadLater } from "@/components/load-later"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { Loader } from "@/components/ui/loader"
import { restoreSettingsFocus, useSettingsDialogStore } from "@/lib/settings-dialog"
import { serviceKeys, useServiceKeys, type KeyService } from "@/lib/service-keys"

const SettingsBody = loadLater(() => import("./settings-body").then((m) => m.SettingsBody))

/**
 * Settings: a list of sections on the left and the chosen one on the right.
 * Every change saves as it is made, except service keys, which save once the
 * service accepts them. The sections load the first time it opens. The frame is
 * here from the start, so focus, Esc and Close work while they do.
 */
export function SettingsDialog() {
  const open = useSettingsDialogStore((s) => s.isOpen)
  const active = useSettingsDialogStore((s) => s.activeSection)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) useSettingsDialogStore.getState().closeSettings()
      }}
    >
      <DialogContent
        showCloseButton={false}
        flush
        onCloseAutoFocus={(e) => {
          if (restoreSettingsFocus()) e.preventDefault()
        }}
        onEscapeKeyDown={(e) => {
          // Radix sees Esc before the key field does. In a key being edited,
          // Esc drops the edit and leaves Settings open.
          const target = e.target instanceof Element ? e.target : null
          const service = target?.closest("[data-key-service]")?.getAttribute("data-key-service")
          if (!service || useServiceKeys.getState()[service as KeyService].status === "idle") return
          e.preventDefault()
          serviceKeys.cancel(service as KeyService)
        }}
        // The notices row sits under the footer. The body gives up the height.
        className="grid h-[min(680px,calc(100vh-2rem))] w-[960px] grid-rows-[auto_minmax(0,1fr)_auto_auto] bg-ink sm:max-w-[min(960px,calc(100%-2rem))] short:h-[min(680px,calc(100vh-1rem))]"
      >
        <header className="flex h-16 items-center justify-between border-b border-hairline pr-3 pl-6 tight:h-14">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription className="sr-only">
            Microphone, speech, Bible, detection, words on screen, remote control, video feed, Hark
            Cloud, keys, shortcuts and help.
          </DialogDescription>
          <DialogClose asChild>
            <Button variant="outline" size="icon" aria-label="Close">
              <XIcon />
            </Button>
          </DialogClose>
        </header>

        <SettingsBody
          fallback={
            <div className="grid min-h-0 place-items-center">
              <Loader size={32} label="Opening Settings" />
            </div>
          }
        />

        <footer className="flex h-16 items-center justify-between gap-4 border-t border-hairline pr-3 pl-6 text-compact text-text-2 tight:h-14">
          <p>
            {active === "api-keys"
              ? "Keys save once Hark has checked them. Everything else saves as you change it."
              : "Changes save as you make them"}
            <span aria-hidden> · </span>
            <kbd className="font-sans font-semibold text-text">Esc</kbd> Close
          </p>
          <DialogClose asChild>
            <Button variant="outline">Done</Button>
          </DialogClose>
        </footer>
      </DialogContent>
    </Dialog>
  )
}
