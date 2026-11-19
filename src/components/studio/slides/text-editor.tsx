/**
 * Typing inside a text box on the canvas. The runs are written into a
 * contentEditable once, so the caret never jumps, and every input goes back
 * to the model as paragraphs with their mixed styling kept.
 */
import { useCallback, type CSSProperties } from "react"
import type { TextElement } from "@/types/presentation"
import { effectiveParagraphs } from "@/lib/rich-text"
import { buildHtml, serialize } from "@/lib/rich-text-dom"
import { textEffectStyle } from "@/lib/element-look"
import { usePresentationStore } from "@/stores/presentation-store"
import { beforeTyping, currentElements, focusCanvas, liveText, stopEditing } from "./actions"
import { studioUi } from "./studio-ui"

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
        }
        const was = studioUi.get().inline
        if (
          !was ||
          was.bold !== next.bold ||
          was.italic !== next.italic ||
          was.underline !== next.underline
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
      const restore = () => {
        if (document.activeElement !== node) node.focus({ preventScroll: true })
        const s = window.getSelection()
        if (!s || !saved) return
        s.removeAllRanges()
        s.addRange(saved)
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
          if (!s || s.rangeCount === 0 || s.isCollapsed) return false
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
              part.insertNode(span)
              return span
            })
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
        focus: restore,
      }

      // The studio ends the edit when focus lands outside the box and its
      // toolbars and panels. See endEditOnFocus in slides-studio.tsx.
      node.addEventListener("input", flush)
      document.addEventListener("selectionchange", remember)
      readInline()
      return () => {
        node.removeEventListener("input", flush)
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
