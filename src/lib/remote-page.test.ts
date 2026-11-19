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
