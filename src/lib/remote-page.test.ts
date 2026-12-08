// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The phone page Hark serves, from the API crate.
const page = readFileSync(resolve(__dirname, "../../src-tauri/crates/api/src/remote.html"), "utf8")
const body = page.slice(page.indexOf("<body>") + 6, page.indexOf("<script>"))
const script = page.slice(page.indexOf("<script>") + 8, page.indexOf("</script>"))

type Request = { url: string; headers: Record<string, string>; body?: string }

/** An event stream the test writes to, as Hark would. */
function stream() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const enc = new TextEncoder()
  const res = new Response(new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) }), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
  return { res, write: (s: string) => ctl.enqueue(enc.encode(s)), close: () => ctl.close() }
}

const status = (snap: object) => `event: status\ndata: ${JSON.stringify(snap)}\n\n`

const SNAP = {
  service: null,
  blanked: false,
  on_air: true,
  live: {
    kind: "verse",
    title: "John 3:16",
    text: "For God so loved",
    slide_index: null,
    slide_count: null,
  },
  next: { kind: "verse", title: "John 3:17", text: null, slide_index: null, slide_count: null },
  preview: null,
  can_show: false,
  preview_rev: 0,
  heard: null,
  stage_message: null,
  schedule: null,
  policy: { preacher_heard: false, preacher_blank: false },
  role: "preacher",
}

let requests: Request[]
let streams: ReturnType<typeof stream>[]
/** What the next call to each path answers. Event streams answer with a new `stream()`. */
let answers: Record<string, (init: RequestInit) => Response | Promise<Response>>
const listeners: [string, EventListenerOrEventListenerObject][] = []

const root = () => document.getElementById("root")!
const text = () => root().textContent ?? ""
const flush = () => vi.advanceTimersByTimeAsync(0)
const stored = () => JSON.parse(localStorage.getItem("hark-remote") ?? "null")

/** Open the page at `address`, as a phone would after scanning the code or reloading. */
async function open(address: string) {
  history.replaceState(null, "", address)
  document.body.innerHTML = body
  new Function(script)()
  await flush()
}

function click(selector: string) {
  const el = root().querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`no ${selector} in: ${root().innerHTML}`)
  el.click()
}

async function typeCode(code: string) {
  const input = document.getElementById("ci") as HTMLInputElement
  input.value = code
  input.dispatchEvent(new Event("input"))
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  requests = []
  streams = []
  answers = {}
  const add = document.addEventListener.bind(document)
  vi.spyOn(document, "addEventListener").mockImplementation((type, fn, opts) => {
    listeners.push([type, fn])
    add(type, fn, opts)
  })
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      requests.push({
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: init.body as string | undefined,
      })
      const answer = answers[url]
      if (answer) return Promise.resolve().then(() => answer(init))
      if (url === "/api/v1/events") {
        const s = stream()
        streams.push(s)
        return Promise.resolve(s.res)
      }
      return Promise.resolve(Response.json({ success: true }))
    }),
  )
})

afterEach(() => {
  // Park every old page's reconnect loop and drop its listeners.
  vi.clearAllTimers()
  vi.useRealTimers()
  for (const [type, fn] of listeners.splice(0)) document.removeEventListener(type, fn)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("phone page: pairing", () => {
  it("moves a scanned key out of the address into storage and asks for a role", async () => {
    await open("/#key=k3y")

    expect(location.href).not.toContain("k3y")
    expect(location.hash).toBe("")
    expect(stored()).toEqual({ key: "k3y", host: null, role: null })
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe("/api/v1/events")
    expect(requests[0].headers["X-Hark-Key"]).toBe("k3y")
    expect(requests[0].headers["X-Hark-Role"]).toBeUndefined()
    expect(requests[0].headers["X-Hark-Host"]).toBeUndefined()
    expect(text()).toContain("Choose your view")
  })

  it("keeps the relay host from a relay link and sends it on every call", async () => {
    await open("/#host=h0st&key=k3y")

    expect(location.hash).toBe("")
    expect(stored()).toEqual({ key: "k3y", host: "h0st", role: null })
    expect(requests[0].headers["X-Hark-Host"]).toBe("h0st")
  })

  it("goes straight back to the chosen view after a reload", async () => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "preacher" }),
    )
    await open("/")

    expect(requests[0].headers).toMatchObject({ "X-Hark-Key": "k3y", "X-Hark-Role": "preacher" })
    expect(text()).not.toContain("Choose your view")
  })

  it("uses a newly scanned key over the one it kept, and asks for the role again", async () => {
    localStorage.setItem("hark-remote", JSON.stringify({ key: "old", host: "h", role: "operator" }))
    await open("/#key=new")

    expect(stored()).toEqual({ key: "new", host: null, role: null })
    expect(requests[0].headers["X-Hark-Key"]).toBe("new")
    expect(text()).toContain("Choose your view")
  })

  it("shows the code screen with no key, and pairs when six digits are typed", async () => {
    answers["/api/v1/pair"] = () => Response.json({ key: "k3y", host: "h0st" })
    await open("/")
    expect(text()).toContain("Connect to Hark")
    expect(requests).toHaveLength(0)

    await typeCode("48 29-17")

    expect(requests[0]).toMatchObject({
      url: "/api/v1/pair",
      body: JSON.stringify({ code: "482917" }),
    })
    expect(stored()).toEqual({ key: "k3y", host: "h0st", role: null })
    expect(requests[1].url).toBe("/api/v1/events")
    expect(text()).toContain("Choose your view")
  })

  it("says a wrong code didn't match and keeps the phone unpaired", async () => {
    answers["/api/v1/pair"] = () => Response.json({ error: "wrong_code" }, { status: 401 })
    await open("/")
    await typeCode("000000")

    expect(text()).toContain("That code didn't match, or it has expired.")
    expect(stored()).toBeNull()
  })

  it("counts down after too many wrong codes and keeps Connect off until then", async () => {
    answers["/api/v1/pair"] = () =>
      Response.json({ error: "too_many", retry_after: 3 }, { status: 429 })
    await open("/")
    await typeCode("000000")

    const go = () => document.getElementById("cgo") as HTMLButtonElement
    expect(text()).toContain("Wait 3 seconds")
    expect(go().disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(text()).toContain("Wait 1 second and")
    await vi.advanceTimersByTimeAsync(1000)
    expect(text()).not.toContain("Too many tries")
    expect(go().disabled).toBe(false)
  })

  it("says it can't reach Hark when the pair request fails", async () => {
    answers["/api/v1/pair"] = () => Promise.reject(new TypeError("offline"))
    await open("/")
    await typeCode("123456")

    expect(text()).toContain("Can't reach Hark")
  })
})

describe("phone page: a pair request with no answer", () => {
  it("times out after 15 seconds and lets the phone try again", async () => {
    answers["/api/v1/pair"] = (init) =>
      new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        )
      })
    await open("/")
    await typeCode("123456")
    await vi.advanceTimersByTimeAsync(14_000)
    expect(text()).not.toContain("Hark didn't answer")
    await vi.advanceTimersByTimeAsync(1_500)
    expect(text()).toContain("Hark didn't answer. Check the phone's connection and try again.")
    const go = document.querySelector<HTMLButtonElement>("#go, [data-a='go']")
    if (go) expect(go.disabled).toBe(false)

    delete answers["/api/v1/pair"]
    await typeCode("123456")
    expect(requests.filter((r) => r.url === "/api/v1/pair")).toHaveLength(2)
  })
})

describe("phone page: the event stream", () => {
  beforeEach(() => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "preacher" }),
    )
  })

  it("draws a status that arrives in pieces with CRLF line ends, and ignores pings", async () => {
    await open("/")
    const msg = status(SNAP).replace(/\n/g, "\r\n")
    streams[0].write(": ping\r\n\r\n")
    streams[0].write(msg.slice(0, 20))
    await flush()
    expect(text()).not.toContain("John 3:16")

    streams[0].write(msg.slice(20))
    await flush()
    expect(text()).toContain("On air")
    expect(text()).toContain("John 3:16")
    expect(text()).toContain("John 3:17")
  })

  it("forgets the key and asks for a new code when Hark says the key is wrong", async () => {
    answers["/api/v1/events"] = () => Response.json({ error: "wrong_key" }, { status: 401 })
    await open("/")

    expect(stored()).toBeNull()
    expect(text()).toContain("This phone was disconnected from Hark. Enter a new code.")
  })

  it("reconnects after the stream ends, and greys out the controls meanwhile", async () => {
    await open("/")
    streams[0].write(status(SNAP))
    await flush()
    expect(root().querySelector<HTMLButtonElement>('[data-a="next"]')!.disabled).toBe(false)

    // Hark restarts: the stream closes.
    streams[0].close()
    await flush()
    expect(text()).toContain("Reconnecting")
    expect(root().querySelector<HTMLButtonElement>('[data-a="next"]')!.disabled).toBe(true)

    // The first retry waits a second.
    await vi.advanceTimersByTimeAsync(999)
    expect(streams).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(streams).toHaveLength(2)
    streams[1].write(status(SNAP))
    await flush()
    expect(text()).not.toContain("Reconnecting")
    expect(root().querySelector<HTMLButtonElement>('[data-a="next"]')!.disabled).toBe(false)
  })

  it("says it can't reach Hark after 20 seconds without a stream", async () => {
    answers["/api/v1/events"] = () => Promise.reject(new TypeError("offline"))
    await open("/")
    await vi.advanceTimersByTimeAsync(19_000)
    expect(text()).not.toContain("Can't reach Hark")
    await vi.advanceTimersByTimeAsync(1_200)
    expect(text()).toContain("Can't reach Hark")
  })

  it("does not draw a late status from a stream it already replaced", async () => {
    await open("/")
    streams[0].write(status(SNAP))
    await flush()

    // The preacher switches view: a new stream starts and the old one is dropped.
    click('[data-a="menu"]')
    click('[data-a="switch"]')
    await flush()
    expect(streams).toHaveLength(2)
    expect(requests[1].headers["X-Hark-Role"]).toBeUndefined()

    click('[data-a="role"][data-id="operator"]')
    await flush()
    expect(requests[2].headers["X-Hark-Role"]).toBe("operator")
    streams[2].write(status({ ...SNAP, role: "operator", on_air: false, live: null }))
    await flush()
    expect(text()).toContain("Off air")

    // A chunk from the first stream lands late. It must not bring On air back.
    streams[0].write(status(SNAP))
    await flush()
    expect(text()).toContain("Off air")
    expect(text()).not.toContain("John 3:16")
  })
})

describe("phone page: commands", () => {
  beforeEach(() => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: "h0st", role: "preacher" }),
    )
  })

  async function ready(snap: object = SNAP) {
    await open("/")
    streams[0].write(status(snap))
    await flush()
  }

  const controls = () => requests.filter((r) => r.url === "/api/v1/control")

  it("sends Next with the key, role and host", async () => {
    await ready()
    click('[data-a="next"]')
    await flush()

    expect(controls()).toHaveLength(1)
    expect(controls()[0].body).toBe(JSON.stringify({ command: "next" }))
    expect(controls()[0].headers).toMatchObject({
      "X-Hark-Key": "k3y",
      "X-Hark-Role": "preacher",
      "X-Hark-Host": "h0st",
    })
  })

  it("sends the preview revision it saw with Show", async () => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: "h0st", role: "operator" }),
    )
    await ready({
      ...SNAP,
      role: "operator",
      can_show: true,
      preview_rev: 9,
      preview: {
        kind: "verse",
        title: "John 3:18",
        text: null,
        slide_index: null,
        slide_count: null,
      },
    })
    click('[data-a="show"]')
    await flush()
    expect(controls()[0].body).toBe(JSON.stringify({ command: "show", value: 9 }))
  })

  it("gives up on a command that gets no answer, says so, and works again", async () => {
    await ready()
    let aborted = false
    answers["/api/v1/control"] = (init) =>
      new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true
          reject(new DOMException("aborted", "AbortError"))
        })
      })
    click('[data-a="next"]')
    await vi.advanceTimersByTimeAsync(10_100)
    expect(aborted).toBe(true)
    expect(text()).toContain("No answer from Hark. Check the screen before you try again.")
    expect(root().querySelector<HTMLButtonElement>('[data-a="next"]')!.disabled).toBe(false)

    delete answers["/api/v1/control"]
    await vi.advanceTimersByTimeAsync(400)
    click('[data-a="next"]')
    await flush()
    expect(controls()).toHaveLength(2)
  })

  it("sends a double tap on Next once", async () => {
    await ready()
    click('[data-a="next"]')
    await vi.advanceTimersByTimeAsync(100)
    click('[data-a="next"]')
    await flush()

    expect(controls()).toHaveLength(1)
  })

  it("keeps Next and Previous off while the screen is blanked", async () => {
    await ready({ ...SNAP, blanked: true })
    const next = root().querySelector<HTMLButtonElement>('[data-a="next"]')!
    const prev = root().querySelector<HTMLButtonElement>('[data-a="prev"]')!

    expect(next.disabled && prev.disabled).toBe(true)
    expect(text()).toContain("Blanked by booth")
  })

  it("gives the preacher no Blank button unless the booth allows it", async () => {
    await ready()
    expect(root().querySelector('[data-a="blank"]')).toBeNull()
  })

  it("says the booth hasn't allowed it when Hark refuses", async () => {
    answers["/api/v1/control"] = () =>
      Response.json({ success: false, error: "not_allowed" }, { status: 403 })
    await ready({ ...SNAP, policy: { preacher_heard: false, preacher_blank: true } })
    click('[data-a="blank"]')
    await flush()

    expect(controls()[0].body).toBe(JSON.stringify({ command: "blank", value: true }))
    expect(text()).toContain("The booth hasn't allowed this from the pulpit.")
  })

  it("marks the schedule item behind Blank without red while the screen is blanked", async () => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
    const schedule = {
      items: [{ id: "a", kind: "song", title: "Opening", state: "on_screen" }],
      index: 0,
    }
    await ready({ ...SNAP, role: "operator", schedule })
    click('[data-a="sheet"]')
    await flush()
    expect(root().querySelector(".tag.air")?.textContent).toBe("On screen")

    streams[0].write(status({ ...SNAP, role: "operator", schedule, blanked: true }))
    await flush()
    expect(root().querySelector(".tag.air")).toBeNull()
    expect(text()).toContain("Behind Blank")
  })

  it("tells the preacher they can't blank only when the booth hasn't allowed it", async () => {
    localStorage.setItem("hark-remote", JSON.stringify({ key: "k3y", host: null, role: null }))
    await open("/")
    streams[0].write(status(SNAP))
    await flush()
    expect(text()).toContain("Can't blank the room.")

    streams[0].write(status({ ...SNAP, policy: { preacher_heard: false, preacher_blank: true } }))
    await flush()
    expect(text()).toContain("Choose your view")
    expect(text()).not.toContain("Can't blank the room.")
  })

  it("forgets the key when a command comes back 401", async () => {
    answers["/api/v1/control"] = () => Response.json({ error: "wrong_key" }, { status: 401 })
    await ready()
    click('[data-a="next"]')
    await flush()

    expect(stored()).toBeNull()
    expect(text()).toContain("This phone was disconnected from Hark.")
  })
})
