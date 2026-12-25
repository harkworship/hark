import { useSyncExternalStore } from "react"
import { island, type NoticeTone } from "@/engine/island"
import {
  cleanName,
  cut,
  NAME_MAX,
  copyLayout,
  type Desk,
  fits,
  freeSpot,
  type Layout,
  PIECE_NAME,
  type PieceId,
  type Rect,
  sameRect,
  shortcutFor,
  type Template,
  TEMPLATE_NAME,
  templateLayout,
} from "./model"
import { bindDesks, FILE, flushDesks, scheduleSave } from "./persist"
import { say, tell } from "./said"

// Saving lives in persist.ts and reads the desks through these.
export { cleanDesks, flushDesks, hydrateDesks, startDeskSaving, type FlushResult } from "./persist"

/**
 * The desks and which one is up. A plain module store like the island, so
 * keys and menus can change desks without React, and each view subscribes to
 * the slice it shows. Switching only moves pieces. It never touches what is
 * on the screens.
 */

/** Changes to the desk you are on, kept until Done or Esc. */
export interface EditSession {
  deskId: string
  draft: Layout
  /** Earlier drafts, newest last. */
  undo: Layout[]
  /** The question "Discard your changes?" is up. */
  discarding?: boolean
}

export interface DesksState {
  desks: Desk[]
  activeId: string
  edit: EditSession | null
}

/** Where a new desk starts from. */
export type DeskStart = "copy" | "empty" | Template

export { NAME_MAX } from "./model"

let seq = 0
function newId(): string {
  return `desk-${Date.now().toString(36)}-${(++seq).toString(36)}`
}

function defaults(): DesksState {
  const desks = (["main", "worship", "sermon"] as const).map((t) => ({
    id: t,
    name: TEMPLATE_NAME[t],
    pieces: templateLayout(t),
  }))
  return { desks, activeId: "main", edit: null }
}

let state: DesksState = defaults()
const listeners = new Set<() => void>()

function set(patch: Partial<DesksState>) {
  const prev = state
  state = { ...state, ...patch }
  for (const l of listeners) l()
  if (state.desks !== prev.desks || state.activeId !== prev.activeId) scheduleSave()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Read one slice. The selector must return a stored value, not a new object. */
export function useDesks<T>(select: (s: DesksState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}

export function activeDesk(s: DesksState): Desk {
  return s.desks.find((d) => d.id === s.activeId) ?? s.desks[0]!
}

/** What the work area shows: the draft while editing, else the saved desk. */
export function shownLayout(s: DesksState): Layout {
  return s.edit ? s.edit.draft : activeDesk(s).pieces
}

/**
 * "Main copy", then "Main copy 2" and so on, so names stay apart. A long name
 * is cut first, so the ending always fits in NAME_MAX.
 */
function copyName(name: string): string {
  const taken = nameKeys()
  for (let n = 1; ; n++) {
    const end = n === 1 ? " copy" : ` copy ${n}`
    const next = `${cut(name, NAME_MAX - end.length).trimEnd()}${end}`
    if (!taken.has(nameKey(next))) return next
  }
}

/** Names compare trimmed and without case. */
const nameKey = (name: string) => name.trim().toLowerCase()
const nameKeys = (exceptId?: string) =>
  new Set(state.desks.filter((d) => d.id !== exceptId).map((d) => nameKey(d.name)))

/** "New desk", then "New desk 2" and so on, cut so the ending fits. */
function uniqueName(name: string): string {
  const taken = nameKeys()
  for (let n = 1; ; n++) {
    const end = n === 1 ? "" : ` ${n}`
    const next = `${cut(name, NAME_MAX - end.length).trimEnd()}${end}`
    if (!taken.has(nameKey(next))) return next
  }
}

const SWITCH_NOTICE = "desk-switch"
const STANDING_TONES = new Set<NoticeTone>(["warn", "error", "busy"])
/** "Main desk", and "Harvest desk" for a desk named that already. */
const deskTitle = (name: string) => (/\bdesk$/i.test(name) ? name : `${name} desk`)

/** Counts switches, so a notice kept back by an open menu is dropped once a newer switch came. */
let switches = 0

export const desks = {
  get: (): DesksState => state,

  /** Go to a desk. Ignored while editing, so a stray ⌥ key never drops changes. */
  switchTo(id: string) {
    if (state.edit || id === state.activeId) return
    const from = activeDesk(state)
    const to = state.desks.find((d) => d.id === id)
    if (!to) return
    set({ activeId: id })
    const n = ++switches
    const back = shortcutFor(state.desks.indexOf(from))
    // The island reads the notice out, so it waits with what is said.
    tell(() => {
      if (n !== switches) return
      // A warning, an error or a running job stays up. The switch is still said.
      // Errors stand in their own list, which the notice slot does not show.
      const { errors, notice } = island.get()
      const standing = errors[0] ?? notice
      if (standing && standing.id !== SWITCH_NOTICE && STANDING_TONES.has(standing.tone)) {
        say(deskTitle(to.name))
        return
      }
      island.notify({
        id: SWITCH_NOTICE,
        tone: "info",
        title: deskTitle(to.name),
        ms: 2000,
        // Back is only right while this desk is the one just left.
        requeue: false,
        action: {
          label: back ? `${from.name} ${back}` : `Back to ${from.name}`,
          run: () => desks.switchTo(from.id),
        },
      })
    })
  },

  /** ⌥1 to ⌥9. */
  switchToIndex(index: number) {
    const desk = state.desks[index]
    if (state.edit && desk) {
      tell(() =>
        island.notify({
          tone: "info",
          title: "Finish editing the desk to switch desks.",
          ms: 2500,
        }),
      )
      return
    }
    if (desk) desks.switchTo(desk.id)
  },

  /**
   * Make a desk and go to it. Returns its id, or "taken" when the name is one
   * another desk has. A blank name becomes "New desk", made unique.
   */
  create(name: string, start: DeskStart): { id: string } | "taken" {
    const clean = cleanName(name)
    if (clean && nameKeys().has(nameKey(clean))) return "taken"

    const pieces =
      start === "copy"
        ? copyLayout(activeDesk(state).pieces)
        : start === "empty"
          ? {}
          : templateLayout(start)
    const desk: Desk = { id: newId(), name: clean || uniqueName("New desk"), pieces }
    set({ desks: [...state.desks, desk] })
    desks.switchTo(desk.id)
    return { id: desk.id }
  },

  /** Refuses a blank name and one another desk has, and says which. */
  rename(id: string, name: string): "ok" | "blank" | "taken" {
    const clean = cleanName(name)
    if (!clean) return "blank"
    if (nameKeys(id).has(nameKey(clean))) return "taken"
    set({ desks: state.desks.map((d) => (d.id === id ? { ...d, name: clean } : d)) })
    return "ok"
  },

  /** Put a copy right after the desk. */
  duplicate(id: string) {
    const i = state.desks.findIndex((d) => d.id === id)
    if (i === -1) return
    const src = state.desks[i]!
    const copy: Desk = { id: newId(), name: copyName(src.name), pieces: copyLayout(src.pieces) }
    set({ desks: [...state.desks.slice(0, i + 1), copy, ...state.desks.slice(i + 1)] })
  },

  /** Delete a desk. The last one stays. Deleting the desk you are on moves to its neighbour. */
  remove(id: string) {
    if (state.desks.length <= 1 || state.edit?.deskId === id) return
    const i = state.desks.findIndex((d) => d.id === id)
    if (i === -1) return
    const rest = state.desks.filter((d) => d.id !== id)
    const activeId = id === state.activeId ? rest[Math.min(i, rest.length - 1)]!.id : state.activeId
    set({ desks: rest, activeId })
  },

  /** Move a desk to a new place in the order. The order sets the ⌥ keys. */
  reorder(id: string, to: number) {
    const from = state.desks.findIndex((d) => d.id === id)
    if (from === -1) return
    const target = Math.min(Math.max(to, 0), state.desks.length - 1)
    if (target === from) {
      say(`${state.desks[from]!.name} is already ${from === 0 ? "first" : "last"}`)
      return
    }
    const next = state.desks.filter((d) => d.id !== id)
    next.splice(target, 0, state.desks[from]!)
    set({ desks: next })
    say(`${next[target]!.name} is now ${target + 1} of ${next.length}`)
  },

  // Edit layout. Changes go to a draft with its own undo, and only Done
  // writes them to the desk.

  startEdit() {
    if (state.edit) return
    const desk = activeDesk(state)
    set({ edit: { deskId: desk.id, draft: copyLayout(desk.pieces), undo: [] } })
    say(`Editing ${desk.name}. Done saves. Esc asks before discarding changes.`)
  },

  /** ⌥E: start editing, or save if already editing. */
  toggleEdit() {
    if (state.edit) desks.finishEdit()
    else desks.startEdit()
  },

  finishEdit() {
    const edit = state.edit
    if (!edit) return
    set({
      edit: null,
      desks: state.desks.map((d) => (d.id === edit.deskId ? { ...d, pieces: edit.draft } : d)),
    })
    // Said once the file has it. A failed save puts up its own warning.
    const name = activeDesk(state).name
    void flushDesks().then((result) =>
      say(
        result === "saved"
          ? `${name} saved`
          : result === "reloaded"
            ? `${name} changes not kept. Hark loaded the desks saved in ${FILE}.`
            : `${name} changed but not saved`,
      ),
    )
  },

  /** Esc: leave at once when nothing changed, else ask before dropping the changes. */
  escapeEdit() {
    const edit = state.edit
    if (!edit) return
    if (edit.undo.length === 0) desks.cancelEdit()
    else if (!edit.discarding) set({ edit: { ...edit, discarding: true } })
  },

  keepEditing() {
    const edit = state.edit
    if (edit?.discarding) set({ edit: { ...edit, discarding: false } })
  },

  cancelEdit() {
    if (!state.edit) return
    set({ edit: null })
    say(`Edit cancelled. ${activeDesk(state).name} is as it was.`)
  },

  /** Put a piece at a new spot. Returns false, and changes nothing, when it would not fit. */
  place(id: PieceId, r: Rect): boolean {
    const edit = state.edit
    const now = edit?.draft[id]
    if (!edit || !now) return false
    if (sameRect(now, r)) return true
    if (!fits(edit.draft, id, r)) return false
    commitDraft({ ...edit.draft, [id]: { ...r } })
    return true
  },

  /** Add a piece at the first free spot. Returns false when the desk is full. */
  add(id: PieceId): boolean {
    const edit = state.edit
    if (!edit || edit.draft[id]) return false
    const spot = freeSpot(edit.draft)
    if (!spot) {
      tell(() =>
        island.notify({
          tone: "warn",
          title: `No room for ${PIECE_NAME[id]}`,
          detail: "Make a piece smaller or remove one first.",
        }),
      )
      return false
    }
    commitDraft({ ...edit.draft, [id]: spot })
    say(`${PIECE_NAME[id]} added`)
    return true
  },

  removePiece(id: PieceId) {
    const edit = state.edit
    if (!edit?.draft[id]) return
    const draft = { ...edit.draft }
    delete draft[id]
    commitDraft(draft)
    say(`${PIECE_NAME[id]} removed`)
  },

  undo() {
    const edit = state.edit
    if (!edit || edit.undo.length === 0) return
    set({ edit: { ...edit, draft: edit.undo.at(-1)!, undo: edit.undo.slice(0, -1) } })
    say(edit.undo.length > 1 ? "Undone" : "Undone. Nothing left to undo.")
  },

  /** Back to the first-run desks, for tests. */
  reset() {
    state = defaults()
    for (const l of listeners) l()
  },
}

function commitDraft(draft: Layout) {
  const edit = state.edit!
  set({ edit: { ...edit, draft, undo: [...edit.undo, edit.draft] } })
}

bindDesks({
  get: () => state,
  adopt(saved, dropEdit) {
    state = { ...state, ...saved, ...(dropEdit && { edit: null }) }
    for (const l of listeners) l()
  },
})
