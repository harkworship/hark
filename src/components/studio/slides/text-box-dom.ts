/**
 * What an open text box does to its own elements: reading and setting the
 * style of a range, underlining, pasting plain text, and keeping the
 * selection while nodes move. Nothing here reads or writes the deck.
 */
import type { TextElement } from "@/types/presentation"
import { effectiveParagraphs } from "@/lib/rich-text"
import { drawsUnderline, dropParaSizes, rgbToHex } from "@/lib/rich-text-dom"
import type { RunCss } from "./actions"

/**
 * The font size, font and colour the runs inside the box set where `range`
 * starts. Each is null when the text there takes the box's own. A caret with
 * nothing selected shows the box's own too, as size, font and colour then
 * change the whole box.
 */
export function stylesAt(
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
    const family = n.style.fontFamily.split(",")[0]!.replace(/['"]/g, "").trim()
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
export function keepSelection(box: HTMLElement, change: () => void, saved: Range | null): void {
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
export function fontsToSpans(box: HTMLElement, saved: Range | null): void {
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
export function insertPlain(box: HTMLElement, range: Range, text: string): void {
  wrapLoose(box, range)
  const blocks = [...box.children]
  const blockOf = (n: Node) => blocks.find((b) => b.contains(n))
  // A range on the box itself, as select-all makes, moves its ends into the
  // paragraphs, so the text lands in one.
  const last = blocks[blocks.length - 1]!
  if (range.endContainer === box) {
    const i = range.endOffset
    if (i > 0) range.setEnd(blocks[i - 1]!, blocks[i - 1]!.childNodes.length)
    else range.setEnd(blocks[0]!, 0)
  }
  if (range.startContainer === box) {
    const i = range.startOffset
    if (i < blocks.length) range.setStart(blocks[i]!, 0)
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
  const first = document.createTextNode(lines[0]!)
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
export function caretAt(x: number, y: number): Range | null {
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
export function offsetOf(box: HTMLElement, c: Node, o: number): number {
  const blocks = blocksOf(box)
  let at = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!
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
export function pointAt(box: HTMLElement, n: number): [Node, number] {
  const blocks = blocksOf(box)
  let at = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!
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
export function boxDrawsUnderline(el: TextElement): boolean {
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
export function underlineRange(box: HTMLElement, r: Range): void {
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
  r.setStart(picked[0]!, 0)
  r.setEnd(picked[picked.length - 1]!, picked[picked.length - 1]!.length)
}

/** Clear `prop` from every run in the box, unwrapping a run left with no style of its own. */
export function clearRuns(box: HTMLElement, prop: RunCss, saved: Range | null): void {
  keepSelection(
    box,
    () => {
      for (const span of box.querySelectorAll<HTMLElement>("span[style]")) {
        span.style[prop] = ""
        if (!span.getAttribute("style")) span.replaceWith(...span.childNodes)
      }
      // A small paragraph's own size goes with its runs'.
      if (prop === "fontSize") dropParaSizes(box)
    },
    saved,
  )
}

/** Put what `part` holds in one span that sets `prop`, and return the span. */
function wrapPart(box: HTMLElement, part: Range, prop: RunCss, value: string): HTMLElement {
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
  for (let up = span.parentElement; up && up !== box && up.nodeName === "SPAN"; ) {
    if (up.textContent !== span.textContent) break
    const next = up.parentElement
    up.style[prop] = ""
    if (!up.getAttribute("style")) up.replaceWith(...up.childNodes)
    up = next
  }
  return span
}

/**
 * Set `prop` on the text in `r`. Returns the range around the styled text, or
 * null when `r` held only a paragraph break, with no text to style.
 */
export function styleRange(box: HTMLElement, r: Range, prop: RunCss, value: string): Range | null {
  // Wrap the selected part of each paragraph on its own, so the
  // paragraphs and their alignment stay as they were.
  const blocks = [...box.children].filter((b) => r.intersectsNode(b))
  const parts = (blocks.length ? blocks : [box]).map((b) => {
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
    .map((part) => wrapPart(box, part, prop, value))
  // Taking part of a run out leaves an empty copy of it at the edge.
  // A caret placed in one would type in the old style, so they go.
  for (const empty of box.querySelectorAll<HTMLElement>("span")) {
    if (!empty.textContent && !empty.querySelector("br")) empty.remove()
  }
  // Taking text out also leaves empty text beside the span. Chrome
  // can turn that into an empty paragraph on the next delete.
  box.normalize()
  if (spans.length === 0) return null
  const after = document.createRange()
  after.setStart(spans[0]!, 0)
  after.setEnd(spans[spans.length - 1]!, spans[spans.length - 1]!.childNodes.length)
  return after
}
