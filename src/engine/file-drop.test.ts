// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { startFileDropGuard } from "./file-drop"

/** A drag event as jsdom can build it: a plain event with a dataTransfer. */
function drag(type: "dragover" | "drop", types: string[]) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  const dataTransfer = { types, dropEffect: "copy" }
  Object.defineProperty(e, "dataTransfer", { value: dataTransfer })
  return { e, dataTransfer }
}

let stop: () => void
let host: HTMLElement

beforeEach(() => {
  document.body.innerHTML = '<div id="host"><div id="target"></div><input id="field" /></div>'
  host = document.getElementById("host")!
  stop = startFileDropGuard()
})

afterEach(() => stop())

describe("file drop guard", () => {
  it("prevents a file dropped on an element nothing handles", () => {
    const over = drag("dragover", ["Files"])
    document.getElementById("target")!.dispatchEvent(over.e)
    expect(over.e.defaultPrevented).toBe(true)
    expect(over.dataTransfer.dropEffect).toBe("none")

    const drop = drag("drop", ["Files"])
    document.getElementById("target")!.dispatchEvent(drop.e)
    expect(drop.e.defaultPrevented).toBe(true)
  })

  it("leaves a file drop to the element that took it", () => {
    const taken: string[] = []
    host.addEventListener("dragover", (e) => e.preventDefault())
    host.addEventListener("drop", (e) => {
      e.preventDefault()
      taken.push("file")
    })
    const over = drag("dragover", ["Files"])
    host.dispatchEvent(over.e)
    // Its own handler allowed the drop, so the guard keeps the effect it set.
    expect(over.dataTransfer.dropEffect).toBe("copy")

    host.dispatchEvent(drag("drop", ["Files"]).e)
    expect(taken).toEqual(["file"])
  })

  it("does not touch a text drag", () => {
    const over = drag("dragover", ["text/plain"])
    document.getElementById("field")!.dispatchEvent(over.e)
    expect(over.e.defaultPrevented).toBe(false)
    expect(over.dataTransfer.dropEffect).toBe("copy")

    const drop = drag("drop", ["text/plain", "text/html"])
    document.getElementById("field")!.dispatchEvent(drop.e)
    expect(drop.e.defaultPrevented).toBe(false)
  })

  it("stops guarding when it is stopped", () => {
    stop()
    const drop = drag("drop", ["Files"])
    host.dispatchEvent(drop.e)
    expect(drop.e.defaultPrevented).toBe(false)
    stop = startFileDropGuard()
  })
})
