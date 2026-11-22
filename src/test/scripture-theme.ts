import { BUILTIN_THEMES } from "@/lib/builtin-themes"

export function oneLineScriptureTheme(id: string, chars: number) {
  const base = BUILTIN_THEMES[0]
  return {
    ...base,
    id,
    builtin: false,
    resolution: { width: chars * 10, height: 38 },
    layout: {
      ...base.layout,
      backgroundWidth: 100,
      backgroundHeight: 100,
      textAreaWidth: 100,
      textAreaHeight: 100,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      referenceGap: 0,
    },
    reference: { ...base.reference, fontSize: 12 },
    verseNumbers: { ...base.verseNumbers, visible: false },
    verseText: { ...base.verseText, fontSize: 20, lineHeight: 1 },
  }
}
