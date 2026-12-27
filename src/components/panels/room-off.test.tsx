// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) =>
    Promise.resolve(cmd.startsWith("list_") || cmd.startsWith("search_") ? [] : null),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { StudioTopBar } from "@/components/studio/shell"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { LogoUp } from "@/lib/logo"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useMediaStore } from "@/stores/media-store"
import { useNdiFeeds } from "@/stores/ndi-store"
import { useOutputStore } from "@/stores/output-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import type { DetectionResult, MediaItem, Song } from "@/types"
import { DetectionsPanel } from "./detections-panel"
import { MediaTab } from "./media-tab"
import { SchedulePanel } from "./schedule-panel"
import { SlideStrip } from "./slide-strip"
import { SongsTab } from "./songs-tab"

const SONG = {
  id: 1,
  hymnalSlug: "sda",
  number: 1,
  title: "Praise",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "one" },
    { position: 1, label: "Verse 2", kind: "verse", text: "two" },
  ],
} as Song

const CLIP: MediaItem = {
  id: "v1",
  kind: "video",
  src: "asset://localhost/clip.mp4",
  path: "/media/clip.mp4",
  name: "Welcome loop",
  fit: "cover",
  loop: true,
  mute: true,
}

const HEARD = {
  verse_ref: "John 3:16",
  verse_text: "For God so loved the world.",
  book_name: "John",
  book_number: 43,
  chapter: 3,
  verse: 16,
  confidence: 0.95,
  source: "direct",
  auto_queued: false,
  transcript_snippet: "",
  is_chapter_only: false,
} as DetectionResult

const takeSong = () => {
  scheduleActions.cueSong(SONG, 0)
  scheduleActions.commitLive()
}
const takeClip = () => {
  useScheduleStore.getState().addMedia(CLIP)
  scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
}
const takeScheduledSong = () => {
  useScheduleStore.getState().addSong(SONG)
  scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
}

const studioBar = (marks: { onScreen?: boolean; deckOnAir?: boolean }) => (
  <TooltipProvider>
    <StudioTopBar
      name="Sunday"
      onRename={() => {}}
      status=""
      onBack={() => {}}
      canUndo={false}
      canRedo={false}
      onUndo={() => {}}
      onRedo={() => {}}
      saveState="saved"
      onDone={() => {}}
      {...marks}
    />
  </TooltipProvider>
)

const VERSE = { reference: "John 3:16 (KJV)", segments: [{ text: "For God so loved the world." }] }

const RED = /\b(bg|text|border|ring)-live\b/

/** Each red mark in the main window, and what puts it there. */
const MARKS: [string, ReactNode, () => void][] = [
  ["a schedule row", <SchedulePanel />, takeScheduledSong],
  ["the part in Slides", <SlideStrip />, takeScheduledSong],
  ["the media bar in Slides", <SlideStrip />, takeClip],
  ["a stanza in Songs", <SongsTab />, takeSong],
  ["a tile in Media", <MediaTab />, takeClip],
  [
    "a heard verse",
    <DetectionsPanel />,
    () => {
      useDetectionStore.getState().addDetections([HEARD])
      useBroadcastStore.setState({ program: { reference: "John 3:16 (KJV)", segments: [] } })
    },
  ],
  ["the theme being edited", studioBar({ onScreen: true }), takeSong],
  ["the deck being edited", studioBar({ deckOnAir: true }), takeSong],
]

const LOGO: LogoUp = {
  id: "logo",
  name: "Church front",
  slideSeconds: 10,
  sound: false,
  slides: [],
  index: 0,
  media: null,
}

describe("what is on screen while no screen is on", () => {
  let root: Root
  let host: HTMLElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  beforeEach(() => {
    localStorage.clear()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, highlightedId: null })
    useMediaStore.setState({ items: [CLIP] })
    useSongStore.setState({ selectedSong: SONG, familySibling: null, displayMode: "primary" })
    useDetectionStore.getState().clearDetections()
    useOutputStore.setState({ outputOpen: false })
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    useOutputStore.setState({ outputOpen: false })
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, on: false } }))
  })

  it.each(MARKS)("marks %s amber and says why, and red once Main is on", async (_, view, take) => {
    act(take)
    await act(async () => root.render(view))
    expect(host.innerHTML).not.toMatch(RED)
    expect(host.innerHTML).toMatch(/\b(bg|text|border|ring)-warning\b/)
    expect(host.textContent).toMatch(/screen off/i)
    expect(host.querySelector("[data-live], [data-slot=live-dot]")).toBeNull()

    await act(async () => useOutputStore.setState({ outputOpen: true }))
    expect(host.innerHTML).toMatch(RED)
    expect(host.textContent).not.toMatch(/screen off/i)
  })

  it.each<[string, ReactNode, () => void, string]>([
    ["a schedule row", <SchedulePanel />, takeScheduledSong, "Cleared"],
    ["the part in Slides", <SlideStrip />, takeScheduledSong, "Words cleared"],
    ["a stanza in Songs", <SongsTab />, takeSong, "Cleared"],
    [
      "a heard verse",
      <DetectionsPanel />,
      () => {
        useDetectionStore.getState().addDetections([HEARD])
        useBroadcastStore.setState({ program: VERSE })
      },
      "Shown",
    ],
  ])("takes the red off %s while its words are cleared", async (_, view, take, says) => {
    useOutputStore.setState({ outputOpen: true })
    act(take)
    await act(async () => root.render(view))
    expect(host.innerHTML).toMatch(RED)

    act(() => useBroadcastStore.getState().toggleClear())
    expect(host.innerHTML).not.toMatch(RED)
    expect(host.querySelector("[data-live], [data-slot=live-dot]")).toBeNull()
    expect(host.textContent).toContain(says)

    act(() => useBroadcastStore.getState().toggleClear())
    expect(host.innerHTML).toMatch(RED)
  })

  it.each<[string, ReactNode, () => void, string]>([
    ["a schedule row", <SchedulePanel />, takeScheduledSong, "Held"],
    ["the part in Slides", <SlideStrip />, takeScheduledSong, "logo"],
    ["a stanza in Songs", <SongsTab />, takeSong, ""],
  ])("takes the red off %s while the logo covers it", async (_, view, take, says) => {
    useOutputStore.setState({ outputOpen: true })
    act(take)
    await act(async () => root.render(view))
    expect(host.innerHTML).toMatch(RED)

    act(() => useBroadcastStore.getState().showLogo(LOGO))
    expect(host.innerHTML).not.toMatch(RED)
    expect(host.textContent).toContain(says)

    act(() => useBroadcastStore.getState().hideLogo())
    expect(host.innerHTML).toMatch(RED)
  })

  it("keeps red off the Preview half of Slides while the other half is on air", async () => {
    useOutputStore.setState({ outputOpen: true })
    useScheduleStore.getState().addSong(SONG)
    const { id } = useScheduleStore.getState().items[0]
    act(() => {
      scheduleActions.takeItem(id)
      scheduleActions.selectItem(id, 0)
    })
    await act(async () => root.render(<SlideStrip />))
    const [preview, screen] = host.querySelectorAll('[data-slot="slide-half"]')
    expect(preview!.outerHTML).not.toMatch(RED)
    expect(screen!.querySelector("[data-dot]")!.outerHTML).toMatch(RED)
  })

  it("counts the NDI feed, which carries words and not pictures", async () => {
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, on: true } }))
    act(takeScheduledSong)
    await act(async () => root.render(<SchedulePanel />))
    expect(host.querySelector("[data-slot=on-air-tag]")?.textContent).toBe("On air")

    await act(async () => {
      useScheduleStore.setState({ items: [] })
      takeClip()
    })
    expect(host.querySelector("[data-slot=on-air-tag]")).toBeNull()
    expect(host.textContent).toContain("Screen off")
  })
})
