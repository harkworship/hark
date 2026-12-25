/**
 * Everything the Slides designer can do to a slide, in one place. The canvas,
 * the keyboard, the toolbars and the right-click menu all call these, so a
 * command behaves the same wherever it starts. Each one is a single undo step.
 */
import { notify } from "@/engine/notify"
import { effectiveParagraphs, mergeRuns, RUN_STYLE_KEYS } from "@/lib/rich-text"
import { editableElements, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation, SlideElement, TextElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import type { CanvasCommand } from "../keys"
import { applyCrop, startCropBoxes } from "../crop"
import { refocusWhenLost } from "../focus"
import type { AlignMode } from "../geometry"
import {
  alignEls,
  cloneEls,
  copyStyle,
  distributeEls,
  groupEls,
  nudgeEls,
  pasteStyleEls,
  resizeEls,
  restackEls,
  rotateEls,
  toggleHiddenEls,
  toggleLockEls,
  ungroupEls,
  withGroups,
  type StackMove,
} from "./ops"
import { studioUi } from "./studio-ui"

const ps = () => usePresentationStore.getState()

/** The elements being edited, either the master's or the active slide's. */
export const currentElements = (): SlideElement[] => editableElements(ps())

export function selectedElements(): SlideElement[] {
  const ids = new Set(ps().selectedIds)
  return currentElements().filter((e) => ids.has(e.id))
}

/** Select these elements, widened to whole groups. */
export function select(ids: string[]) {
  ps().setSelection(withGroups(currentElements(), ids))
}

/** Put one slide on the canvas, from wherever it was picked. */
export function openSlide(id: string) {
  studioUi.set({ view: "canvas", slideSel: [id], templatePreview: null })
  ps().setActiveSlide(id)
}

/** Delete these slides. The last ones stay, with a notice that says why. */
export function deleteSlides(ids: string[]): boolean {
  if (ids.length >= (ps().draft?.slides.length ?? 0)) {
    notify.info("A deck keeps at least one slide", { id: "keep-a-slide" })
    return false
  }
  ps().deleteSlides(ids)
  return true
}

/** The run styles the toolbar sets on the open box. */
export type RunCss = "color" | "fontFamily" | "fontSize" | "letterSpacing"

/**
 * The live text box, while one is being typed in. The toolbar styles the
 * typed selection through it instead of the whole box.
 */
export interface LiveText {
  exec: (cmd: string) => void
  /** Style the typed selection. False when nothing is selected. */
  style: (prop: Exclude<RunCss, "letterSpacing">, value: string) => boolean
  /** Drop `prop` from every run in the box, as the whole box takes a new one. */
  clear: (prop: RunCss) => void
  /** Focus the box again with the caret where it was. */
  focus: () => void
}

export const liveText: { current: LiveText | null } = { current: null }

/** Put focus back on the canvas, for example after Esc leaves a text box. */
export function focusCanvas() {
  document.querySelector<HTMLElement>("[data-studio-canvas]")?.focus({ preventScroll: true })
}

/**
 * Give the keys to the work: the text box if one is still open, else the
 * canvas, or the grid's current slide while the grid is up.
 */
export function focusWork() {
  const { editingTextId, view } = studioUi.get()
  if (editingTextId && liveText.current) liveText.current.focus()
  else if (view === "grid")
    document.querySelector<HTMLElement>('[data-grid-button][tabindex="0"]')?.focus()
  else focusCanvas()
}

/**
 * After something that removes the focused control (a delete from a toolbar or
 * menu, or a side panel closing), put focus back once the old control has gone.
 */
export function refocusIfLost() {
  refocusWhenLost(focusWork)
}

/**
 * The undo step the open text box's typing took. Typing joins it while it is
 * still the newest step.
 */
let typingStep: Presentation | undefined
/** The redo steps that opening `typingStep` cleared. */
let typingFuture: Presentation[] = []
/** The oldest undo step that opening `typingStep` pushed out of a full history. */
let typingDropped: Presentation | undefined

export function editText(id: string) {
  const el = currentElements().find((e) => e.id === id)
  if (!el || el.type !== "text" || el.locked) return
  typingStep = undefined
  typingFuture = []
  typingDropped = undefined
  ps().setSelection([id])
  studioUi.set({ editingTextId: id })
}

/**
 * The open text box calls this before it writes a change. The first change
 * opens the typing's undo step, so a box left as it was takes no step. If
 * anything else took a step since, the typing opens a new one.
 */
export function beforeTyping() {
  const top = () => ps().past[ps().past.length - 1]
  if (typingStep && top() === typingStep) return
  typingFuture = ps().future
  const oldest = ps().past[0]
  ps().snapshot()
  typingStep = top()
  typingDropped = oldest && ps().past[0] !== oldest ? oldest : undefined
}

/** The text element `id` in a deck, on any slide or the master. */
function textIn(deck: Presentation, id: string): TextElement | undefined {
  const all = [...deck.master.elements, ...deck.slides.flatMap((x) => x.elements)]
  return all.find((e): e is TextElement => e.id === id && e.type === "text")
}

/**
 * The same text box. Text written back as paragraphs, with each run's style
 * spelled out, matches the same text held plain or with fewer overrides.
 */
function sameText(a: TextElement, b: TextElement): boolean {
  const sorted = (_: string, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v
  const look = (e: TextElement) =>
    JSON.stringify(
      {
        ...e,
        paragraphs: effectiveParagraphs(e).map((p) => ({
          align: p.align ?? e.align,
          runs: mergeRuns(
            p.runs.map((r) => ({
              text: r.text,
              ...Object.fromEntries(RUN_STYLE_KEYS.map((k) => [k, r[k] ?? e[k]])),
            })),
          ),
        })),
      },
      sorted,
    )
  return look(a) === look(b)
}

/**
 * Typing that ended with the box as it was takes back its undo step, so the
 * next undo undoes something and the redo steps it cleared come back.
 */
function dropEmptyTyping(id: string) {
  const { past } = ps()
  if (!typingStep || past[past.length - 1] !== typingStep) return
  const was = textIn(typingStep, id)
  const now = currentElements().find((e): e is TextElement => e.id === id && e.type === "text")
  if (!was || !now || !sameText(was, now)) return
  ps().commitElements((els) => els.map((e) => (e.id === id ? was : e)), false)
  const rest = past.slice(0, -1)
  usePresentationStore.setState({
    past: typingDropped ? [typingDropped, ...rest] : rest,
    future: typingFuture,
  })
}

export function stopEditing() {
  const id = studioUi.get().editingTextId
  if (id) dropEmptyTyping(id)
  typingStep = undefined
  typingFuture = []
  typingDropped = undefined
  studioUi.set({ editingTextId: null, inline: null })
}

/**
 * Undo and redo end any text edit first. The open box holds its own copy of
 * the text, which would put the old text back on the next key.
 */
export function undo() {
  if (studioUi.get().editingTextId) stopEditing()
  ps().undo()
  refocusIfLost()
}

export function redo() {
  if (studioUi.get().editingTextId) stopEditing()
  ps().redo()
  refocusIfLost()
}

/**
 * Patch each selected element with what `fn` returns for it. Null skips one.
 * Sliders pass `history` false after taking one snapshot when the drag starts.
 */
export function patchSelected(
  fn: (e: SlideElement) => Partial<SlideElement> | null,
  history = true,
) {
  const patches: Record<string, Partial<SlideElement>> = {}
  for (const e of selectedElements()) {
    const p = fn(e)
    if (p) patches[e.id] = p
  }
  if (Object.keys(patches).length > 0) ps().patchElements(patches, history)
}

/** The natural size of a photo on the canvas, read from its loaded image. */
export function naturalSizeOf(id: string): { w: number; h: number } | undefined {
  const img = document.querySelector<HTMLImageElement>(`[data-eid="${CSS.escape(id)}"] img`)
  if (!img || !img.naturalWidth) return undefined
  return { w: img.naturalWidth, h: img.naturalHeight }
}

function commit(fn: (els: SlideElement[]) => SlideElement[]) {
  ps().commitElements(fn)
}

/** The undo step the last key press opened, which its held repeats join. */
let held: Presentation | undefined

/**
 * Commit a key's change. A repeat from a held key joins the step its first
 * press opened, so holding an arrow is one undo step and does not push older
 * steps out of the history. If anything took a step since, it opens a new one.
 */
function commitKey(repeat: boolean, fn: (els: SlideElement[]) => SlideElement[]) {
  const top = () => ps().past[ps().past.length - 1]
  if (repeat && held && top() === held) {
    ps().commitElements(fn, false)
    return
  }
  ps().commitElements(fn)
  held = top()
}

function ids(): string[] {
  return ps().selectedIds
}

export const act = {
  copy() {
    const sel = selectedElements()
    if (sel.length === 0) return
    studioUi.set({ clipboard: structuredClone(sel), pasteCount: 0 })
  },
  /** Locked items stay, so only the rest are copied. */
  cut() {
    const sel = selectedElements().filter((e) => !e.locked)
    if (sel.length === 0) return
    studioUi.set({ clipboard: structuredClone(sel), pasteCount: 0 })
    act.remove()
  },
  paste() {
    const { clipboard, pasteCount } = studioUi.get()
    if (!clipboard || clipboard.length === 0) return
    const n = pasteCount + 1
    studioUi.set({ pasteCount: n })
    ps().addElements(cloneEls(clipboard, 24 * n))
  },
  duplicate() {
    const sel = selectedElements()
    if (sel.length === 0) return
    ps().addElements(cloneEls(sel, 24))
  },
  /** Delete the selection. Locked items stay. */
  remove() {
    const gone = new Set(
      selectedElements()
        .filter((e) => !e.locked)
        .map((e) => e.id),
    )
    if (gone.size === 0) return
    commit((els) => els.filter((e) => !gone.has(e.id)))
    ps().setSelection([])
    refocusIfLost()
  },
  group() {
    if (ids().length < 2) return
    commit((els) => groupEls(els, ids()))
  },
  ungroup() {
    if (!selectedElements().some((e) => e.groupId)) return
    commit((els) => ungroupEls(els, ids()))
  },
  lock() {
    if (ids().length === 0) return
    commit((els) => toggleLockEls(els, ids()))
  },
  hide(target = ids()) {
    if (target.length === 0) return
    commit((els) => toggleHiddenEls(els, target))
  },
  stack(move: StackMove) {
    if (ids().length === 0) return
    commit((els) => restackEls(els, ids(), move))
  },
  /** Line up the selection. One item, or `toSlide`, lines up with the slide. */
  align(mode: AlignMode, toSlide = false) {
    if (ids().length === 0) return
    const size = ps().draft?.size ?? SLIDE
    commit((els) => alignEls(els, ids(), mode, toSlide, size))
  },
  distribute(axis: "x" | "y") {
    if (ids().length < 3) return
    commit((els) => distributeEls(els, ids(), axis))
  },
  /** `repeat` is true for a held key's repeats, which join the first press's undo step. */
  nudge(dx: number, dy: number, repeat = false) {
    if (!selectedElements().some((e) => !e.locked)) return
    commitKey(repeat, (els) => nudgeEls(els, ids(), dx, dy))
  },
  resize(dw: number, dh: number, repeat = false) {
    if (!selectedElements().some((e) => !e.locked)) return
    commitKey(repeat, (els) => resizeEls(els, ids(), dw, dh))
  },
  rotate(deg: number, repeat = false) {
    if (!selectedElements().some((e) => !e.locked)) return
    commitKey(repeat, (els) => rotateEls(els, ids(), deg))
  },
  selectAll() {
    ps().setSelection(
      currentElements()
        .filter((e) => !e.hidden)
        .map((e) => e.id),
    )
  },
  copyStyle() {
    const [el] = selectedElements()
    if (el) studioUi.set({ copiedStyle: copyStyle(el) })
  },
  pasteStyle() {
    const copied = studioUi.get().copiedStyle
    if (!copied || ids().length === 0) return
    commit((els) => pasteStyleEls(els, ids(), copied))
  },
  /** Move the selection to the next or previous element, in stacking order. */
  cycle(back: boolean) {
    const els = currentElements()
      .filter((e) => !e.hidden)
      .sort((a, b) => a.zIndex - b.zIndex)
    if (els.length === 0) return
    const cur = els.findIndex((e) => e.id === ids()[0])
    const next =
      cur === -1 ? (back ? els.length - 1 : 0) : (cur + (back ? -1 : 1) + els.length) % els.length
    ps().setSelection([els[next]!.id])
  },
  /** Open the crop for the selected photo. */
  startCrop(natural?: { w: number; h: number }) {
    const [el] = selectedElements()
    if (!el || el.type !== "image" || el.locked) return
    const { full, rect } = startCropBoxes({
      ...el,
      natural: el.natural ?? natural ?? naturalSizeOf(el.id),
    })
    studioUi.set({
      crop: { id: el.id, full, rect, ratio: "free" },
      panel: null,
      editingTextId: null,
    })
    // The crop keys work on the canvas, wherever the crop started.
    focusCanvas()
  },
  applyCrop() {
    const crop = studioUi.get().crop
    if (!crop) return
    const el = currentElements().find((e) => e.id === crop.id)
    studioUi.set({ crop: null })
    if (!el || el.type !== "image") return
    const out = applyCrop(crop.full, crop.rect, el)
    ps().updateElement(el.id, { ...out.box, crop: out.crop, fit: "stretch" })
  },
  cancelCrop() {
    studioUi.set({ crop: null })
  },
}

/** Scale a text box's type with it, for corner resizes. */
export function scaleText(el: TextElement, s: number): Partial<TextElement> {
  const round = (n: number) => Math.round(n * 10) / 10
  return {
    fontSize: Math.max(4, round(el.fontSize * s)),
    letterSpacing: round(el.letterSpacing * s),
    paragraphs: el.paragraphs?.map((p) => ({
      ...p,
      ...(p.fontSize ? { fontSize: Math.max(4, round(p.fontSize * s)) } : {}),
      runs: p.runs.map((r) => ({
        ...r,
        ...(r.fontSize ? { fontSize: Math.max(4, round(r.fontSize * s)) } : {}),
        ...(r.letterSpacing ? { letterSpacing: round(r.letterSpacing * s) } : {}),
      })),
    })),
  }
}

/**
 * Run a canvas key command. `repeat` is true when the key is held down.
 * Returns false when there was nothing to do.
 */
export function runCanvasCommand(cmd: CanvasCommand, repeat = false): boolean {
  const hasSel = ids().length > 0
  switch (cmd.kind) {
    case "nudge":
      if (!hasSel) return false
      act.nudge(cmd.dx, cmd.dy, repeat)
      return true
    case "resize":
      if (!hasSel) return false
      act.resize(cmd.dw, cmd.dh, repeat)
      return true
    case "rotate":
      if (!hasSel) return false
      act.rotate(cmd.deg, repeat)
      return true
    case "delete":
      if (!hasSel) return false
      act.remove()
      return true
    case "duplicate":
      act.duplicate()
      return true
    case "copy":
      act.copy()
      return true
    case "cut":
      act.cut()
      return true
    case "paste":
      act.paste()
      return true
    case "undo":
      undo()
      return true
    case "redo":
      redo()
      return true
    case "group":
      act.group()
      return true
    case "ungroup":
      act.ungroup()
      return true
    case "lock":
      act.lock()
      return true
    case "forward":
      act.stack("forward")
      return true
    case "backward":
      act.stack("backward")
      return true
    case "selectAll":
      act.selectAll()
      return true
    case "edit": {
      const sel = selectedElements()
      if (sel.length !== 1) return false
      if (sel[0]!.type === "text") editText(sel[0]!.id)
      else if (sel[0]!.type === "image") act.startCrop()
      else return false
      return true
    }
    case "cycle":
      act.cycle(cmd.back)
      return true
    case "escape":
      if (!hasSel) return false
      ps().setSelection([])
      return true
  }
}

export const SLIDE = { w: SLIDE_W, h: SLIDE_H }
