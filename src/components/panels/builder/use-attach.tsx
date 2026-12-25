import { useState, type ReactNode } from "react"
import { notify } from "@/engine/notify"
import { draft } from "@/engine/ai-deck/draft"
import { pickNotes } from "@/engine/ai-deck/drop"
import { PhotoPicker } from "./attach"

/** The photo and notes buttons share this: what they do, and the picker they open. */
export function useAttach(): {
  addPhotos: () => void
  addNotes: () => void
  picker: ReactNode
} {
  const [open, setOpen] = useState(false)
  const addNotes = () => {
    pickNotes()
      .then((notes) => notes && draft.setNotes(notes))
      .catch(() =>
        notify.error("Hark couldn't open the file picker", {
          detail: "Try again, or drop the file on this window.",
        }),
      )
  }
  return {
    addPhotos: () => setOpen(true),
    addNotes,
    picker: <PhotoPicker open={open} onOpenChange={setOpen} />,
  }
}
