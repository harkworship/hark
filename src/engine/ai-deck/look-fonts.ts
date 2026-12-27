/** Loads the faces a New look deck draws with, since measuring text doesn't ask for a font. */
import { fontStack } from "@/lib/font-stack"
import type { Presentation, TextBody } from "@/types/presentation"

function bodies(deck: Presentation): TextBody[] {
  return deck.slides
    .filter((s) => !s.hidden)
    .flatMap((s) => s.elements)
    .flatMap((el): TextBody[] => {
      if (el.type === "text") return [el]
      if (el.type === "table") return el.cells.flat().flatMap((c) => (c ? [c.text] : []))
      return []
    })
}

/** A face that won't load leaves the substitute the slide would show too. */
export async function loadLookFonts(deck: Presentation): Promise<void> {
  if (typeof document === "undefined" || !document.fonts?.load) return
  const faces = new Set<string>()
  for (const b of bodies(deck)) {
    const runs = b.paragraphs?.flatMap((p) => p.runs) ?? []
    for (const r of runs.length > 0 ? runs : [{ fontWeight: undefined, italic: undefined }]) {
      const slant = (r.italic ?? b.italic) ? "italic " : ""
      faces.add(`${slant}${r.fontWeight ?? b.fontWeight} 40px ${fontStack(b.fontFamily)}`)
    }
  }
  await Promise.all([...faces].map((f) => document.fonts.load(f).catch(() => [])))
}
