import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./outputs", () => ({ outputs: { toggle: vi.fn(() => Promise.resolve()) } }))

import { outputs } from "./outputs"
import { mainSwitch, useMainAsk } from "./main-switch"
import { useOutputStore } from "@/stores/output-store"

const toggle = vi.mocked(outputs.toggle)

beforeEach(() => {
  toggle.mockClear()
  useMainAsk.setState({ asking: false })
})

describe("mainSwitch", () => {
  it("turns Main on when it is off", () => {
    useOutputStore.setState({ outputOpen: false })
    mainSwitch.change(true)
    expect(toggle).toHaveBeenCalledWith("live")
  })

  it("asks before turning an open Main off", () => {
    useOutputStore.setState({ outputOpen: true })
    mainSwitch.change(false)
    expect(toggle).not.toHaveBeenCalled()
    expect(mainSwitch.isAsking()).toBe(true)
  })

  it("never closes Main when asked to turn it on and it is already open", () => {
    useOutputStore.setState({ outputOpen: true })
    mainSwitch.change(true)
    expect(toggle).not.toHaveBeenCalled()
  })

  it("never opens Main from Turn off when it already went off", () => {
    useOutputStore.setState({ outputOpen: true })
    mainSwitch.change(false)
    useOutputStore.setState({ outputOpen: false })
    mainSwitch.turnOff()
    expect(toggle).not.toHaveBeenCalled()
    expect(useMainAsk.getState().asking).toBe(false)
  })

  it("turns an open Main off from the ask", () => {
    useOutputStore.setState({ outputOpen: true })
    mainSwitch.change(false)
    mainSwitch.turnOff()
    expect(toggle).toHaveBeenCalledWith("live")
  })
})
