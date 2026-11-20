// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** The phone remote page the HTTP server serves. */
const page = readFileSync(
  path.resolve(__dirname, "../../src-tauri/crates/api/src/remote.html"),
  "utf8",
)
const body = page.slice(page.indexOf("<body>") + 6, page.indexOf("<script>"))
const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))

const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })))

/** Open the page at `address`, as a phone would after scanning the code or reloading. */
function load(address: string) {
  history.replaceState(null, "", address)
  document.body.innerHTML = body
  new Function(script)()
}

/** The key each request sent, and the address it went to. */
const requests = () =>
  fetchMock.mock.calls.map((call) => {
    const [url, init] = call as unknown as [string, RequestInit]
    return { url, key: (init.headers as Record<string, string>)["X-Hark-Key"] }
  })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval"] })
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockClear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("phone remote page", () => {
  it("takes the key out of the address and sends it only in the header", () => {
    load("/#key=k3y")

    expect(location.href).not.toContain("k3y")
    expect(location.hash).toBe("")
    expect(sessionStorage.getItem("hark-key")).toBe("k3y")
    expect(requests()).toEqual([{ url: "/api/v1/status", key: "k3y" }])
  })

  it("keeps the key for the tab across a reload", () => {
    load("/#key=k3y")
    fetchMock.mockClear()
    load("/")

    expect(requests()).toEqual([{ url: "/api/v1/status", key: "k3y" }])
  })

  it("uses a newly scanned key over the one it kept", () => {
    load("/#key=old")
    fetchMock.mockClear()
    load("/#key=new")

    expect(sessionStorage.getItem("hark-key")).toBe("new")
    expect(requests()).toEqual([{ url: "/api/v1/status", key: "new" }])
  })
})
