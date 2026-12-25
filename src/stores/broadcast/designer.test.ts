import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { isEditingOnScreen, programTheme, useBroadcastStore } from "@/stores/broadcast-store"
import type { MediaItem, Slide } from "@/types"

const [SCRIPTURE, SONG, OTHER] = BUILTIN_THEMES.map((theme) => ({ ...theme, builtin: false }))
const VERSE = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }

const store = () => useBroadcastStore.getState()
/** The theme names sent to the screens since the last look. */
const sent = () => {
  const names = invokeMock.mock.calls
    .filter(([cmd]) => cmd === "set_live_output")
    .map(([, args]) => (args as { payload: { theme: { name: string } } }).payload.theme.name)
  invokeMock.mockClear()
  return names
}

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue(undefined)
  store().setDesignerOpen(false)
  useBroadcastStore.setState({
    themes: [SCRIPTURE, SONG, OTHER],
    scriptureThemeId: SCRIPTURE.id,
    songThemeId: SONG.id,
    designerTab: "scripture",
  })
  store().setProgram(VERSE, null, null, "scripture")
  sent()
})

describe("the theme designer and the room", () => {
  it("shows each edit in the room only while the theme on screen is the one being edited", () => {
    store().startEditing(SCRIPTURE.id)
    store().updateDraft({ name: "Bigger words" })
    expect(sent()).toEqual(["Bigger words"])
    store().replaceDraft({ ...store().draftTheme!, name: "Undone" })
    expect(sent()).toEqual(["Undone"])

    store().startEditing(OTHER.id)
    sent()
    store().updateDraft({ name: "Not on screen" })
    store().replaceDraft({ ...store().draftTheme!, name: "Not on screen either" })
    expect(sent()).toEqual([])
    expect(store().draftTheme?.name).toBe("Not on screen either")
  })

  it("says the edits are on screen only while the room sees something drawn in that theme", () => {
    const { setProgram, startCountdown, clearProgram } = store()
    const media = { id: "m", kind: "video", src: "a.mp4", name: "a" } as MediaItem
    const slide = { id: "s", elements: [], background: {} } as unknown as Slide
    // A clip or a slide from the schedule brings an empty text layer along.
    const noWords = { reference: "", segments: [] }
    store().startEditing(SCRIPTURE.id)
    expect(isEditingOnScreen(store())).toBe(true)

    setProgram(null, media)
    expect(isEditingOnScreen(store())).toBe(false)
    setProgram(noWords, media)
    expect(isEditingOnScreen(store())).toBe(false)
    setProgram(noWords, null, slide)
    expect(isEditingOnScreen(store())).toBe(false)

    // A countdown takes the colour and the font of the theme.
    startCountdown({ endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "hold" })
    expect(isEditingOnScreen(store())).toBe(true)
    clearProgram()
    expect(isEditingOnScreen(store())).toBe(false)
  })

  it("keeps the edits in the room through a Show and Blank", () => {
    store().startEditing(SCRIPTURE.id)
    store().updateDraft({ name: "Bigger words" })
    sent()
    store().setProgram({ ...VERSE, reference: "John 3:17" }, null, null, "scripture")
    store().toggleBlack()
    store().toggleBlack()
    expect(new Set(sent())).toEqual(new Set(["Bigger words"]))
    expect(programTheme(store()).name).toBe("Bigger words")

    // A hymn is in its own theme, which nobody is editing.
    store().setProgram(VERSE, null, null, "song")
    expect(sent()).toEqual([SONG.name])
  })

  it("names what the room was sent, so a changed background is not taken for a missed frame", () => {
    store().startEditing(SCRIPTURE.id)
    const video = { ...SCRIPTURE.background, type: "video" as const }
    store().updateDraft({ background: video })
    expect(store().programBackgroundKey).toBe(`versebg:${SCRIPTURE.id}:video`)
  })

  it("puts the saved look back when it closes without saving", () => {
    store().startEditing(SCRIPTURE.id)
    store().updateDraft({ name: "Unsaved" })
    sent()
    store().setDesignerOpen(false)
    expect(sent()).toEqual([SCRIPTURE.name])
    expect(store().draftTheme).toBeNull()
  })

  it("puts the saved look back when another theme is opened, or the edits are dropped", () => {
    store().startEditing(SCRIPTURE.id)
    store().updateDraft({ name: "Unsaved" })
    sent()
    store().startEditing(OTHER.id)
    expect(sent()).toEqual([SCRIPTURE.name])

    store().startEditing(SCRIPTURE.id)
    store().updateDraft({ name: "Unsaved" })
    sent()
    store().discardDraft()
    expect(sent()).toEqual([SCRIPTURE.name])
  })

  it("sends nothing when a theme the room isn't in is opened or saved", () => {
    store().startEditing(OTHER.id)
    store().updateDraft({ name: "Not on screen" })
    store().saveDraft()
    store().startEditing(SONG.id)
    expect(sent()).toEqual([])
  })

  it("does nothing when an edit or a save comes in with no theme open", () => {
    const { themes } = store()
    store().updateDraft({ name: "Late" })
    store().replaceDraft({ ...OTHER, name: "Late" })
    store().saveDraft()
    expect(store().draftTheme).toBeNull()
    expect(store().themes).toBe(themes)
    expect(sent()).toEqual([])
  })
})

describe("opening the theme designer", () => {
  const opened = () => {
    store().setDesignerOpen(true)
    return store().editingThemeId
  }

  it("starts on the theme the tab's screens use", () => {
    expect(opened()).toBe(SCRIPTURE.id)
    store().setDesignerOpen(false)
    store().setDesignerTab("song")
    expect(opened()).toBe(SONG.id)
  })

  it("starts on the first theme when the one in use is gone", () => {
    useBroadcastStore.setState({ scriptureThemeId: "deleted" })
    expect(opened()).toBe(SCRIPTURE.id)
  })

  it("stays on a theme that is already open", () => {
    store().startEditing(OTHER.id)
    expect(opened()).toBe(OTHER.id)
  })
})

describe("saving over a built-in theme", () => {
  const saved = (name?: string) => {
    useBroadcastStore.setState({ themes: [...BUILTIN_THEMES] })
    store().startEditing(BUILTIN_THEMES[2].id)
    if (name) store().updateDraft({ name })
    store().saveDraft()
    return store().themes.at(-1)
  }

  /** A hymn on screen, in the built-in look that scripture uses too, as on a new computer. */
  const hymnInTheSharedLook = () => {
    const shared = BUILTIN_THEMES[0]!
    useBroadcastStore.setState({
      themes: [...BUILTIN_THEMES],
      scriptureThemeId: shared.id,
      songThemeId: shared.id,
    })
    store().setProgram(VERSE, null, null, "song")
    store().startEditing(shared.id)
    store().updateDraft({ name: "Bigger words" })
    return shared
  }

  it("puts a hymn back in its own look when only scripture takes the copy", () => {
    const shared = hymnInTheSharedLook()
    sent()
    store().saveDraft()
    expect(programTheme(store()).name).toBe(shared.name)
    expect(sent().at(-1)).toBe(shared.name)
  })

  it("leaves the hymn in the edited look when songs take the copy", () => {
    store().setDesignerTab("song")
    hymnInTheSharedLook()
    store().saveDraft()
    expect(programTheme(store()).name).toBe("Bigger words")
    expect(sent().at(-1)).toBe("Bigger words")
  })

  it("keeps the name typed, and marks a copy that kept the built-in's name", () => {
    expect(saved("Easter")).toMatchObject({ name: "Easter", builtin: false })
    const { name } = BUILTIN_THEMES[2]
    expect(saved()).toMatchObject({ name: `${name} copy`, builtin: false })
    // The built-in edited again is a second copy, and the two names differ.
    store().startEditing(BUILTIN_THEMES[2].id)
    store().saveDraft()
    expect(store().themes.at(-1)).toMatchObject({ name: `${name} copy 2`, builtin: false })
  })
})
