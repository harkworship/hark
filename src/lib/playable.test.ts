import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { playable } from "./playable"

const FILE = "asset://localhost/%2Fhome%2Fop%2Fmedia%2Fwelcome%20loop.mp4"

describe("playable", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("leaves the URL alone where asset: plays", () => {
    vi.stubGlobal("window", {})
    expect(playable(FILE)).toBe(FILE)
    expect(playable(undefined)).toBeUndefined()
  })

  it("points an asset: file at the loopback server on Linux, still encoded", () => {
    vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
    expect(playable(FILE)).toBe(
      "http://127.0.0.1:41234/tok/%2Fhome%2Fop%2Fmedia%2Fwelcome%20loop.mp4",
    )
  })

  it("leaves blob and web URLs alone on Linux", () => {
    vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
    expect(playable("blob:tauri://localhost/123")).toBe("blob:tauri://localhost/123")
    expect(playable("https://example.com/a.mp4")).toBe("https://example.com/a.mp4")
    expect(playable("")).toBe("")
  })
})

/** Every `.tsx` and `.ts` file under `src`, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe("every video goes through playable", () => {
  const root = join(__dirname, "..")

  it("wraps the src of each <video> element", () => {
    const missed: string[] = []
    let seen = 0
    for (const file of sources(root)) {
      const text = readFileSync(file, "utf8")
      for (const m of text.matchAll(/<video\b[^]*?\bsrc=\{/g)) {
        seen++
        const after = text.slice(m.index + m[0].length)
        if (!after.startsWith("playable(")) {
          missed.push(`${file}:${text.slice(0, m.index).split("\n").length}`)
        }
      }
    }
    expect(missed).toEqual([])
    // Guards the scan itself: if the pattern stops matching, this fails.
    expect(seen).toBeGreaterThanOrEqual(11)
  })

  it("wraps the src the program video sets", () => {
    const text = readFileSync(join(root, "engine/program-video.ts"), "utf8")
    expect(text).toMatch(/v\.src = playable\(/)
    expect(text).not.toMatch(/v\.src = (?!playable\()/)
  })
})
