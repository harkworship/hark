/**
 * The last button in a row of swatches: the full colour picker in a popover.
 * While the colour is none of the row's, the button shows it as the picked
 * swatch, so the row always says what is in use.
 */
import { PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StudioPopover } from "../shell"
import { ColourPicker, type ColourStep } from "../colour-picker"
import { draft, themeColours } from "./actions"
import { themeUi } from "./studio-ui"

export function MoreColours({
  value,
  listed,
  onChange,
  label = "More colours",
}: {
  value: string
  /** The colours the row already shows. */
  listed: string[]
  onChange: (hex: string, final: ColourStep) => void
  label?: string
}) {
  const custom = !listed.some((c) => c.toLowerCase() === value.toLowerCase())
  return (
    <StudioPopover
      label={label}
      className="w-80"
      onOpenChange={(o) => themeUi.set({ menuOpen: o })}
      trigger={
        custom ? (
          <button
            type="button"
            aria-label={`${label}, now ${value}`}
            aria-pressed
            className="size-9 rounded-full border border-control-line ring-2 ring-chalk ring-offset-2 ring-offset-surface outline-none focus-visible:shadow-focus"
            style={{ background: value }}
          />
        ) : (
          <Button
            type="button"
            aria-label={label}
            variant="outline"
            size="icon"
            className="size-9 border-field-edge"
          >
            <PlusIcon className="size-4" />
          </Button>
        )
      }
    >
      <ColourPicker value={value} onChange={onChange} documentColours={themeColours(draft())} />
    </StudioPopover>
  )
}
