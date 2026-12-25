// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { SummaryThemeList } from "./summary-theme-picker"

let root: Root
let host: HTMLElement
const onPick = vi.fn()

const radios = () => [...host.querySelectorAll<HTMLElement>('[role="radio"]')]
const at = () => radios().indexOf(document.activeElement as HTMLElement)
/** The row Tab lands on. */
const stops = () => radios().flatMap((r, i) => (r.tabIndex === 0 ? [i] : []))
function press(key: string) {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  act(() => void document.activeElement!.dispatchEvent(e))
  return e
}

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  onPick.mockClear()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<SummaryThemeList value={null} onPick={onPick} />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("moves through the summary themes with the arrow keys and picks only on a press", () => {
  const last = radios().length - 1
  expect(last).toBeGreaterThan(1)
  // Nothing is picked, so Tab lands on the first.
  expect(stops()).toEqual([0])
  act(() => radios()[0].focus())

  expect(press("ArrowDown").defaultPrevented).toBe(true)
  expect(at()).toBe(1)
  expect(stops()).toEqual([1])
  press("ArrowRight")
  expect(at()).toBe(2)
  press("ArrowUp")
  press("ArrowLeft")
  expect(at()).toBe(0)
  // Round the ends, as in any radio group.
  press("ArrowUp")
  expect(at()).toBe(last)
  press("ArrowDown")
  expect(at()).toBe(0)

  // A pick closes the list, so passing over a theme must not pick it.
  expect(onPick).not.toHaveBeenCalled()
  act(() => radios()[1].click())
  expect(onPick).toHaveBeenCalledTimes(1)
})

it("lets Tab land on the theme in use", () => {
  act(() => radios()[1].click())
  const id = onPick.mock.calls[0][0] as string
  act(() => root.unmount())
  root = createRoot(host)
  act(() => root.render(<SummaryThemeList value={id} onPick={onPick} />))
  expect(stops()).toEqual([1])
})
