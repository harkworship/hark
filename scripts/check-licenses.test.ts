import { expect, it } from "vitest"
import { allows } from "./check-licenses.ts"

const allowed = new Set(["MIT", "Apache-2.0", "BSD-3-Clause"])

it.each(["MIT", "MIT OR GPL-3.0", "(GPL-3.0 OR MIT)", "MIT AND BSD-3-Clause"])(
  "lets a package with the licence %s ship",
  (licence) => {
    expect(allows(licence, allowed)).toBe(true)
  },
)

it.each([
  "GPL-3.0",
  "MIT AND GPL-3.0",
  "see licence file",
  "UNLICENSED",
  "",
  // Read without its brackets, this one would pass on the MIT alone.
  "(Apache-2.0 OR MIT OR BSD-3-Clause) AND GPL-3.0",
])("stops a package with the licence %j until somebody has read it", (licence) => {
  expect(allows(licence, allowed)).toBe(false)
})
