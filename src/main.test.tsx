// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"

const { order } = vi.hoisted(() => ({ order: [] as string[] }))

vi.mock("react-dom/client", () => ({ createRoot: () => ({}) }))
vi.mock("./index.css", () => ({}))
vi.mock("@/lib/mode", () => ({ applyMode: () => {} }))
vi.mock("@/engine/file-drop", () => ({
  startFileDropGuard: () => {
    order.push("guard")
    return () => {}
  },
}))
vi.mock("@/lib/boot", () => ({
  boot: () => {
    order.push("boot")
    return Promise.resolve()
  },
}))

describe("main", () => {
  it("starts the file drop guard at once and boot after the loader has painted", async () => {
    vi.stubEnv("DEV", false)
    document.body.innerHTML = '<div id="root"></div>'
    await import("./main")
    expect(order).toEqual(["guard"])

    await vi.waitFor(() => expect(order).toEqual(["guard", "boot"]))
  })
})
