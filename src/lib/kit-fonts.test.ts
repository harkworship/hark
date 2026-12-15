import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { KIT_FACES, KIT_FONT_FAMILIES } from "./kit-fonts"
import { BUNDLED_FONTS } from "@/components/studio/theme/fonts"

const root = join(__dirname, "../..")
const css = readFileSync(join(root, "src/index.css"), "utf8")

const slug = (f: string) => f.toLowerCase().replace(/ /g, "-")

describe("kit fonts", () => {
  it("has a font file and an @font-face for every face", () => {
    for (const f of KIT_FACES) {
      const file = `${slug(f.family)}-${f.weight}-${f.style}.woff2`
      expect(existsSync(join(root, "public/fonts", file)), file).toBe(true)
      expect(css, file).toContain(`url("/fonts/${file}")`)
    }
  })

  it("ships a licence for every family", () => {
    for (const f of KIT_FONT_FAMILIES) {
      const text = readFileSync(join(root, `public/fonts/LICENSE-${slug(f)}.txt`), "utf8")
      expect(text).toContain("SIL Open Font License")
    }
  })

  it("lists every family in the font picker", () => {
    const names = BUNDLED_FONTS.map((f) => f.family)
    for (const f of KIT_FONT_FAMILIES) expect(names).toContain(f)
  })
})
