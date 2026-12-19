/**
 * Typing inside a text box on the canvas. The runs are written into a
 * contentEditable once, so the caret never jumps, and every input goes back
 * to the model as paragraphs with their mixed styling kept.
 */
import { useCallback, type CSSProperties } from "react"
import type { TextElement } from "@/types/presentation"
import { effectiveParagraphs } from "@/lib/rich-text"
import { fontStack } from "@/lib/font-stack"
import {
  buildHtml,
  dropParaSizes,
  markParagraphs,
  rgbToHex,
  serialize,
  setHtml,
} from "@/lib/rich-text-dom"
import { textEffectStyle } from "@/lib/element-look"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  beforeTyping,
  currentElements,
  focusCanvas,
  liveText,
  redo,
  stopEditing,
  undo,
  type RunCss,
} from "./actions"
import { studioUi } from "./studio-ui"

/**
 * The font size, font and colour the runs inside the box set where `range`
 * starts. Each is null when the text there takes the box's own. A caret with
 * nothing selected shows the box's own too, as size, font and colour then
 * change the whole box.
 */
function stylesAt(
  box: HTMLElement,
  range: Range,
): { fontSize: number | null; fontFamily: string | null; color: string | null } {
  const out = {
    fontSize: null as number | null,
    fontFamily: null as string | null,
    color: null as string | null,
  }
  if (range.collapsed) return out
  let at: Node | null = range.startContainer
  // A selection can start at the very end of the run before it, and then
  // the first run it holds text from is the one that counts.
  const atEnd = at.nodeType === Node.TEXT_NODE && range.startOffset === (at as Text).length
  if (at.nodeType !== Node.TEXT_NODE || atEnd) {
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    let text = walker.nextNode()
    while (text && (!range.intersectsNode(text) || (atEnd && text === at))) text = walker.nextNode()
    at = text ?? at
  }
  // The innermost run that sets each one wins.
  for (let n = at instanceof HTMLElement ? at : at.parentElement; n && n !== box; ) {
    const size = parseFloat(n.style.fontSize)
    if (out.fontSize === null && size > 0) out.fontSize = Math.round(size)
    const family = n.style.fontFamily.split(",")[0].replace(/['"]/g, "").trim()
    if (out.fontFamily === null && family) out.fontFamily = family
    if (out.color === null && n.style.color) out.color = rgbToHex(n.style.color)
    n = n.parentElement
  }
  return out
}

const isBlock = (n: Node) => n.nodeName === "DIV" || n.nodeName === "P"

type Ends = readonly [Node, number, Node, number]
const endsOf = (r: Range): Ends => [r.startContainer, r.startOffset, r.endContainer, r.endOffset]

/**
 * Run `change`, which moves nodes in `box`, then put the ranges back. Moving
 * a node takes any range end inside it out to where the node was. The page's
 * selection is kept only while the box has focus: setting it would pull focus
 * into the box from a slider or field. `saved` is kept either way.
 */
function keepSelection(box: HTMLElement, change: () => void, saved: Range | null): void {
  const s = window.getSelection()
  const live = document.activeElement === box && s && s.rangeCount > 0 ? s.getRangeAt(0) : null
  const inBox = (e: Ends | null) => !!e && box.contains(e[0]) && box.contains(e[2])
  const was = live && box.contains(live.startContainer) ? endsOf(live) : null
  const keep = saved && box.contains(saved.startContainer) ? endsOf(saved) : null
  change()
  if (saved && keep && inBox(keep)) {
    saved.setStart(keep[0], keep[1])
    saved.setEnd(keep[2], keep[3])
  }
  if (!s || !was || !inBox(was)) return
  const back = document.createRange()
  back.setStart(was[0], was[1])
  back.setEnd(was[2], was[3])
  s.removeAllRanges()
  s.addRange(back)
}

/** The CSS sizes Chrome's `<font size>` 1 to 7 stand for. */
const FONT_SIZES = ["x-small", "small", "medium", "large", "x-large", "xx-large", "xxx-large"]

/**
 * Typing over styled text can make Chrome write `<font>` tags. They become
 * spans, so restyling the box and reading a run's style find them too.
 */
function fontsToSpans(box: HTMLElement, saved: Range | null): void {
  const fonts = box.querySelectorAll("font")
  if (fonts.length === 0) return
  keepSelection(
    box,
    () => {
      for (const font of fonts) {
        const span = document.createElement("span")
        // The tag's style wins over its colour, face and size, as in the browser.
        span.setAttribute("style", font.getAttribute("style") ?? "")
        const color = font.getAttribute("color")
        if (color && !span.style.color) span.style.color = color
        const face = font.getAttribute("face")
        if (face && !span.style.fontFamily) span.style.fontFamily = face
        const size = FONT_SIZES[Number(font.getAttribute("size")) - 1]
        if (size && !span.style.fontSize) span.style.fontSize = size
        font.before(span)
        span.append(...font.childNodes)
        font.remove()
      }
    },
    saved,
  )
}

/**
 * Give every line of the box a paragraph. A box the browser emptied can hold
 * only text or a `<br>`, with no paragraph to split or join. The range keeps
 * its place.
 */
function wrapLoose(box: HTMLElement, range: Range): void {
  if ([...box.childNodes].every(isBlock) && box.childNodes.length > 0) return
  // Moving a node takes any range end inside it out to the box, so the ends
  // are kept as the node just after them and put back after the move.
  type Point = { c: Node; o: number } | { at: ChildNode | null }
  const point = (c: Node, o: number): Point =>
    c === box ? { at: box.childNodes[o] ?? null } : { c, o }
  const start = point(range.startContainer, range.startOffset)
  const end = point(range.endContainer, range.endOffset)
  let div: HTMLElement | null = null
  for (const n of [...box.childNodes]) {
    if (isBlock(n)) div = null
    else {
      if (!div) n.before((div = document.createElement("div")))
      div.append(n)
    }
  }
  if (box.childNodes.length === 0) box.append(document.createElement("div"))
  const put = (p: Point, set: (n: Node, o: number) => void) => {
    if ("c" in p) return set(p.c, p.o)
    const last = box.lastChild!
    if (!p.at) return set(last, last.childNodes.length)
    const parent = p.at.parentNode!
    set(parent, [...parent.childNodes].indexOf(p.at))
  }
  put(start, (n, o) => range.setStart(n, o))
  put(end, (n, o) => range.setEnd(n, o))
}

/**
 * Put `text` in place of what `range` holds. Each line after the first starts
 * a new paragraph, split from the one the range is in, with its alignment.
 * The range ends collapsed after the text.
 */
function insertPlain(box: HTMLElement, range: Range, text: string): void {
  wrapLoose(box, range)
  const blocks = [...box.children]
  const blockOf = (n: Node) => blocks.find((b) => b.contains(n))
  // A range on the box itself, as select-all makes, moves its ends into the
  // paragraphs, so the text lands in one.
  const last = blocks[blocks.length - 1]
  if (range.endContainer === box) {
    const i = range.endOffset
    if (i > 0) range.setEnd(blocks[i - 1], blocks[i - 1].childNodes.length)
    else range.setEnd(blocks[0], 0)
  }
  if (range.startContainer === box) {
    const i = range.startOffset
    if (i < blocks.length) range.setStart(blocks[i], 0)
    else range.setStart(last, last.childNodes.length)
  }
  const from = blockOf(range.startContainer)
  const to = blockOf(range.endContainer)
  // Deleting across paragraphs leaves the range on the box, between them.
  // Where the selection started stays in place, so the text goes there.
  const [joinAt, joinOffset] = [range.startContainer, range.startOffset]
  range.deleteContents()
  // A selection across paragraphs joins the two it ends in, as typing does.
  if (from && to && from !== to) {
    from.append(...to.childNodes)
    to.remove()
  }
  range.setStart(joinAt, joinOffset)
  range.collapse(true)
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  const first = document.createTextNode(lines[0])
  range.insertNode(first)
  let end = first
  let block = from
  if (block && lines.length > 1) {
    // What follows the caret moves to the last pasted line's paragraph.
    const tail = document.createRange()
    tail.setStartAfter(first)
    tail.setEnd(block, block.childNodes.length)
    const rest = tail.extractContents()
    for (const line of lines.slice(1)) {
      const next = block.cloneNode(false) as Element
      end = document.createTextNode(line)
      next.append(end)
      block.after(next)
      block = next
    }
    block.append(rest)
  }
  // An empty paragraph keeps a line break, or it has no height. One with text
  // drops its breaks, which the saved slide does not keep.
  for (const b of box.children) {
    if (!b.textContent) b.replaceChildren(document.createElement("br"))
    else for (const br of b.querySelectorAll("br")) br.remove()
  }
  if (end.isConnected) range.setStart(end, end.length)
  else if (block) range.setStart(block, 0)
  range.collapse(true)
}

/** A collapsed range at the text under a point, or null where there is none. */
function caretAt(x: number, y: number): Range | null {
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y)
    if (!p) return null
    const r = document.createRange()
    r.setStart(p.offsetNode, p.offset)
    return r
  }
  // WebKit, which macOS and Linux builds run on, has only the older call.
  const d = document as { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  return d.caretRangeFromPoint?.(x, y) ?? null
}

/** The paragraphs of `box`, or the box itself while it holds loose text. */
function blocksOf(box: HTMLElement): HTMLElement[] {
  const kids = [...box.childNodes]
  return kids.length > 0 && kids.every(isBlock) ? ([...box.children] as HTMLElement[]) : [box]
}

/**
 * A point in `box` as a count of characters from its start, with each
 * paragraph break counted as one. It finds the same place again once the
 * box's HTML is put back, where the nodes are new.
 */
function offsetOf(box: HTMLElement, c: Node, o: number): number {
  const blocks = blocksOf(box)
  let at = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (c === box && b !== box) {
      if (o <= i) return at
    } else if (b.contains(c)) {
      const r = document.createRange()
      r.setStart(b, 0)
      r.setEnd(c, o)
      return at + r.toString().length
    }
    at += (b.textContent ?? "").length + 1
  }
  return Math.max(0, at - 1)
}

/** The point `n` characters into `box`, counted as `offsetOf` counts. */
function pointAt(box: HTMLElement, n: number): [Node, number] {
  const blocks = blocksOf(box)
  let at = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    const len = (b.textContent ?? "").length
    if (n <= at + len || i === blocks.length - 1) {
      let k = Math.min(Math.max(0, n - at), len)
      const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT)
      for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
        if (k <= t.length) return [t, k]
        k -= t.length
      }
      return [b, 0]
    }
    at += len + 1
  }
  return [box, 0]
}

/** True when `e` draws an underline itself. It is not inherited, so text under it shows one. */
const drawsUnderline = (e: Element) => {
  const cs = getComputedStyle(e)
  return (cs.textDecorationLine || cs.textDecoration || "").includes("underline")
}

/** True when the text `t` shows an underline from any element up to `box`. */
function underlinedIn(box: HTMLElement, t: Node): boolean {
  for (let e = t.parentElement; e; e = e.parentElement) {
    if (drawsUnderline(e)) return true
    if (e === box) break
  }
  return false
}

/**
 * True when the open box draws the box's underline itself. A box whose own
 * underline is on but has a run with it off draws it on each run instead, as
 * the run could not clear an underline drawn around it.
 */
function boxDrawsUnderline(el: TextElement): boolean {
  return (
    !!el.underline &&
    !effectiveParagraphs(el).some((p) => p.runs.some((r) => r.underline === false))
  )
}

/**
 * Turn underline on or off for the text in `r`. An underline drawn around
 * the text cannot be cleared from inside it, so every underline in the box
 * moves onto the text it is drawn under first, and the box drops its own.
 * The range ends around the same text.
 */
function underlineRange(box: HTMLElement, r: Range): void {
  // Split the text at the ends, so each text node is wholly in or out.
  if (r.startContainer.nodeType === Node.TEXT_NODE) {
    const t = r.startContainer as Text
    if (r.startOffset > 0 && r.startOffset < t.length) {
      const end = r.endContainer === t ? r.endOffset - r.startOffset : -1
      const tail = t.splitText(r.startOffset)
      r.setStart(tail, 0)
      if (end >= 0) r.setEnd(tail, end)
    }
  }
  if (r.endContainer.nodeType === Node.TEXT_NODE) {
    const t = r.endContainer as Text
    if (r.endOffset > 0 && r.endOffset < t.length) t.splitText(r.endOffset)
  }
  const texts: Text[] = []
  const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) texts.push(t)
  const picked = texts.filter(
    (t) => t.length > 0 && r.comparePoint(t, 0) >= 0 && r.comparePoint(t, t.length) <= 0,
  )
  if (picked.length === 0) return
  const was = new Map(texts.map((t) => [t, underlinedIn(box, t)]))
  const on = !picked.every((t) => was.get(t))
  for (const e of [...box.querySelectorAll<HTMLElement>("*")]) {
    if (!drawsUnderline(e)) continue
    if (e.nodeName === "U") {
      e.replaceWith(...e.childNodes)
      continue
    }
    e.style.textDecoration = ""
    if (e.nodeName === "SPAN" && !e.getAttribute("style")) e.replaceWith(...e.childNodes)
  }
  box.style.textDecoration = "none"
  const chosen = new Set(picked)
  for (const t of texts) {
    if (!(chosen.has(t) ? on : was.get(t))) continue
    const up = t.parentElement
    if (up && up !== box && up.nodeName === "SPAN" && up.childNodes.length === 1) {
      up.style.textDecoration = "underline"
      continue
    }
    const span = document.createElement("span")
    span.style.textDecoration = "underline"
    t.before(span)
    span.append(t)
  }
  r.setStart(picked[0], 0)
  r.setEnd(picked[picked.length - 1], picked[picked.length - 1].length)
}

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

export function TextEditor({ el, k }: { el: TextElement; k: number }) {
  const id = el.id

  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      // Read the box from the store each time, so typing never works on a stale copy.
      const read = () =>
        currentElements().find((e): e is TextElement => e.id === id && e.type === "text")
      const start = read()
      if (!node || !start) return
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

      let saved: Range | null = null
      const focused = () => document.activeElement === node
      /** The page's selection, while it is in the box. */
      const pageRange = () => {
        const s = window.getSelection()
        return s && s.rangeCount > 0 && s.anchorNode && node.contains(s.anchorNode)
          ? s.getRangeAt(0)
          : null
      }
      /**
       * The range a change works on: the page's selection while the box has
       * focus, else the one kept from when focus left it.
       */
      const working = () => (focused() ? (pageRange() ?? saved) : saved)

      // What the box last wrote back. A box left as it was writes nothing, so
      // it takes no undo step. `extra` is box settings written with the text.
      let written = node.innerHTML
      const flush = (extra: Partial<TextElement> = {}) => {
        fontsToSpans(node, saved)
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
      }
      const readInline = () => {
        // Away from the box, bold, italic and underline stay as last read,
        // as the browser reads them only from a focused selection.
        const on = focused()
        const r = on ? pageRange() : saved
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

      // The selection changes on its own as text moves, and that must not
      // replace the one kept while focus is in a slider or field.
      const remember = () => {
        if (!focused()) return
        const r = pageRange()
        if (r) saved = r.cloneRange()
        readInline()
      }
      /** Select `r`: kept always, and on the page only while the box has focus. */
      const select = (r: Range) => {
        saved = r.cloneRange()
        if (focused()) {
          const s = window.getSelection()
          s?.removeAllRanges()
          s?.addRange(r)
        }
        readInline()
      }
      // Toolbar buttons may have taken focus, so focus comes back before the range.
      // Set while focus comes back from a field, until the key that sent it is done.
      let refocused = false
      const restore = () => {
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
      }

      // The box keeps its own undo list. The browser's own list would replay
      // its typing over text a restyle moved by hand, and garble it.
      let back: BoxState[] = []
      let ahead: BoxState[] = []
      /** The typing run the newest step holds, which more typing joins. */
      let run: { kind: string; at: number; time: number; space: boolean } | null = null
      const offsets = (r: Range | null): BoxState["sel"] =>
        r && node.contains(r.startContainer) && node.contains(r.endContainer)
          ? [
              offsetOf(node, r.startContainer, r.startOffset),
              offsetOf(node, r.endContainer, r.endOffset),
            ]
          : null
      const now = (): BoxState => ({
        html: node.innerHTML,
        sel: offsets(working()),
        underline: read()?.underline ?? false,
        drawn: node.style.textDecoration,
      })
      /** Make `change` one undo step, if it changes anything. */
      const step = (change: () => void) => {
        const was = now()
        run = null
        change()
        if (node.innerHTML === was.html && (read()?.underline ?? false) === was.underline) return
        back.push(was)
        ahead = []
      }
      const put = (state: BoxState) => {
        run = null
        setHtml(node, state.html)
        node.style.textDecoration = state.drawn
        if (state.sel) {
          const r = document.createRange()
          r.setStart(...pointAt(node, state.sel[0]))
          r.setEnd(...pointAt(node, state.sel[1]))
          select(r)
        }
        flush({ underline: state.underline })
      }
      /** The newest state in `list` that differs from the box now. A key that changed nothing still opened one. */
      const take = (list: BoxState[]) => {
        const underline = read()?.underline ?? false
        let state = list.pop()
        while (state && state.html === node.innerHTML && state.underline === underline)
          state = list.pop()
        return state
      }
      // Past the box's first state, undo and redo are the studio's, which
      // end the edit. Redo steps still waiting would go with the box, so the
      // newest state is saved first. The studio's undo then takes the whole
      // typing as one step, and its redo brings all of it back.
      const undoBox = () => {
        const state = take(back)
        if (state) {
          ahead.push(now())
          put(state)
        } else if (usePresentationStore.getState().past.length > 0) {
          if (ahead.length > 0) put(ahead[0])
          undo()
        }
      }
      const redoBox = () => {
        const state = take(ahead)
        if (state) {
          back.push(now())
          put(state)
        } else if (usePresentationStore.getState().future.length > 0) {
          redo()
        }
      }

      // The whole box takes a new `prop`, which clears it from every run in
      // the model. The open box drops it too, so it shows what is saved and
      // typing does not bring it back. That change is the studio's undo step,
      // so the box's own steps from before it go.
      const clear = (prop: RunCss) => {
        keepSelection(
          node,
          () => {
            for (const span of node.querySelectorAll<HTMLElement>("span[style]")) {
              span.style[prop] = ""
              if (!span.getAttribute("style")) span.replaceWith(...span.childNodes)
            }
            // A small paragraph's own size goes with its runs'.
            if (prop === "fontSize") dropParaSizes(node)
          },
          saved,
        )
        written = node.innerHTML
        back = []
        ahead = []
        run = null
      }

      const underline = (r: Range) => {
        const off = !!read()?.underline
        // The box's own underline is saved inside the step, so the step sees
        // it change when the text does not.
        step(() => {
          underlineRange(node, r)
          select(r)
          flush(off ? { underline: false } : {})
        })
      }

      liveText.current = {
        exec: (cmd) => {
          restore()
          const r = pageRange()
          if (cmd === "underline" && r && !r.collapsed) {
            underline(r)
            return
          }
          const cur = read()
          if (cmd === "underline" && cur && boxDrawsUnderline(cur)) {
            // With a caret, the whole box takes it off, as size and colour do.
            // That is the studio's undo step, so the box's own steps go.
            usePresentationStore.getState().patchElements({ [id]: { underline: false } }, true)
            const was = studioUi.get().inline
            if (was) studioUi.set({ inline: { ...was, underline: false } })
            back = []
            ahead = []
            run = null
            return
          }
          step(() => {
            document.execCommand("styleWithCSS", false, "true")
            document.execCommand(cmd)
          })
          remember()
          flush()
        },
        style: (prop, value) => {
          // Focus stays where it is, so a slider or field keeps it.
          const r = working()
          if (!r || r.collapsed) {
            // The caller changes the whole box.
            clear(prop)
            return false
          }
          let spans: HTMLElement[] = []
          step(() => {
            // Wrap the selected part of each paragraph on its own, so the
            // paragraphs and their alignment stay as they were.
            const blocks = [...node.children].filter((b) => r.intersectsNode(b))
            const parts = (blocks.length ? blocks : [node]).map((b) => {
              const part = document.createRange()
              part.selectNodeContents(b)
              if (r.compareBoundaryPoints(Range.START_TO_START, part) > 0)
                part.setStart(r.startContainer, r.startOffset)
              if (r.compareBoundaryPoints(Range.END_TO_END, part) < 0)
                part.setEnd(r.endContainer, r.endOffset)
              return part
            })
            spans = parts
              .filter((part) => !part.collapsed)
              .map((part) => {
                const span = document.createElement("span")
                span.style[prop] = value
                span.appendChild(part.extractContents())
                // Runs inside that already set this property would win over
                // the new span, so they drop it and keep their other styles.
                for (const inner of span.querySelectorAll<HTMLElement>("span[style]")) {
                  inner.style[prop] = ""
                  if (inner.getAttribute("style")) continue
                  // A run left with no style of its own is unwrapped.
                  inner.replaceWith(...inner.childNodes)
                }
                part.insertNode(span)
                // A run the new span holds all the text of no longer sets this
                // itself. Kept, a bigger size there would still make the line
                // taller. One left with no style is unwrapped.
                for (let up = span.parentElement; up && up !== node && up.nodeName === "SPAN"; ) {
                  if (up.textContent !== span.textContent) break
                  const next = up.parentElement
                  up.style[prop] = ""
                  if (!up.getAttribute("style")) up.replaceWith(...up.childNodes)
                  up = next
                }
                return span
              })
            // Taking part of a run out leaves an empty copy of it at the edge.
            // A caret placed in one would type in the old style, so they go.
            for (const empty of node.querySelectorAll<HTMLElement>("span")) {
              if (!empty.textContent && !empty.querySelector("br")) empty.remove()
            }
            // Taking text out also leaves empty text beside the span. Chrome
            // can turn that into an empty paragraph on the next delete.
            node.normalize()
            if (spans.length === 0) return
            const after = document.createRange()
            after.setStart(spans[0], 0)
            after.setEnd(spans[spans.length - 1], spans[spans.length - 1].childNodes.length)
            select(after)
          })
          // Only a paragraph break was selected: there is no text to style.
          if (spans.length > 0) flush()
          return true
        },
        clear,
        focus: restore,
      }

      // Plain text in place of `r`, as one undo step.
      const putPlain = (r: Range, text: string) => {
        const s = window.getSelection()
        if (!s) return
        step(() => {
          insertPlain(node, r, text)
          s.removeAllRanges()
          s.addRange(r)
        })
        remember()
        flush()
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

      const caret = () => {
        const r = pageRange()
        return r ? offsetOf(node, r.startContainer, r.startOffset) : -1
      }
      // Every change the browser makes opens an undo step first. Typing in a
      // row joins it until a pause, a space after a word, or a caret moved.
      const beforeInput = (e: InputEvent) => {
        if (refocused) {
          e.preventDefault()
          return
        }
        if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
          e.preventDefault()
          if (e.inputType === "historyUndo") undoBox()
          else redoBox()
          return
        }
        const r = pageRange()
        if (e.inputType === "formatUnderline" && r && !r.collapsed) {
          e.preventDefault()
          underline(r)
          return
        }
        const kind =
          e.inputType === "insertText" || e.inputType === "insertCompositionText"
            ? "type"
            : e.inputType === "deleteContentBackward" || e.inputType === "deleteContentForward"
              ? "delete"
              : e.inputType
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
      }
      const input = () => {
        if (run) {
          run.at = caret()
          run.time = performance.now()
        }
        flush()
      }
      const keyDown = (e: KeyboardEvent) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return
        const z = e.key.toLowerCase() === "z" || e.code === "KeyZ"
        const y = e.key.toLowerCase() === "y" || e.code === "KeyY"
        if (!z && !y) return
        e.preventDefault()
        if (z && !e.shiftKey) undoBox()
        else redoBox()
      }

      // The studio ends the edit when focus lands outside the box and its
      // toolbars and panels. See endEditOnFocus in slides-studio.tsx.
      node.addEventListener("input", input)
      node.addEventListener("keydown", keyDown)
      node.addEventListener("dragstart", dragStart)
      node.addEventListener("dragend", dragEnd)
      node.addEventListener("drop", drop)
      node.addEventListener("paste", paste)
      node.addEventListener("beforeinput", beforeInput)
      document.addEventListener("selectionchange", remember)
      remember()
      return () => {
        node.removeEventListener("input", input)
        node.removeEventListener("keydown", keyDown)
        node.removeEventListener("dragstart", dragStart)
        node.removeEventListener("dragend", dragEnd)
        node.removeEventListener("drop", drop)
        node.removeEventListener("paste", paste)
        node.removeEventListener("beforeinput", beforeInput)
        document.removeEventListener("selectionchange", remember)
        if (liveText.current) liveText.current = null
        // The box went (deleted, hidden, or off this slide) while it was open,
        // so the edit ends with it. A box that is still there stays open, so
        // a ref that only reattaches keeps typing.
        const gone = read()
        if (studioUi.get().editingTextId === id && (!gone || gone.hidden)) stopEditing()
      }
    },
    [id],
  )

  const justify =
    el.vAlign === "top" ? "flex-start" : el.vAlign === "bottom" ? "flex-end" : "center"
  const style: CSSProperties = {
    position: "absolute",
    left: 0,
    top: 0,
    width: el.w,
    minHeight: el.h,
    transform: `translate(${el.x}px, ${el.y}px) rotate(${el.rotation}deg)`,
    zIndex: 9000,
    display: "flex",
    flexDirection: "column",
    justifyContent: justify,
    fontFamily: fontStack(el.fontFamily),
    fontSize: el.fontSize,
    fontWeight: el.fontWeight,
    fontStyle: el.italic ? "italic" : "normal",
    textDecoration: boxDrawsUnderline(el) ? "underline" : "none",
    color: el.color,
    textAlign: el.align,
    lineHeight: el.lineHeight,
    letterSpacing: el.letterSpacing,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    // Same padding as on screen, so the words don't jump when editing starts.
    boxSizing: "border-box",
    padding: el.inset
      ? `${el.inset.t}px ${el.inset.r}px ${el.inset.b}px ${el.inset.l}px`
      : undefined,
    caretColor: "var(--color-action)",
    outline: `${2 / k}px solid var(--color-chalk)`,
    ...textEffectStyle(el.effect, el.color, el.fontSize),
  }

  return (
    <div
      ref={attach}
      data-studio-text-editor
      // The canvas around it is not selectable; the words being typed are.
      className="select-text"
      role="textbox"
      aria-multiline
      aria-label="Text box. Esc to finish."
      contentEditable
      suppressContentEditableWarning
      onKeyDown={(e) => {
        // Keep canvas and studio shortcuts out while typing.
        e.stopPropagation()
        if (e.key === "Escape") {
          e.preventDefault()
          e.currentTarget.blur()
          focusCanvas()
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      style={style}
    />
  )
}
