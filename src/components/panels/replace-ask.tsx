import type { MouseEvent } from "react"
import { StudioConfirm } from "@/components/ui/confirm"
import { Button } from "@/components/ui/button"
import { songs, type Replacement } from "./hymnal-actions"

function bodyOf({ hymnal, imported, skipped }: Replacement): string {
  const file =
    skipped > 0
      ? `The new file has ${songs(imported)} Hark can read, and ${skipped} it can't.`
      : `The new file has ${songs(imported)}.`
  return `You imported this hymnal before, with ${songs(hymnal.songCount)}. ${file} If you replace it, songs already in the schedule get the new words. What's on screen stays as it is until you show it again. You can't undo this.`
}

/**
 * The question when a file has the name of a hymnal the operator imported
 * before. `replacement` is null while none is asked about.
 */
export function ReplaceAsk({
  replacement,
  onReplace,
  onKeepBoth,
  onClose,
  back,
}: {
  replacement: Replacement | null
  onReplace: (replacement: Replacement) => void
  onKeepBoth: (replacement: Replacement) => void
  onClose: () => void
  /** Puts focus back once the question closes. */
  back: () => void
}) {
  const answer = (act: (replacement: Replacement) => void) => (e: MouseEvent) => {
    // The question can open under the pointer. The second press of a double
    // click is not an answer.
    if (!replacement || e.detail > 1) return
    act(replacement)
    onClose()
  }
  return (
    <StudioConfirm
      open={replacement !== null}
      title={replacement ? `Replace "${replacement.hymnal.name}"?` : ""}
      body={replacement ? bodyOf(replacement) : ""}
      onCancel={onClose}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        back()
      }}
    >
      <Button data-autofocus variant="ghost" onClick={onClose}>
        Cancel
      </Button>
      <Button variant="outline" onClick={answer(onKeepBoth)}>
        Keep both
      </Button>
      <Button onClick={answer(onReplace)}>Replace</Button>
    </StudioConfirm>
  )
}
