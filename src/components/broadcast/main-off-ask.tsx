import type { useMainSwitch } from "@/engine/main-switch"
import { Button } from "@/components/ui/button"

/** The box under Main that asks before turning it off. */
export function MainOffAsk({ main }: { main: ReturnType<typeof useMainSwitch> }) {
  const { asking, canBlank, keepRef, keepOn, blankInstead, turnOff } = main
  if (!asking) return null
  return (
    <div
      role="group"
      aria-labelledby="main-off-title"
      className="flex flex-col gap-3 rounded-md bg-inset p-3"
    >
      <div className="flex flex-col gap-1">
        <p id="main-off-title" className="text-sm font-semibold text-text">
          Turn off the main screen?
        </p>
        <p className="text-compact text-text-2">
          The projector goes back to this computer&apos;s desktop, so the room may see your screen.
          Blank keeps it black. Esc keeps it on.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button ref={keepRef} variant="secondary" size="sm" autoFocus onClick={keepOn}>
          Keep it on
        </Button>
        {canBlank && (
          <Button variant="secondary" size="sm" onClick={blankInstead}>
            Blank instead
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={turnOff}>
          Turn off
        </Button>
      </div>
    </div>
  )
}
