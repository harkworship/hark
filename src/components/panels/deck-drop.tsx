/** Files dropped on the deck library: decks to import, or notes for the Hark Builder. */
import { useEffect, useState, type DragEvent, type ReactNode } from "react"
import { FileTextIcon, TriangleAlertIcon } from "lucide-react"
import { draft } from "@/engine/ai-deck/draft"
import { dragCarries, route, stashDropped, type DropKind } from "@/engine/ai-deck/drop"
import { notify } from "@/engine/notify"
import { dragLeft, noteDragEnter } from "@/lib/drag-leave"
import { cn } from "@/lib/utils"

interface DropState {
  kind: DropKind
  /** The file's name, known once it has been dropped. */
  name?: string
  /** Stays up after the drop until it is dismissed, because nothing was imported. */
  held?: boolean
}

/** The box files can be dropped on. A drag over it says what a drop will do. */
export function DeckDrop({
  onDecks,
  children,
}: {
  onDecks: (files: File[]) => void
  children: ReactNode
}) {
  const [drop, setDrop] = useState<DropState | null>(null)

  // A refusal that was held stays until it is dismissed with Esc or a click.
  // The Library dialog closes on Esc too, so this takes the key first, in the
  // capture phase, and stops it there: one Esc closes the card, the next closes the Library.
  const held = drop?.held
  useEffect(() => {
    if (!held) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.stopPropagation()
      setDrop(null)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [held])

  // Files come from the OS file manager. Tauri's drag-drop handling is off for
  // this window, so we take the native HTML5 drop and read the bytes.
  const onDragOver = (e: DragEvent) => {
    const kind = dragCarries(e.dataTransfer.types, e.dataTransfer.items)
    if (!kind) return
    e.preventDefault()
    setDrop((d) => (d && !d.held && d.kind === kind ? d : { kind }))
  }
  const onDragLeave = (e: DragEvent) => {
    if (dragLeft(e)) setDrop((d) => (d?.held ? d : null))
  }
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    const { decks, notes, other } = route(Array.from(e.dataTransfer.files))
    if (decks.length > 0) {
      setDrop(null)
      onDecks(decks)
    } else if (notes) {
      setDrop(null)
      stashDropped(notes)
        .then(draft.setNotes)
        .catch((err) =>
          notify.error(`Hark couldn't use ${notes.name}`, {
            detail: typeof err === "string" ? err : "Try saving it again, or choose it instead.",
          }),
        )
    } else {
      setDrop({ kind: "other", name: other[0]?.name, held: true })
    }
  }

  return (
    <div
      className="relative flex min-h-0 flex-auto flex-col"
      onDragEnter={noteDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {drop && <DropOverlay {...drop} onDismiss={() => setDrop(null)} />}
      {children}
    </div>
  )
}

const DROP_COPY = {
  deck: {
    title: "Drop to import",
    detail: "Hark imports .pptx and .harkpres files",
    foot: "Release to import · Esc to cancel",
  },
  notes: {
    title: "Drop to build from your notes",
    detail: "Hark Builder makes slides from this document",
    foot: "Release to attach · Esc to cancel",
  },
  unknown: {
    title: "Drop a presentation or notes",
    detail: "Hark imports decks and attaches notes to Hark Builder.",
    foot: "Esc to cancel",
  },
  other: {
    title: "Hark can’t use this file",
    detail: "Use .pptx or .harkpres for decks, or .docx, .pdf, .txt, .md or .markdown for notes.",
    foot: "Nothing will be imported · Esc to cancel",
  },
}

/** What a drag over the tab will do, said over the tab. A refusal is amber and names the file. */
function DropOverlay({ kind, name, held, onDismiss }: DropState & { onDismiss: () => void }) {
  const wrong = kind === "other"
  const { title, detail, foot } = DROP_COPY[kind]
  const Icon = wrong ? TriangleAlertIcon : FileTextIcon
  return (
    <div
      role={held ? "alert" : undefined}
      onClick={held ? onDismiss : undefined}
      className={cn(
        "absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed bg-popup/95 px-6 text-center",
        wrong ? "border-warning" : "border-action",
        held ? "cursor-pointer" : "pointer-events-none",
      )}
    >
      <span
        className={cn(
          "flex size-14 items-center justify-center rounded-full [&_svg]:size-6",
          wrong ? "bg-warning/25 text-warning" : "bg-action/20 text-action",
        )}
      >
        <Icon aria-hidden />
      </span>
      <p className="font-display text-2xl leading-[1.1] text-text">{title}</p>
      <p className="max-w-md text-sm text-text-2">{detail}</p>
      {name && (
        <span
          className={cn(
            "rounded-full border px-3 py-1 text-compact",
            wrong ? "border-warning text-warning" : "border-action text-action",
          )}
        >
          {name}
        </span>
      )}
      <p className="absolute inset-x-0 bottom-3 text-compact text-text-2">
        {held ? "Nothing was imported · Esc or click to close" : foot}
      </p>
    </div>
  )
}
