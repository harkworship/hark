// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import type { Song } from "@/types"
import { SongsTab } from "./songs-tab"

const SONG: Song = {
  id: 7,
  number: 7,
  title: "Test Hymn",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "line a" },
    { position: 1, label: "Refrain", kind: "refrain", text: "ref a" },
  ],
}

const TWI: Song = {
  id: 99,
  number: 7,
  title: "Twi Hymn",
  collection: "Twi Hymnal",
  hymnalSlug: "twi",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "twi a" },
    { position: 1, label: "Refrain", kind: "refrain", text: "twi ref" },
  ],
}

describe("songs tab", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    useSongStore.setState({
      hymnals: [],
      selectedSong: SONG,
      activeSectionIndex: null,
      familySibling: TWI,
      displayMode: "primary",
    })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("takes the Live label off a stanza switched to another language until Take", async () => {
    await act(async () => root.render(<SongsTab />))
    const stanza = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Verse 1"))!
    const toggle = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === label)!

    // Double-click takes the English stanza.
    await act(async () => stanza().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("line a")
    expect(stanza().className).toContain("border-live")
    expect(stanza().textContent).toContain("Live")

    // Switch to Twi without taking. The panel shows Twi, Program still English.
    await act(async () => toggle("Secondary").click())
    expect(stanza().textContent).toContain("twi a")
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("line a")
    expect(stanza().className).not.toContain("border-live")
    expect(stanza().textContent).not.toContain("Live")
    expect(stanza().textContent).toContain("In preview")

    // Taking the Twi stanza turns it red.
    await act(async () => stanza().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("twi a")
    expect(stanza().className).toContain("border-live")

    // Back to English without taking: Program shows Twi, so English is not red.
    await act(async () => toggle("Primary").click())
    expect(stanza().textContent).toContain("line a")
    expect(stanza().className).not.toContain("border-live")
  })

  it("takes In preview off the stanza when Preview is cleared", async () => {
    await act(async () => root.render(<SongsTab />))
    const stanza = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Refrain"))!

    await act(async () => stanza().click())
    expect(useBroadcastStore.getState().preview?.segments[0].text).toBe("ref a")
    expect(stanza().textContent).toContain("In preview")
    expect(stanza().className).toContain("border-sel-edge")

    // Clear preview, as the Preview header's button does.
    await act(async () => useBroadcastStore.getState().setPreview(null))
    expect(stanza().textContent).not.toContain("In preview")
    expect(stanza().className).not.toContain("border-sel-edge")
  })
})
