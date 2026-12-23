// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => Promise.resolve(cmd.startsWith("list_") ? [] : null),
  convertFileSrc: (p: string) => `asset://${p}`,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))

import { until } from "@/test/clock"
import { forcedColorRules } from "@/test/forced-colors"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { useOutputStore } from "@/stores/output-store"
import { usePresentationStore } from "@/stores/presentation-store"
import type { MediaItem } from "@/types"
import { CountdownDialog } from "@/components/controls/countdown-dialog"
import { ThemeDesigner } from "@/components/broadcast/theme-designer"
import { TooltipProvider } from "@/components/ui/tooltip"
import { PageStrip } from "@/components/studio/slides/page-strip"
import { MediaControls } from "./media-controls"
import { MediaTab } from "./media-tab"

// A selected segment draws its state with the `bg-sel` fill alone, which a
// Contrast Theme repaints. The forced-colours rule in index.css fills
// `[aria-pressed="true"]` with Highlight, so every segment needs the attribute.
const rules = forcedColorRules()
const pressed = '[aria-pressed="true"]'

const video: MediaItem = {
  id: "v1",
  kind: "video",
  src: "",
  path: "/m/v1.mp4",
  name: "Intro",
  fit: "cover",
  loop: false,
  mute: false,
  volume: 1,
} as MediaItem

/** Buttons drawn with the selected fill, and whether each says it is pressed. */
function selectedFills() {
  return [...document.querySelectorAll("button")].filter((b) =>
    b.className.split(/\s+/).includes("bg-sel"),
  )
}

describe("selected segments carry aria-pressed", () => {
  let root: Root

  beforeEach(() => {
    // Slide thumbnails measure their box. jsdom has no layout to measure.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => {
    act(() => root.unmount())
    useBroadcastStore.setState({ isDesignerOpen: false, designerTab: "scripture" })
  })

  it("has a Highlight rule for the pressed state", () => {
    expect(rules.get(pressed)?.replace(/\s+/g, " ")).toContain("background: Highlight")
  })

  it.each([
    ["the media tab filters and views", () => <MediaTab />, 2],
    ["the countdown end choice", () => <CountdownDialog open onOpenChange={() => {}} />, 1],
    ["the media fit and end choices", () => <MediaControls media={video} onPatch={() => {}} />, 2],
  ])("marks %s", async (_name, ui, groups) => {
    await act(async () => root.render(ui()))
    const fills = selectedFills()
    expect(fills).toHaveLength(groups)
    for (const b of fills) expect(b.matches(pressed)).toBe(true)
    expect(document.querySelectorAll(pressed)).toHaveLength(groups)
  })

  it("marks the Master toggle in the Slides studio", async () => {
    // The Studio replaced the Slides and Master pair with one Master toggle.
    usePresentationStore.getState().openNew()
    await act(async () =>
      root.render(
        <TooltipProvider>
          <PageStrip />
        </TooltipProvider>,
      ),
    )
    const master = [...document.querySelectorAll("button[aria-pressed]")].find(
      (b) => b.textContent === "Master",
    ) as HTMLButtonElement
    expect(master.matches(pressed)).toBe(false)
    await act(async () => master.click())
    expect(master.matches(pressed)).toBe(true)
  })

  // Every kind of theme opens in a Studio. The Presentation one marks its open
  // library tab and the theme it is editing.
  it("marks the open tab in the presentation theme Studio", async () => {
    useBroadcastStore.setState({ isDesignerOpen: true, designerTab: "presentation" })
    await act(async () =>
      root.render(
        <TooltipProvider>
          <ThemeDesigner />
        </TooltipProvider>,
      ),
    )
    const tab = (label: string) =>
      [...document.querySelectorAll("nav[aria-label=Library] button")].find(
        (b) => b.textContent === label,
      )!
    await until(() => expect(tab("Themes")).toBeDefined())
    expect(tab("Themes").matches(pressed)).toBe(true)
    expect(tab("Text").matches(pressed)).toBe(false)
    const open = usePresentationStore.getState().themeEditingId
    const tile = [...document.querySelectorAll("button[aria-pressed]")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Open "),
    )
    expect(tile?.matches(pressed)).toBe(open !== null)
    for (const b of selectedFills()) expect(b.matches(pressed)).toBe(true)
  })
})

describe("live media in forced colours", () => {
  let root: Root

  beforeEach(() => {
    // The room sees it only while a screen is on.
    useOutputStore.setState({ outputOpen: true })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    useMediaStore.setState({ items: [video, { ...video, id: "v2", name: "Outro" }] })
    useBroadcastStore.getState().clearProgram()
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it.each(["medium", "list"])(
    "edges the live item and keeps its dot in the %s view",
    async (view) => {
      localStorage.setItem("hark.mediaView", view)
      useBroadcastStore.getState().setProgram(null, video, null, null, "media|v1")
      await act(async () => root.render(<MediaTab />))

      const live = [...document.querySelectorAll("[data-live]")]
      expect(live).toHaveLength(1)
      expect(live[0].textContent).toContain("Intro")
      const dots = document.querySelectorAll('[data-slot="live-dot"]')
      expect(dots).toHaveLength(1)
      expect(live[0].contains(dots[0])).toBe(true)

      await act(async () => useBroadcastStore.getState().clearProgram())
      expect(document.querySelectorAll("[data-live]")).toHaveLength(0)
      expect(document.querySelectorAll('[data-slot="live-dot"]')).toHaveLength(0)
    },
  )
})
