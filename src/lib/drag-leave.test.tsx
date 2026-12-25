// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { dragLeft, noteDragEnter } from "./drag-leave"

/** The boxes that say the drag left them, in order. */
let left: string[] = []

function Box({ name }: { name: string }) {
  return (
    <div
      data-box={name}
      onDragEnter={noteDragEnter}
      onDragLeave={(e) => dragLeft(e) && left.push(name)}
    >
      <i data-in={`${name}1`} />
      <i data-in={`${name}2`} />
    </div>
  )
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  left = []
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() =>
    root.render(
      <>
        <Box name="a" />
        <Box name="b" />
      </>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const send = (name: "dragenter" | "dragleave", part: string) =>
  host
    .querySelector(`[data-in="${part}"]`)!
    .dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true }))

it("stays in a box from one thing in it to the next, and leaves it for the window's edge", () => {
  send("dragenter", "a1")
  send("dragenter", "a2")
  send("dragleave", "a1")
  expect(left).toEqual([])
  send("dragleave", "a2")
  expect(left).toEqual(["a"])
})

it("leaves a box for the one beside it, which hears of the drag first", () => {
  send("dragenter", "a1")
  send("dragenter", "b1")
  send("dragleave", "a1")
  expect(left).toEqual(["a"])
  send("dragenter", "b2")
  send("dragleave", "b1")
  expect(left).toEqual(["a"])
  send("dragleave", "b2")
  expect(left).toEqual(["a", "b"])
})
