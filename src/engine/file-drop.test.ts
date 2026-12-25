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
  document.body.innerHTML =
    '<div id="host"><div id="target"></div><input id="field" /><input id="fixed" readonly /></div>'
  host = document.getElementById("host")!
  stop = startFileDropGuard()
})

afterEach(() => stop())

describe("drop guard", () => {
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

  it.each([
    ["a link", ["text/uri-list", "text/plain"]],
    ["words", ["text/plain", "text/html"]],
  ])("prevents %s dropped anywhere but a field, since a link would open over Hark", (_, types) => {
    for (const id of ["target", "fixed"]) {
      const over = drag("dragover", types)
      document.getElementById(id)!.dispatchEvent(over.e)
      expect(over.e.defaultPrevented).toBe(true)
      expect(over.dataTransfer.dropEffect).toBe("none")

      const drop = drag("drop", types)
      document.getElementById(id)!.dispatchEvent(drop.e)
      expect(drop.e.defaultPrevented).toBe(true)
    }
  })

  it("lets a field take words and links, but not a file", () => {
    const refused = ["text/plain", "text/uri-list", "Files"].map((type) =>
      (["dragover", "drop"] as const).map((event) => {
        const { e } = drag(event, [type])
        document.getElementById("field")!.dispatchEvent(e)
        return e.defaultPrevented
      }),
    )
    expect(refused).toEqual([
      [false, false],
      [false, false],
      [true, true],
    ])
  })

  it("stops guarding when it is stopped", () => {
    stop()
    const drop = drag("drop", ["Files"])
    host.dispatchEvent(drop.e)
    expect(drop.e.defaultPrevented).toBe(false)
    stop = startFileDropGuard()
  })
})
