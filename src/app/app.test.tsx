// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@/components/layout/dashboard", () => ({ Dashboard: () => <p>live controls</p> }))
const broken = vi.hoisted(() => ({ library: false, studio: false }))
vi.mock("@/components/search/library-window", () => ({
  LibraryWindow: () => {
    if (broken.library) throw new Error("library broke")
    return <p>library</p>
  },
}))
vi.mock("@/components/studio/slides/slides-studio", () => ({
  // Reading the part fails, as a chunk that didn't load does.
  get SlidesStudio() {
    if (broken.studio) throw new Error("Failed to fetch dynamically imported module")
    return () => <p>studio</p>
  },
}))

import { library } from "@/search/library"
import { usePresentationStore } from "@/stores/presentation-store"
import { until } from "@/test/clock"
import { App } from "./App"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  act(() => library.close())
  usePresentationStore.setState({ isEditorOpen: false })
  broken.library = broken.studio = false
  vi.restoreAllMocks()
})

const text = () => document.body.textContent
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name)!.click(),
  )

it("keeps the live controls when a window over them stops working", async () => {
  act(() => root.render(<App />))
  broken.library = true
  await act(async () => library.open())
  act(() => root.render(<App />))
  expect(text()).toContain("live controls")
  expect(text()).toContain("Library stopped working.")

  await press("Try again")
  expect(text()).toContain("Library stopped working.")

  // Closed, it is out of the way, and the next open starts fresh.
  broken.library = false
  await press("Close")
  expect(library.get().open).toBe(false)
  expect(text()).not.toContain("stopped working")
  await act(async () => library.open())
  expect(text()).not.toContain("stopped working")
  expect(text()).toContain("library")
})

it("asks for the Studio's code again on Try again", async () => {
  broken.studio = true
  act(() => root.render(<App />))
  act(() => usePresentationStore.setState({ isEditorOpen: true }))
  await until(() => expect(text()).toContain("Studio stopped working."))
  expect(text()).toContain("live controls")

  broken.studio = false
  await press("Try again")
  await until(() => expect(text()).toContain("studio"))
  expect(text()).not.toContain("stopped working")
})
