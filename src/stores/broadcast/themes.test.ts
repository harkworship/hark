import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { useBroadcastStore } from "@/stores/broadcast-store"

const store = () => useBroadcastStore.getState()
const BUILT_IN = BUILTIN_THEMES[0].id
const [MINE, OURS] = ["mine", "ours"].map((id) => ({ ...BUILTIN_THEMES[1], id, builtin: false }))

describe("deleting a theme", () => {
  beforeEach(() =>
    useBroadcastStore.setState({
      themes: [...BUILTIN_THEMES, MINE, OURS],
      scriptureThemeId: MINE.id,
      songThemeId: OURS.id,
    }),
  )

  it("puts a built-in in its place for the content that used it, and only for that", () => {
    store().deleteTheme(OURS.id)
    expect(store()).toMatchObject({ scriptureThemeId: MINE.id, songThemeId: BUILT_IN })
    store().deleteTheme(MINE.id)
    expect(store()).toMatchObject({ scriptureThemeId: BUILT_IN, songThemeId: BUILT_IN })
    expect(store().themes).toEqual(BUILTIN_THEMES)
  })

  it("never deletes a built-in", () => {
    store().deleteTheme(BUILT_IN)
    expect(store().themes.some((t) => t.id === BUILT_IN)).toBe(true)
  })
})
