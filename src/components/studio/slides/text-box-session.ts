/**
 * One text box while it is open for typing: the selection in it, what it has
 * saved to the deck, its own undo list, and the commands the toolbars run.
 */
import type { TextElement } from "@/types/presentation"
import { effectiveParagraphs } from "@/lib/rich-text"
import { isLetterKey } from "@/lib/keys"
import { buildHtml, markParagraphs, serialize, setHtml } from "@/lib/rich-text-dom"
import { usePresentationStore } from "@/stores/presentation-store"
import { beforeTyping, currentElements, liveText, redo, stopEditing, undo } from "./actions"
import type { LiveText, RunCss } from "./actions"
import { studioUi } from "./studio-ui"
import { textStyleKey } from "./text-style"
import {
  boxDrawsUnderline,
  caretAt,
  clearRuns,
  fontsToSpans,
  insertPlain,
  offsetOf,
  pointAt,
  styleRange,
  stylesAt,
  underlineRange,
} from "./text-box-dom"

/** Write the box's words into its element and select them all. */
function fillBox(node: HTMLElement, start: TextElement): void {
  const paragraphs = effectiveParagraphs(start)
  // A box that does not draw its own underline puts it on each run.
  const shown =
    start.underline && !boxDrawsUnderline(start)
      ? paragraphs.map((p) => ({
          ...p,
          runs: p.runs.map((r) => ({ ...r, underline: r.underline ?? true })),
        }))
      : paragraphs
  setHtml(node, buildHtml(shown, start))
  markParagraphs(node, start)
  node.focus({ preventScroll: true })
  const sel = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(node)
  sel?.removeAllRanges()
  sel?.addRange(range)
}

/** The selection in the box, kept from when focus left it for a slider or field. */
function boxSelection(node: HTMLElement) {
  let saved: Range | null = null
  // Set while focus comes back from a field, until the key that sent it is done.
  let refocused = false
  const focused = () => document.activeElement === node
  /** The page's selection, while it is in the box. */
  const page = () => {
    const s = window.getSelection()
    return s && s.rangeCount > 0 && s.anchorNode && node.contains(s.anchorNode)
      ? s.getRangeAt(0)
      : null
  }
  /** Tell the toolbars how the selected text is styled. */
  const readInline = () => {
    // Away from the box, bold, italic and underline stay as last read,
    // as the browser reads them only from a focused selection.
    const on = focused()
    const r = on ? page() : saved
    if (!r) return
    const was = studioUi.get().inline
    const next = {
      bold: on ? document.queryCommandState("bold") : (was?.bold ?? false),
      italic: on ? document.queryCommandState("italic") : (was?.italic ?? false),
      underline: on ? document.queryCommandState("underline") : (was?.underline ?? false),
      ...stylesAt(node, r),
    }
    if (
      !was ||
      was.bold !== next.bold ||
      was.italic !== next.italic ||
      was.underline !== next.underline ||
      was.fontSize !== next.fontSize ||
      was.fontFamily !== next.fontFamily ||
      was.color !== next.color
    ) {
      studioUi.set({ inline: next })
    }
  }
  return {
    page,
    /** The range kept from when the box last had focus. */
    kept: () => saved,
    /**
     * The range a change works on: the page's selection while the box has
     * focus, else the one kept from when focus left it.
     */
    working: () => (focused() ? (page() ?? saved) : saved),
    // The selection changes on its own as text moves, and that must not
    // replace the one kept while focus is in a slider or field.
    remember: () => {
      if (!focused()) return
      const r = page()
      if (r) saved = r.cloneRange()
      readInline()
    },
    /** Select `r`: kept always, and on the page only while the box has focus. */
    select: (r: Range) => {
      saved = r.cloneRange()
      if (focused()) {
        const s = window.getSelection()
        s?.removeAllRanges()
        s?.addRange(r)
      }
      readInline()
    },
    /** Toolbar buttons may have taken focus, so focus comes back before the range. */
    restore: () => {
      if (!focused()) {
        node.focus({ preventScroll: true })
        // Enter on a button lands in the box once focus is back, and would
        // put a new paragraph over the selection.
        refocused = true
        setTimeout(() => (refocused = false))
      }
      const s = window.getSelection()
      if (!s || !saved) return
      s.removeAllRanges()
      s.addRange(saved)
    },
    justRefocused: () => refocused,
  }
}

type BoxSelection = ReturnType<typeof boxSelection>
type ReadBox = () => TextElement | undefined

/** Writes the open box back to the deck. */
function boxSaver(node: HTMLElement, read: ReadBox, selection: BoxSelection) {
  // What the box last wrote back. A box left as it was writes nothing, so
  // it takes no undo step.
  let written = node.innerHTML
  return {
    /** Save what was typed. `extra` is box settings written with the text. */
    save: (extra: Partial<TextElement> = {}) => {
      fontsToSpans(node, selection.kept())
      const cur = read()
      if (!cur) return
      const more = (Object.keys(extra) as (keyof TextElement)[]).some((k) => cur[k] !== extra[k])
      if (node.innerHTML === written && !more) return
      const box = { ...cur, ...extra } as TextElement
      const paragraphs = serialize(node, box)
      // Numbers follow the typing. Marked before the box is noted as written,
      // so the marks alone never count as a change.
      markParagraphs(node, box)
      written = node.innerHTML
      const patch: Partial<TextElement> = { ...extra, paragraphs }
      // The box grows to fit what is typed, the way a page would.
      const need = Math.ceil(node.scrollHeight)
      if (need > cur.h + 1) patch.h = need
      beforeTyping()
      usePresentationStore.getState().updateElement(cur.id, patch, false)
    },
    /** Take the box as it is now for saved, when the deck already has the change. */
    settle: () => {
      written = node.innerHTML
    },
  }
}

type BoxSaver = ReturnType<typeof boxSaver>

/** The open box as it was at one point, for its own undo list. */
interface BoxState {
  html: string
  /** The selection as character offsets, or null when it was not in the box. */
  sel: [number, number] | null
  /** The box's own underline, which underlining a selection turns off. */
  underline: boolean
  /** The underline the open box drew around its text. */
  drawn: string
}

/** Typing within this long of the last key joins the same undo step. */
const TYPING_PAUSE_MS = 1000

/** What a change is, so typing or deleting in a row can join into one undo step. */
function changeKind(inputType: string): string {
  if (inputType === "insertText" || inputType === "insertCompositionText") return "type"
  if (inputType === "deleteContentBackward" || inputType === "deleteContentForward") return "delete"
  return inputType
}

/**
 * The box's own undo list. The browser's own list would replay its typing
 * over text a restyle moved by hand, and garble it.
 */
function boxHistory(
  node: HTMLElement,
  read: ReadBox,
  selection: BoxSelection,
  save: BoxSaver["save"],
) {
  let back: BoxState[] = []
  let ahead: BoxState[] = []
  /** The typing run the newest step holds, which more typing joins. */
  let run: { kind: string; at: number; time: number; space: boolean } | null = null

  const underlined = () => read()?.underline ?? false
  const offsets = (r: Range | null): BoxState["sel"] =>
    r && node.contains(r.startContainer) && node.contains(r.endContainer)
      ? [
          offsetOf(node, r.startContainer, r.startOffset),
          offsetOf(node, r.endContainer, r.endOffset),
        ]
      : null
  const now = (): BoxState => ({
    html: node.innerHTML,
    sel: offsets(selection.working()),
    underline: underlined(),
    drawn: node.style.textDecoration,
  })
  const put = (state: BoxState) => {
    run = null
    setHtml(node, state.html)
    node.style.textDecoration = state.drawn
    if (state.sel) {
      const r = document.createRange()
      r.setStart(...pointAt(node, state.sel[0]))
      r.setEnd(...pointAt(node, state.sel[1]))
      selection.select(r)
    }
    save({ underline: state.underline })
  }
  /** The newest state in `list` that differs from the box now. A key that changed nothing still opened one. */
  const take = (list: BoxState[]) => {
    const underline = underlined()
    let state = list.pop()
    while (state && state.html === node.innerHTML && state.underline === underline)
      state = list.pop()
    return state
  }
  const caret = () => {
    const r = selection.page()
    return r ? offsetOf(node, r.startContainer, r.startOffset) : -1
  }

  return {
    /** Make `change` one undo step, if it changes anything. */
    step: (change: () => void) => {
      const was = now()
      run = null
      change()
      if (node.innerHTML === was.html && underlined() === was.underline) return
      back.push(was)
      ahead = []
    },
    // Past the box's first state, undo and redo are the studio's, which
    // end the edit. Redo steps still waiting would go with the box, so the
    // newest state is saved first. The studio's undo then takes the whole
    // typing as one step, and its redo brings all of it back.
    undo: () => {
      const state = take(back)
      if (state) {
        ahead.push(now())
        put(state)
      } else if (usePresentationStore.getState().past.length > 0) {
        if (ahead.length > 0) put(ahead[0]!)
        undo()
      }
    },
    redo: () => {
      const state = take(ahead)
      if (state) {
        back.push(now())
        put(state)
      } else if (usePresentationStore.getState().future.length > 0) {
        redo()
      }
    },
    /** Drop every step, when a change became the studio's own undo step. */
    forget: () => {
      back = []
      ahead = []
      run = null
    },
    // Every change the browser makes opens an undo step first. Typing in a
    // row joins it until a pause, a space after a word, or a caret moved.
    beforeChange: (e: InputEvent, r: Range | null) => {
      const kind = changeKind(e.inputType)
      const data = e.data ?? ""
      const time = performance.now()
      const joins =
        !!run &&
        !!r &&
        r.collapsed &&
        ((kind === run.kind &&
          caret() === run.at &&
          time - run.time < TYPING_PAUSE_MS &&
          !(kind === "type" && /^\s/.test(data) && !run.space)) ||
          (kind === "insertFromDrop" && run.kind === "deleteByDrag"))
      if (!joins) {
        back.push(now())
        ahead = []
      }
      run = { kind, at: -1, time, space: /\s$/.test(data) }
    },
    /** The browser made the change `beforeChange` opened a step for. */
    changed: () => {
      if (!run) return
      run.at = caret()
      run.time = performance.now()
    },
  }
}

interface OpenBox {
  id: string
  node: HTMLElement
  read: ReadBox
  selection: BoxSelection
  saver: BoxSaver
  history: ReturnType<typeof boxHistory>
}

function underlineSelected({ node, read, selection, saver, history }: OpenBox, r: Range): void {
  const off = !!read()?.underline
  // The box's own underline is saved inside the step, so the step sees
  // it change when the text does not.
  history.step(() => {
    underlineRange(node, r)
    selection.select(r)
    saver.save(off ? { underline: false } : {})
  })
}

/** What the toolbars and panels can do to the open box. */
function boxCommands(box: OpenBox): LiveText {
  const { id, node, read, selection, saver, history } = box
  // The whole box takes a new `prop`, which clears it from every run in
  // the model. The open box drops it too, so it shows what is saved and
  // typing does not bring it back. That change is the studio's undo step,
  // so the box's own steps from before it go.
  const clear = (prop: RunCss) => {
    clearRuns(node, prop, selection.kept())
    saver.settle()
    history.forget()
  }
  return {
    exec: (cmd) => {
      selection.restore()
      const r = selection.page()
      if (cmd === "underline" && r && !r.collapsed) {
        underlineSelected(box, r)
        return
      }
      const cur = read()
      if (cmd === "underline" && cur && boxDrawsUnderline(cur)) {
        // With a caret, the whole box takes it off, as size and colour do.
        // That is the studio's undo step, so the box's own steps go.
        usePresentationStore.getState().patchElements({ [id]: { underline: false } }, true)
        const was = studioUi.get().inline
        if (was) studioUi.set({ inline: { ...was, underline: false } })
        history.forget()
        return
      }
      history.step(() => {
        document.execCommand("styleWithCSS", false, "true")
        document.execCommand(cmd)
      })
      selection.remember()
      saver.save()
    },
    style: (prop, value) => {
      // Focus stays where it is, so a slider or field keeps it.
      const r = selection.working()
      if (!r || r.collapsed) {
        // The caller changes the whole box.
        clear(prop)
        return false
      }
      let styled: Range | null = null
      history.step(() => {
        styled = styleRange(node, r, prop, value)
        if (styled) selection.select(styled)
      })
      // Only a paragraph break was selected: there is no text to style.
      if (styled) saver.save()
      return true
    },
    clear,
    focus: selection.restore,
  }
}

/** Paste and drop put plain text in the box. Returns a function that stops listening. */
function takePlainText({ node, selection, saver, history }: OpenBox): () => void {
  // Plain text in place of `r`, as one undo step.
  const putPlain = (r: Range, text: string) => {
    const s = window.getSelection()
    if (!s) return
    history.step(() => {
      insertPlain(node, r, text)
      s.removeAllRanges()
      s.addRange(r)
    })
    selection.remember()
    saver.save()
  }

  // A paste takes only the plain text, so a web page's fonts, sizes and
  // colours stay out of the slide.
  const paste = (e: ClipboardEvent) => {
    e.preventDefault()
    const s = window.getSelection()
    if (!e.clipboardData || !s || s.rangeCount === 0) return
    const r = s.getRangeAt(0)
    if (!node.contains(r.commonAncestorContainer)) return
    // Only a picture or other non-text on the clipboard: nothing to put
    // in, so the selection stays.
    const plain = e.clipboardData.getData("text/plain")
    if (!plain) return
    putPlain(r, plain)
  }

  // Text dragged in from another app or another part of the window goes
  // in as plain text where it is dropped, as a paste does. A word moved
  // inside the box is the browser's own move, which keeps its style.
  let ownDrag = false
  const dragStart = () => (ownDrag = true)
  const dragEnd = () => (ownDrag = false)
  const drop = (e: DragEvent) => {
    if (ownDrag) return
    e.preventDefault()
    const plain = e.dataTransfer?.getData("text/plain")
    const r = caretAt(e.clientX, e.clientY)
    const s = window.getSelection()
    if (!plain || !r || !s || !node.contains(r.startContainer)) return
    putPlain(r, plain)
  }

  node.addEventListener("dragstart", dragStart)
  node.addEventListener("dragend", dragEnd)
  node.addEventListener("drop", drop)
  node.addEventListener("paste", paste)
  return () => {
    node.removeEventListener("dragstart", dragStart)
    node.removeEventListener("dragend", dragEnd)
    node.removeEventListener("drop", drop)
    node.removeEventListener("paste", paste)
  }
}

/** Typing, deleting and the undo keys. Returns a function that stops listening. */
function takeTyping(box: OpenBox): () => void {
  const { node, selection, saver, history } = box
  const beforeInput = (e: InputEvent) => {
    if (selection.justRefocused()) {
      e.preventDefault()
      return
    }
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
      e.preventDefault()
      if (e.inputType === "historyUndo") history.undo()
      else history.redo()
      return
    }
    const r = selection.page()
    if (e.inputType === "formatUnderline" && r && !r.collapsed) {
      e.preventDefault()
      underlineSelected(box, r)
      return
    }
    history.beforeChange(e, r)
  }
  const input = () => {
    history.changed()
    saver.save()
  }
  const keyDown = (e: KeyboardEvent) => {
    // The browser's own Ctrl+B tells the toolbar nothing, and WebKit on Linux
    // has no Ctrl+U, so the keys do what the buttons do.
    const style = textStyleKey(e)
    if (style) {
      e.preventDefault()
      if (e.repeat) return
      selection.remember()
      liveText.current?.exec(style)
      return
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    const z = isLetterKey(e, "z")
    const y = isLetterKey(e, "y")
    if (!z && !y) return
    e.preventDefault()
    if (z && !e.shiftKey) history.undo()
    else history.redo()
  }

  node.addEventListener("input", input)
  node.addEventListener("keydown", keyDown)
  node.addEventListener("beforeinput", beforeInput)
  return () => {
    node.removeEventListener("input", input)
    node.removeEventListener("keydown", keyDown)
    node.removeEventListener("beforeinput", beforeInput)
  }
}

/**
 * Open text box `id` for typing in `node`. Returns a function that closes it,
 * or nothing when the box is no longer on the slide.
 */
export function openTextBox(node: HTMLElement, id: string): (() => void) | undefined {
  // Read the box from the store each time, so typing never works on a stale copy.
  const read = () =>
    currentElements().find((e): e is TextElement => e.id === id && e.type === "text")
  const start = read()
  if (!start) return
  fillBox(node, start)

  const selection = boxSelection(node)
  const saver = boxSaver(node, read, selection)
  const history = boxHistory(node, read, selection, saver.save)
  const box: OpenBox = { id, node, read, selection, saver, history }

  liveText.current = boxCommands(box)
  // The studio ends the edit when focus lands outside the box and its
  // toolbars and panels. See endEditOnFocus in studio-keys.ts.
  const stopTyping = takeTyping(box)
  const stopPlain = takePlainText(box)
  document.addEventListener("selectionchange", selection.remember)
  selection.remember()
  return () => {
    stopTyping()
    stopPlain()
    document.removeEventListener("selectionchange", selection.remember)
    if (liveText.current) liveText.current = null
    // The box went (deleted, hidden, or off this slide) while it was open,
    // so the edit ends with it. A box that is still there stays open, so
    // a ref that only reattaches keeps typing.
    const gone = read()
    if (studioUi.get().editingTextId === id && (!gone || gone.hidden)) stopEditing()
  }
}
