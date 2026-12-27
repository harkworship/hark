import { useState } from "react"
import { CheckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { createDomMeasurer } from "@/components/presentation/measure-text"
import { builderBlock, useBuilderBlock } from "@/engine/ai-deck/cloud"
import { closeNewLook, useNewLookUi } from "@/engine/ai-deck/new-look-ui"
import { startJob } from "@/engine/ai-deck/run"
import { usePresentationStore } from "@/stores/presentation-store"

/**
 * New look: ask the Hark Builder to redesign one deck, keeping its words. The
 * result is saved as a copy, so the original is never touched. Start hands the
 * deck to the job runner and closes. Progress and the result show in the
 * grid and the island.
 */
export function NewLookPanel() {
  const deckId = useNewLookUi((s) => s.deckId)
  return (
    <Dialog open={deckId !== null} onOpenChange={(open) => !open && closeNewLook()}>
      {/* The content is keyed by deck, so the feel field starts empty each time. */}
      {deckId !== null && <Body key={deckId} deckId={deckId} />}
    </Dialog>
  )
}

function Body({ deckId }: { deckId: string }) {
  const [feel, setFeel] = useState("")
  const block = useBuilderBlock()
  const [back] = useState(() => useNewLookUi.getState().back)
  const start = () => {
    if (builderBlock()) return
    const deck = usePresentationStore.getState().items.find((d) => d.id === deckId)
    if (!deck) return closeNewLook()
    void startJob({
      kind: "newLook",
      deck,
      feel: feel.trim() || undefined,
      measure: createDomMeasurer,
    })
    closeNewLook()
  }
  return (
    <DialogContent
      className="sm:max-w-md"
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        back()
      }}
    >
      <DialogHeader>
        <DialogTitle className="font-display text-xl leading-[1.1]">New look</DialogTitle>
        <DialogDescription>
          Hark Builder redesigns this presentation with new layouts, colours and fonts. Your words
          stay as they are.
        </DialogDescription>
      </DialogHeader>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          start()
        }}
      >
        <label className="flex flex-col gap-2 text-compact font-medium text-text">
          How should it feel? (optional)
          <Input
            value={feel}
            onChange={(e) => setFeel(e.target.value)}
            placeholder="For example: warm and simple, big text, more photos"
            maxLength={200}
          />
        </label>
        <p className="flex items-start gap-2 text-compact text-text-2">
          <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          The original won't change. Hark Builder saves the new look as a copy.
        </p>
        <DialogFooter className="items-center sm:justify-between">
          <span role="status" className="text-compact text-text-3">
            {block ?? "Hark sends slide content online."}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={closeNewLook}>
              Cancel
            </Button>
            <Button type="submit" disabled={block !== null}>
              Start
            </Button>
          </div>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
