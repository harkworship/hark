import type { TextElement, TextParagraph, TextRun } from "@/types/presentation"
import { fontStack } from "@/lib/font-stack"
import { effectiveParagraphs, mergeRuns } from "@/lib/rich-text"
import { autoNumbers, formatAutoNumber } from "@/lib/bullets"

/*
 * Turning rich text into editable HTML and back. The slide editors render a
 * text element's runs into a contentEditable once, then read the runs back
 * from the DOM after every input so mixed styling survives editing.
 */

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function runInlineStyle(r: TextRun): string {
  const parts: string[] = []
  // Same stack the slide draws with, so lines break the same while editing.
  if (r.fontFamily) parts.push(`font-family:${fontStack(r.fontFamily).replace(/"/g, "'")}`)
  if (r.fontSize != null) parts.push(`font-size:${r.fontSize}px`)
  if (r.fontWeight != null) parts.push(`font-weight:${r.fontWeight}`)
  if (r.color) parts.push(`color:${r.color}`)
  if (r.italic != null) parts.push(`font-style:${r.italic ? "italic" : "normal"}`)
  if (r.underline != null) parts.push(`text-decoration:${r.underline ? "underline" : "none"}`)
  if (r.letterSpacing != null) parts.push(`letter-spacing:${r.letterSpacing}px`)
  return parts.join(";")
}

/** What a paragraph holds besides its runs and alignment. */
type ParaOwn = Omit<TextParagraph, "runs" | "align">

/** The paragraph's own settings, which typing must not lose. Null when it has none. */
function paraOwn(p: TextParagraph): ParaOwn | null {
  const own: Partial<TextParagraph> = { ...p }
  delete own.runs
  delete own.align
  return Object.values(own).some((v) => v !== undefined) ? own : null
}

/**
 * The paragraph drawn as the slide draws it, so opening the box moves no
 * line. The bullet itself is a `::before` that `markParagraphs` labels.
 */
function paraStyle(p: TextParagraph, first: boolean, list: string): string {
  const parts: string[] = []
  if (p.align) parts.push(`text-align:${p.align}`)
  if (p.fontSize != null) parts.push(`font-size:${p.fontSize}px`)
  if (p.lineHeight != null) {
    parts.push(
      `line-height:${typeof p.lineHeight === "number" ? p.lineHeight : `${p.lineHeight.px}px`}`,
    )
  }
  if (p.spaceBefore && !first) parts.push(`padding-top:${p.spaceBefore}px`)
  if (p.spaceAfter) parts.push(`padding-bottom:${p.spaceAfter}px`)
  const hang = p.hanging ?? 0
  if (p.bullet) {
    const indent = Math.max(p.indent ?? 0, -Math.min(0, hang))
    if (indent) parts.push(`padding-left:${indent}px`)
    if (hang < 0) parts.push(`text-indent:${hang}px`)
  } else if (p.indent || hang) {
    if (p.indent) parts.push(`padding-left:${p.indent}px`)
    if (hang) parts.push(`text-indent:${hang}px`)
  } else if (list !== "none") {
    parts.push("padding-left:1.3em", "text-indent:-1.3em")
  }
  return parts.length ? `${parts.join(";")};` : ""
}

/** Build the editable HTML: one `<div>` per paragraph, one `<span>` per run. */
export function buildHtml(paragraphs: TextParagraph[], el: TextElement): string {
  const blocks = (paragraphs.length ? paragraphs : effectiveParagraphs(el)).map((p, pi) => {
    const text = p.runs.map((r) => r.text).join("")
    const inner = text.length
      ? p.runs
          .map((r) => {
            const style = runInlineStyle(r)
            return style ? `<span style="${style}">${esc(r.text)}</span>` : esc(r.text)
          })
          .join("")
      : "<br>"
    const own = paraOwn(p)
    // Enter copies the paragraph's element, so the new line keeps the settings.
    const keep = own ? ` data-para="${esc(JSON.stringify(own)).replace(/"/g, "&quot;")}"` : ""
    return `<div style="${paraStyle(p, pi === 0, p.list ?? el.list ?? "none")}"${keep}>${inner}</div>`
  })
  return blocks.join("") || "<div><br></div>"
}

/**
 * Put editable HTML in the box. The first box opened after Hark starts on
 * Linux leaves the style attributes of parsed HTML unapplied, and typing then
 * saves every run at the box's own style. Set through the element, a style
 * always applies.
 */
export function setHtml(node: HTMLElement, html: string): void {
  node.innerHTML = html
  for (const el of node.querySelectorAll<HTMLElement>("[style]")) {
    el.style.cssText = el.getAttribute("style") ?? ""
  }
}

const MARK_VARS = ["--mark-size", "--mark-color", "--mark-font", "--mark-w", "--mark-gap"]

/**
 * Label each paragraph of the open box with the bullet or number the slide
 * draws, as `data-mark` for a `::before` in index.css. The caret can't enter
 * it and `serialize` never reads it. Run once the HTML is in and after each
 * change, so numbers follow typing. A picture bullet shows as a dot.
 */
export function markParagraphs(root: HTMLElement, el: TextElement): void {
  const blocks = Array.from(root.children).filter((c) => c instanceof HTMLElement) as HTMLElement[]
  const paras = blocks.map((b) => ({ ...ownOf(b), runs: [{ text: b.textContent ?? "" }] }))
  const numbers = autoNumbers(paras)
  let legacy = 0
  blocks.forEach((block, i) => {
    const p = paras[i]!
    const list = p.list ?? el.list ?? "none"
    const vars: Record<string, string> = {}
    let mark: string | null = null
    if (p.bullet) {
      const b = p.bullet
      const label =
        b.auto && numbers[i] !== null
          ? formatAutoNumber(b.auto, numbers[i]!)
          : b.image
            ? "•"
            : b.char
      // As on the slide, an empty line and a bullet with no character draw nothing.
      if (p.runs[0]!.text && label) {
        mark = label
        const cs = getComputedStyle(firstText(block)?.parentElement ?? block)
        const size = parseFloat(cs.fontSize)
        if (size > 0) vars["--mark-size"] = `${size * (b.size ?? 1)}px`
        vars["--mark-color"] = b.color ?? cs.color
        if (b.font) vars["--mark-font"] = fontStack(b.font)
        const hang = Math.min(0, p.hanging ?? 0)
        if (hang < 0) vars["--mark-w"] = `${-hang}px`
        else vars["--mark-gap"] = "0.3em"
      }
    } else if (list === "number") {
      legacy++
      mark = `${legacy}. `
    } else if (list === "bullet") {
      mark = "• "
    }
    if (mark === null) {
      if (block.hasAttribute("data-mark")) block.removeAttribute("data-mark")
    } else if (block.dataset.mark !== mark) {
      block.dataset.mark = mark
    }
    for (const k of MARK_VARS) {
      const v = vars[k] ?? ""
      if (block.style.getPropertyValue(k) !== v) {
        if (v) block.style.setProperty(k, v)
        else block.style.removeProperty(k)
      }
    }
  })
}

function firstText(block: HTMLElement): Text | null {
  return document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode() as Text | null
}

/** A CSS colour as `#rrggbb`, with `aa` when it is not opaque. Null if it is not rgb() or hex. */
export function rgbToHex(rgb: string): string | null {
  if (rgb.startsWith("#")) return rgb
  const m = rgb.match(/rgba?\(([^)]+)\)/)
  if (!m) return null
  const parts = m[1]!.split(",").map((s) => s.trim())
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0")
  let out = `#${hex(Number(parts[0]))}${hex(Number(parts[1]))}${hex(Number(parts[2]))}`
  if (parts[3] != null) {
    const a = Math.round(parseFloat(parts[3]) * 255)
    if (a < 255) out += hex(a)
  }
  return out
}

function cleanFamily(f: string): string {
  return (f.split(",")[0] ?? "").replace(/['"]/g, "").trim()
}

/**
 * Build a run from a text node's computed style. Keeps only values that differ
 * from the element. Underline is passed in, as it is not inherited.
 */
function runFrom(
  text: string,
  cs: CSSStyleDeclaration,
  underline: boolean,
  el: TextElement,
): TextRun {
  const run: TextRun = { text }
  const weight = parseInt(cs.fontWeight, 10) || 400
  if (weight !== el.fontWeight) run.fontWeight = weight
  const italic = cs.fontStyle === "italic" || cs.fontStyle === "oblique"
  if (italic !== !!el.italic) run.italic = italic
  if (underline !== !!el.underline) run.underline = underline
  const color = rgbToHex(cs.color)
  if (color && color.toLowerCase() !== el.color.toLowerCase()) run.color = color
  const fam = cleanFamily(cs.fontFamily)
  if (fam && fam.toLowerCase() !== cleanFamily(el.fontFamily).toLowerCase()) run.fontFamily = fam
  const size = Math.round(parseFloat(cs.fontSize))
  if (size && size !== Math.round(el.fontSize)) run.fontSize = size
  const ls = parseFloat(cs.letterSpacing)
  if (!Number.isNaN(ls) && Math.round(ls) !== Math.round(el.letterSpacing)) {
    run.letterSpacing = Math.round(ls)
  }
  return run
}

function blockAlign(block: HTMLElement, el: TextElement): TextParagraph["align"] {
  const raw = getComputedStyle(block).textAlign
  const a = raw === "start" ? "left" : raw === "end" ? "right" : raw
  return a === "left" || a === "center" || a === "right" || a === "justify"
    ? a !== el.align
      ? a
      : undefined
    : undefined
}

/** True when `e` draws an underline itself. It is not inherited, so text under it shows one. */
export const drawsUnderline = (e: Element) => {
  const cs = getComputedStyle(e)
  return `${cs.textDecorationLine} ${cs.textDecoration}`.includes("underline")
}

/** A paragraph with no text and no line break, which takes no height in the box. */
const drawsNothing = (block: HTMLElement) => !block.textContent && !block.querySelector("br")

/** The settings `buildHtml` left on a paragraph's element. */
function ownOf(block: HTMLElement): ParaOwn {
  const raw = block.dataset.para
  if (!raw) return {}
  try {
    return JSON.parse(raw) as ParaOwn
  } catch {
    return {}
  }
}

/** Take each paragraph's own size off, when the whole box takes a new one. */
export function dropParaSizes(root: HTMLElement): void {
  for (const block of root.children) {
    if (!(block instanceof HTMLElement)) continue
    block.style.fontSize = ""
    const own = ownOf(block)
    if (own.fontSize === undefined) continue
    delete own.fontSize
    if (Object.keys(own).length) block.dataset.para = JSON.stringify(own)
    else delete block.dataset.para
  }
}

export function serialize(root: HTMLElement, el: TextElement): TextParagraph[] {
  const blocks = Array.from(root.children).filter((c) => c instanceof HTMLElement) as HTMLElement[]
  // A restyle then a delete can leave an empty paragraph the box shows at no
  // height. Kept, it would draw a blank line once the box is closed.
  const shown = blocks.filter((b) => !drawsNothing(b))
  const list = shown.length ? shown : blocks.length ? blocks.slice(0, 1) : [root]
  return list.map((block) => {
    const runs: TextRun[] = []
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? ""
      if (!text.length || !n.parentElement) continue
      // An underline draws under all the text inside it, so any element up
      // to the box can set it. Weight and slant are inherited already.
      let underline = false
      for (let e: Element | null = n.parentElement; e && !underline; e = e.parentElement) {
        underline = drawsUnderline(e)
        if (e === root) break
      }
      runs.push(runFrom(text, getComputedStyle(n.parentElement), underline, el))
    }
    const own = ownOf(block)
    const size = own.fontSize
    delete own.fontSize
    // An empty paragraph has no text to read its size from.
    if (!runs.length && size) runs.push({ text: "", fontSize: size })
    const merged = mergeRuns(runs.length ? runs : [{ text: "" }])
    // The paragraph's size stands only while every run is smaller than the box.
    const biggest = Math.max(...merged.map((r) => r.fontSize ?? el.fontSize))
    if (size && biggest < el.fontSize) own.fontSize = biggest
    return { ...own, runs: merged, align: blockAlign(block, el) }
  })
}
