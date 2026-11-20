/**
 * Typing inside a text box on the canvas. The runs are written into a
 * contentEditable once, so the caret never jumps, and every input goes back
 * to the model as paragraphs with their mixed styling kept.
 */
import { useCallback, type CSSProperties } from "react"
import type { TextElement } from "@/types/presentation"
import { effectiveParagraphs } from "@/lib/rich-text"
import { buildHtml, rgbToHex, serialize } from "@/lib/rich-text-dom"
import { textEffectStyle } from "@/lib/element-look"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  beforeTyping,
  currentElements,
  focusCanvas,
  liveText,
  stopEditing,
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
 * Run `change`, which moves nodes in `box`, then put the selection back.
 * Moving a node takes any range end inside it out to where the node was.
 */
function keepSelection(box: HTMLElement, change: () => void): void {
  const s = window.getSelection()
  const r = s && s.rangeCount > 0 ? s.getRangeAt(0) : null
  const was = r && box.contains(r.startContainer) ? endsOf(r) : null
  change()
  if (!s || !was || !box.contains(was[0]) || !box.contains(was[2])) return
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
function fontsToSpans(box: HTMLElement): void {
  const fonts = box.querySelectorAll("font")
  if (fonts.length === 0) return
  keepSelection(box, () => {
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
  })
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

export function TextEditor({ el, k }: { el: TextElement; k: number }) {
  const id = el.id

  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      // Read the box from the store each time, so typing never works on a stale copy.
      const read = () =>
        currentElements().find((e): e is TextElement => e.id === id && e.type === "text")
      const start = read()
      if (!node || !start) return
      node.innerHTML = buildHtml(effectiveParagraphs(start), start)
      node.focus({ preventScroll: true })
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(node)
      sel?.removeAllRanges()
      sel?.addRange(range)

      // What the box last wrote back. A box left as it was writes nothing, so
      // it takes no undo step.
      let written = node.innerHTML
      const flush = () => {
        fontsToSpans(node)
        const cur = read()
        if (!cur || node.innerHTML === written) return
        written = node.innerHTML
        const paragraphs = serialize(node, cur)
        const patch: Partial<TextElement> = { paragraphs }
        // The box grows to fit what is typed, the way a page would.
        const need = Math.ceil(node.scrollHeight)
        if (need > cur.h + 1) patch.h = need
        beforeTyping()
        usePresentationStore.getState().updateElement(cur.id, patch, false)
      }
      const readInline = () => {
        const s = window.getSelection()
        if (!s || !s.anchorNode || !node.contains(s.anchorNode)) return
        const next = {
          bold: document.queryCommandState("bold"),
          italic: document.queryCommandState("italic"),
          underline: document.queryCommandState("underline"),
          ...(s.rangeCount > 0
            ? stylesAt(node, s.getRangeAt(0))
            : { fontSize: null, fontFamily: null, color: null }),
        }
        const was = studioUi.get().inline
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

      let saved: Range | null = null
      const remember = () => {
        const s = window.getSelection()
        if (s && s.rangeCount > 0 && node.contains(s.anchorNode))
          saved = s.getRangeAt(0).cloneRange()
        readInline()
      }
      // Toolbar buttons may have taken focus, so focus comes back before the range.
      // Set while focus comes back from a field, until the key that sent it is done.
      let refocused = false
      const restore = () => {
        if (document.activeElement !== node) {
          node.focus({ preventScroll: true })
          // Enter in the size or hex field lands in the box once focus is back,
          // and would put a new paragraph over the selection.
          refocused = true
          setTimeout(() => (refocused = false))
        }
        const s = window.getSelection()
        if (!s || !saved) return
        s.removeAllRanges()
        s.addRange(saved)
      }

      // The whole box takes a new `prop`, which clears it from every run in
      // the model. The open box drops it too, so it shows what is saved and
      // typing does not bring it back.
      const clear = (prop: RunCss) => {
        const keep = saved && endsOf(saved)
        keepSelection(node, () => {
          for (const span of node.querySelectorAll<HTMLElement>("span[style]")) {
            span.style[prop] = ""
            if (!span.getAttribute("style")) span.replaceWith(...span.childNodes)
          }
        })
        if (saved && keep && node.contains(keep[0]) && node.contains(keep[2])) {
          saved.setStart(keep[0], keep[1])
          saved.setEnd(keep[2], keep[3])
        }
        written = node.innerHTML
      }

      liveText.current = {
        exec: (cmd) => {
          restore()
          document.execCommand("styleWithCSS", false, "true")
          document.execCommand(cmd)
          remember()
          flush()
        },
        style: (prop, value) => {
          restore()
          const s = window.getSelection()
          if (!s || s.rangeCount === 0 || s.isCollapsed) {
            // The caller changes the whole box.
            clear(prop)
            return false
          }
          const r = s.getRangeAt(0)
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
          const spans = parts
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
          // Only a paragraph break was selected: there is no text to style.
          if (spans.length === 0) return true
          const after = document.createRange()
          after.setStart(spans[0], 0)
          after.setEnd(spans[spans.length - 1], spans[spans.length - 1].childNodes.length)
          s.removeAllRanges()
          s.addRange(after)
          remember()
          flush()
          return true
        },
        clear,
        focus: restore,
      }

      // Plain text in place of `r`, through the browser's own insert so it is
      // an undo step of its own. Where the browser has no insert, by hand.
      const putPlain = (r: Range, text: string) => {
        const s = window.getSelection()
        if (!s) return
        wrapLoose(node, r)
        // A new selection ends the typing before, so Ctrl+Z takes back the
        // text and not that typing.
        s.removeAllRanges()
        s.addRange(r)
        if (!document.execCommand("insertText", false, text.replace(/\r\n?/g, "\n"))) {
          insertPlain(node, r, text)
          s.removeAllRanges()
          s.addRange(r)
        }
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

      // The studio ends the edit when focus lands outside the box and its
      // toolbars and panels. See endEditOnFocus in slides-studio.tsx.
      node.addEventListener("input", flush)
      node.addEventListener("dragstart", dragStart)
      node.addEventListener("dragend", dragEnd)
      node.addEventListener("drop", drop)
      const stray = (e: InputEvent) => {
        if (refocused) e.preventDefault()
      }
      node.addEventListener("paste", paste)
      node.addEventListener("beforeinput", stray)
      document.addEventListener("selectionchange", remember)
      readInline()
      return () => {
        node.removeEventListener("input", flush)
        node.removeEventListener("dragstart", dragStart)
        node.removeEventListener("dragend", dragEnd)
        node.removeEventListener("drop", drop)
        node.removeEventListener("paste", paste)
        node.removeEventListener("beforeinput", stray)
        document.removeEventListener("selectionchange", remember)
        if (liveText.current) liveText.current = null
        // The box went (deleted, hidden, or off this slide) while it was open,
        // so the edit ends with it. A box that is still there stays open, so
        // a ref that only reattaches keeps typing.
        const now = read()
        if (studioUi.get().editingTextId === id && (!now || now.hidden)) stopEditing()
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
    fontFamily: el.fontFamily,
    fontSize: el.fontSize,
    fontWeight: el.fontWeight,
    fontStyle: el.italic ? "italic" : "normal",
    textDecoration: el.underline ? "underline" : "none",
    color: el.color,
    textAlign: el.align,
    lineHeight: el.lineHeight,
    letterSpacing: el.letterSpacing,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    caretColor: "var(--color-action)",
    outline: `${2 / k}px solid var(--color-chalk)`,
    ...textEffectStyle(el.effect, el.color, el.fontSize),
  }

  return (
    <div
      ref={attach}
      data-studio-text-editor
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
