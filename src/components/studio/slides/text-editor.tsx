/**
 * Typing inside a text box on the canvas. The runs are written into a
 * contentEditable once, so the caret never jumps, and every input goes back
 * to the model as paragraphs with their mixed styling kept.
 */
import { useCallback, type CSSProperties } from "react"
import type { TextElement } from "@/types/presentation"
import { fontStack } from "@/lib/font-stack"
import { textEffectStyle } from "@/lib/element-look"
import { focusCanvas } from "./actions"
import { boxDrawsUnderline } from "./text-box-dom"
import { openTextBox } from "./text-box-session"

export function TextEditor({ el, k }: { el: TextElement; k: number }) {
  const id = el.id

  const attach = useCallback(
    (node: HTMLDivElement | null) => (node ? openTextBox(node, id) : undefined),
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
