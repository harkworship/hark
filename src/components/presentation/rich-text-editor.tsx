import { useEffect, useRef, type CSSProperties } from "react"
import { BoldIcon, ItalicIcon, UnderlineIcon } from "lucide-react"
import type { TextElement, TextParagraph } from "@/types/presentation"
import { effectiveParagraphs } from "@/lib/rich-text"
import { buildHtml, serialize } from "@/lib/rich-text-dom"

const TOOLBAR_FONT_SIZES = [16, 24, 32, 40, 48, 60, 72, 96, 120, 160]

/**
 * Rich-text editor on the canvas. It renders the element's runs into a
 * `contentEditable` once, so the caret stays put. Every input serializes back
 * to paragraphs and keeps the styling of untouched runs. A small toolbar styles
 * the selection. A plain textarea would lose imported PowerPoint formatting.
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

  // Fill the DOM once. React never manages the inner content, so typing and
  // re-renders can't fight over the caret.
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

  /** Wrap the selection in a span with the given size, font or color. */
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

  // The toolbar sits above the box in design coordinates. It isn't scaled, so
  // the controls stay usable at any zoom.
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
        // Stop toolbar clicks from blurring the editor and losing the selection.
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
          // Keep canvas and global shortcuts, like Shift snap and Delete, from firing.
          e.stopPropagation()
        }}
        style={boxStyle}
      />
    </>
  )
}
