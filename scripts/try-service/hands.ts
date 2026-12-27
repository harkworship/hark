/** What an operator can do in a page: find things by the words on them, press, type and use keys. */
export type Hands = ReturnType<typeof makeHands>

/**
 * This runs inside Hark's page, sent there as text, so it can't use anything
 * outside itself. Controls are found by the name a screen reader would say.
 */
export function makeHands() {
  const PRESSABLE =
    "button, a, input, textarea, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=switch], [role=tab], [role=group][tabindex]"
  const clean = (text: string) => text.replace(/\s+/g, " ").trim()
  const nameOf = (control: Element) => {
    const by = control.getAttribute("aria-labelledby")
    const labels = by
      ? by.split(" ").map((id) => document.getElementById(id))
      : [...((control as HTMLInputElement).labels ?? [])]
    return clean(
      control.getAttribute("aria-label") ??
        (labels.map((label) => label?.innerText ?? "").join(" ") ||
          (control as HTMLElement).innerText),
    )
  }
  const canUse = (control: Element) => {
    const { width, height } = control.getBoundingClientRect()
    return (
      width > 0 &&
      height > 0 &&
      getComputedStyle(control).visibility !== "hidden" &&
      !control.closest("[inert]")
    )
  }
  const usable = (within: string) =>
    [...document.querySelectorAll(within)]
      .flatMap((part) => [...part.querySelectorAll<HTMLElement>(PRESSABLE)])
      .filter(canUse)
  /** The control with this name, or the first one whose name starts with it. */
  const find = (name: string, within = "body") => {
    const all = usable(within)
    return (
      all.find((control) => nameOf(control) === name) ??
      all.find((control) => nameOf(control).startsWith(name))
    )
  }
  const need = (name: string, within = "body") => {
    const control = find(name, within)
    if (control) return control
    const names = usable(within).map(nameOf).filter(Boolean)
    throw new Error(`There is no "${name}" to press. There is: ${names.join(", ").slice(0, 600)}`)
  }
  const press = (control: HTMLElement) => {
    if (control.matches(":disabled, [aria-disabled=true]"))
      throw new Error(`"${nameOf(control)}" can't be pressed`)
    const { x, y, width, height } = control.getBoundingClientRect()
    const at = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x + width / 2,
      clientY: y + height / 2,
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    }
    control.dispatchEvent(new PointerEvent("pointerdown", at))
    control.dispatchEvent(new MouseEvent("mousedown", at))
    control.focus()
    control.dispatchEvent(new PointerEvent("pointerup", at))
    control.dispatchEvent(new MouseEvent("mouseup", at))
    control.click()
  }
  return {
    has: (name: string, within?: string) => find(name, within) !== undefined,
    press: (name: string, within?: string) => {
      press(need(name, within))
    },
    /** Presses a key where the focus is, such as "b", " " or "Enter". */
    key: (key: string, held: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => {
      const code = key === " " ? "Space" : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key
      const options = { key, code, bubbles: true, cancelable: true, ...held }
      const on = document.activeElement ?? document.body
      on.dispatchEvent(new KeyboardEvent("keydown", options))
      on.dispatchEvent(new KeyboardEvent("keyup", options))
    },
    type: (name: string, words: string) => {
      const field = need(name) as HTMLInputElement
      field.focus()
      // React keeps its own copy of a field's value and only notices the browser's own setter.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(
        field,
        words,
      )
      field.dispatchEvent(new Event("input", { bubbles: true }))
    },
    /** Drops a small picture on the part of the page that has these words. */
    dropPicture: async (name: string, onto: string) => {
      const canvas = document.createElement("canvas")
      canvas.width = 320
      canvas.height = 180
      const paint = canvas.getContext("2d")!
      paint.fillStyle = "#2f7d4f"
      paint.fillRect(0, 0, 320, 180)
      const file = await new Promise<Blob | null>((done) => {
        canvas.toBlob(done, "image/png")
      })
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([file!], name, { type: "image/png" }))
      const place = [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((part) => canUse(part) && clean(part.innerText ?? "").includes(onto))
        .at(-1)
      if (!place) throw new Error(`There is nowhere saying "${onto}" to drop a picture on`)
      for (const type of ["dragenter", "dragover", "drop"])
        place.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer }),
        )
    },
    /** The words in a part of the page, or null when it isn't there. */
    words: (part: string) => {
      const found = document.querySelector<HTMLElement>(part)
      return found && canUse(found) ? clean(found.innerText) : null
    },
    ask: <T>(command: string, given?: object) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, given?: object) => Promise<T> }
        }
      ).__TAURI_INTERNALS__.invoke(command, given),
  }
}
