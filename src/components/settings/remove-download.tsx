import { useRef, useState, type ComponentProps } from "react"
import { Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StudioConfirm } from "@/components/ui/confirm"

/**
 * Removes something Hark downloaded, once the operator has said yes. With no
 * internet on a Sunday there is no getting it back.
 */
export function RemoveDownload({
  ask,
  body,
  label = "Remove",
  removing,
  disabled = removing,
  onRemove,
  ...props
}: {
  /** The question, such as "Remove NIV from this computer?". */
  ask: string
  /** What goes with it, and what getting it back takes. */
  body: string
  label?: string
  removing: boolean
  onRemove: () => void
} & Omit<ComponentProps<typeof Button>, "variant" | "onClick" | "children">) {
  const [asking, setAsking] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const gone = useRef(false)
  const answer = (yes: boolean) => {
    gone.current = yes
    setAsking(false)
    if (yes) onRemove()
  }
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        disabled={disabled}
        {...props}
        onClick={() => setAsking(true)}
      >
        <Trash2Icon aria-hidden />
        {removing ? "Removing…" : label}
      </Button>
      <StudioConfirm
        open={asking}
        title={ask}
        body={body}
        onCancel={() => answer(false)}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          // The button is off while it removes, so focus stays in Settings itself.
          const to = gone.current ? button.current?.closest<HTMLElement>('[role="dialog"]') : null
          ;(to ?? button.current)?.focus()
        }}
      >
        <Button data-autofocus variant="ghost" onClick={() => answer(false)}>
          Keep it
        </Button>
        {/* The second press of a double click on the bin is not an answer. */}
        <Button onClick={(e) => e.detail < 2 && answer(true)}>Remove</Button>
      </StudioConfirm>
    </>
  )
}
