import { describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { slidesForItem } from "@/lib/schedule-slides"
import { songDesignOf } from "@/lib/song-style"
import { songItem } from "./items"
import { repaginatedTarget } from "./step"

const HYMN: Song = {
  id: 7,
  number: 7,
  title: "Test Hymn",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "line a\nline b" },
    { position: 1, label: "Verse 2", kind: "verse", text: "line c\nline d" },
  ],
}

/** The hymn's slides with this many lines on each. */
function slides(linesPerSlide: number) {
  const base = BUILTIN_THEMES[1]
  const theme = { ...base, song: { ...songDesignOf(base), titleSlide: false, linesPerSlide } }
  return slidesForItem(songItem(HYMN), undefined, theme)
}

describe("Next after a hymn is split again, from its second verse", () => {
  const [, second] = slides(2)
  const now = slides(1)
  const next = (cut: boolean) =>
    now[repaginatedTarget(second.render, now, 1, 1, () => cut)!]?.render.segments[0].text

  it("airs that verse again from its first line when the screen cut it off", () => {
    expect(next(true)).toBe("line c")
  })

  it("goes past it when the room saw all of it", () => {
    expect(repaginatedTarget(second.render, now, 1, 1, () => false)).toBe(now.length)
  })
})
