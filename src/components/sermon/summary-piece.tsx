import { useEffect, useId, useRef, useState, type RefObject } from "react"
import {
  CalendarPlusIcon,
  DownloadIcon,
  MonitorUpIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { ROOM_OFF_WHY } from "@/components/ui/monitor"
import { PieceMore } from "@/components/ui/panel-header"
import { Textarea } from "@/components/ui/textarea"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { signIn } from "@/engine/cloud"
import { useHeardAny, useSermonSummary, useWordsHeard } from "@/hooks/use-sermon-summary"
import { useDeckMarks } from "@/hooks/use-summary-deck"
import { summaryDeck, useSummaryDeck } from "@/engine/summary-deck"
import { SummaryThemeDialog } from "./summary-theme-picker"
import { updatedAgo } from "@/lib/summary-points"
import { cn } from "@/lib/utils"
import {
  backToField,
  EDITING,
  focusField,
  holdFocus,
  usePointEditing,
  type EditorNote,
  type PointEditing,
  type Sermon,
} from "./summary-editing"
import { useReachesRoom } from "@/stores/reaches-room"
import { type EarlierSummary, useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { Loader } from "@/components/ui/loader"

/**
 * What was typed in the editor before the piece unmounted, as on a desk
 * switch. Read at mount only, so typing does not render the piece.
 */
const typedText = () => useSermonSummaryStore.getState().editorText

function plural(n: number, one: string, many: string) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

/**
 * Say when a rewrite lands. The status line changes with every word heard,
 * so it is not a live region itself. Stable, so it subscribes once.
 */
function announceRewrites(el: HTMLElement | null) {
  if (!el) return
  return useSermonSummaryStore.subscribe((s, prev) => {
    if (s.lastUpdatedAt === null || s.lastUpdatedAt === prev.lastUpdatedAt) return
    const text =
      s.paragraphs === prev.paragraphs
        ? "Summary checked. No change."
        : `Summary updated. ${plural(s.paragraphs.length, "point", "points")}.`
    // A screen reader skips the same words again, so a space tells them apart.
    el.textContent = el.textContent === text ? `${text}\u00a0` : text
  })
}

/** Two side columns wide or less, the footer buttons are circles that keep their names. */
const NARROW_CIRCLE = "piece-narrow:size-8 piece-narrow:px-0!"
const NARROW_LABEL = "piece-narrow:sr-only"

/**
 * The Sermon summary piece: the points Hark writes as the preacher speaks.
 * The operator can reword or drop a point, save the summary to a file and
 * send the points to Preview as slides.
 */
export function SummaryPiece() {
  const sermon = useSermonSummary()
  const heardAny = useHeardAny()
  const earlier = useSermonSummaryStore((s) => s.earlier)
  const dropped = useSermonSummaryStore((s) => s.dropped.length)
  const count = sermon.paragraphs.length
  const heading = useRef<HTMLHeadingElement>(null)
  const marks = useDeckMarks()
  const edit = usePointEditing(heading, sermon)

  // With nothing in it, Sermon off and no words heard, the footer holds only
  // disabled buttons, so a short card drops it, and one under 104px tall is a
  // single row: the name and Turn on Sermon side by side. Once words are heard
  // Rewrite now works, so the footer stays.
  const lone =
    !sermon.enabled &&
    !heardAny &&
    count === 0 &&
    !edit.gone &&
    earlier.length === 0 &&
    dropped === 0 &&
    sermon.status !== "error"

  // The card is a size container. When it is short, as it can be at the
  // smallest desk size, the whole card scrolls, so no point and no action is
  // cut off. Taller, only the points scroll, between a fixed header and footer.
  return (
    <div
      data-slot="summary-piece"
      className="[container-type:size] min-h-0 overflow-hidden rounded-card bg-surface shadow-card inset-ring-1 inset-ring-card-edge"
    >
      <div
        data-part="body"
        className={cn(
          "flex h-full flex-col [@container(height<320px)]:overflow-y-auto",
          lone && "[@container(height<104px)]:flex-row [@container(height<104px)]:items-center",
        )}
      >
        <SummaryHeader heading={heading} sermon={sermon} lone={lone} />

        {earlier.length > 0 && (
          <div data-part="earlier-list" className="max-h-[40%] shrink-0 overflow-y-auto">
            {earlier.map((e) => (
              <EarlierSection
                key={e.id}
                summary={e}
                save={sermon.saveEarlier}
                dismiss={sermon.dismissEarlier}
              />
            ))}
          </div>
        )}

        <SummaryNotices sermon={sermon} />

        {sermon.title && count > 0 && (
          <p
            data-part="title"
            className="shrink-0 truncate px-4 pt-3 text-base font-semibold text-text"
            title={sermon.title}
          >
            {sermon.title}
          </p>
        )}

        <SummaryPoints heading={heading} sermon={sermon} edit={edit} marks={marks} lone={lone} />
        <SummaryFooter sermon={sermon} heardAny={heardAny} marks={marks} lone={lone} />
      </div>
    </div>
  )
}

const isSignedOut = (sermon: Sermon) => sermon.cloud === "signedOut" || sermon.cloud === "signingIn"

/** The name of the piece and what the summary is doing. */
function SummaryHeader({
  heading,
  sermon,
  lone,
}: {
  heading: RefObject<HTMLHeadingElement | null>
  sermon: Sermon
  lone: boolean
}) {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const updating = sermon.status === "updating"
  const signedOut = isSignedOut(sermon)
  return (
    // Too narrow for the status beside the name, it goes under it. The smallest square drops it so the button under it stays in view, unless it says why the summary stopped.
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-hairline px-4 py-3 [@container(height<320px)]:py-2",
        lone &&
          "[@container(height<104px)]:min-w-0 [@container(height<104px)]:flex-1 [@container(height<104px)]:flex-nowrap [@container(height<104px)]:border-b-0",
      )}
    >
      <h2
        ref={heading}
        data-part="heading"
        tabIndex={-1}
        className="max-w-full min-w-0 truncate rounded-sm text-sm font-semibold text-text outline-none focus-visible:shadow-focus"
      >
        Sermon summary
      </h2>
      <p ref={announceRewrites} data-part="announce" role="status" className="sr-only" />
      <p
        className={cn(
          "flex min-w-0 flex-1 basis-24 items-center gap-1.5 text-xs text-text-2",
          // As StatusText reads: a problem shows only while Sermon is on.
          !(sermon.enabled && !updating && (signedOut || sermon.capped)) &&
            "[@container_piece_(max-height:88px)_and_(max-width:240px)]:hidden",
          lone && "[@container(height<104px)_and_(width<352px)]:hidden",
        )}
      >
        {updating && <Loader />}
        <span className="truncate">
          <StatusText
            enabled={sermon.enabled}
            updating={updating}
            listening={listening}
            lastUpdatedAt={sermon.lastUpdatedAt}
            signedOut={signedOut}
            capped={sermon.capped}
          />
        </span>
      </p>
      <p
        className={cn(
          "hidden shrink-0 text-xs text-text-3 @[576px]:block",
          lone && "[@container(height<104px)]:hidden",
        )}
      >
        Rewrites at most once a minute as new words come in.
      </p>
    </div>
  )
}

/** Why the summary is not updating, and the button that puts it right. */
function SummaryNotices({ sermon }: { sermon: Sermon }) {
  return (
    <>
      {sermon.enabled && isSignedOut(sermon) && (
        <div
          ref={holdFocus}
          className="flex shrink-0 items-center gap-3 border-b border-hairline px-4 py-2"
        >
          <p className="flex-1 text-sm text-warning">
            {sermon.cloud === "signingIn"
              ? "Finish signing in in your browser. The summary starts after that."
              : "The summary needs a free Hark Cloud account. It is not updating."}
          </p>
          {sermon.cloud === "signedOut" && (
            <Button size="xs" variant="outline" onClick={() => void signIn()}>
              Sign in
            </Button>
          )}
        </div>
      )}

      {sermon.status === "error" && (
        <div
          ref={holdFocus}
          className="flex shrink-0 items-center gap-3 border-b border-hairline px-4 py-2"
        >
          <p className="flex-1 text-sm text-warning">
            Couldn't rewrite just now. Your points are unchanged.
          </p>
          <Button variant="outline" size="xs" onClick={sermon.refreshNow}>
            Try again
          </Button>
        </div>
      )}
    </>
  )
}

type DeckMarks = ReturnType<typeof useDeckMarks>

/** The points, or what to do to get the first ones. */
function SummaryPoints({
  heading,
  sermon,
  edit,
  marks,
  lone,
}: {
  heading: RefObject<HTMLHeadingElement | null>
  sermon: Sermon
  edit: PointEditing
  marks: DeckMarks
  lone: boolean
}) {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const count = sermon.paragraphs.length
  const { at, gone, keys } = edit
  const list = useRef<HTMLDivElement>(null)
  // Keep the on-air point in view, so the operator sees where the sermon is.
  useEffect(() => {
    if (marks.onAir < 0) return
    list.current
      ?.querySelector<HTMLElement>("[data-on-air]")
      ?.scrollIntoView?.({ block: "nearest" })
  }, [marks.onAir])

  function turnOn() {
    const held = focusHoldsKeys()
    sermon.toggle()
    // The button goes once Sermon is on.
    if (heading.current) keepFocus(heading.current, held)
  }

  return (
    <div
      ref={list}
      data-part="points"
      className={cn(
        "min-h-0 flex-1 overflow-y-auto px-4 py-3 piece-tiny:py-1! [@container(height<320px)]:flex-none [@container(height<320px)]:overflow-visible [@container(height<320px)]:py-2",
        lone && "[@container(height<104px)]:py-0! [@container(height<104px)]:pl-0",
      )}
    >
      {!sermon.enabled && count === 0 && !gone ? (
        <TurnOnSermon turnOn={turnOn} />
      ) : count === 0 && !gone ? (
        <FirstPoints updating={sermon.status === "updating"} listening={listening} />
      ) : (
        <ol aria-label="Points" className="flex flex-col gap-2">
          {/* Keyed by point, so focus on a row's Edit or Drop follows its
            point when a rewrite adds one above. A row whose point is
            reworded or gone goes, and focus moves to the heading. The
            editor's row keeps one key, wherever its point went, so a
            rewrite under it keeps what was typed. */}
          {sermon.paragraphs
            .map((text, i) => (
              <PointRow
                key={i === at ? EDITING : keys[i]}
                index={i}
                text={text}
                mine={!!sermon.mine[i]}
                edit={edit}
                marks={marks}
              />
            ))
            .concat(
              // The same row, so an editor whose point goes keeps its field and focus.
              gone ? (
                <PointRow key={EDITING} index={count} text={null} edit={edit} marks={marks} />
              ) : (
                []
              ),
            )}
        </ol>
      )}
    </div>
  )
}

function TurnOnSermon({ turnOn }: { turnOn: () => void }) {
  return (
    <div className="flex h-full flex-col items-start justify-center gap-3">
      {/* A strip, or a box under 256px both ways, keeps the button in
          view; the header already says Sermon is off. */}
      <p className="max-w-prose text-sm text-text-2 piece-strip:hidden [@container(height<256px)_and_(width<256px)]:hidden">
        Turn on Sermon to listen and write the main points as the preacher speaks.
      </p>
      {/* A narrow column wraps the label rather than cut it. A small
          square has room for a circle under the header and no more. */}
      <Button
        size="sm"
        title="Turn on Sermon"
        onClick={turnOn}
        className="piece-narrow:h-auto piece-narrow:max-w-full piece-narrow:py-1.5 piece-narrow:text-left piece-narrow:whitespace-normal piece-tiny:size-8 piece-tiny:p-0! [@container(height<104px)_and_(width<352px)]:size-8 [@container(height<104px)_and_(width<352px)]:p-0!"
      >
        <SparklesIcon />
        <span className="piece-tiny:sr-only [@container(height<104px)_and_(width<352px)]:sr-only">
          Turn on Sermon
        </span>
      </Button>
    </div>
  )
}

/** The tag of the point on screen. */
function AirTag() {
  const roomOff = !useReachesRoom()
  return (
    <span
      title={roomOff ? ROOM_OFF_WHY : undefined}
      className={cn(
        "inline-block rounded-full px-2 py-0.5 text-2xs font-semibold",
        roomOff ? "bg-warning/15 text-warning" : "bg-live text-on-live",
      )}
    >
      {roomOff ? "Screen off" : "On air"}
    </span>
  )
}

/** One point: its words with Edit and Drop, or the editor open on it. */
function PointRow({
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
            <p className="text-sm leading-relaxed text-text">{text}</p>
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
              aria-label={`Drop point ${i + 1}`}
              disabled={editing !== null}
              onClick={() => edit.drop(i, text)}
            >
              Drop
            </Button>
          </div>
        </>
      )}
    </li>
  )
}

/** What to do with the points: rewrite, save, send to the schedule, pick a theme. */
function SummaryFooter({
  sermon,
  heardAny,
  marks,
  lone,
}: {
  sermon: Sermon
  heardAny: boolean
  marks: DeckMarks
  lone: boolean
}) {
  const updating = sermon.status === "updating"
  const count = sermon.paragraphs.length
  const dropped = useSermonSummaryStore((s) => s.dropped.length)
  const [pickTheme, setPickTheme] = useState(false)
  const deckId = useSermonSummaryStore((s) => s.presentationId)
  const deckOwn = useSummaryDeck((s) => s.decks[deckId]?.themeId ?? null)
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline px-4 py-3 [@container(height<320px)]:py-2",
        lone &&
          "[@container(height<320px)]:hidden [@container(height<480px)_and_(width<352px)]:hidden",
      )}
    >
      <p data-part="hint" className="mr-auto text-sm text-text-2">
        {count === 0
          ? "No points yet. Add to schedule works once the first points are in."
          : marks.inSchedule
            ? `${plural(count, "point", "points")}. The deck in the schedule updates with each rewrite.`
            : `${plural(count, "point", "points")}. Add to schedule makes a deck. Nothing goes to the screen.`}
      </p>
      <Button
        ref={updating || !heardAny ? undefined : holdFocus}
        variant="outline"
        size="sm"
        className={NARROW_CIRCLE}
        title="Rewrite now"
        onClick={sermon.refreshNow}
        disabled={updating || !heardAny}
      >
        <RefreshCwIcon />
        <span className={NARROW_LABEL}>Rewrite now</span>
      </Button>
      <Button
        ref={count === 0 ? undefined : holdFocus}
        variant="outline"
        size="sm"
        className={NARROW_CIRCLE}
        title="Save summary"
        onClick={() => void sermon.exportSummary()}
        disabled={count === 0}
      >
        <DownloadIcon />
        <span className={NARROW_LABEL}>Save summary</span>
      </Button>
      {marks.inSchedule ? (
        <Button
          ref={holdFocus}
          size="sm"
          className={NARROW_CIRCLE}
          title="Cue in Preview"
          onClick={sermon.cueInPreview}
        >
          <MonitorUpIcon />
          <span className={NARROW_LABEL}>Cue in Preview</span>
        </Button>
      ) : (
        <Button
          ref={count === 0 ? undefined : holdFocus}
          size="sm"
          className={NARROW_CIRCLE}
          title="Add to schedule"
          onClick={sermon.addToSchedule}
          disabled={count === 0}
        >
          <CalendarPlusIcon />
          <span className={NARROW_LABEL}>Add to schedule</span>
        </Button>
      )}
      <PieceMore title="Sermon summary">
        <DropdownMenuItem
          disabled={!marks.inSchedule}
          title={marks.inSchedule ? undefined : "Add to schedule first"}
          onSelect={() => setPickTheme(true)}
        >
          Theme…
        </DropdownMenuItem>
        <DropdownMenuItem disabled={dropped === 0} onSelect={sermon.bringBackDropped}>
          Bring back dropped points
        </DropdownMenuItem>
      </PieceMore>
      <SummaryThemeDialog
        open={pickTheme}
        own={deckOwn}
        onOpenChange={setPickTheme}
        onPick={(id) => summaryDeck.setTheme(deckId, id)}
      />
    </div>
  )
}

/**
 * The points of a sermon that ended before the one now. They stay here until
 * the operator saves or dismisses them, since the island's offer goes after
 * 20 seconds and a reload would take them away.
 */
function EarlierSection({
  summary,
  save,
  dismiss,
}: {
  summary: EarlierSummary
  save: (id: string) => Promise<boolean>
  dismiss: (id: string) => Promise<boolean>
}) {
  const when = new Date(summary.startedAt).toLocaleString([], {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  })
  const n = summary.paragraphs.length
  const headingId = useId()
  return (
    <section
      ref={holdFocus}
      aria-labelledby={headingId}
      data-part="earlier"
      className="shrink-0 border-b border-hairline bg-inset px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-text">
            Earlier sermon summary
          </h3>
          <p className="text-xs text-text-2">
            {when} · {plural(n, "point", "points")} · Not saved to a file
            {summary.draft && <span className="text-warning"> · Misses the end</span>}
          </p>
        </div>
        <Button variant="outline" size="xs" onClick={() => void save(summary.id)}>
          Save earlier summary
        </Button>
        <Button variant="outline" size="xs" onClick={() => void dismiss(summary.id)}>
          Dismiss
        </Button>
      </div>
      <details className="mt-2 text-xs text-text-2">
        <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:shadow-focus">
          Show the points
        </summary>
        <ol className="mt-2 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
          {summary.paragraphs.map((text, i) => (
            <li key={summary.ids[i] ?? i} className="leading-relaxed">
              {i + 1}. {text}
            </li>
          ))}
        </ol>
      </details>
    </section>
  )
}

function StatusText({
  enabled,
  updating,
  listening,
  lastUpdatedAt,
  signedOut,
  capped,
}: {
  enabled: boolean
  updating: boolean
  listening: boolean
  lastUpdatedAt: number | null
  signedOut: boolean
  capped: boolean
}) {
  // Read here, so a final segment renders only this text, not the points.
  const words = useWordsHeard()
  const heard = plural(words, "word heard", "words heard")
  if (updating) return `Updating · ${heard}`
  if (!enabled) return "Sermon is off"
  if (signedOut) return `Signed out of Hark Cloud · ${heard}`
  if (capped) return `Summary stopped for this sermon · ${heard}`
  if (lastUpdatedAt !== null) return <UpdatedText at={lastUpdatedAt} heard={heard} />
  if (listening) return `Listening · ${heard}`
  return "Not listening"
}

/**
 * "Updated 40 s ago", kept current by writing the text node every few
 * seconds, so the piece does not render for a clock.
 */
function UpdatedText({ at, heard }: { at: number; heard: string }) {
  const el = useRef<HTMLSpanElement>(null)
  const text = (now: number) => `${updatedAgo(at, now)} · ${heard}`
  useEffect(() => {
    const tick = () => {
      if (el.current) el.current.textContent = text(Date.now())
    }
    tick()
    const timer = setInterval(tick, 5_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, heard])
  return <span ref={el}>{text(Date.now())}</span>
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
