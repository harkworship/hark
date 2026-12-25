import { act } from "react"

/**
 * Drags a file over `from`, on to `to` and out of the window, and calls
 * `between` when it is over `to`. The browser says the file is over the next
 * element before it says it left the last one, and WebKit doesn't say in either
 * event what the other element was.
 */
export async function dragAcross(from: Element, to: Element, type: string, between: () => void) {
  const send = (el: Element, name: string) =>
    act(async () => {
      const e = new MouseEvent(name, { bubbles: true, cancelable: true })
      Object.assign(e, { dataTransfer: { types: ["Files"], items: [{ type }], files: [] } })
      el.dispatchEvent(e)
    })
  await send(from, "dragenter")
  await send(from, "dragover")
  await send(to, "dragenter")
  await send(from, "dragleave")
  between()
  await send(to, "dragover")
  await send(to, "dragleave")
}
