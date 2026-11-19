// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, expect, it, vi } from "vitest"

// The phone page Hark serves, from the API crate.
const page = readFileSync(resolve(__dirname, "../../src-tauri/crates/api/src/remote.html"), "utf8")

afterEach(() => vi.useRealTimers())

it("keeps the newest status on the phone page when an older read replies last", async () => {
  vi.useFakeTimers()
  const replies: ((s: { on_air: boolean; live_verse: string | null }) => void)[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((done) =>
          replies.push((s) => done({ status: 200, ok: true, json: () => Promise.resolve(s) })),
        ),
    ),
  )
  document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("<script"))
  const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))
  new Function(script)()
  const air = document.getElementById("air")!
  const verse = document.getElementById("verse")!

  // The first read is slow. A second one, two seconds on, replies first: Clear went out.
  await vi.advanceTimersByTimeAsync(2000)
  expect(replies).toHaveLength(2)
  replies[1]({ on_air: false, live_verse: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("Off air")

  // The older read's On air and verse do not come back.
  replies[0]({ on_air: true, live_verse: "John 3:16" })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("Off air")
  expect(verse.textContent).toBe("Nothing yet")
  vi.unstubAllGlobals()
})

it("keeps the newest status on the phone page when an older read's body arrives last", async () => {
  vi.useFakeTimers()
  type Status = { on_air: boolean; live_verse: string | null }
  // Each read's headers and body come back when the test lets them.
  const heads: (() => void)[] = []
  const bodies: ((s: Status) => void)[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((done) =>
          heads.push(() =>
            done({
              status: 200,
              ok: true,
              json: () => new Promise<Status>((r) => bodies.push(r)),
            }),
          ),
        ),
    ),
  )
  document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("<script"))
  const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))
  new Function(script)()
  const air = document.getElementById("air")!
  const verse = document.getElementById("verse")!

  // The first read's headers come back while it is still the newest, but its body is slow.
  heads[0]()
  await vi.advanceTimersByTimeAsync(0)
  expect(bodies).toHaveLength(1)

  // A second read, two seconds on, comes back whole first: Clear went out.
  await vi.advanceTimersByTimeAsync(2000)
  heads[1]()
  await vi.advanceTimersByTimeAsync(0)
  bodies[1]({ on_air: false, live_verse: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("Off air")

  // The older body's On air and verse do not come back.
  bodies[0]({ on_air: true, live_verse: "John 3:16" })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("Off air")
  expect(verse.textContent).toBe("Nothing yet")
  vi.unstubAllGlobals()
})
