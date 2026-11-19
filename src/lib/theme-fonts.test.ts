// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SONG_LOOKS } from "@/components/studio/theme/song-looks"
import { ensureThemeFonts, themeFaces } from "./theme-fonts"

const here = dirname(fileURLToPath(import.meta.url))
const chalk = SONG_LOOKS.find((l) => l.name === "Chalkboard")!.source

/** A stand-in for document.fonts, where `loaded` faces pass check(). */
function fakeFonts() {
  const loaded = new Set<string>()
  let finish: () => void = () => {}
  const arrived = new Promise<void>((r) => (finish = r))
  const fonts = {
    check: (f: string) => loaded.has(f),
    load: vi.fn(async (f: string) => {
      await arrived
      loaded.add(f)
      return []
    }),
  }
  Object.defineProperty(document, "fonts", { value: fonts, configurable: true })
  return { fonts, loaded, finish }
}

afterEach(() => {
  Reflect.deleteProperty(document, "fonts")
})

describe("theme fonts", () => {
  it("lists the label's face, which the renderer draws with", () => {
    const t = {
      ...chalk,
      label: {
        text: "Evening service",
        fontFamily: "Lora",
        fontSize: 40,
        fontWeight: 700,
        color: "#ffffff",
        x: 10,
        y: 10,
      },
    }
    expect(themeFaces(t)).toContain('700 40px "Lora"')
    // An empty label draws nothing, so it needs no face.
    expect(themeFaces({ ...t, label: { ...t.label, text: "" } })).not.toContain('700 40px "Lora"')
  })

  it("lists the chorus face of a song look with the verse and title faces", () => {
    expect(themeFaces(chalk)).toEqual(['600 40px "Caveat"', '500 40px "Caveat"'])
    const night = SONG_LOOKS.find((l) => l.name === "Night sky")!.source
    expect(themeFaces(night)).toContain('600 40px "Barlow Condensed"')
  })

  it("asks for a redraw once missing faces load, and not when they are ready", async () => {
    const { fonts, loaded, finish } = fakeFonts()
    const redraw = vi.fn()
    expect(ensureThemeFonts(chalk, redraw)).toBe(false)
    expect(fonts.load).toHaveBeenCalledWith('600 40px "Caveat"')
    await Promise.resolve()
    expect(redraw).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(redraw).toHaveBeenCalledTimes(1))
    expect(loaded.size).toBe(2)
    expect(ensureThemeFonts(chalk, redraw)).toBe(true)
    expect(redraw).toHaveBeenCalledTimes(1)
  })

  it("tries a face again after an earlier load of it failed", async () => {
    const fonts = {
      check: () => false,
      load: vi.fn(async (): Promise<FontFace[]> => {
        throw new Error("offline")
      }),
    }
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true })
    const redraw = vi.fn()
    expect(ensureThemeFonts(chalk, redraw)).toBe(false)
    await vi.waitFor(() => expect(redraw).toHaveBeenCalledTimes(1))
    expect(ensureThemeFonts(chalk, redraw)).toBe(false)
    expect(fonts.load).toHaveBeenCalledTimes(4)
  })

  it("bundles Caveat as one small latin woff2 with its licence", () => {
    // Read from disk: Vitest replaces imported CSS with an empty string.
    const css = readFileSync(join(here, "../index.css"), "utf8")
    const face = /@font-face\s*{[^}]*font-family:\s*"Caveat"[^}]*}/.exec(css)?.[0]
    expect(face).toBeDefined()
    expect(face).toMatch(/font-weight:\s*400 700/)
    expect(face).toMatch(/unicode-range:/)
    const url = /url\("\.\/(assets\/fonts\/[^"]+\.woff2)"\)/.exec(face!)![1]
    expect(statSync(join(here, "..", url)).size).toBeLessThan(100 * 1024)
    const licence = readFileSync(join(here, "../assets/fonts/OFL-Caveat.txt"), "utf8")
    expect(licence).toMatch(/SIL Open Font License, Version 1\.1/)
  })
})
