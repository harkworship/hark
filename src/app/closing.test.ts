// @vitest-environment jsdom
import { createRoot, type Root } from "react-dom/client"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { emit } from "@tauri-apps/api/event"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { opened } from "@/test/deck-commands"

// Starts the whole main window over Tauri's own window code, which destroys
// the window after each close handler that did not stop its own event. So a
// second handler anywhere Hark starts closes it too soon and fails these.
const { answer, disk, log } = vi.hoisted(() => ({
  /** Answers the question that is open. */
  answer: {} as { quit: (yes: boolean) => void },
  /** Lets the held write of a deck or of desks.json land, or fail. */
  disk: { holdDesks: false } as {
    holdDesks: boolean
    deck: (error?: Error) => void
    desks: () => void
  },
  log: [] as string[],
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: () => {
    log.push("asked")
    return new Promise<boolean>((resolve) => (answer.quit = resolve))
  },
}))

import { desks } from "@/desks/store"
import { usePresentationStore } from "@/stores/presentation-store"
import { boot } from "./boot"

const source = import.meta.glob<string>("/src/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
})

const DESKS = 1
const OTHER = 2

function backend(cmd: string, args: unknown): unknown {
  const { path, rid } = (args ?? {}) as { path?: string; rid?: number }
  switch (cmd) {
    case "decks_open":
      return opened(null)
    case "decks_write":
      return new Promise((resolve, reject) => {
        disk.deck = (error) => {
          if (error) return reject(error)
          log.push("deck saved")
          resolve({ failed: [], indexError: null })
        }
      })
    case "plugin:store|load":
      return path === "desks.json" ? DESKS : OTHER
    case "plugin:store|get":
      return [null, false]
    case "plugin:store|length":
      return 0
    case "plugin:store|save":
      if (rid !== DESKS || !disk.holdDesks) return undefined
      return new Promise<void>((resolve) => {
        disk.desks = () => {
          log.push("desks saved")
          resolve()
        }
      })
    case "set_saved_value":
      return (args as { order: number }).order
    case "cloud_status":
      return { signed_in: false }
    case "media_root":
      return "/media"
    case "set_active_translation":
      return { translation_id: 1, revision: 1 }
    case "plugin:window|available_monitors":
      return []
    case "plugin:window|destroy":
      log.push("closed")
  }
  return undefined
}

/** The close button, Alt+F4 and Quit in the Mac's menu all reach the page as this event. */
async function close() {
  await emit("tauri://close-requested")
  await vi.advanceTimersByTimeAsync(0)
}

const land = async (write: () => void) => {
  write()
  await vi.advanceTimersByTimeAsync(0)
}

let root: Root

beforeAll(async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  mockWindows("main")
  mockIPC(backend, { shouldMockEvents: true })
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await boot(root)
  // The window itself is up, not the crash card.
  expect(document.querySelector("[data-piece]")).not.toBeNull()
})

afterAll(async () => {
  root.unmount()
  vi.useRealTimers()
  // React's queued work runs now, while there is still a window.
  await new Promise((resolve) => setImmediate(resolve))
  vi.unstubAllGlobals()
})

beforeEach(() => {
  log.length = 0
  usePresentationStore.getState().openNew()
})

// The studios and settings load later, so the starts below don't cover them.
it("listens for the close in one place", () => {
  const listening = Object.entries(source)
    .filter(([path, text]) => !/\.test\.tsx?$/.test(path) && /onCloseRequested\(/.test(text))
    .map(([path]) => path)
  expect(listening).toEqual(["/src/components/studio/save-on-close.ts"])
})

it("closes once, after the deck is on disk", async () => {
  await close()
  expect(log).toEqual([])
  await land(disk.deck)
  expect(log).toEqual(["deck saved", "closed"])
})

it("stays open on Don't quit after a deck could not be saved", async () => {
  await close()
  await land(() => disk.deck(new Error("disk full")))
  expect(log).toEqual(["asked"])
  await land(() => answer.quit(false))
  expect(log).toEqual(["asked"])
})

describe("a desk changed just before", () => {
  beforeEach(() => {
    disk.holdDesks = true
    desks.rename("main", desks.get().desks[0]!.name === "Front" ? "Main" : "Front")
  })
  // The next test's save waits for this one.
  afterEach(async () => {
    disk.holdDesks = false
    await land(disk.desks)
  })

  it("is on disk before the window goes", async () => {
    await close()
    await land(disk.deck)
    expect(log).toEqual(["deck saved"])
    await land(disk.desks)
    expect(log).toEqual(["deck saved", "desks saved", "closed"])
  })

  it("does not hold the window when the disk never answers", async () => {
    await close()
    await land(disk.deck)
    await vi.advanceTimersByTimeAsync(1999)
    expect(log).toEqual(["deck saved"])
    await vi.advanceTimersByTimeAsync(1)
    expect(log).toEqual(["deck saved", "closed"])
  })
})
