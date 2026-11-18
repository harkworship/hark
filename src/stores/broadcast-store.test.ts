import { beforeEach, describe, expect, it, vi } from "vitest"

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

describe("broadcast store overlays", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
    vi.resetModules()
  })

  it("addOverlay() appends, selects it, and applies per-type defaults", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const theme = useBroadcastStore.getState().themes[0]
    useBroadcastStore.getState().startEditing(theme.id)

    useBroadcastStore.getState().addOverlay("rect")
    const rect = useBroadcastStore.getState().draftTheme!.overlays![0]
    expect(rect.type).toBe("shape")
    expect(rect.layer).toBe("behind") // shapes default behind the text
    expect(useBroadcastStore.getState().selectedElement).toEqual({ overlayId: rect.id })

    useBroadcastStore.getState().addOverlay("image", "data:image/png;base64,AAAA")
    const overlays = useBroadcastStore.getState().draftTheme!.overlays!
    expect(overlays).toHaveLength(2)
    const img = overlays.find((o) => o.type === "image")!
    expect(img.layer).toBe("front") // images default in front of the text
    expect(img.type === "image" && img.src).toBe("data:image/png;base64,AAAA")
  })

  it("reorderOverlay('front') moves an overlay to the top of its layer group", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const theme = useBroadcastStore.getState().themes[0]
    useBroadcastStore.getState().startEditing(theme.id)
    const s = useBroadcastStore.getState()
    s.addOverlay("rect")
    s.addOverlay("ellipse")
    s.addOverlay("line")
    const before = useBroadcastStore.getState().draftTheme!.overlays!
    expect(before.map((o) => o.zIndex)).toEqual([1, 2, 3])

    const bottom = before[0] // lowest zIndex → currently the backmost
    useBroadcastStore.getState().reorderOverlay(bottom.id, "front")
    const after = useBroadcastStore.getState().draftTheme!.overlays!
    const moved = after.find((o) => o.id === bottom.id)!
    expect(moved.zIndex).toBe(2) // group of 3 reindexed 0..2, now frontmost
  })

  it("deleteOverlay() removes it and clears the selection", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const theme = useBroadcastStore.getState().themes[0]
    useBroadcastStore.getState().startEditing(theme.id)
    useBroadcastStore.getState().addOverlay("rect")
    const id = useBroadcastStore.getState().draftTheme!.overlays![0].id

    useBroadcastStore.getState().deleteOverlay(id)
    expect(useBroadcastStore.getState().draftTheme!.overlays).toHaveLength(0)
    expect(useBroadcastStore.getState().selectedElement).toBeNull()
  })

  it("updateOverlay() moves a shape from behind to in front of the text", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const theme = useBroadcastStore.getState().themes[0]
    useBroadcastStore.getState().startEditing(theme.id)
    useBroadcastStore.getState().addOverlay("rect")
    const id = useBroadcastStore.getState().draftTheme!.overlays![0].id

    useBroadcastStore.getState().updateOverlay(id, { layer: "front" })
    expect(useBroadcastStore.getState().draftTheme!.overlays![0].layer).toBe("front")
  })
})
