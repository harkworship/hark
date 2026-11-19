import { describe, expect, it } from "vitest"
import { BUILTIN_PRESENTATION_THEMES } from "./builtin-presentation-themes"
import { BUILTIN_THEMES } from "./builtin-themes"
import { SAMPLE_PRESENTATION } from "./sample-presentation"
import { isBroadcastTheme, isPresentation, isPresentationTheme } from "./saved-shape"

/** Saved files hold copies of these, so the checks must never reject them. */
describe("saved shape checks", () => {
  it("accept the built-in decks and themes", () => {
    expect(isPresentation(SAMPLE_PRESENTATION)).toBe(true)
    expect(BUILTIN_PRESENTATION_THEMES.every(isPresentationTheme)).toBe(true)
    expect(BUILTIN_THEMES.every(isBroadcastTheme)).toBe(true)
  })

  it("rejects theme layout padding that is missing a side", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    expect(isBroadcastTheme({ ...theme, layout: { ...theme.layout, padding: { top: 1 } } })).toBe(
      false,
    )
    expect(
      isBroadcastTheme({
        ...theme,
        layout: { ...theme.layout, padding: { ...theme.layout.padding, left: Number.NaN } },
      }),
    ).toBe(false)
  })
})
