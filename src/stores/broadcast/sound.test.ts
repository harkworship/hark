import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { soundMedia } from "@/lib/sound-background"
import { chosenColours } from "@/lib/sound-colours"
import { useBrandStore } from "@/stores/brand-store"
import { programTheme, soundFor, useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import type { MediaItem, Slide, VerseRenderData } from "@/types"

const WORDS: VerseRenderData = {
  reference: "Amazing Grace",
  segments: [{ text: "Amazing grace! how sweet the sound" }],
}
const NAME_ONLY: VerseRenderData = { reference: "Sound background", segments: [] }
const video = { ...soundMedia(), kind: "video", src: "a.mp4" } as MediaItem

const put = (
  verse: VerseRenderData | null,
  kind: "song" | "scripture" | null,
  media: MediaItem | null = null,
  slide: Slide | null = null,
) => useBroadcastStore.getState().setProgram(verse, media, slide, kind)
const light = () => {
  const s = useBroadcastStore.getState()
  return soundFor(s, programTheme(s))
}
const useTheme = (kind: "light" | "dark") => {
  const theme = BUILTIN_THEMES[kind === "light" ? 1 : 0]!
  useBroadcastStore.setState({ themes: BUILTIN_THEMES, songThemeId: theme.id })
}

describe("the light behind what is on screen", () => {
  beforeEach(() => {
    useSettingsStore.setState(useSettingsStore.getInitialState())
    useSettingsStore.setState({ soundBackground: true })
    useSoundBackground.setState(useSoundBackground.getInitialState())
    useBrandStore.setState({ colours: [] })
    useTheme("dark")
    put(null, null)
  })

  it("is off until a church turns it on", () => {
    expect(useSettingsStore.getInitialState().soundBackground).toBe(false)
    useSettingsStore.setState({ soundBackground: false })
    put(WORDS, "song")
    expect(light()).toBeNull()
  })

  it("moves behind songs, and behind readings only when asked", () => {
    put(WORDS, "song")
    expect(light()).toMatchObject({ look: "glow", light: false })
    put(WORDS, "scripture")
    expect(light()).toBeNull()
    useSettingsStore.setState({ soundOnReadings: true })
    expect(light()).not.toBeNull()
  })

  it("stays away from an empty screen, a video and the countdown", () => {
    useSettingsStore.setState({ soundOnReadings: true })
    expect(light()).toBeNull()
    put(NAME_ONLY, null, video)
    expect(light()).toBeNull()
    put(WORDS, "song")
    useBroadcastStore.setState({ programCountdown: { endsAt: 1 } as never })
    expect(light()).toBeNull()
    useBroadcastStore.setState({ programCountdown: null })
  })

  it("leaves when it is paused or stuck, so the words keep their own background", () => {
    put(WORDS, "song")
    useSoundBackground.setState({ paused: true })
    expect(light()).toBeNull()
    useSoundBackground.setState({ paused: false, stuck: "busy" })
    expect(light()).toBeNull()
  })

  it("stays gentle behind dark words", () => {
    useTheme("light")
    put(WORDS, "song")
    expect(light()?.light).toBe(true)
  })

  it("follows the church's colours, or matches the background while it has none", () => {
    useSettingsStore.setState({ soundColours: "church" })
    put(WORDS, "song")
    const matched = light()!.colours
    expect(matched).toHaveLength(4)
    useBrandStore.setState({ colours: ["#ff0000", "#00ff00"] })
    expect(light()!.colours).toEqual(chosenColours(["#ff0000", "#00ff00"]))
    expect(light()!.colours).not.toEqual(matched)
    useSettingsStore.setState({ soundColours: "own", soundOwnColours: ["#ff00ff"] })
    expect(light()!.colours).toEqual(Array(4).fill("#ff00ff"))
  })

  describe("on its own, from the schedule", () => {
    beforeEach(() => put(NAME_ONLY, null, soundMedia()))

    it("is on black, so it is never the gentle tint", () => {
      useTheme("light")
      expect(light()).toMatchObject({ light: false })
    })

    it("stays up when it is paused, stuck or turned off, so the room never goes black", () => {
      useSoundBackground.setState({ paused: true, stuck: "busy" })
      useSettingsStore.setState({ soundBackground: false })
      expect(light()).not.toBeNull()
    })

    it("leaves with Blank", () => {
      useBroadcastStore.getState().syncProgramToOutput()
      expect(useBroadcastStore.getState().programSound).not.toBeNull()
      useBroadcastStore.getState().toggleBlack()
      expect(useBroadcastStore.getState().programSound).toBeNull()
      useBroadcastStore.getState().toggleBlack()
      expect(useBroadcastStore.getState().programSound).not.toBeNull()
    })
  })
})
