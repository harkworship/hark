import { useEffect, useRef, type CSSProperties } from "react"
import { BoldIcon, ItalicIcon, UnderlineIcon } from "lucide-react"
import type { TextElement, TextParagraph, TextRun } from "@/types/presentation"
import { effectiveParagraphs, mergeRuns } from "@/lib/rich-text"

// ── HTML build (model → editable DOM) ────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function runInlineStyle(r: TextRun): string {
  const parts: string[] = []
  if (r.fontFamily) parts.push(`font-family:${r.fontFamily}`)
  if (r.fontSize != null) parts.push(`font-size:${r.fontSize}px`)
  if (r.fontWeight != null) parts.push(`font-weight:${r.fontWeight}`)
  if (r.color) parts.push(`color:${r.color}`)
  if (r.italic != null) parts.push(`font-style:${r.italic ? "italic" : "normal"}`)
  if (r.underline != null) parts.push(`text-decoration:${r.underline ? "underline" : "none"}`)
  if (r.letterSpacing != null) parts.push(`letter-spacing:${r.letterSpacing}px`)
  return parts.join(";")
}

/** Build the editable HTML: one `<div>` per paragraph, one `<span>` per run. */
function buildHtml(paragraphs: TextParagraph[], el: TextElement): string {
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

// ── Serialize (editable DOM → model), reading computed styles ─────────────────

function rgbToHex(rgb: string): string | null {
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

/** Build a run from a text node's computed style, keeping only true overrides. */
function runFrom(text: string, cs: CSSStyleDeclaration, el: TextElement): TextRun {
  const run: TextRun = { text }
  const weight = parseInt(cs.fontWeight, 10) || 400
  if (weight !== el.fontWeight) run.fontWeight = weight
  const italic = cs.fontStyle === "italic" || cs.fontStyle === "oblique"
  if (italic !== el.italic) run.italic = italic
  const underline = (cs.textDecorationLine || cs.textDecoration || "").includes("underline")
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

function serialize(root: HTMLElement, el: TextElement): TextParagraph[] {
  const blocks = (Array.from(root.children).filter((c) => c instanceof HTMLElement) as HTMLElement[])
  const list = blocks.length ? blocks : [root]
  return list.map((block) => {
    const runs: TextRun[] = []
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? ""
      if (text.length && n.parentElement) {
        runs.push(runFrom(text, getComputedStyle(n.parentElement), el))
      }
    }
    return { runs: mergeRuns(runs.length ? runs : [{ text: "" }]), align: blockAlign(block, el) }
  })
}

// ── Component ────────────────────────────────────────────────────────────────

const TOOLBAR_FONT_SIZES = [16, 24, 32, 40, 48, 60, 72, 96, 120, 160]

/**
 * In-canvas rich-text editor. Renders the element's runs into a `contentEditable`
 * (initialized once so the caret is stable), serializes back to paragraphs on
 * every input — preserving the per-run styling of untouched text — and offers a
 * small toolbar to style the current selection. Used in place of a plain
 * textarea so imported PowerPoint formatting survives editing.
 */
export function RichTextEditor({
  el,
  scale,
  onChange,
  onExit,
}: {
  el: TextElement
  scale: number
  onChange: (paragraphs: TextParagraph[]) => void
  onExit: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const savedRange = useRef<Range | null>(null)

  // Initialize the DOM once; React never manages the inner content (so typing
  // and re-renders never fight over the caret).
  useEffect(() => {
    const node = ref.current
    if (!node) return
    node.innerHTML = buildHtml(effectiveParagraphs(el), el)
    node.focus()
    const sel = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(node)
    range.collapse(false)
    sel?.removeAllRanges()
    sel?.addRange(range)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const flush = () => {
    if (ref.current) onChange(serialize(ref.current, el))
  }

  const rememberSelection = () => {
    const sel = window.getSelection()
    if (sel && sel.rangeCount > 0 && ref.current?.contains(sel.anchorNode)) {
      savedRange.current = sel.getRangeAt(0).cloneRange()
    }
  }

  const restoreSelection = () => {
    const sel = window.getSelection()
    if (savedRange.current && sel) {
      sel.removeAllRanges()
      sel.addRange(savedRange.current)
    }
  }

  /** Wrap the current selection in a styled span (for size/font/color). */
  const wrapStyle = (prop: "fontSize" | "fontFamily" | "color", value: string) => {
    restoreSelection()
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    const span = document.createElement("span")
    span.style[prop] = value
    span.appendChild(range.extractContents())
    range.insertNode(span)
    const after = document.createRange()
    after.selectNodeContents(span)
    sel.removeAllRanges()
    sel.addRange(after)
    rememberSelection()
    flush()
  }

  const exec = (cmd: string) => {
    restoreSelection()
    document.execCommand("styleWithCSS", false, "true")
    document.execCommand(cmd)
    rememberSelection()
    flush()
  }

  const justify =
    el.vAlign === "top" ? "flex-start" : el.vAlign === "bottom" ? "flex-end" : "center"

  const boxStyle: CSSProperties = {
    position: "absolute",
    left: el.x,
    top: el.y,
    width: el.w,
    height: el.h,
    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
    zIndex: 9999,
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
    caretColor: "#60a5fa",
    background: "transparent",
    border: "1px dashed rgba(96,165,250,0.7)",
    outline: "none",
    padding: 0,
    overflow: "hidden",
  }

  // Toolbar sits above the box, in design coordinates but un-scaled so the
  // controls stay a usable size regardless of zoom.
  const toolbarStyle: CSSProperties = {
    position: "absolute",
    left: el.x,
    top: el.y - 44 / scale,
    transform: `scale(${1 / scale})`,
    transformOrigin: "top left",
    zIndex: 10000,
  }

  const btn = "flex h-7 w-7 items-center justify-center rounded hover:bg-neutral-700"

  return (
    <>
      <div
        // Keep clicks in the toolbar from blurring the editable / losing the selection.
        onMouseDown={(e) => e.preventDefault()}
        style={toolbarStyle}
      >
        <div className="flex items-center gap-0.5 rounded-md border border-neutral-700 bg-neutral-900 p-1 text-neutral-200 shadow-xl">
          <button className={btn} title="Bold" onClick={() => exec("bold")}>
            <BoldIcon className="size-4" />
          </button>
          <button className={btn} title="Italic" onClick={() => exec("italic")}>
            <ItalicIcon className="size-4" />
          </button>
          <button className={btn} title="Underline" onClick={() => exec("underline")}>
            <UnderlineIcon className="size-4" />
          </button>
          <div className="mx-0.5 h-5 w-px bg-neutral-700" />
          <select
            title="Font size"
            defaultValue=""
            className="h-7 rounded bg-neutral-800 px-1 text-xs"
            onChange={(e) => {
              if (e.target.value) wrapStyle("fontSize", `${e.target.value}px`)
              e.target.value = ""
            }}
          >
            <option value="">Size</option>
            {TOOLBAR_FONT_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <label className={btn} title="Text color">
            <span className="text-xs font-semibold">A</span>
            <input
              type="color"
              className="absolute size-0 opacity-0"
              onChange={(e) => wrapStyle("color", e.target.value)}
            />
          </label>
        </div>
      </div>

      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        onInput={flush}
        onMouseUp={rememberSelection}
        onKeyUp={rememberSelection}
        onBlur={() => {
          flush()
          onExit()
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault()
            ;(e.target as HTMLDivElement).blur()
          }
          // Don't let canvas/global shortcuts (Shift snap, delete, etc.) fire.
          e.stopPropagation()
        }}
        style={boxStyle}
      />
    </>
  )
}
