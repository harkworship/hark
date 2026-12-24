// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { afterPresses, doublePress } from "./double-click"

const press = (el: Element, detail: number) =>
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }))

beforeEach(() => {
  document.body.innerHTML = `<ul><li id="a"><b>John 3:16</b></li><li id="b"><b>Mark 1:1</b></li></ul>`
})

const a = () => document.getElementById("a")!
const b = () => document.getElementById("b")!
const words = (row: Element) => row.querySelector("b")!

describe("doublePress", () => {
  const show = vi.fn()
  /** A double click seen by `row`, on the words in it. */
  const twice = (row: HTMLElement) =>
    doublePress(show)({ target: words(row), currentTarget: row } as never)

  beforeEach(() => show.mockClear())

  it("shows the row that both presses were on", () => {
    press(words(a()), 1)
    press(words(a()), 2)
    twice(a())
    expect(show).toHaveBeenCalledTimes(1)
  })

  it("shows nothing when the rows moved and the second press landed on another", () => {
    press(words(a()), 1)
    press(words(b()), 2)
    twice(b())
    expect(show).not.toHaveBeenCalled()

    // The next double click counts on its own.
    press(words(b()), 1)
    press(words(b()), 2)
    twice(b())
    expect(show).toHaveBeenCalledTimes(1)
  })

  it("still shows a row whose words were drawn again between the presses", () => {
    press(words(a()), 1)
    a().innerHTML = "<b>John 3:16-17</b>"
    press(words(a()), 2)
    twice(a())
    expect(show).toHaveBeenCalledTimes(1)
  })
})

describe("afterPresses", () => {
  const scroll = vi.fn()
  const list = () => document.querySelector("ul")!

  beforeEach(() => {
    vi.useFakeTimers()
    scroll.mockClear()
    // Later than the clicks of the test before.
    vi.advanceTimersByTime(10_000)
  })
  afterEach(() => vi.useRealTimers())

  it("runs at once when nothing in the box was just pressed", () => {
    afterPresses(list(), scroll)
    expect(scroll).toHaveBeenCalledTimes(1)
    press(document.body, 1)
    afterPresses(list(), scroll)
    expect(scroll).toHaveBeenCalledTimes(2)
  })

  it("waits until a second press can no longer come", () => {
    press(words(a()), 1)
    vi.advanceTimersByTime(100)
    afterPresses(list(), scroll)
    vi.advanceTimersByTime(399)
    expect(scroll).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it("can be called off while it waits", () => {
    press(words(a()), 1)
    const callOff = afterPresses(list(), scroll)
    callOff()
    vi.advanceTimersByTime(1000)
    expect(scroll).not.toHaveBeenCalled()
  })
})
