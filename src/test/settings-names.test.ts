import { expect, it } from "vitest"
import dialog from "@/components/settings/settings-dialog.tsx?raw"
import { rust } from "./rust-source"

const pages = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!**/*.test.*"], {
  query: "?raw",
  import: "default",
  eager: true,
})

/** The sections as the list on the left of Settings names them. */
const NAMES = [...dialog.matchAll(/\{ name: "([^"]+)", icon:/g)].map(([, name]) => name!)

it("sends the operator to a section by the name Settings gives it", () => {
  expect(NAMES).toContain("Speech to text")
  const sent = [...Object.entries(pages), ...rust].flatMap(([file, text]) =>
    [...text.matchAll(/^(?!\s*(?:\*|\/\/)).*?Settings > (.*)$/gm)].map(([, rest]) => ({
      file,
      rest: rest!,
    })),
  )
  expect(sent.length).toBeGreaterThan(3)
  expect(sent.filter(({ rest }) => !NAMES.some((name) => rest.startsWith(name)))).toEqual([])
})
