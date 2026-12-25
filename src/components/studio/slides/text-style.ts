/** Bold, italic and underline, for the toolbar and the keys alike. */
import type { TextElement } from "@/types/presentation"
import { isLetterKey } from "@/lib/keys"
import type { KeyLike } from "../keys"
import { liveText, patchSelected } from "./actions"

export type TextStyle = "bold" | "italic" | "underline"

/** The style a key press asks for: Ctrl with B, I or U. */
export function textStyleKey(e: KeyLike): TextStyle | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null
  if (isLetterKey(e, "b")) return "bold"
  if (isLetterKey(e, "i")) return "italic"
  if (isLetterKey(e, "u")) return "underline"
  return null
}

/** Turn a style on or off: for the typed selection inside an open box, else for the whole box. */
export function toggleTextStyle(kind: TextStyle, el: TextElement) {
  if (liveText.current) {
    liveText.current.exec(kind)
    return
  }
  const patch: Partial<TextElement> =
    kind === "bold"
      ? { fontWeight: el.fontWeight >= 600 ? 400 : 700 }
      : kind === "italic"
        ? { italic: !el.italic }
        : { underline: !el.underline }
  patchSelected((e) => (e.type === "text" ? patch : null))
}
