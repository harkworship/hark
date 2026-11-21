// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

afterEach(() => vi.resetModules())

it("lists the curated fonts at once, then the installed ones, with one backend call", async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  invoke.mockResolvedValue(["Zeta Sans", "Georgia, serif"])
  const { useFonts } = await import("./use-fonts")
  const seen: string[][] = []
  function Probe() {
    seen.push(useFonts())
    return null
  }
  const root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Probe />))
  await act(async () => root.render(<Probe />))

  expect(seen[0]).toContain("Inter, sans-serif")
  expect(seen[0]).not.toContain("Zeta Sans")
  const last = seen.at(-1)!
  expect(last).toContain("Zeta Sans")
  expect(last.filter((f) => f === "Georgia, serif")).toHaveLength(1)
  expect(invoke).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})
