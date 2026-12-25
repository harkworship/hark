// @vitest-environment jsdom
import { act, Activity, Profiler } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { sermonTimer } from "@/engine/sermon-timer"
import { scheduleActions } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { looseLabels } from "@/test/hidden-labels"
import { TimerPiece } from "./timer-piece"

const MIN = 60_000
let root: Root
let host: HTMLElement
let renders = 0

// Counts every commit in the piece, its own re-renders included.
function Counted() {
  return (
    <Profiler id="timer" onRender={() => renders++}>
      <TimerPiece />
    </Profiler>
  )
}

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  sermonTimer.reset()
  island.reset()
  useSettingsStore.setState({ sermonTargetMinutes: 35 })
  renders = 0
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<Counted />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const part = (name: string) => host.querySelector<HTMLElement>(`[data-part="${name}"]`)!
const phase = () => host.querySelector<HTMLElement>("[data-slot=timer-piece]")!.dataset.phase
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label)

describe("TimerPiece", () => {
  it("waits at zero with the target shown", () => {
    expect(part("digits").textContent).toBe("0:00")
    expect(host.textContent).toContain("of 35:00")
    expect(part("standing").textContent).toBe("Starts when Sermon starts listening")
    expect(button("Start")).toBeDefined()
    expect(button("Reset")).toBeUndefined()
  })

  it("keeps its hidden words inside the piece when it scrolls", () => {
    expect(looseLabels(host)).toEqual([])
  })

  it("ticks the readout each second without rendering React", () => {
    act(() => button("Start")!.click())
    const after = renders
    expect(after).toBeGreaterThan(1)
    act(() => vi.advanceTimersByTime(24 * MIN + 16_400))
    expect(part("digits").textContent).toBe("24:16")
    expect(part("standing").textContent).toBe("10:44 left")
    expect(renders).toBe(after)
  })

  it("turns amber near the target and over it, and says so once", () => {
    act(() => sermonTimer.start())
    expect(part("announce").textContent).toBe("")
    // Each paint lands a few ms after the second flips.
    act(() => vi.advanceTimersByTime(30 * MIN + 10))
    expect(phase()).toBe("near")
    expect(part("announce").textContent).toBe("Sermon timer: 5 minutes left")
    act(() => vi.advanceTimersByTime(5 * MIN + 5_000))
    expect(phase()).toBe("over")
    expect(part("standing").textContent).toBe("0:05 over")
    expect(part("announce").textContent).toBe("Sermon timer: past the target")
    expect(part("bar").style.transform).toBe("scaleX(1)")
  })

  it("marks a count past an hour, so a narrow strip can set it smaller", () => {
    const piece = host.querySelector<HTMLElement>("[data-slot=timer-piece]")!
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(59 * MIN + 59_000 + 10))
    expect(part("digits").textContent).toBe("59:59")
    expect(piece.hasAttribute("data-hours")).toBe(false)
    act(() => vi.advanceTimersByTime(1000))
    expect(part("digits").textContent).toBe("1:00:00")
    expect(piece.hasAttribute("data-hours")).toBe(true)
    act(() => sermonTimer.reset())
    expect(piece.hasAttribute("data-hours")).toBe(false)
  })

  it("stops ticking while paused", () => {
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(MIN))
    act(() => button("Pause")!.click())
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.advanceTimersByTime(MIN))
    expect(part("digits").textContent).toBe("1:00")
    expect(button("Resume")).toBeDefined()
  })

  it("stops ticking while a desk without it hides it", () => {
    const show = (mode: "visible" | "hidden") =>
      act(() =>
        root.render(
          <Activity mode={mode}>
            <TimerPiece />
          </Activity>,
        ),
      )
    show("visible")
    act(() => sermonTimer.start())
    const digits = part("digits")
    expect(vi.getTimerCount()).toBe(1)

    show("hidden")
    // Still in the page, so nothing is lost, but no longer ticking.
    expect(part("digits")).toBe(digits)
    expect(vi.getTimerCount()).toBe(0)

    act(() => vi.advanceTimersByTime(MIN))
    show("visible")
    expect(digits.textContent).toBe("1:00")
    expect(vi.getTimerCount()).toBe(1)
  })

  it("does not jump to amber when the system clock moves forward", () => {
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(10 * MIN + 10))
    vi.setSystemTime(Date.now() + 30 * MIN)
    act(() => vi.advanceTimersByTime(1000))
    expect(part("digits").textContent).toBe("10:01")
    expect(phase()).toBe("under")
    expect(part("announce").textContent).toBe("")
  })

  it("repaints when the target changes", () => {
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(9 * MIN))
    act(() => useSettingsStore.getState().setSermonTargetMinutes(10))
    expect(phase()).toBe("near")
    expect(part("standing").textContent).toBe("1:00 left")
    expect(host.textContent).toContain("of 10:00")
  })

  it("says the same time left as the screen when a target change starts the warning", () => {
    act(() => useSettingsStore.getState().setSermonTargetMinutes(45))
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(34 * MIN + 10))
    expect(phase()).toBe("under")
    act(() => useSettingsStore.getState().setSermonTargetMinutes(35))
    expect(phase()).toBe("near")
    expect(part("standing").textContent).toBe("1:00 left")
    expect(part("announce").textContent).toBe("Sermon timer: 1 minute left")
  })

  it("fills the bar with the transform alone", () => {
    // Tailwind's scale-x-* sets the CSS scale property, which multiplies with
    // the transform, so a scale class would hold the bar at zero for good.
    expect(part("bar").className).not.toMatch(/(^|\s)scale-/)
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(7 * MIN + 10))
    const scale = Number(part("bar").style.transform.match(/scaleX\(([\d.]+)\)/)![1])
    expect(scale).toBeCloseTo(0.2, 3)
  })

  it("closes the target on Enter and gives focus back to its button", () => {
    const trigger = button("Target 35 min")!
    act(() => trigger.focus())
    act(() => trigger.click())
    const field = document.querySelector<HTMLInputElement>("#sermon-target")!
    act(() => field.focus())
    field.value = "40"
    act(() => field.form!.requestSubmit())
    act(() => vi.runOnlyPendingTimers())

    expect(useSettingsStore.getState().sermonTargetMinutes).toBe(40)
    expect(document.querySelector("#sermon-target")).toBeNull()
    expect(document.activeElement).toBe(button("Target 40 min"))
  })

  it("keeps the same target field while the target changes", () => {
    act(() => button("Target 35 min")!.click())
    const field = document.querySelector<HTMLInputElement>("#sermon-target")!
    act(() => field.focus())
    // A preset, then a typed value committed by leaving the field.
    act(() => document.querySelector<HTMLButtonElement>("[aria-label='40 minutes']")!.click())
    expect(useSettingsStore.getState().sermonTargetMinutes).toBe(40)
    expect(document.querySelector("#sermon-target")).toBe(field)
    expect(field.value).toBe("40")

    field.value = "500"
    act(() => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
    expect(useSettingsStore.getState().sermonTargetMinutes).toBe(240)
    expect(document.querySelector("#sermon-target")).toBe(field)
    expect(field.value).toBe("240")
  })

  it("resets with a way to undo it", () => {
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(MIN))
    act(() => button("Reset")!.click())
    expect(part("digits").textContent).toBe("0:00")
    const notice = island.get().notice!
    expect(notice.title).toBe("Sermon timer reset")
    act(() => notice.action!.run())
    expect(part("digits").textContent).toBe("1:00")
  })

  it("drops the reset's Undo once a new count starts, so it cannot throw that count away", () => {
    act(() => sermonTimer.start())
    act(() => vi.advanceTimersByTime(MIN))
    act(() => button("Pause")!.click())
    act(() => button("Reset")!.click())
    expect(island.get().notice?.title).toBe("Sermon timer reset")
    act(() => button("Start")!.click())
    expect(island.get().notice).toBeNull()
    act(() => vi.advanceTimersByTime(MIN + 10))
    expect(part("digits").textContent).toBe("1:00")
    expect(button("Pause")).toBeDefined()
  })

  it("keeps the reset's Undo up as long as the save offer, not the usual few seconds", () => {
    act(() => sermonTimer.start())
    act(() => button("Reset")!.click())
    act(() => vi.advanceTimersByTime(19_000))
    expect(island.get().notice?.title).toBe("Sermon timer reset")
    act(() => vi.advanceTimersByTime(1_000))
    expect(island.get().notice).toBeNull()
  })

  describe("with the keyboard", () => {
    let stopKeys: () => void
    let take: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      stopKeys = startKeymap()
      take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    })
    afterEach(() => {
      stopKeys()
      take.mockRestore()
    })

    const key = (el: Element, init: KeyboardEventInit) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
    /** Tab to `el` and press Space, as the webview does: keydown, then click. */
    const tabAndPress = (el: HTMLElement) => {
      key(document.activeElement ?? document.body, { key: "Tab" })
      act(() => el.focus())
      key(el, { code: "Space", key: " " })
      act(() => el.click())
    }

    const space = () => key(document.activeElement!, { code: "Space", key: " " })

    /** Tab to the target, open it with Space and put the caret in its field. */
    const openTarget = () => {
      tabAndPress(button("Target 35 min")!)
      const field = document.querySelector<HTMLInputElement>("#sermon-target")!
      act(() => field.focus())
      return field
    }

    it("keeps Space off Take after Enter sets a new target", () => {
      const field = openTarget()
      field.value = "40"
      key(field, { key: "Enter" })
      act(() => field.form!.requestSubmit())
      act(() => vi.runOnlyPendingTimers())
      expect(document.activeElement).toBe(button("Target 40 min"))
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps Space off Take after Escape closes the target", () => {
      const field = openTarget()
      act(() => void key(field, { key: "Escape" }))
      act(() => vi.runOnlyPendingTimers())
      expect(document.querySelector("#sermon-target")).toBeNull()
      expect(document.activeElement).toBe(button("Target 35 min"))
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps focus and Space on the timer after Reset and Undo hide themselves", () => {
      act(() => sermonTimer.start())
      act(() => vi.advanceTimersByTime(MIN))
      tabAndPress(button("Reset")!)
      expect(button("Reset")).toBeUndefined()
      expect(document.activeElement).toBe(button("Start"))
      key(document.activeElement!, { code: "Space", key: " " })
      expect(take).not.toHaveBeenCalled()

      // Undo is in the island. Stand in for its button.
      const undo = document.body.appendChild(document.createElement("button"))
      undo.onclick = () => island.get().notice!.action!.run()
      tabAndPress(undo)
      undo.remove()
      expect(document.activeElement).toBe(button("Pause"))
      key(document.activeElement!, { code: "Space", key: " " })
      expect(take).not.toHaveBeenCalled()
    })
  })
})
