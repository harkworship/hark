import { useEffect, useId, useRef, useState } from "react"
import {
  CalendarPlusIcon,
  DownloadIcon,
  MonitorUpIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { PieceMore } from "@/components/ui/panel-header"
import { Textarea } from "@/components/ui/textarea"
import { focusHoldsKeys, keepFocus } from "@/engine/keymap"
import { signIn } from "@/engine/cloud"
import { notify } from "@/engine/notify"
import { useHeardAny, useSermonSummary, useWordsHeard } from "@/hooks/use-sermon-summary"
import { useDeckMarks } from "@/hooks/use-summary-deck"
import { summaryDeck, useSummaryDeck } from "@/engine/summary-deck"
import { SummaryThemeDialog } from "./summary-theme-picker"
import { updatedAgo } from "@/lib/summary-points"
import { cn } from "@/lib/utils"
import {
  closestPoint,
  type EarlierSummary,
  type Editing,
  useSermonSummaryStore,
} from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { Loader } from "@/components/ui/loader"

/**
 * What was typed in the editor before the piece unmounted, as on a desk
 * switch. Read at mount only, so typing does not render the piece.
 */
const typedText = () => useSermonSummaryStore.getState().editorText

/** Focus the field when it opens. Stable, so it runs once per opening. */
function focusField(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.focus()
  el.setSelectionRange(el.value.length, el.value.length)
}

function plural(n: number, one: string, many: string) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

/** Counts focus moves, so only the latest looks again. */
let moves = 0

/**
 * A ref's part is going with focus in it: move focus to `to`, keeping the
 * keys if the part had them. Two cases show only once React's commit is
 * done, so look again after it. StrictMode lets go of a ref and sets it
 * again on mount, with the part still in the page: put focus back where it
 * was. React can move `to` within the page after this, as when the editor's
 * row goes from first to last, which drops focus to the page: focus `to`
 * again.
 */
function moveFocus(part: HTMLElement, to: HTMLElement) {
  const was = document.activeElement
  const held = focusHoldsKeys()
  const move = ++moves
  keepFocus(to, held)
  queueMicrotask(() => {
    // A later move knows better where focus goes.
    if (move !== moves) return
    const now = document.activeElement
    if (
      now === to &&
      part.isConnected &&
      was instanceof HTMLElement &&
      part.contains(was) &&
      !was.matches(":disabled")
    ) {
      keepFocus(was, held)
    } else if (to.isConnected && (now === null || now === document.body)) {
      keepFocus(to, held)
    }
  })
}

/**
 * A rewrite or a new sermon can take a row away while focus is on its Edit,
 * its Drop or its editor, and Try again goes once the rewrite it asks for
 * starts. Put focus on the heading rather than let it fall to the page,
 * where Space is Take. Stable, so React calls it only when the part goes,
 * while it is still in the page.
 *
 * A button that turns disabled loses focus to the page too. Such a button
 * takes this ref only while it is enabled: React lets go of the old ref
 * before it sets `disabled`, so focus is still on the button then.
 */
function holdFocus(part: HTMLElement | null) {
  return () => {
    if (!part?.contains(document.activeElement)) return
    const heading = part
      .closest("[data-slot=summary-piece]")
      ?.querySelector<HTMLElement>("[data-part=heading]")
    if (heading) moveFocus(part, heading)
  }
}

/**
 * Save can put focus on the confirmation, and another rewrite can take it
 * away: the point goes, or listening starts again. The editor stays, so put
 * focus back in its field rather than let it fall to the page, where Space is
 * Take. If the whole row goes, its own holdFocus has already moved focus to
 * the heading. Stable and on a child of the confirmation, so React calls it
 * only when the confirmation goes, while it is still in the page.
 */
function backToField(part: HTMLElement | null) {
  return () => {
    const confirm = part?.closest<HTMLElement>("[data-part=confirm]")
    if (!confirm?.contains(document.activeElement)) return
    const field = confirm.closest("form")?.querySelector("textarea")
    if (field) moveFocus(confirm, field)
  }
}

/** A part of a point row that takes focus once it renders. */
type FocusPart = "edit" | "drop" | "confirm"

/** The key of the row with the editor open. */
const EDITING = "editing"

/** A key for each point: its words, and which copy of them it is. */
function pointKeys(paragraphs: string[]): string[] {
  const seen = new Map<string, number>()
  return paragraphs.map((text) => {
    const n = seen.get(text) ?? 0
    seen.set(text, n + 1)
    return `${n}:${text}`
  })
}

/**
 * The row of the point being edited: the point with its key, or failing that
 * the one most like its words, as after a rewrite rewords it. -1 if it is gone.
 */
function rowOf(e: Editing, paragraphs: string[]): number {
  const at = pointKeys(paragraphs).indexOf(e.key)
  return at >= 0 ? at : closestPoint(e.was, paragraphs)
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

/** How long the Undo for a dropped point stays in the island. */
const DROP_UNDO_MS = 8_000

/** Two side columns wide or less, the footer buttons are circles that keep their names. */
const NARROW_CIRCLE = "piece-narrow:size-8 piece-narrow:px-0!"
const NARROW_LABEL = "piece-narrow:sr-only"

/** Drop a point, with Undo. Returns false if a rewrite moved it first. */
function dropPoint(index: number, was: string): boolean {
  const store = useSermonSummaryStore.getState()
  const before = {
    paragraphs: store.paragraphs,
    mine: store.mine,
    dropped: store.dropped,
    ids: store.ids,
  }
  if (!store.dropPoint(index, was)) return false
  const after = useSermonSummaryStore.getState().paragraphs
  notify.info(`Point ${index + 1} dropped`, {
    id: "sermon-point-dropped",
    ms: DROP_UNDO_MS,
    action: {
      label: "Undo",
      run: () => {
        if (!useSermonSummaryStore.getState().restorePoints(before, after)) {
          notify.info("Could not undo", { detail: "The summary has changed since." })
        }
      },
    },
  })
  return true
}

/**
 * The Sermon summary piece: the points Hark writes as the preacher speaks.
 * The operator can reword or drop a point, save the summary to a file and
 * send the points to Preview as slides.
 */
export function SummaryPiece() {
  const sermon = useSermonSummary()
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const heardAny = useHeardAny()
  // Held in the store, so an editor left open survives a desk switch, which
  // unmounts this piece.
  const editing = useSermonSummaryStore((s) => s.editing)
  const setEditing = useSermonSummaryStore.getState().setEditing
  const earlier = useSermonSummaryStore((s) => s.earlier)
  const dropped = useSermonSummaryStore((s) => s.dropped.length)
  const updating = sermon.status === "updating"
  const count = sermon.paragraphs.length
  const signedOut = sermon.cloud === "signedOut" || sermon.cloud === "signingIn"
  // Listening started again after a break, so the point being edited belongs
  // to the summary before. Its editor stays open so the words can be copied.
  const stale = editing !== null && editing.generation !== sermon.generation
  // The editor's row follows its point. A rewrite or a new transcription can
  // take the point away. Its editor stays open, so the typed words are not
  // lost, and Save adds them.
  const at = editing === null || stale ? -1 : rowOf(editing, sermon.paragraphs)
  const gone = editing !== null && at < 0
  const heading = useRef<HTMLHeadingElement>(null)
  const marks = useDeckMarks()
  const [pickTheme, setPickTheme] = useState(false)
  const deckId = useSermonSummaryStore((x) => x.presentationId)
  const deckThere = marks.inSchedule
  const deckOwn = useSummaryDeck((s) => s.decks[deckId]?.themeId ?? null)
  const keys = pointKeys(sermon.paragraphs)
  // The button to focus once the editor closes or a point goes, so focus
  // never falls to the page, where Space and Enter are Take. `held` says
  // whether the keys were the operator's, as after Tab or while typing.
  const focusNext = useRef<{ index: number; part: FocusPart; held: boolean } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  // Keep the on-air point in view, so the operator sees where the sermon is.
  useEffect(() => {
    if (marks.onAir < 0) return
    list.current
      ?.querySelector<HTMLElement>("[data-on-air]")
      ?.scrollIntoView?.({ block: "nearest" })
  }, [marks.onAir])

  /** Focus a part of point `i` once it renders, if it is the one waiting. */
  const focusRef = (i: number, part: FocusPart) => (el: HTMLElement | null) => {
    const next = focusNext.current
    if (el && next?.index === i && next.part === part) {
      focusNext.current = null
      keepFocus(el, next.held)
    }
  }

  /** Focus a button of point `index` once it renders, or the heading if there are none. */
  function focusAfter(index: number, part: "edit" | "drop", held: boolean) {
    if (index < 0) {
      if (heading.current) keepFocus(heading.current, held)
    } else focusNext.current = { index, part, held }
  }

  /** Close the editor and focus point `index`, or the heading if there are none. */
  function close(index: number) {
    focusAfter(index, "edit", focusHoldsKeys())
    setEditing(null)
  }

  function save(text: string) {
    if (!editing || stale) return
    const store = useSermonSummaryStore.getState()
    if (!text.trim()) return
    // A rewrite that landed while the operator typed may have moved the
    // point or reworded it. If it only moved, save there. If it was reworded,
    // ask before replacing it: focus goes to the new wording, and Replace
    // point puts theirs in its place. If it is gone, add theirs.
    const { paragraphs } = store
    const at = rowOf(editing, paragraphs)
    if (at < 0) {
      store.addPoint(text)
      close(useSermonSummaryStore.getState().paragraphs.length - 1)
    } else if (store.editPoint(at, editing.was, text)) {
      close(at)
    } else {
      const key = pointKeys(paragraphs)[at]!
      focusNext.current = { index: at, part: "confirm", held: focusHoldsKeys() }
      setEditing({ ...editing, key, was: paragraphs[at]!, moved: true, draft: text })
    }
  }

  function drop(index: number, text: string) {
    const held = focusHoldsKeys()
    if (!dropPoint(index, text)) return
    // The row in its place, or the new last row, takes focus on its Drop.
    const left = useSermonSummaryStore.getState().paragraphs.length
    focusAfter(Math.min(index, left - 1), "drop", held)
  }

  function turnOn() {
    const held = focusHoldsKeys()
    sermon.toggle()
    // The button goes once Sermon is on.
    if (heading.current) keepFocus(heading.current, held)
  }

  /**
   * The note under an open editor. When a rewrite reworded its point, the new
   * wording shows at once. The first Save then asks before it replaces it.
   */
  const editorNote = (e: Editing): Pick<EditorProps, "note" | "replacing" | "confirming"> => {
    if (stale)
      return {
        note: "Listening started again after a break, so this is a new summary. Your wording is not added to it.",
      }
    if (gone)
      return {
        note: "Hark rewrote the summary and this point is gone. Save to add your wording as a new point.",
      }
    const now = sermon.paragraphs[at]!
    const confirming = e.moved && now === e.was
    if (now === e.was && !confirming) return {}
    return {
      note: confirming
        ? "Hark rewrote this point while you typed. Replace it with your wording? It now reads:"
        : "Hark rewrote this point while you typed. It now reads:",
      replacing: now,
      confirming,
    }
  }

  // With nothing in it, Sermon off and no words heard, the footer holds only
  // disabled buttons, so a short card drops it, and one under 104px tall is a
  // single row: the name and Turn on Sermon side by side. Once words are heard
  // Rewrite now works, so the footer stays.
  const lone =
    !sermon.enabled &&
    !heardAny &&
    count === 0 &&
    !gone &&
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
        {/* Too narrow for the status beside the name, it goes under it. The
            smallest square drops it so the button under it stays in view,
            unless it says why the summary stopped. */}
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

        {sermon.enabled && signedOut && (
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

        {sermon.title && count > 0 && (
          <p
            data-part="title"
            className="shrink-0 truncate px-4 pt-3 text-base font-semibold text-text"
            title={sermon.title}
          >
            {sermon.title}
          </p>
        )}

        <div
          ref={list}
          data-part="points"
          className={cn(
            "min-h-0 flex-1 overflow-y-auto px-4 py-3 piece-tiny:py-1! [@container(height<320px)]:flex-none [@container(height<320px)]:overflow-visible [@container(height<320px)]:py-2",
            lone && "[@container(height<104px)]:py-0! [@container(height<104px)]:pl-0",
          )}
        >
          {!sermon.enabled && count === 0 && !gone ? (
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
          ) : count === 0 && !gone ? (
            <FirstPoints updating={updating} listening={listening} />
          ) : (
            <ol aria-label="Points" className="flex flex-col gap-2">
              {/* Keyed by point, so focus on a row's Edit or Drop follows its
                point when a rewrite adds one above. A row whose point is
                reworded or gone goes, and focus moves to the heading. The
                editor's row keeps one key, wherever its point went, so a
                rewrite under it keeps what was typed. */}
              {sermon.paragraphs
                .map((text, i) => (
                  <li
                    key={i === at ? EDITING : keys[i]}
                    ref={holdFocus}
                    data-on-air={i === marks.onAir ? "" : undefined}
                    className="flex items-start gap-3 rounded-md bg-inset px-3 py-2.5"
                  >
                    <span
                      aria-hidden
                      className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-control text-xs font-semibold text-text tabular-nums"
                    >
                      {i + 1}
                    </span>
                    {editing && i === at ? (
                      <PointEditor
                        number={i + 1}
                        initial={typedText() ?? editing.draft ?? text}
                        {...editorNote(editing)}
                        confirmRef={focusRef(i, "confirm")}
                        canSave={!stale}
                        onSave={save}
                        onCancel={() => close(i)}
                      />
                    ) : (
                      <>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm leading-relaxed text-text">{text}</p>
                          {(i === marks.onAir || (i === marks.preview && marks.newWording)) && (
                            <span className="mt-1 flex gap-1.5">
                              {i === marks.onAir && (
                                <span className="inline-block rounded-full bg-live px-2 py-0.5 text-2xs font-semibold text-on-live">
                                  On air
                                </span>
                              )}
                              {i === marks.preview && marks.newWording && (
                                <span className="inline-block rounded-full bg-control px-2 py-0.5 text-2xs font-semibold text-text">
                                  New wording
                                </span>
                              )}
                            </span>
                          )}
                          {sermon.mine[i] && (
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
                            onClick={() =>
                              setEditing({
                                key: keys[i]!,
                                was: text,
                                generation: sermon.generation,
                                moved: false,
                              })
                            }
                          >
                            Edit
                          </Button>
                          <Button
                            ref={focusRef(i, "drop")}
                            variant="outline"
                            size="xs"
                            aria-label={`Drop point ${i + 1}`}
                            disabled={editing !== null}
                            onClick={() => drop(i, text)}
                          >
                            Drop
                          </Button>
                        </div>
                      </>
                    )}
                  </li>
                ))
                .concat(
                  gone ? (
                    <li
                      key={EDITING}
                      ref={holdFocus}
                      className="flex items-start gap-3 rounded-md bg-inset px-3 py-2.5"
                    >
                      <span
                        aria-hidden
                        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-control text-xs font-semibold text-text tabular-nums"
                      >
                        {count + 1}
                      </span>
                      <PointEditor
                        number={count + 1}
                        initial={typedText() ?? editing.draft ?? editing.was}
                        {...editorNote(editing)}
                        canSave={!stale}
                        onSave={save}
                        onCancel={() => close(count - 1)}
                      />
                    </li>
                  ) : (
                    []
                  ),
                )}
            </ol>
          )}
        </div>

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
              disabled={!deckThere}
              title={deckThere ? undefined : "Add to schedule first"}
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
      </div>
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

interface EditorProps {
  number: number
  initial: string
  /** Why the point changed under the editor, if it did. */
  note?: string
  /** The point's wording now, when a rewrite changed it. */
  replacing?: string
  /** Save was pressed after the rewrite, so the action replaces the new wording. */
  confirming?: boolean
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
