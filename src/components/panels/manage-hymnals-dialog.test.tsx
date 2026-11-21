// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const result = { slug: "new", name: "New", imported: 10, skipped: 2, errors: [] as string[] }

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: () => Promise.resolve("/hymns.json") }))

import { island } from "@/engine/island"
import { ManageHymnalsDialog } from "./manage-hymnals-dialog"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

describe("hymnal import notice", () => {
  let root: Root

  beforeEach(async () => {
    invoke.mockReset()
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "import_hark_hymnal" ? result : cmd === "list_hymnals" ? [] : null),
    )
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    island.reset()
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={() => {}} />))
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
  })

  async function importJson() {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Hark JSON"),
    )!
    await act(async () => button.click())
    await settle()
  }

  it("posts one warning that counts the errors and quotes the first", async () => {
    result.errors = ["Row 4: no title", "Row 9: no lyrics"]
    await importJson()

    expect(island.get().notice).toMatchObject({
      tone: "warn",
      title: 'Imported 10 songs into "New", 2 skipped. 2 errors',
      detail: "Row 4: no title (+1 more)",
    })
    expect(island.get().alarm).toContain("Row 4: no title")
  })

  it("says it worked when nothing went wrong", async () => {
    result.errors = []
    await importJson()

    expect(island.get().notice).toMatchObject({ tone: "success" })
    expect(island.get().alarm).toBe("")
  })

  it("loads the hymnal list once when it opens, and not again when it re-renders", async () => {
    const lists = () => invoke.mock.calls.filter(([cmd]) => cmd === "list_hymnals").length
    expect(lists()).toBe(1)

    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={() => {}} />))
    await settle()
    expect(lists()).toBe(1)

    await act(async () => root.render(<ManageHymnalsDialog open={false} onOpenChange={() => {}} />))
    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={() => {}} />))
    await settle()
    expect(lists()).toBe(2)
  })
})
