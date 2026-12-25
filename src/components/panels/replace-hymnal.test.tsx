// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, open } = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import { island } from "@/engine/island"
import type { HymnalInfo, Song } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import {
  itemSlides,
  programShows,
  scheduleActions,
  useScheduleStore,
} from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { closeSong, openSong } from "@/search/songs"
import { ManageHymnalsDialog } from "./manage-hymnals-dialog"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

const OURS: HymnalInfo = {
  slug: "user-1",
  name: "Our songs",
  language: "en",
  family: null,
  builtin: false,
  sortOrder: 1,
  songCount: 2,
}

function song(id: number, ...verses: string[]): Song {
  return {
    id,
    hymnalSlug: "user-1",
    collection: "Our songs",
    number: id,
    title: `Song ${id}`,
    sections: verses.map((text, i) => ({
      position: i,
      kind: "verse",
      label: `Verse ${i + 1}`,
      text,
    })),
  }
}

/** The library Rust holds, and the file the operator corrected. */
let library: Song[]
let file: Song[]
/** What reading the file comes to when it fails. */
let failure: string | null
const imported = () => ({ slug: "user-1", name: "Our songs", imported: file.length, skipped: 0 })

function answer(
  cmd: string,
  args: { id?: number; hymnal?: string; choice?: { replace: string | null } } = {},
) {
  switch (cmd) {
    case "list_hymnals":
      return [OURS]
    case "list_songs":
      return library
    case "get_song":
      return library.find((s) => s.id === args.id && s.hymnalSlug === args.hymnal) ?? null
    case "import_openlyrics":
    case "import_hark_hymnal":
      if (failure !== null) throw failure
      if (args.choice === undefined) return { same: OURS, imported: file.length, skipped: 0 }
      if (args.choice.replace === null) return { ...imported(), slug: "user-2", errors: [] }
      library = file
      return { ...imported(), errors: [] }
    default:
      return null
  }
}

const imports = () => invoke.mock.calls.filter(([cmd]) => String(cmd).startsWith("import"))
const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const words = () => useBroadcastStore.getState().preview?.segments.map((s) => s.text)
const onScreen = () => useBroadcastStore.getState().program?.segments.map((s) => s.text)
const rows = () =>
  useScheduleStore
    .getState()
    .items.map((i) => (i.kind === "song" ? i.sections.map((s) => s.text) : i.kind))

describe("importing a hymnal again", () => {
  let root: Root
  const show = (isOpen: boolean) =>
    act(async () => root.render(<ManageHymnalsDialog open={isOpen} onOpenChange={() => {}} />))

  beforeEach(async () => {
    library = [song(1, "Morning old", "Second old"), song(2, "Evening old", "Last old")]
    file = [song(1, "Morning new", "Second new"), song(2, "Evening new", "Last new")]
    failure = null
    invoke.mockReset().mockImplementation(async (cmd: string, args) => answer(cmd, args))
    open.mockReset().mockResolvedValue("/ours.json")
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    island.reset()
    closeSong()
    useScheduleStore.setState(useScheduleStore.getInitialState(), true)
    useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await show(true)
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
    closeSong()
    useSongStore.setState(useSongStore.getInitialState(), true)
    useScheduleStore.setState(useScheduleStore.getInitialState(), true)
    useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  })

  async function press(label: string, detail = 1) {
    const within = question() ?? document
    const button = [...within.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(label),
    )!
    await act(
      async () => void button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })),
    )
    await settle()
  }
  const add = (...songs: Song[]) =>
    act(async () => songs.forEach((s) => useScheduleStore.getState().addSong(s)))
  const rowId = (at: number) => useScheduleStore.getState().items[at]!.id

  it("asks whether to replace the one of that name, and changes nothing until it's answered", async () => {
    await add(library[0]!)
    await press("Hark JSON")

    expect(question()?.textContent).toContain('Replace "Our songs"?')
    expect(question()!.textContent).toContain("2 songs")
    expect(document.activeElement?.textContent).toBe("Cancel")
    expect(imports()).toHaveLength(1)
    expect(rows()).toEqual([["Morning old", "Second old"]])
    expect(island.get().notice).toBeNull()

    await press("Cancel")
    expect(question()).toBeNull()
    expect(imports()).toHaveLength(1)
    expect(document.activeElement?.getAttribute("role")).toBe("dialog")
  })

  it("asks for an OpenLyrics file and a text folder too", async () => {
    for (const [label, cmd] of [
      ["OpenLyrics", "import_openlyrics"],
      ["Text folder", "import_hark_hymnal"],
    ] as const) {
      invoke.mockClear()
      await press(label)
      await press("Import")
      expect(question()?.textContent).toContain('Replace "Our songs"?')
      await press("Replace")
      expect(imports()).toEqual([
        [cmd, { path: "/ours.json", name: "Ours" }],
        [cmd, { path: "/ours.json", name: "Ours", choice: { replace: "user-1" } }],
      ])
    }
  })

  it("gives the schedule and Preview the new words, and leaves the screen as it is", async () => {
    await add(library[0]!, library[1]!)
    await act(async () => {
      scheduleActions.takeItem(rowId(0))
      scheduleActions.selectItem(rowId(1), 1)
    })
    expect([onScreen(), words()]).toEqual([["Morning old"], ["Last old"]])

    await press("Hark JSON")
    await press("Replace")

    expect(rows()).toEqual([
      ["Morning new", "Second new"],
      ["Evening new", "Last new"],
    ])
    expect(words()).toEqual(["Last new"])
    expect(onScreen()).toEqual(["Morning old"])
    // The row the room sees keeps its red.
    const { items, liveSlideIndex } = useScheduleStore.getState()
    expect(programShows(useBroadcastStore.getState(), items[0]!, liveSlideIndex)).toBe(true)
    expect(island.get().notice).toMatchObject({
      tone: "success",
      title: 'Replaced "Our songs". It has 2 songs now',
      detail: "Songs in the schedule have the new words.",
    })

    await act(async () => void scheduleActions.commitLive())
    expect(onScreen()).toEqual(["Last new"])
  })

  it("keeps Preview on the verse it showed when the new file has one more before it", async () => {
    await add(library[1]!)
    await act(async () => void scheduleActions.selectItem(rowId(0), 1))
    file = [song(2, "Evening new", "Last new", "One more")]
    await press("Hark JSON")
    await press("Replace")

    const { cuedItem, cuedIndex } = useScheduleStore.getState()
    expect(words()).toEqual(["Last new"])
    expect(itemSlides(cuedItem!)[cuedIndex]!.render.segments[0]!.text).toBe("Last new")
  })

  it("puts nothing in an empty Preview", async () => {
    await add(library[0]!)
    await act(async () => {
      scheduleActions.selectItem(rowId(0))
      useBroadcastStore.getState().setPreview(null)
    })
    await press("Hark JSON")
    await press("Replace")
    expect(useBroadcastStore.getState().preview).toBeNull()
    expect(rows()).toEqual([["Morning new", "Second new"]])
  })

  it("empties Preview when it held a few verses picked from the old words", async () => {
    await act(async () => scheduleActions.cueSong(library[0]!, 0, { only: [1] }))
    expect(words()).toEqual(["Second old"])
    await press("Hark JSON")
    await press("Replace")
    expect(useBroadcastStore.getState().preview).toBeNull()
    expect(useScheduleStore.getState().cuedItem).toBeNull()
  })

  it("keeps the old words of a song the new file doesn't have, and says so", async () => {
    await add(library[0]!, library[1]!)
    file = [song(1, "Morning new")]
    await press("Hark JSON")
    await press("Replace")

    expect(rows()).toEqual([["Morning new"], ["Evening old", "Last old"]])
    expect(island.get().notice).toMatchObject({
      tone: "warn",
      title: 'Replaced "Our songs". It has 1 song now',
      detail: "Hark didn't find 1 song from the schedule in the new file. It keeps its old words.",
    })
  })

  it("gives a hymn in two languages its new words beside the other language", async () => {
    const twi: Song = { ...song(9, "Anɔpa"), hymnalSlug: "twi", collection: "Twi", number: 1 }
    await act(async () =>
      useScheduleStore.getState().addSong(library[0]!, { displayMode: "both", sibling: twi }),
    )
    useSongStore.setState({ hymnals: [{ ...OURS, family: "ours" }] })
    invoke.mockImplementation(async (cmd: string, args) =>
      cmd === "get_family_sibling"
        ? twi
        : cmd === "list_hymnals"
          ? [{ ...OURS, family: "ours" }]
          : answer(cmd, args),
    )
    await press("Hark JSON")
    await press("Replace")
    expect(useScheduleStore.getState().items).toMatchObject([
      {
        displayMode: "both",
        pairedLabel: "Twi",
        sections: [{ text: "Morning new" }, { text: "Second new" }],
        pairedSections: [{ text: "Anɔpa" }, null],
      },
    ])
  })

  it("closes the song open in the Songs tab, so its old words can't be sent from there", async () => {
    await act(async () => void (await openSong("user-1", 1)))
    await press("Hark JSON")
    await press("Replace")
    expect(useSongStore.getState().selectedSong).toBeNull()
  })

  it("Keep both adds the file as a second hymnal and leaves the schedule alone", async () => {
    await add(library[0]!)
    await press("Hark JSON")
    await press("Keep both")
    expect(imports().at(-1)).toEqual([
      "import_hark_hymnal",
      { path: "/ours.json", choice: { replace: null } },
    ])
    expect(rows()).toEqual([["Morning old", "Second old"]])
    expect(island.get().notice).toMatchObject({ title: 'Imported 2 songs into "Our songs"' })
  })

  it("says so when it couldn't be replaced, and keeps every word", async () => {
    await add(library[0]!)
    await press("Hark JSON")
    failure = "The disk is full."
    await press("Replace")
    expect(island.get().errors).toMatchObject([
      { title: `Couldn't replace "Our songs"`, detail: "The disk is full." },
    ])
    expect(rows()).toEqual([["Morning old", "Second old"]])
  })

  it("doesn't take the second press of a double click for an answer", async () => {
    await press("Hark JSON")
    await press("Replace", 2)
    await press("Keep both", 2)
    expect(imports()).toHaveLength(1)
    expect(question()).not.toBeNull()
  })

  it("says nothing was imported when Manage hymnals closed before it could ask", async () => {
    let read = () => {}
    invoke.mockImplementation((cmd: string, args) =>
      cmd === "import_hark_hymnal"
        ? new Promise((resolve) => (read = () => resolve(answer(cmd, args))))
        : Promise.resolve(answer(cmd, args)),
    )
    await press("Hark JSON")
    await show(false)
    await act(async () => read())
    await settle()
    expect(question()).toBeNull()
    expect(island.get().notice).toMatchObject({
      tone: "warn",
      title: 'You already have a hymnal called "Our songs"',
    })
    await show(true)
    await settle()
    expect(question()).toBeNull()
  })
})
