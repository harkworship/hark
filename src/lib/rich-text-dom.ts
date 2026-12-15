import type { TextElement, TextParagraph, TextRun } from "@/types/presentation"
import { cssFamily, effectiveParagraphs, mergeRuns } from "@/lib/rich-text"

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
  if (r.fontFamily) parts.push(`font-family:${cssFamily(r.fontFamily, "'")}`)
  if (r.fontSize != null) parts.push(`font-size:${r.fontSize}px`)
  if (r.fontWeight != null) parts.push(`font-weight:${r.fontWeight}`)
  if (r.color) parts.push(`color:${r.color}`)
  if (r.italic != null) parts.push(`font-style:${r.italic ? "italic" : "normal"}`)
  if (r.underline != null) parts.push(`text-decoration:${r.underline ? "underline" : "none"}`)
  if (r.letterSpacing != null) parts.push(`letter-spacing:${r.letterSpacing}px`)
  return parts.join(";")
}

/** Build the editable HTML: one `<div>` per paragraph, one `<span>` per run. */
export function buildHtml(paragraphs: TextParagraph[], el: TextElement): string {
  const blocks = (paragraphs.length ? paragraphs : effectiveParagraphs(el)).map((p) => {
    const text = p.runs.map((r) => r.text).join("")
    const inner = text.length
      ? p.runs
          .map((r) => {
            const style = runInlineStyle(r)
            return style ? `<span style="${style}">${esc(r.text)}</span>` : esc(r.text)
          })
          .join("")
      : "<br>"
    const align = p.align ? `text-align:${p.align};` : ""
    return `<div style="${align}">${inner}</div>`
  })
  return blocks.join("") || "<div><br></div>"
}

/** A CSS colour as `#rrggbb`, with `aa` when it is not opaque. Null if it is not rgb() or hex. */
export function rgbToHex(rgb: string): string | null {
  if (rgb.startsWith("#")) return rgb
  const m = rgb.match(/rgba?\(([^)]+)\)/)
  if (!m) return null
  const parts = m[1].split(",").map((s) => s.trim())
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
  if (italic !== el.italic) run.italic = italic
  if (underline !== el.underline) run.underline = underline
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

const underlined = (e: Element) => {
  const cs = getComputedStyle(e)
  return (cs.textDecorationLine || cs.textDecoration || "").includes("underline")
}

/** A paragraph with no text and no line break, which takes no height in the box. */
const drawsNothing = (block: HTMLElement) => !block.textContent && !block.querySelector("br")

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
        underline = underlined(e)
        if (e === root) break
      }
      runs.push(runFrom(text, getComputedStyle(n.parentElement), underline, el))
    }
    return { runs: mergeRuns(runs.length ? runs : [{ text: "" }]), align: blockAlign(block, el) }
  })
}
