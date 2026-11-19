import { useState } from "react"
import {
  DownloadIcon,
  LoaderCircleIcon,
  MonitorUpIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { notify } from "@/engine/notify"
import { useSermonSummary } from "@/hooks/use-sermon-summary"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/** The point being edited. `was` is its text when editing began, so a rewrite can be caught. */
interface Editing {
  index: number
  was: string
  /** A rewrite changed the point while the operator typed. */
  moved: boolean
}

/** Focus the field when it opens. Stable, so it runs once per opening. */
function focusField(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.focus()
  el.setSelectionRange(el.value.length, el.value.length)
}

function plural(n: number, one: string, many: string) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

function dropPoint(index: number, was: string) {
  const store = useSermonSummaryStore.getState()
  const before = { paragraphs: store.paragraphs, mine: store.mine, ids: store.ids }
  if (!store.dropPoint(index, was)) return
  const after = useSermonSummaryStore.getState().paragraphs
  notify.info("Point dropped", {
    id: "sermon-point-dropped",
    action: {
      label: "Undo",
      run: () => {
        if (!useSermonSummaryStore.getState().restorePoints(before, after)) {
          notify.info("Could not undo", { detail: "The summary has changed since." })
        }
      },
    },
  })
}

/**
 * The Sermon summary piece: the points Hark writes as the preacher speaks.
 * The operator can reword or drop a point, save the summary to a file and
 * send the points to Preview as slides.
 */
export function SummaryPiece() {
  const sermon = useSermonSummary()
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const [editing, setEditing] = useState<Editing | null>(null)
  const updating = sermon.status === "updating"
  const count = sermon.paragraphs.length

  function save(text: string) {
    if (!editing) return
    const store = useSermonSummaryStore.getState()
    if (!text.trim()) return
    if (store.editPoint(editing.index, editing.was, text)) {
      setEditing(null)
      return
    }
    // A rewrite landed while the operator typed. Point at the new wording so
    // a second Save replaces it, or add theirs if the point is gone.
    const now = store.paragraphs[editing.index]
    if (now === undefined) {
      store.addPoint(text)
      setEditing(null)
    } else {
      setEditing({ index: editing.index, was: now, moved: true })
    }
  }

  return (
    <div
      data-slot="summary-piece"
      className="@container flex min-h-0 flex-col overflow-hidden rounded-lg border border-card-edge bg-card"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
        <h2 className="text-sm font-semibold text-text">Sermon summary</h2>
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-text-2">
          {updating && <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin" />}
          <span className="truncate">
            <StatusText
              enabled={sermon.enabled}
              updating={updating}
              listening={listening}
              lastUpdatedAt={sermon.lastUpdatedAt}
              words={sermon.wordsHeard}
            />
          </span>
        </p>
        <p className="hidden shrink-0 text-xs text-text-3 @[36rem]:block">
          Rewrites at most once a minute as new words come in.
        </p>
      </div>

      {sermon.status === "error" && (
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2">
          <p className="flex-1 text-sm text-warning">
            Couldn't rewrite just now. Your points are unchanged.
          </p>
          <Button variant="outline" size="xs" onClick={sermon.refreshNow}>
            Try again
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {!sermon.enabled && count === 0 ? (
          <div className="flex h-full flex-col items-start justify-center gap-3">
            <p className="max-w-prose text-sm text-text-2">
              Turn on Sermon to listen and write the main points as the preacher speaks.
            </p>
            <Button size="sm" onClick={sermon.toggle}>
              <SparklesIcon />
              Turn on Sermon
            </Button>
          </div>
        ) : count === 0 ? (
          <FirstPoints updating={updating} listening={listening} />
        ) : (
          <ol aria-label="Points" className="flex flex-col gap-2">
            {sermon.paragraphs.map((text, i) => (
              // Keyed by place, so a rewrite under an open editor keeps what was typed.
              <li key={i} className="flex items-start gap-3 rounded-md bg-inset px-3 py-2.5">
                <span
                  aria-hidden
                  className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-control text-xs font-semibold text-text tabular-nums"
                >
                  {i + 1}
                </span>
                {editing?.index === i ? (
                  <PointEditor
                    number={i + 1}
                    initial={text}
                    moved={editing.moved}
                    onSave={save}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm leading-relaxed text-text">{text}</p>
                      {sermon.mine[i] && (
                        <span className="mt-1 inline-block rounded-full bg-control px-2 py-0.5 text-[11px] font-semibold text-text-2">
                          Your wording
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Edit point ${i + 1}`}
                        disabled={editing !== null}
                        onClick={() => setEditing({ index: i, was: text, moved: false })}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Drop point ${i + 1}`}
                        disabled={editing !== null}
                        onClick={() => dropPoint(i, text)}
                      >
                        Drop
                      </Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-3">
        <p className="mr-auto text-sm text-text-2">
          {count === 0
            ? "No points yet."
            : `${plural(count, "point is", "points are")} ready to send.`}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={sermon.refreshNow}
          disabled={updating || sermon.wordsHeard === 0}
        >
          <RefreshCwIcon />
          Rewrite now
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void sermon.exportSummary()}
          disabled={count === 0}
        >
          <DownloadIcon />
          Save summary
        </Button>
        <Button size="sm" onClick={sermon.present} disabled={count === 0}>
          <MonitorUpIcon />
          {count === 0 ? "Send to Preview" : `Send ${plural(count, "point", "points")} to Preview`}
        </Button>
      </div>
    </div>
  )
}

function StatusText({
  enabled,
  updating,
  listening,
  lastUpdatedAt,
  words,
}: {
  enabled: boolean
  updating: boolean
  listening: boolean
  lastUpdatedAt: number | null
  words: number
}) {
  const heard = plural(words, "word heard", "words heard")
  if (updating) return `Updating · ${heard}`
  if (!enabled) return "Sermon is off"
  if (lastUpdatedAt !== null) {
    const at = new Date(lastUpdatedAt).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    })
    return `Updated ${at} · ${heard}`
  }
  if (listening) return `Listening · ${heard}`
  return "Not listening"
}

function FirstPoints({ updating, listening }: { updating: boolean; listening: boolean }) {
  if (updating) {
    return (
      <div aria-hidden className="flex flex-col gap-2">
        {[0, 1].map((i) => (
          <div key={i} className="flex items-center gap-3 rounded-md bg-inset px-3 py-3">
            <span className="size-6 shrink-0 animate-pulse rounded-full bg-control" />
            <span className="h-3 flex-1 animate-pulse rounded-full bg-control" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <p className="max-w-prose text-sm text-text-2">
      {listening
        ? "The first points come after about 150 words."
        : "Start listening and the points show here as the preacher speaks."}
    </p>
  )
}

function PointEditor({
  number,
  initial,
  moved,
  onSave,
  onCancel,
}: {
  number: number
  initial: string
  moved: boolean
  onSave: (text: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(initial)
  return (
    <form
      className="flex min-w-0 flex-1 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(text)
      }}
    >
      <Textarea
        ref={focusField}
        aria-label={`Point ${number}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            onSave(text)
          }
        }}
      />
      {moved && (
        <p className="text-xs text-warning">
          Hark rewrote this point while you typed. Save again to put your wording in its place.
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="xs" disabled={!text.trim()}>
          Save
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
