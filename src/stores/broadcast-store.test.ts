import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BroadcastTheme } from "@/types/broadcast"

const invokeMock = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}))

vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: vi.fn(),
    save: vi.fn(),
  }),
}))

describe("broadcast store preview/program", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
    vi.resetModules()
  })

  it("take() copies preview → program and pushes it to the output window", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const theme = useBroadcastStore.getState().themes[0]
    const verse = {
      reference: "John 3:16",
      segments: [{ text: "For God so loved the world", verseNumber: 16 }],
    }
    useBroadcastStore.setState({ scriptureThemeId: theme.id, preview: verse, program: null })

    invokeMock.mockClear()
    useBroadcastStore.getState().take()

    expect(useBroadcastStore.getState().program).toEqual(verse)
    expect(invokeMock).toHaveBeenCalledWith(
      "set_live_output",
      expect.objectContaining({
        payload: expect.objectContaining({
          theme: expect.objectContaining({ id: theme.id }),
          verse: expect.objectContaining({ reference: "John 3:16" }),
        }),
      }),
    )
  })

  it("clearProgram() blanks the program and pushes null to the output", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    useBroadcastStore.setState({
      program: { reference: "John 3:16", segments: [{ text: "x" }] },
    })

    invokeMock.mockClear()
    useBroadcastStore.getState().clearProgram()

    expect(useBroadcastStore.getState().program).toBeNull()
    expect(invokeMock).toHaveBeenCalledWith(
      "set_live_output",
      expect.objectContaining({
        payload: expect.objectContaining({ verse: null }),
      }),
    )
  })

  it("setPreview() does NOT touch program or the output", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    invokeMock.mockClear()
    useBroadcastStore.getState().setPreview({
      reference: "Psalm 23:1",
      segments: [{ text: "The Lord is my shepherd" }],
    })

    expect(useBroadcastStore.getState().program).toBeNull()
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it("take() carries the media layer into program and the output payload", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const media = {
      id: "m1",
      kind: "image" as const,
      src: "asset://media/bg.jpg",
      path: "/media/bg.jpg",
      name: "bg",
      fit: "contain" as const,
      loop: false,
      mute: true,
    }
    useBroadcastStore.getState().setPreview({ reference: "bg", segments: [] }, media)

    invokeMock.mockClear()
    useBroadcastStore.getState().take()

    expect(useBroadcastStore.getState().programMedia).toEqual(media)
    expect(invokeMock).toHaveBeenCalledWith(
      "set_live_output",
      expect.objectContaining({
        payload: expect.objectContaining({
          media: expect.objectContaining({ id: "m1", kind: "image" }),
        }),
      }),
    )
  })

  it("toggleBlack() blanks and restores a media program", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const media = {
      id: "m2",
      kind: "video" as const,
      src: "asset://media/clip.mp4",
      path: "/media/clip.mp4",
      name: "clip",
      fit: "cover" as const,
      loop: true,
      mute: true,
    }
    useBroadcastStore.setState({ program: null, programMedia: media })

    useBroadcastStore.getState().toggleBlack()
    expect(useBroadcastStore.getState().programMedia).toBeNull()

    useBroadcastStore.getState().toggleBlack()
    expect(useBroadcastStore.getState().programMedia).toEqual(media)
  })

  it("toggleBlack() holds a running countdown and brings it back with its end time", async () => {
    const { useBroadcastStore, isHeld } = await import("./broadcast-store")
    const countdown = {
      endsAtEpochMs: Date.now() + 300_000,
      message: "Service starts in",
      onZero: "black" as const,
    }
    useBroadcastStore.getState().startCountdown(countdown)

    useBroadcastStore.getState().toggleBlack()
    expect(useBroadcastStore.getState().programCountdown).toBeNull()
    expect(isHeld(useBroadcastStore.getState())).toBe(true)

    useBroadcastStore.getState().toggleBlack()
    expect(useBroadcastStore.getState().programCountdown).toEqual(countdown)
    expect(isHeld(useBroadcastStore.getState())).toBe(false)
  })

  it("a countdown with no time left takes nothing off the screen", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const verse = { reference: "John 3:16", segments: [{ text: "For God so loved" }] }
    useBroadcastStore.getState().setProgram(verse)
    useBroadcastStore
      .getState()
      .startCountdown({ endsAtEpochMs: Date.now(), message: "", onZero: "black" })
    expect(useBroadcastStore.getState().program).toEqual(verse)
    expect(useBroadcastStore.getState().programCountdown).toBeNull()
  })

  it("toggleBlack() does not bring back a go-black countdown that ran out while blank", async () => {
    vi.useFakeTimers()
    try {
      const { useBroadcastStore, isOnAir } = await import("./broadcast-store")
      const countdown = { endsAtEpochMs: Date.now() + 5000, message: "", onZero: "black" as const }
      useBroadcastStore.getState().startCountdown(countdown)
      useBroadcastStore.getState().toggleBlack()
      vi.setSystemTime(Date.now() + 6000)

      useBroadcastStore.getState().toggleBlack()
      expect(useBroadcastStore.getState().programCountdown).toBeNull()
      expect(isOnAir(useBroadcastStore.getState())).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("picks the per-type default theme by content kind", async () => {
    const { useBroadcastStore, pickThemeForKind } = await import("./broadcast-store")
    const [scripture, song] = useBroadcastStore.getState().themes
    useBroadcastStore.setState({ scriptureThemeId: scripture.id, songThemeId: song.id })

    const s = useBroadcastStore.getState()
    expect(pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, "scripture").id).toBe(
      scripture.id,
    )
    expect(pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, "song").id).toBe(song.id)
    expect(pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, null).id).toBe(
      scripture.id,
    )

    // setProgram with a song kind pushes the SONG default theme to the output.
    invokeMock.mockClear()
    useBroadcastStore
      .getState()
      .setProgram({ reference: "Hymn 1", segments: [{ text: "x" }] }, null, null, "song")
    expect(invokeMock).toHaveBeenCalledWith(
      "set_live_output",
      expect.objectContaining({
        payload: expect.objectContaining({ theme: expect.objectContaining({ id: song.id }) }),
      }),
    )
  })
})

describe("a frame that doesn't reach the room screen", () => {
  beforeEach(() => {
    vi.resetModules()
  })
  afterEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
  })

  const stores = async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const { island } = await import("@/engine/island")
    const said = () => island.get().errors.map((e) => e.title)
    return { store: useBroadcastStore.getState(), island, said }
  }
  const settled = () => new Promise<void>((done) => setTimeout(done))
  const john = { reference: "John 3:16", segments: [{ text: "For God so loved" }] }

  it("says so once, and sends the same frame again on Try again", async () => {
    const { store, island, said } = await stores()
    invokeMock.mockRejectedValue("the output is gone")
    store.setProgram(john)
    store.toggleBlack()
    await settled()
    expect(said()).toEqual(["The room screen didn't update"])

    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
    island.get().errors[0].action!.run()
    await settled()
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith(
      "set_live_output",
      expect.objectContaining({ payload: expect.objectContaining({ verse: null }) }),
    )
    expect(said()).toEqual([])
  })

  it("goes by the newest frame, whichever answers last", async () => {
    const { store, said } = await stores()
    let failFirst: (why: string) => void = () => {}
    invokeMock.mockReturnValueOnce(new Promise((_, fail) => (failFirst = fail)))
    invokeMock.mockResolvedValue(undefined)
    store.setProgram(john)
    store.clearProgram()
    failFirst("the output is gone")
    await settled()
    expect(said()).toEqual([])
  })

  it("never puts an older frame back when Try again is pressed as the next one goes out", async () => {
    const { store, island } = await stores()
    invokeMock.mockRejectedValue("the output is gone")
    store.setProgram(john)
    await settled()
    const again = island.get().errors[0].action!.run

    invokeMock.mockReset()
    invokeMock.mockReturnValue(new Promise(() => {}))
    store.clearProgram()
    again()
    for (const [, sent] of invokeMock.mock.calls)
      expect(sent).toEqual({ payload: expect.objectContaining({ verse: null }) })
  })

  it("still sends what is on now on Try again after showing the hidden window failed too", async () => {
    const { store, island, said } = await stores()
    invokeMock.mockRejectedValue("the output is gone")
    store.setProgram(john)
    await settled()
    expect(await store.syncProgramToOutput(7)).toBe(false)

    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
    island.get().errors[0].action!.run()
    await settled()
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith(
      "set_live_output",
      expect.objectContaining({
        payload: expect.objectContaining({ verse: john, cut: undefined }),
      }),
    )
    expect(said()).toEqual([])
  })

  it("leaves a push made to show a hidden window to the message that has for it", async () => {
    const { store, said } = await stores()
    invokeMock.mockRejectedValue("the output is gone")
    expect(await store.syncProgramToOutput(7)).toBe(false)
    expect(said()).toEqual([])
  })
})

describe("loading saved themes", () => {
  beforeEach(() => vi.resetModules())

  /** Load the store over a disk holding `theme` saved in `format`. */
  async function loadSaved(theme: BroadcastTheme, format: number | undefined) {
    const { load } = await import("@tauri-apps/plugin-store")
    const disk = await load("broadcast-themes.json")
    vi.mocked(disk.get).mockImplementation(async (key: string) =>
      key === "customThemes" ? [theme] : key === "themeFormat" ? format : undefined,
    )
    const store = await import("./broadcast-store")
    await store.hydrateBroadcastThemes()
    vi.mocked(disk.get).mockReset()
    return store.useBroadcastStore.getState().themes.find((t) => t.id === theme.id)!
  }

  it("keeps the own text area only for a theme saved before the Song designer", async () => {
    const { BUILTIN_THEMES } = await import("@/lib/builtin-themes")
    const mine: BroadcastTheme = { ...BUILTIN_THEMES[0], id: "mine", name: "Mine", builtin: false }
    delete (mine as { song?: unknown }).song
    expect((await loadSaved(mine, undefined)).song?.ownArea).toBe(true)
    vi.resetModules()
    // Saved by this version without a hymn design: hymns take the default layout.
    expect((await loadSaved(mine, 2)).song).toBeUndefined()
  })
})

describe("saving themes in the background", () => {
  beforeEach(() => vi.resetModules())

  it("raises the save-failed notice when the debounced write fails", async () => {
    vi.useFakeTimers()
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const { load } = await import("@tauri-apps/plugin-store")
      const disk = await load("broadcast-themes.json")
      vi.mocked(disk.save).mockRejectedValue(new Error("disk full"))
      const { island } = await import("@/engine/island")
      island.reset()
      const { hydrateBroadcastThemes, useBroadcastStore } = await import("./broadcast-store")
      await hydrateBroadcastThemes()

      const other = useBroadcastStore
        .getState()
        .themes.find((t) => t.id !== useBroadcastStore.getState().songThemeId)!
      useBroadcastStore.getState().setDefaultTheme("song", other.id)
      await vi.advanceTimersByTimeAsync(1000)

      const errors = island.get().errors
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        id: "save-failed:broadcast-themes.json",
        title: "Could not save the scripture and song themes",
      })
      expect(errors[0].detail).toContain("disk full")
    } finally {
      errorSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe("saving a copy of a built-in theme", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
    vi.resetModules()
  })

  it("keeps the default and stays off the room when the built-in was not the default", async () => {
    const { useBroadcastStore: store } = await import("./broadcast-store")
    const { BUILTIN_THEMES } = await import("@/lib/builtin-themes")
    store.setState({ scriptureThemeId: BUILTIN_THEMES[0].id, songThemeId: BUILTIN_THEMES[0].id })
    store.getState().setDesignerTab("scripture")
    store.getState().startEditing(BUILTIN_THEMES[1].id)
    store.getState().updateDraft({ name: "Other" })
    store.getState().saveDraft()
    const s = store.getState()
    const copy = s.themes.find((t) => !t.builtin)!
    expect(s.editingThemeId).toBe(copy.id)
    expect(s.scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
    expect(s.songThemeId).toBe(BUILTIN_THEMES[0].id)
    invokeMock.mockClear()
    store.getState().updateDraft({ name: "Again" })
    expect(invokeMock).not.toHaveBeenCalledWith("set_live_output", expect.anything())
  })

  it("makes the copy the default for the tab when the built-in was that default", async () => {
    const { useBroadcastStore: store } = await import("./broadcast-store")
    const { BUILTIN_THEMES } = await import("@/lib/builtin-themes")
    store.setState({ scriptureThemeId: BUILTIN_THEMES[0].id, songThemeId: BUILTIN_THEMES[1].id })
    store.getState().setDesignerTab("song")
    store.getState().startEditing(BUILTIN_THEMES[1].id)
    store.getState().saveDraft()
    const s = store.getState()
    const copy = s.themes.find((t) => !t.builtin)!
    expect(s.songThemeId).toBe(copy.id)
    expect(s.scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
  })
})
