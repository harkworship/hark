/**
 * Editing the points of the sermon summary: which row the open editor is on
 * after a rewrite, saving and dropping, and keeping focus off the page, where
 * Space is Take.
 */
import { useRef, type RefObject } from "react"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { notify } from "@/engine/notify"
import type { useSermonSummary } from "@/hooks/use-sermon-summary"
import { closestPoint, type Editing, useSermonSummaryStore } from "@/stores/sermon-summary-store"

export type Sermon = ReturnType<typeof useSermonSummary>

/** Focus the field when it opens. Stable, so it runs once per opening. */
export function focusField(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.focus()
  el.setSelectionRange(el.value.length, el.value.length)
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
export function holdFocus(part: HTMLElement | null) {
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
export function backToField(part: HTMLElement | null) {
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
export const EDITING = "editing"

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

/** How long the Undo for a dropped point stays in the island. */
const DROP_UNDO_MS = 8_000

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

/** What the editor says when a rewrite changed or took its point. */
export interface EditorNote {
  /** Why the point changed under the editor, if it did. */
  note?: string
  /** The point's wording now, when a rewrite changed it. */
  replacing?: string
  /** Save was pressed after the rewrite, so the action replaces the new wording. */
  confirming?: boolean
}

/**
 * The point open in the editor and where it is now, what its buttons do, and
 * where focus goes once a row changes. `heading` takes focus when no point is left.
 */
export function usePointEditing(
  heading: RefObject<HTMLHeadingElement | null>,
  { paragraphs, generation }: Pick<Sermon, "paragraphs" | "generation">,
) {
  // Held in the store, so an editor left open survives a desk switch, which
  // unmounts this piece.
  const editing = useSermonSummaryStore((s) => s.editing)
  const setEditing = useSermonSummaryStore.getState().setEditing
  // Listening started again after a break, so the point being edited belongs
  // to the summary before. Its editor stays open so the words can be copied.
  const stale = editing !== null && editing.generation !== generation
  // The editor's row follows its point. A rewrite or a new transcription can
  // take the point away. Its editor stays open, so the typed words are not
  // lost, and Save adds them.
  const at = editing === null || stale ? -1 : rowOf(editing, paragraphs)
  const gone = editing !== null && at < 0
  const keys = pointKeys(paragraphs)
  // The button to focus once the editor closes or a point goes, so focus
  // never falls to the page, where Space and Enter are Take. `held` says
  // whether the keys were the operator's, as after Tab or while typing.
  const focusNext = useRef<{ index: number; part: FocusPart; held: boolean } | null>(null)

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

  /**
   * The note under an open editor. When a rewrite reworded its point, the new
   * wording shows at once. The first Save then asks before it replaces it.
   */
  const editorNote = (e: Editing): EditorNote => {
    if (stale)
      return {
        note: "Listening started again after a break, so this is a new summary. Your wording is not added to it.",
      }
    if (gone)
      return {
        note: "Hark rewrote the summary and this point is gone. Save to add your wording as a new point.",
      }
    const now = paragraphs[at]!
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

  /** Open the editor on point `index`. */
  const open = (index: number) =>
    setEditing({ key: keys[index]!, was: paragraphs[index]!, generation, moved: false })

  return { editing, stale, at, gone, keys, focusRef, open, close, save, drop, editorNote }
}

export type PointEditing = ReturnType<typeof usePointEditing>
