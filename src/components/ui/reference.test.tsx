import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { Reference } from "./reference"

/** The parts of a name, and whether each gives way when the room is short. */
function parts(name: string) {
  const html = renderToStaticMarkup(<Reference name={name} />)
  return [...html.matchAll(/<span class="([^"]*truncate[^"]*)">([^<]*)</g)].map(([, cls, text]) => [
    text,
    cls!.includes("shrink-0") ? "stays" : "gives way",
  ])
}

// Tests have no layout, so this holds which part may be cut.
it.each([
  ["Psalms 119:105", "Psalms", " 119:105"],
  ["1 Thessalonians 5:16–18", "1 Thessalonians", " 5:16–18"],
  ["Song of Solomon 8:6, 9", "Song of Solomon", " 8:6, 9"],
  ["Philippians 4", "Philippians", " 4"],
])("cuts the book's name in %s before its chapter and verse", (name, book, place) => {
  expect(parts(name)).toEqual([
    [book, "gives way"],
    [place, "stays"],
  ])
})

it("leaves a title with no verse in it whole", () => {
  expect(parts("#245 · More About Jesus")).toEqual([["#245 · More About Jesus", "gives way"]])
})
