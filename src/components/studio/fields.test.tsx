// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NumberField, Stepper } from "./fields"

let root: Root
let host: HTMLDivElement

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function mount(node: React.ReactElement) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(node))
  return host.querySelector("input")!
}

function typeInto(input: HTMLInputElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(input, text)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("NumberField", () => {
  it("commits nothing when it loses focus unchanged", () => {
    const onCommit = vi.fn()
    const input = mount(<NumberField label="X" value={40} onCommit={onCommit} />)
    act(() => input.focus())
    act(() => input.blur())
    expect(onCommit).not.toHaveBeenCalled()
  })

  it("commits a changed value once when Enter is followed by a blur", () => {
    const onCommit = vi.fn()
    function Field() {
      const [v, setV] = useState(40)
      return (
        <NumberField
          label="X"
          value={v}
          onCommit={(n) => {
            onCommit(n)
            setV(n)
          }}
        />
      )
    }
    const input = mount(<Field />)
    act(() => input.focus())
    typeInto(input, "55")
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    act(() => input.blur())
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(55)
  })
})

describe("Stepper", () => {
  it("changes nothing when its box loses focus unchanged", () => {
    const onChange = vi.fn()
    const input = mount(<Stepper label="Size" value={48} min={8} max={400} onChange={onChange} />)
    act(() => input.focus())
    act(() => input.blur())
    expect(onChange).not.toHaveBeenCalled()
  })
})
