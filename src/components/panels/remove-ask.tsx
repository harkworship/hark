import { StudioConfirm } from "@/components/studio/theme-kind"
import { Button } from "@/components/ui/button"

/** Something about to leave the library, and what goes with it. */
export interface Removal {
  name: string
  body: string
  remove: () => void
}

/** The question before a deck or a file leaves the library. `removal` is null while none is asked about. */
export function RemoveAsk({ removal, onClose }: { removal: Removal | null; onClose: () => void }) {
  return (
    <StudioConfirm
      open={removal !== null}
      title={removal ? `Remove ${removal.name} from the library?` : ""}
      body={removal?.body ?? ""}
      onCancel={onClose}
    >
      <Button data-autofocus variant="ghost" onClick={onClose}>
        Keep it
      </Button>
      <Button
        onClick={() => {
          removal?.remove()
          onClose()
        }}
      >
        Remove
      </Button>
    </StudioConfirm>
  )
}
