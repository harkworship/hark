import { useId, useRef, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import { cn, TALL_HIT } from "@/lib/utils"
import type { CountdownState } from "@/types"

const ON_ZERO: { value: CountdownState["onZero"]; label: string; hint: string }[] = [
  { value: "black", label: "Go black", hint: "Blank the screen at zero" },
  { value: "hold", label: "Hold 0:00", hint: "Keep showing 0:00" },
  { value: "message", label: "Show message", hint: "Show the end message" },
]

/** A day. A timer longer than about 24 days would end at once and black the room. */
const MAX_MINUTES = 24 * 60
/** A quiet word to press beside the background video. */
const LINK = cn(TALL_HIT, "h-6 shrink-0 rounded px-1 text-2xs text-text-3 hover:text-text")

/**
 * Start Countdown dialog. It computes the end time once and puts a countdown
 * that ticks on its own on the live output. An optional looping video can play
 * behind it.
 */
export function CountdownDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  // As typed, so the field can be empty on the way to another number.
  const [minutes, setMinutes] = useState("5")
  const length = Math.round(Number(minutes) * 60) * 1000
  const [message, setMessage] = useState("Service begins in")
  const [onZero, setOnZero] = useState<CountdownState["onZero"]>("black")
  const [endMessage, setEndMessage] = useState("Welcome!")
  const [bgPath, setBgPath] = useState<string | undefined>(undefined)
  // A long video takes a while to copy. Going live meanwhile would leave it out.
  const [adding, setAdding] = useState(false)
  const pick = useRef(0)
  const id = useId()

  const chooseVideo = async () => {
    const mine = ++pick.current
    setAdding(true)
    const path = await pickThemeBackgroundVideo().finally(() => {
      if (mine === pick.current) setAdding(false)
    })
    // A video that was skipped while it was copying stays off.
    if (path && mine === pick.current) setBgPath(path)
  }

  const skipVideo = () => {
    pick.current++
    setAdding(false)
  }

  const start = () => {
    useBroadcastStore.getState().startCountdown({
      endsAtEpochMs: Date.now() + length,
      message: message.trim(),
      onZero,
      endMessage: endMessage.trim() || undefined,
      backgroundVideoPath: bgPath,
    })
    onOpenChange(false)
  }

  const bgName = bgPath ? bgPath.replace(/.*[\\/]/, "") : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Start countdown</DialogTitle>
          <DialogDescription>Put a pre-service countdown on the live output.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <label htmlFor={`${id}-minutes`} className="w-24 text-xs text-text-3">
              Minutes
            </label>
            <Input
              id={`${id}-minutes`}
              type="number"
              min={0}
              max={MAX_MINUTES}
              step={0.5}
              value={minutes}
              onChange={(e) =>
                setMinutes(
                  Number(e.target.value) > MAX_MINUTES ? String(MAX_MINUTES) : e.target.value,
                )
              }
              className="w-24"
            />
          </div>

          <div className="flex items-center gap-3">
            <label htmlFor={`${id}-message`} className="w-24 shrink-0 text-xs text-text-3">
              Message
            </label>
            <Input
              id={`${id}-message`}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span id={`${id}-zero`} className="text-xs text-text-3">
              At zero
            </span>
            <div role="group" aria-labelledby={`${id}-zero`} className="flex items-center gap-1">
              {ON_ZERO.map((o) => (
                <button
                  key={o.value}
                  title={o.hint}
                  aria-pressed={onZero === o.value}
                  onClick={() => setOnZero(o.value)}
                  className={cn(
                    TALL_HIT,
                    "h-6 rounded border px-2 text-2xs font-medium transition-colors",
                    onZero === o.value
                      ? "border-sel-edge bg-sel text-sel-text"
                      : "border-control-line text-text-3 hover:text-text",
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          {onZero === "message" && (
            <div className="flex items-center gap-3">
              <label htmlFor={`${id}-end`} className="w-24 shrink-0 text-xs text-text-3">
                End message
              </label>
              <Input
                id={`${id}-end`}
                value={endMessage}
                onChange={(e) => setEndMessage(e.target.value)}
              />
            </div>
          )}

          <div className="flex items-center gap-3">
            <span id={`${id}-background`} className="w-24 shrink-0 text-xs text-text-3">
              Background
            </span>
            <div
              role="group"
              aria-labelledby={`${id}-background`}
              className="flex min-w-0 flex-1 items-center gap-2"
            >
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                disabled={adding}
                onClick={() => void chooseVideo()}
              >
                {adding ? "Adding video…" : bgName ? "Change video" : "Choose video"}
              </Button>
              {adding && (
                <button onClick={skipVideo} className={LINK}>
                  Skip video
                </button>
              )}
              {bgName && !adding && (
                <>
                  <span className="min-w-0 flex-1 truncate text-2xs text-text-3">{bgName}</span>
                  <button onClick={() => setBgPath(undefined)} className={LINK}>
                    Clear
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={start} disabled={adding || length <= 0}>
            Go live
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
