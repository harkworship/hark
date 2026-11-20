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

it("shows each read on the phone page when every reply is slower than the two second interval", async () => {
  vi.useFakeTimers()
  // Weak Wi-Fi: every reply takes 2.5 s, so the next read is always out first.
  let hark: "on" | "off" | "gone" = "on"
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      const now = hark
      return new Promise((done, fail) =>
        setTimeout(
          () =>
            now === "gone"
              ? fail(new TypeError("Failed to fetch"))
              : done({
                  status: 200,
                  ok: true,
                  json: () => Promise.resolve({ on_air: now === "on", live_verse: "John 3:16" }),
                }),
          2500,
        ),
      )
    }),
  )
  document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("<script"))
  const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))
  new Function(script)()
  const air = document.getElementById("air")!

  await vi.advanceTimersByTimeAsync(3000)
  expect(air.textContent).toBe("On air")

  // Clear goes out. A later read shows it.
  hark = "off"
  await vi.advanceTimersByTimeAsync(5000)
  expect(air.textContent).toBe("Off air")

  // Hark goes away. The page says so.
  hark = "gone"
  await vi.advanceTimersByTimeAsync(5000)
  expect(air.textContent).toBe("Not connected")
  vi.unstubAllGlobals()
})

it("applies the read in flight when a button press starts another one", async () => {
  vi.useFakeTimers()
  const replies: ((s: { on_air: boolean; live_verse: string | null }) => void)[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url === "/api/v1/control"
        ? Promise.resolve({ status: 200, ok: true })
        : new Promise((done) =>
            replies.push((s) => done({ status: 200, ok: true, json: () => Promise.resolve(s) })),
          ),
    ),
  )
  document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("<script"))
  const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))
  new Function(script)()
  const air = document.getElementById("air")!

  // The first read is out when the operator presses a button, which reads again.
  document.querySelector<HTMLButtonElement>("button[data-c]")!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(replies).toHaveLength(2)
  replies[0]({ on_air: true, live_verse: "John 3:16" })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("On air")
  vi.unstubAllGlobals()
})

it("keeps the newest status on the phone page when an older read fails last", async () => {
  vi.useFakeTimers()
  const replies: {
    ok: (s: { on_air: boolean; live_verse: string | null }) => void
    fail: () => void
  }[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((done, fail) =>
          replies.push({
            ok: (s) => done({ status: 200, ok: true, json: () => Promise.resolve(s) }),
            fail: () => fail(new TypeError("Failed to fetch")),
          }),
        ),
    ),
  )
  document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("<script"))
  const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))
  new Function(script)()
  const air = document.getElementById("air")!

  // The second read answers first, and the first one's dropped connection lands after it.
  await vi.advanceTimersByTimeAsync(2000)
  replies[1].ok({ on_air: true, live_verse: "John 3:16" })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("On air")
  replies[0].fail()
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("On air")
  vi.unstubAllGlobals()
})

it("keeps the phone page locked when an older read's body arrives after a newer read was refused", async () => {
  vi.useFakeTimers()
  type Status = { on_air: boolean; live_verse: string | null }
  const bodies: ((s: Status) => void)[] = []
  const heads: ((status: number) => void)[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((done) =>
          heads.push((status) =>
            done({
              status,
              ok: status === 200,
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
  const msg = document.getElementById("msg")!

  // The first read's headers come back, but its body is slow.
  heads[0](200)
  await vi.advanceTimersByTimeAsync(0)
  // Hark restarted with a new key, so the second read is refused.
  await vi.advanceTimersByTimeAsync(2000)
  heads[1](401)
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("Not connected")
  const refused = msg.textContent
  expect(refused).not.toBe("")

  // The first read's body from before the restart does not unlock the page.
  bodies[0]({ on_air: true, live_verse: "John 3:16" })
  await vi.advanceTimersByTimeAsync(0)
  expect(air.textContent).toBe("Not connected")
  expect(msg.textContent).toBe(refused)
  vi.unstubAllGlobals()
})
