import { useEffect, useRef } from "react"
import { StudioConfirm } from "@/components/studio/theme-kind"
import { Button } from "@/components/ui/button"

/** Something about to leave the library, and what goes with it. */
export interface Removal {
  name: string
  body: string
  remove: () => void
  /** Puts focus back in the list once the question closes. See `wayBack`. */
  back?: (gone: boolean) => void
}

/** The question before a deck or a file leaves the library. `removal` is null while none is asked about. */
export function RemoveAsk({ removal, onClose }: { removal: Removal | null; onClose: () => void }) {
  // `removal` is null again by the time the question has closed.
  const back = useRef<Removal["back"]>(undefined)
  const gone = useRef(false)
  useEffect(() => {
    if (!removal) return
    back.current = removal.back
    gone.current = false
  }, [removal])
  return (
    <StudioConfirm
      open={removal !== null}
      title={removal ? `Remove ${removal.name} from the library?` : ""}
      body={removal?.body ?? ""}
      onCancel={onClose}
      onCloseAutoFocus={(e) => {
        if (!back.current) return
        e.preventDefault()
        back.current(gone.current)
      }}
    >
      <Button data-autofocus variant="ghost" onClick={onClose}>
        Keep it
      </Button>
      <Button
        onClick={() => {
          gone.current = true
          removal?.remove()
          onClose()
        }}
      >
        Remove
      </Button>
    </StudioConfirm>
  )
}
