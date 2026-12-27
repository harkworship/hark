import { useState } from "react"
import { ChevronLeftIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { useLogo } from "@/hooks/use-logo"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { useUiStore } from "@/stores/ui-store"
import { LogoPicker } from "./logo-picker"
import { LogoView } from "./logo-view"

/** The Logo window: the logo and how it plays, or the picker while there is none. */
export function LogoWindow() {
  const open = useUiStore((s) => s.logoOpen)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && useUiStore.getState().closeLogo()}>
      <DialogContent
        flush
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          // Back to the row it opened from, when Set up screens is under it.
          e.preventDefault()
          document.getElementById("screens-logo")?.focus()
        }}
        className="flex max-h-[calc(100vh-2rem)] w-[760px] flex-col rounded-2xl bg-surface has-data-picker:w-[920px] sm:max-w-[calc(100%-2rem)]"
      >
        <Body />
      </DialogContent>
    </Dialog>
  )
}

/** Unmounts with the window, so each open starts on the logo. */
function Body() {
  const current = useLogo()
  const [changing, setChanging] = useState(false)
  const key = useKeyLabel("logo")
  if (current && !changing) {
    return (
      <>
        <Header title="Logo" about={`What the room sees when you press ${key || "Logo"}.`} />
        <LogoView key={current.logo.id} {...current} onChange={() => setChanging(true)} />
      </>
    )
  }
  const back = current ? () => setChanging(false) : undefined
  return (
    <div data-picker className="flex h-[580px] min-h-0 shrink flex-col">
      <Header
        title={current ? "Change the logo" : "Choose a logo"}
        about="A picture, a video or a presentation. The room doesn't change."
        onBack={back}
      />
      <LogoPicker inUse={current?.logo.id ?? null} onDone={() => setChanging(false)} />
    </div>
  )
}

function Header({ title, about, onBack }: { title: string; about: string; onBack?: () => void }) {
  return (
    <header
      className={cn(
        "flex shrink-0 items-center gap-3 border-b border-card-edge py-3 pr-4 short:py-2 tight:py-1.5",
        onBack ? "pl-4" : "pl-6",
      )}
    >
      {onBack && (
        <Button variant="outline" size="icon" className="short:size-9" onClick={onBack}>
          <ChevronLeftIcon />
          <span className="sr-only">Back to the logo</span>
        </Button>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-text-2">{about}</DialogDescription>
      </div>
      <DialogClose asChild>
        <Button variant="outline" size="icon" className="short:size-9">
          <XIcon />
          <span className="sr-only">Close</span>
        </Button>
      </DialogClose>
    </header>
  )
}
