import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { ROOM_OFF_WHY } from "@/components/ui/monitor"
import { Textarea } from "@/components/ui/textarea"
import {
  backToField,
  focusField,
  holdFocus,
  type EditorNote,
  type PointEditing,
} from "../summary-editing"
import { isRepeat } from "@/lib/double-click"
import { cn, TALL_HIT } from "@/lib/utils"
import { isCleared, useBroadcastStore } from "@/stores/broadcast-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import type { DeckMarks } from "./shared"

/**
 * What was typed in the editor before the piece unmounted, as on a desk
 * switch. Read at mount only, so typing does not render the piece.
 */
const typedText = () => useSermonSummaryStore.getState().editorText

/** The tag of the point on screen. */
function AirTag() {
  const roomOff = !useReachesRoom()
  const cleared = useBroadcastStore(isCleared)
  return (
    <span
      title={roomOff ? ROOM_OFF_WHY : undefined}
      className={cn(
        "inline-block rounded-full px-2 py-0.5 text-2xs font-semibold",
        roomOff
          ? "bg-warning/15 text-warning"
          : cleared
            ? "bg-control text-text"
            : "bg-live text-on-live",
      )}
    >
      {roomOff ? "Screen off" : cleared ? "Cleared" : "On air"}
    </span>
  )
}

/** One point: its words with Edit and Drop, or the editor open on it. */
export function PointRow({
  index: i,
  text,
  mine = false,
  edit,
  marks,
}: {
  index: number
  /** The point's words, or null for the row of an editor whose point is gone. */
  text: string | null
  mine?: boolean
  edit: PointEditing
  marks: DeckMarks
}) {
  const { editing, focusRef } = edit
  const gone = text === null
  return (
    <li
      ref={holdFocus}
      data-on-air={!gone && i === marks.onAir ? "" : undefined}
      className="flex items-start gap-3 rounded-md bg-inset px-3 py-2.5"
    >
      <span
        aria-hidden
        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-control text-xs font-semibold text-text tabular-nums"
      >
        {i + 1}
      </span>
      {editing && (gone || i === edit.at) ? (
        <PointEditor
          number={i + 1}
          initial={typedText() ?? editing.draft ?? text ?? editing.was}
          {...edit.editorNote(editing)}
          confirmRef={gone ? undefined : focusRef(i, "confirm")}
          canSave={!edit.stale}
          onSave={edit.save}
          onCancel={() => edit.close(gone ? i - 1 : i)}
        />
      ) : gone ? null : (
        <>
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-relaxed text-text select-text">{text}</p>
            {(i === marks.onAir || (i === marks.preview && marks.newWording)) && (
              <span className="mt-1 flex gap-1.5">
                {i === marks.onAir && <AirTag />}
                {i === marks.preview && marks.newWording && (
                  <span className="inline-block rounded-full bg-control px-2 py-0.5 text-2xs font-semibold text-text">
                    New wording
                  </span>
                )}
              </span>
            )}
            {mine && (
              <span className="mt-1 inline-block rounded-full bg-control px-2 py-0.5 text-2xs font-semibold text-text-2">
                Your wording
              </span>
            )}
          </div>
          <div className="flex shrink-0 gap-1">
            <Button
              ref={focusRef(i, "edit")}
              variant="outline"
              size="xs"
              className={TALL_HIT}
              aria-label={`Edit point ${i + 1}`}
              disabled={editing !== null}
              onClick={() => edit.open(i)}
            >
              Edit
            </Button>
            <Button
              ref={focusRef(i, "drop")}
              variant="outline"
              size="xs"
              className={TALL_HIT}
              aria-label={`Drop point ${i + 1}`}
              disabled={editing !== null}
              onClick={(e) => isRepeat(e) || edit.drop(i, text)}
            >
              Drop
            </Button>
          </div>
        </>
      )}
    </li>
  )
}

interface EditorProps extends EditorNote {
  number: number
  initial: string
  /** Takes the note and the new wording, to focus them after the first Save. */
  confirmRef?: (el: HTMLElement | null) => void
  canSave: boolean
  onSave: (text: string) => void
  onCancel: () => void
}

function PointEditor({
  number,
  initial,
  note,
  replacing,
  confirming = false,
  confirmRef,
  canSave,
  onSave,
  onCancel,
}: EditorProps) {
  const [text, setText] = useState(initial)
  const ready = canSave && text.trim() !== ""
  const noteId = useId()
  const wordingId = useId()
  return (
    <form
      className="flex min-w-0 flex-1 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) onSave(text)
      }}
    >
      <Textarea
        ref={focusField}
        aria-label={`Point ${number}`}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          useSermonSummaryStore.getState().setEditorText(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            if (ready) onSave(text)
          }
        }}
      />
      {replacing ? (
        // Focus comes here after the first Save, so a screen reader reads the
        // new wording before the operator can replace it.
        <div
          ref={confirmRef}
          data-part="confirm"
          role="group"
          tabIndex={-1}
          aria-labelledby={`${noteId} ${wordingId}`}
          className="flex flex-col gap-2 rounded-sm outline-none focus-visible:shadow-focus"
        >
          <p ref={backToField} id={noteId} className="text-xs text-warning">
            {note}
          </p>
          <blockquote
            id={wordingId}
            data-part="replacing"
            className="border-l-2 border-hairline pl-2 text-xs text-text-2"
          >
            {replacing}
          </blockquote>
        </div>
      ) : (
        note && <p className="text-xs text-warning">{note}</p>
      )}
      <div className="flex gap-2">
        <Button
          ref={ready ? holdFocus : undefined}
          type="submit"
          size="xs"
          disabled={!ready}
          aria-describedby={confirming ? wordingId : undefined}
        >
          {confirming ? "Replace point" : "Save"}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
