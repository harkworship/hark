import { beforeEach, describe, expect, it, vi } from "vitest"
import { followState } from "./screens"

const order: string[] = []
let fire: (payload: string) => void = () => {}
let answer: (value: string | null) => void = () => {}

vi.mock("@tauri-apps/api/event", () => ({
  listen: (_event: string, handler: (e: { payload: string }) => void) => {
    order.push("listen")
    fire = (payload) => handler({ payload })
    return Promise.resolve(() => order.push("unlisten"))
  },
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => {
    order.push("fetch")
    return new Promise((resolve) => (answer = resolve))
  },
}))

const settle = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  order.length = 0
})

describe("followState", () => {
  it("listens before it fetches and applies the snapshot when nothing changed", async () => {
    const apply = vi.fn()
    followState<string>("changed", "get", apply)
    await settle()
    expect(order).toEqual(["listen", "fetch"])

    answer("snapshot")
    await settle()
    expect(apply).toHaveBeenCalledWith("snapshot")
  })

  it("ignores a snapshot that lands after a newer change", async () => {
    const apply = vi.fn()
    followState<string>("changed", "get", apply)
    await settle()

    fire("newer")
    answer("older")
    await settle()
    expect(apply.mock.calls).toEqual([["newer"]])
  })

  it("applies nothing once disposed", async () => {
    const apply = vi.fn()
    const stop = followState<string>("changed", "get", apply)
    await settle()
    stop()
    answer("late")
    await settle()
    expect(apply).not.toHaveBeenCalled()
    expect(order).toContain("unlisten")
  })
})
