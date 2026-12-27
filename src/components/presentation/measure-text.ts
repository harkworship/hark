/**
 * Measures text with the slide renderer itself, so what is measured is what the
 * screens draw.
 */
import { createElement } from "react"
import { flushSync } from "react-dom"
import { createRoot, type Root } from "react-dom/client"
import type { Measurer } from "@/engine/ai-deck/measure"
import type { TextElement } from "@/types/presentation"
import { ElementContent } from "./element-content"

/**
 * The width text is laid out at to be measured: 3% narrower, then a whole pixel
 * and one more. The same font lays out up to about 3% wider in Chrome
 * (Windows) than in WebKitGTK (Linux), and a deck laid out on one machine
 * may be shown on another. scrollWidth rounds to whole pixels, and a word a quarter
 * pixel too wide still breaks on screen.
 */
const narrowed = (width: number) => Math.max(1, Math.floor(width * 0.97) - 1)

/**
 * The measurer that renders with the slide renderer in a hidden box at design
 * scale, one box per query. Waits for the fonts.
 */
export async function createDomMeasurer(doc: Document = document): Promise<Measurer> {
  await doc.fonts?.ready
  const host = doc.createElement("div")
  host.setAttribute("aria-hidden", "true")
  host.setAttribute("data-measure", "")
  // The screens break a word that doesn't fit mid-word. Here it sticks out instead,
  // so it can be seen and the text made smaller.
  const unbroken = doc.createElement("style")
  unbroken.textContent =
    "[data-measure] [data-text-flow],[data-measure] [data-text-flow] *{overflow-wrap:normal!important;word-break:normal!important}"
  doc.head.appendChild(unbroken)
  host.style.cssText =
    // Strict containment with a fixed size keeps each round of layout inside this box,
    // so measuring doesn't lay out the whole window again.
    "position:fixed;left:-100000px;top:0;width:4000px;height:1px;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict"
  doc.body.appendChild(host)
  let root: Root | null = createRoot(host)

  return {
    text(queries) {
      if (!root || queries.length === 0) return queries.map(() => ({ w: 0, h: 0 }))
      flushSync(() =>
        root!.render(
          queries.map((q, i) => {
            const width = narrowed(q.width)
            const el: TextElement = {
              ...q.body,
              type: "text",
              id: `m${i}`,
              x: 0,
              y: 0,
              w: width,
              h: 0,
              rotation: 0,
              opacity: 1,
              zIndex: 0,
              vAlign: "top",
              inset: { l: 0, t: 0, r: 0, b: 0 },
              fit: "none",
            }
            return createElement(
              "div",
              { key: i, style: { width, position: "relative" } },
              createElement(ElementContent, { el, videos: "still" }),
            )
          }),
        ),
      )
      // Reads only, so layout runs once for the whole batch.
      return Array.from(host.children).map((box, i) => {
        const flow =
          box.querySelector<HTMLElement>("[data-text-flow]") ??
          (box.firstElementChild?.firstElementChild as HTMLElement | null) ??
          (box.firstElementChild as HTMLElement | null)
        if (!flow) return { w: 0, h: 0 }
        const over = flow.scrollWidth - flow.clientWidth
        return { w: queries[i]!.width + Math.max(0, over), h: flow.scrollHeight }
      })
    },
    dispose() {
      root?.unmount()
      root = null
      host.remove()
      unbroken.remove()
    },
  }
}
