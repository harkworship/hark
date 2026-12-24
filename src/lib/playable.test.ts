import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { loopProps, nativeLoopWorks, playable } from "./playable"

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

describe("looping", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("keeps native loop where asset: plays", () => {
    vi.stubGlobal("window", {})
    expect(nativeLoopWorks()).toBe(true)
    expect(loopProps(true)).toEqual({ loop: true })
    expect(loopProps(false)).toEqual({ loop: false })
    expect(loopProps(undefined)).toEqual({ loop: false })
  })

  it("loops on ended from the loopback server", () => {
    vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
    expect(nativeLoopWorks()).toBe(false)
    expect(loopProps(false)).toEqual({ loop: false, onPlaying: expect.any(Function) })
    const props = loopProps(true)
    expect(props.loop).toBe(false)
    const v = { currentTime: 19.9, play: vi.fn(() => Promise.resolve()) }
    props.onEnded!({ currentTarget: v } as never)
    expect(v.currentTime).toBe(0)
    expect(v.play).toHaveBeenCalledOnce()
  })

  it.each([true, false])("frees a slide's clip that stands still, looping: %s", (loop) => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
      const v = {
        currentTime: 3,
        paused: false,
        isConnected: true,
        play: vi.fn(() => Promise.resolve()),
        pause: vi.fn(),
      }
      loopProps(loop).onPlaying!({ currentTarget: v } as never)
      vi.advanceTimersByTime(1000)
      expect(v.pause).toHaveBeenCalledOnce()
      expect(v.play).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it("frees a slide or countdown video that stands still after a loop", () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
      const v = {
        currentTime: 19.9,
        paused: false,
        isConnected: true,
        play: vi.fn(() => Promise.resolve()),
        pause: vi.fn(),
      }
      loopProps(true).onEnded!({ currentTarget: v } as never)
      vi.advanceTimersByTime(1000)
      expect(v.pause).toHaveBeenCalledOnce()
      expect(v.play).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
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

describe("every video and sound goes through playable", () => {
  const root = join(__dirname, "..")

  it("wraps the src of each <video> and <audio> element", () => {
    const missed: string[] = []
    let seen = 0
    for (const file of sources(root)) {
      const text = readFileSync(file, "utf8")
      for (const m of text.matchAll(/<(?:video|audio)\b[^]*?\bsrc=\{/g)) {
        seen++
        const after = text.slice(m.index + m[0].length)
        if (!after.startsWith("playable(")) {
          missed.push(`${file}:${text.slice(0, m.index).split("\n").length}`)
        }
      }
    }
    expect(missed).toEqual([])
    // Guards the scan itself: if the pattern stops matching, this fails.
    expect(seen).toBeGreaterThanOrEqual(10)
  })

  it("never sets a bare native loop on a <video> or <audio>", () => {
    // Native loop cuts clips short on Linux (see nativeLoopWorks), so each
    // loop goes through nativeLoop, useNativeLoop or loopProps.
    const missed: string[] = []
    let seen = 0
    for (const file of sources(root)) {
      const text = readFileSync(file, "utf8")
      for (const m of text.matchAll(/<(?:video|audio)\s[^]*?\/>/g)) {
        for (const l of m[0].matchAll(/(?<=\s)loop(?=[=\s/])[^\n]*/g)) {
          seen++
          if (!/^loop=\{(nativeLoop\(|useNativeLoop\})/.test(l[0])) {
            missed.push(`${file}:${text.slice(0, m.index + l.index).split("\n").length}`)
          }
        }
      }
    }
    expect(missed).toEqual([])
    expect(seen).toBeGreaterThanOrEqual(3)
  })

  it("wraps the src the program video sets", () => {
    const text = readFileSync(join(root, "engine/program-video.ts"), "utf8")
    expect(text).toMatch(/v\.src = playable\(/)
    expect(text).not.toMatch(/v\.src = (?!playable\()/)
    expect(text).toMatch(/v\.loop = nativeLoop\(/)
  })
})
