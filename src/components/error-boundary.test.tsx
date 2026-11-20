// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import { ErrorBoundary } from "./error-boundary"

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../index.css"), "utf8")

function Crash(): never {
  throw new Error("boom")
}

/** "#ffb020" as the "rgb(255, 176, 32)" that jsdom reports. */
const asRgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`

describe("ErrorBoundary", () => {
  it("heads the crash screen in warning amber and nothing in red", async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.spyOn(console, "error").mockImplementation(() => {})
    const host = document.body.appendChild(document.createElement("div"))
    const root = createRoot(host)
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Crash />
        </ErrorBoundary>,
      ),
    )

    const warning = css.match(/--color-warning:\s*(#[0-9a-f]{6});/)![1]!
    const heading = host.querySelector("h1")!
    expect(heading.textContent).toBe("Something crashed while rendering")
    expect(heading.style.color).toBe(asRgb(warning))
    // The message takes the plain text colour, not a pink-red.
    const message = host.querySelector("pre")!
    expect(message.textContent).toBe("boom")
    expect(message.style.color).toBe("")
    act(() => root.unmount())
    vi.restoreAllMocks()
  })
})
