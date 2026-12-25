// @vitest-environment jsdom
/// <reference types="node" />
// Read from disk: Vitest replaces imported CSS, even ?raw, with an empty string.
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

// Vite rewrites new URL(..., import.meta.url) under jsdom, so build the path by hand.
const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(here, "../index.css"), "utf8")

/** The body of the first block that opens with `head {`. */
function block(head: string): string {
  const start = css.indexOf(`${head} {`)
  if (start < 0) throw new Error(`no ${head} block`)
  return css.slice(start, css.indexOf("\n}", start))
}

const blocks = {
  theme: block("@theme inline"),
  light: block("\n:root"),
  booth: block(':root[data-mode="booth"]'),
}

type Mode = "light" | "booth"

/** A token's colour in a mode, following var() links. Booth overrides Light. */
function token(name: string, mode: Mode): string {
  const order =
    mode === "booth" ? [blocks.booth, blocks.light, blocks.theme] : [blocks.light, blocks.theme]
  for (const b of order) {
    const m = b.match(new RegExp(`--${name}:\\s*([^;]+);`))
    if (!m) continue
    const value = m[1]!.trim()
    const link = value.match(/^var\(--([\w-]+)\)$/)
    return link ? token(link[1]!, mode) : value
  }
  throw new Error(`--${name} is not set`)
}

type RGB = [number, number, number]

function rgb(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255
  return [n(1), n(3), n(5), hex.length === 9 ? n(7) : 1]
}

/** A token's colour. A Tailwind-style "/50" suffix scales its opacity. */
function paint(spec: string, mode: Mode): [number, number, number, number] {
  const [name, pct] = spec.split("/")
  const [r, g, b, a] = rgb(token(name!, mode))
  return [r, g, b, pct ? (a * Number(pct)) / 100 : a]
}

/** Lay a colour that may have alpha over a solid one. */
function over([r, g, b, a]: [number, number, number, number], [R, G, B]: RGB): RGB {
  return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)]
}

function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/**
 * Contrast of a token on another, in one mode. A see-through back sits on the
 * card. "a+b" stacks wash b on wash a.
 */
function contrast(front: string, back: string, mode: Mode): number {
  const card = over(paint("mono-surface-card", mode), [0, 0, 0])
  const bg = back.split("+").reduce((under, layer) => over(paint(layer, mode), under), card)
  const a = luminance(over(paint(front, mode), bg))
  const b = luminance(bg)
  const [hi, lo] = a > b ? [a, b] : [b, a]
  return (hi + 0.05) / (lo + 0.05)
}

/** Text that must reach 4.5:1, as [text, background]. */
const TEXT: [string, string][] = [
  ["color-on-canvas", "mono-canvas"],
  ["color-on-canvas-muted", "mono-canvas"],
  ...["color-text", "color-text-2", "color-text-3", "color-text-dim"].flatMap(
    (t): [string, string][] => [
      [t, "mono-surface-card"],
      [t, "mono-surface-raised"],
      [t, "mono-control-dark"],
      [t, "color-popup"],
    ],
  ),
  // Rows and buttons lighten to the control hover under their labels. Dim text
  // is left out: it is 4.27:1 there, and the test below keeps it off that fill.
  ...["color-text", "color-text-2", "color-text-3"].map((t): [string, string] => [
    t,
    "mono-control-dark-hover",
  ]),
  ["color-sel-text", "mono-selection-fill"],
  ["color-sel-muted", "mono-selection-fill"],
  ["color-on-action", "color-action"],
  ["color-on-action", "color-action-hover"],
  ["color-on-action", "color-action-pressed"],
  ["color-on-live", "color-live"],
  ["color-live", "mono-surface-card"],
  ["color-hear", "mono-surface-card"],
  ["color-warning", "mono-surface-card"],
  ["color-warning", "color-popup"],
  // Labels on a live or cued row, whose wash sits on the card.
  ["color-live", "color-live/10"],
  ["color-text", "color-live/10"],
  ["color-text-2", "color-sel/10"],
  ["color-sel-muted", "color-sel"],
  // A search match is marked with an action wash.
  ["color-text", "color-action/25"],
  // A row Hark heard holds still. Its label and AI badge sit on the Glacier wash.
  ["color-text", "color-hear/15"],
  ["color-ai-direct", "color-hear/15+color-ai-direct/15"],
]

/** Control edges that must reach 3:1, as [edge, background]. */
const EDGES: [string, string][] = [
  // Blank, Screens and Settings sit on the canvas.
  ["color-canvas-edge", "mono-canvas"],
  ["color-control-line", "mono-surface-card"],
  ["color-control-line", "mono-control-dark"],
  ["color-control-line", "color-popup"],
  ["color-field-edge", "mono-control-dark"],
  ["color-action", "mono-surface-card"],
  ["mono-selection-fill", "mono-surface-card"],
  // On-air rows and tiles, and the cued row beside them.
  ["color-live", "mono-surface-card"],
  ["color-sel-edge/50", "mono-surface-card"],
  // The scrollbar thumb is often the only sign of where a long list is.
  ["mono-scroll-thumb", "mono-surface-card"],
  ["mono-scroll-thumb", "mono-canvas"],
  ["color-scroll-thumb", "color-popup"],
]

/**
 * Row and tile hovers, as [hover fill, background]. A hover is not required to
 * reach 3:1, but it has to show. The old control/50 fill was about 1.07:1.
 */
const HOVERS: [string, string][] = [["color-control-hover", "mono-surface-card"]]

describe.each(["light", "booth"] as const)("Mono tokens in %s", (mode) => {
  it.each(HOVERS)("shows the %s hover on %s at 1.3:1 or more", (fill, back) => {
    expect(contrast(fill, back, mode)).toBeGreaterThanOrEqual(1.3)
  })

  it.each(TEXT)("puts %s on %s at 4.5:1 or more", (front, back) => {
    expect(contrast(front, back, mode)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(EDGES)("draws %s on %s at 3:1 or more", (front, back) => {
    expect(contrast(front, back, mode)).toBeGreaterThanOrEqual(3)
  })

  it.each(["mono-canvas", "mono-surface-card", "mono-control-dark", "color-popup"])(
    "shows the focus ring at 3:1 or more on %s",
    (back) => {
      // The ring is an ink gap and a chalk ring. One of them must stand out.
      const best = Math.max(contrast("color-focus", back, mode), contrast("color-ink", back, mode))
      expect(best).toBeGreaterThanOrEqual(3)
    },
  )
})

describe("Mono focus", () => {
  it("draws one chalk everywhere: --color-focus, shadow-focus and the fallback outline", () => {
    const chalk = token("color-focus", "light")
    expect(blocks.theme).toMatch(
      new RegExp(`--shadow-focus: 0 0 0 2px #0b0b0b, 0 0 0 4px ${chalk};`),
    )
    expect(css).toMatch(
      /:focus-visible:where\(:not\(\.outline-none\)\) \{\s*outline: 2px solid var\(--color-focus\);\s*outline-offset: 2px;\s*box-shadow: 0 0 0 2px var\(--color-ink\);/,
    )
  })
})

describe("Mono forced colors", () => {
  it("outlines focus in a system colour, outside the layers so outline-none loses", () => {
    const at = css.indexOf("@media (forced-colors: active) {")
    expect(at).toBeGreaterThan(-1)
    // Unlayered rules beat layered ones, so the rule must not sit in any block.
    let depth = 0
    for (const ch of css.slice(0, at)) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0
    expect(depth).toBe(0)
    expect(css.slice(at, css.indexOf("\n}", at))).toMatch(
      /:focus-visible \{\s*outline: 2px solid Highlight;/,
    )
  })
})

describe("Mono native chrome", () => {
  it("draws scrollbars, spinners and select popups dark", () => {
    expect(css).toMatch(/html \{[^}]*color-scheme: dark;/)
    expect(css).toMatch(/html \{[^}]*scrollbar-color: var\(--mono-scroll-thumb\) transparent;/)
  })

  it("names colours only with Mono tokens, not the shadcn ones", () => {
    // `npx shadcn add` brings components and variables with names such as
    // bg-primary and text-muted-foreground. Rename them to Mono before they land.
    const shadcn =
      "background|foreground|card|popover|primary|secondary|muted|accent|destructive|border|input|ring"
    for (const b of [blocks.theme, blocks.light]) {
      expect(b).not.toMatch(new RegExp(`--(?:color-)?(?:${shadcn})(?:-foreground)?:`))
    }
    const uses = new RegExp(
      `(?<![\\w-])(?:bg|text|border(?:-[xytrblse])?|ring-offset|ring|outline|fill|stroke|from|via|to|divide|caret|accent|decoration|placeholder)-(?:${shadcn})(?:-foreground)?(?![\\w-])`,
    )
    const dir = join(here, "..")
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!/\.(tsx?|css)$/.test(file) || /\.test\.tsx?$/.test(file)) continue
      const src = readFileSync(join(dir, file), "utf8")
      expect(src.match(uses)?.[0], file).toBeUndefined()
    }
  })

  it("edges unselected segment buttons with control-line, not the hairline border", () => {
    const dir = join(here, "../components")
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue
      const src = readFileSync(join(dir, file), "utf8")
      // A muted control whose only edge is the hairline (1.2:1) does not read as a button.
      expect(src, file).not.toMatch(/border-hairline[^"]*text-text-3 hover:/)
    }
  })

  it("paints Glacier through the semantic action and hear tokens, not the old scale", () => {
    expect(blocks.theme).not.toMatch(/--color-glacier-/)
    const dir = join(here, "..")
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file) || file.endsWith("tokens.test.ts")) continue
      const src = readFileSync(join(dir, file), "utf8")
      expect(src, file).not.toMatch(/\bglacier-\d|glacier-ink/)
    }
  })

  it("never edges a control with the wash fill, which is under 3:1 on a card", () => {
    expect(contrast("color-wash", "mono-surface-card", "booth")).toBeLessThan(3)
    const dir = join(here, "../components")
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue
      const src = readFileSync(join(dir, file), "utf8")
      expect(src, file).not.toMatch(/\bborder-wash(?![\w-])/)
    }
  })
})

describe("Mono dim text", () => {
  const sources = () => {
    const dir = join(here, "..")
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !f.endsWith(".test.tsx"))
      .map((f) => [f, readFileSync(join(dir, f), "utf8")] as const)
  }

  it("keeps text-dim off the control hover fill, where it is under 4.5:1", () => {
    expect(contrast("color-text-dim", "mono-control-dark-hover", "booth")).toBeLessThan(4.5)
    for (const [file, src] of sources()) {
      // A plain text-text-dim, not placeholder: or data-placeholder:. The classes
      // can sit in one string or be split over cn() arguments, so read the lines
      // around it and not just its own string.
      for (const m of src.matchAll(/(?<![\w-]:)text-text-dim/g)) {
        const near = src.slice(Math.max(0, m.index - 400), m.index + 400)
        expect(near, file).not.toMatch(/(?:hover|focus-visible):bg-control-hover/)
      }
    }
  })
})

describe("Mono row hover", () => {
  it("lights rows with the control hover, not a see-through control fill that barely shows", () => {
    expect(contrast("color-control/50", "mono-surface-card", "booth")).toBeLessThan(1.1)
    const dir = join(here, "../components")
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue
      const src = readFileSync(join(dir, file), "utf8")
      expect(src, file).not.toMatch(/hover:bg-control\//)
    }
  })
})

describe("Mono rows", () => {
  it("marks words in the white of a selection, not the system's colour, which can be red", () => {
    expect(css).toMatch(/\n {2}::selection \{\s*background: var\(--color-sel\);/)
    expect(css).toMatch(/\[data-studio-text-editor\] ::selection \{\s*background: color-mix\(/)
  })

  it("marks no word in a row that is double clicked to show it", () => {
    expect(css).toMatch(/\[data-row\],\s*\[data-slot="heard-row"\] \{\s*@apply select-none;/)
  })
})

describe("Mono row actions", () => {
  it("shows hidden row actions on keyboard focus, not on hover alone", () => {
    const utils = readFileSync(join(here, "utils.ts"), "utf8")
    expect(utils).toMatch(/REVEAL_IN_ROW =\s*"[^"]*group-focus-within:opacity-100/)

    const dir = join(here, "../components")
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue
      const src = readFileSync(join(dir, file), "utf8")
      for (const [cls] of src.matchAll(/"[^"]*group-hover:opacity-100[^"]*"/g)) {
        expect(cls, file).toContain("group-focus-within:opacity-100")
      }
    }
  })
})

describe("Mono motion", () => {
  it("has the Figma durations and easings", () => {
    expect(token("duration-fast", "light")).toBe("140ms")
    expect(token("duration-base", "light")).toBe("220ms")
    expect(token("ease-standard", "light")).toBe("cubic-bezier(0.2, 0, 0, 1)")
  })

  it("stops pulses and entrances under reduced motion, variant classes too", () => {
    const rule = css.match(
      /@media \(prefers-reduced-motion: reduce\) \{([^{]+)\{\s*animation: none !important;/,
    )
    expect(rule).not.toBeNull()
    const selector = rule![1]!.trim()

    // Every animation class the controls use, such as data-open:animate-in.
    const dir = join(here, "../components")
    const used = new Set<string>()
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue
      const src = readFileSync(join(dir, file), "utf8")
      for (const m of src.matchAll(/[\w:[\]=-]*animate-(?:in|out|pulse|ping|spin)\b/g)) {
        used.add(m[0])
      }
    }
    expect(used).toContain("data-open:animate-in")
    for (const cls of used) {
      const el = document.createElement("div")
      el.className = cls
      expect(el.matches(selector), cls).toBe(true)
    }
  })
})

describe("Mono type scale", () => {
  const FLOOR_PX = 11
  const px = (n: string, unit: string) => parseFloat(n) * (unit === "px" ? 1 : 16)
  const dir = join(here, "..")
  const sources = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => [f, readFileSync(join(dir, f), "utf8")] as const)

  /** Every place a file sets a text size under the floor, or an arbitrary size or radius the scale replaced. */
  function bad(src: string): string[] {
    const found: string[] = []
    for (const m of src.matchAll(/text-\[(\d*\.?\d+)(px|rem|em)\]/g)) {
      const small = m[2] === "em" ? parseFloat(m[1]) < FLOOR_PX / 16 : px(m[1], m[2]) < FLOOR_PX
      if (small) found.push(m[0])
    }
    for (const m of src.matchAll(/text-\[13px\]/g)) found.push(`${m[0]} (use text-compact)`)
    for (const m of src.matchAll(/rounded(?:-[a-z]{1,2})?-\[\d*\.?\d+px\]/g)) {
      found.push(`${m[0]} (use the radius scale)`)
    }
    for (const m of src.matchAll(/fontSize:\s*(\d*\.?\d+)\s*[,}\n]/g)) {
      if (parseFloat(m[1]) < FLOOR_PX) found.push(m[0].trim())
    }
    for (const m of src.matchAll(/fontSize:\s*["'`](\d*\.?\d+)px["'`]/g)) {
      if (parseFloat(m[1]) < FLOOR_PX) found.push(m[0])
    }
    return found
  }

  it("keeps every text size at 11 px or more", () => {
    for (const [file, src] of sources) expect(bad(src), file).toEqual([])
  })

  it("keeps the theme's own text tokens at 11 px or more", () => {
    const sizes = [...blocks.theme.matchAll(/--text-[\w-]+:\s*(\d*\.?\d+)(px|rem)\s*;/g)]
    expect(sizes.length).toBeGreaterThan(0)
    for (const m of sizes) expect(px(m[1], m[2]), m[0]).toBeGreaterThanOrEqual(FLOOR_PX)
  })

  it("flags a size under the floor", () => {
    for (const s of [
      'class="text-[10px]"',
      'class="text-[10.5px]"',
      'class="text-[0.625rem]"',
      'class="text-[0.5em]"',
      "style={{ fontSize: 10 }}",
      'style={{ fontSize: "9px" }}',
      'class="text-[13px]"',
      'class="rounded-[12px]"',
      'class="tabs:rounded-t-[8px]"',
    ]) {
      expect(bad(s), s).not.toEqual([])
    }
    for (const s of [
      'class="text-[11px] text-[14px] rounded-[inherit]"',
      "style={{ fontSize: 12 }}",
    ]) {
      expect(bad(s), s).toEqual([])
    }
  })
})
