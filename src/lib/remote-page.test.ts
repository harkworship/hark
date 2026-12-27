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
  screen_rev: 0,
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
/** A command the page sent, without the request id it makes up for each. */
function command(r: Request) {
  const sent = JSON.parse(r.body ?? "{}")
  expect(sent.req).toMatch(/^[a-z0-9]{1,24}$/)
  delete sent.req
  return sent
}
/** The request id the page sent with a command. */
const reqOf = (r: Request): string => JSON.parse(r.body ?? "{}").req
/** What the page last said to a screen reader. */
const announced = () => document.getElementById("live")?.textContent ?? ""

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
  it("moves a scanned key out of the address into storage and waits for Hark to name the view", async () => {
    await open("/#key=k3y")

    expect(location.href).not.toContain("k3y")
    expect(location.hash).toBe("")
    expect(stored()).toEqual({ key: "k3y", host: null, role: null })
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe("/api/v1/events")
    expect(requests[0].headers["X-Hark-Key"]).toBe("k3y")
    expect(requests[0].headers["X-Hark-Role"]).toBeUndefined()
    expect(requests[0].headers["X-Hark-Host"]).toBeUndefined()
    expect(text()).toContain("Waiting for Hark")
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
    expect(text()).not.toContain("Connect to Hark")
  })

  it("uses a newly scanned key over the one it kept, and waits for Hark to name the view", async () => {
    localStorage.setItem("hark-remote", JSON.stringify({ key: "old", host: "h", role: "operator" }))
    await open("/#key=new")

    expect(stored()).toEqual({ key: "new", host: null, role: null })
    expect(requests[0].headers["X-Hark-Key"]).toBe("new")
    expect(requests[0].headers["X-Hark-Role"]).toBeUndefined()
    expect(text()).toContain("Waiting for Hark")
  })

  it("shows the code screen with no key, and pairs when six digits are typed", async () => {
    answers["/api/v1/pair"] = () => Response.json({ key: "k3y", host: "h0st", role: "operator" })
    await open("/")
    expect(text()).toContain("Connect to Hark")
    expect(requests).toHaveLength(0)

    await typeCode("48 29-17")

    expect(requests[0]).toMatchObject({
      url: "/api/v1/pair",
      body: JSON.stringify({ code: "482917" }),
    })
    expect(stored()).toEqual({ key: "k3y", host: "h0st", role: "operator" })
    expect(requests[1].url).toBe("/api/v1/events")
    expect(requests[1].headers["X-Hark-Role"]).toBe("operator")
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

  it("doesn't call the code wrong when the relay heard nothing back from Hark", async () => {
    answers["/api/v1/pair"] = () => Response.json({ error: "hark_unreachable" }, { status: 504 })
    await open("/")
    await typeCode("123456")

    expect(text()).toContain("Hark didn't answer. Check the phone's connection and try again.")
    expect(text()).not.toContain("didn't accept")
    expect(stored()).toBeNull()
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

  it("drops a connect that gets no answer for 15 seconds and tries again", async () => {
    answers["/api/v1/events"] = (init) =>
      new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        )
      })
    await open("/")
    const tries = () => requests.filter((r) => r.url === "/api/v1/events").length
    await vi.advanceTimersByTimeAsync(14_000)
    expect(tries()).toBe(1)
    delete answers["/api/v1/events"]
    await vi.advanceTimersByTimeAsync(3_000)
    expect(tries()).toBe(2)
    streams[0].write(status(SNAP))
    await flush()
    expect(text()).toContain("John 3:16")
  })

  it("says Hark isn't connected, not the phone's Wi-Fi, when Hark answers that it is away", async () => {
    answers["/api/v1/events"] = () => Response.json({ error: "hark_offline" }, { status: 503 })
    await open("/")
    await vi.advanceTimersByTimeAsync(20_200)
    expect(text()).toContain("Hark isn't connected")
    expect(text()).toContain("If Hark was restarted, ask the booth for a new code.")
    expect(text()).not.toContain("Wi-Fi")
  })

  it("does not draw a late status from a stream it already replaced", async () => {
    await open("/")
    // The phone kept "preacher", but its key is an Operator key. Hark's word wins and the
    // stream starts again with the right role, dropping the old one.
    streams[0].write(status({ ...SNAP, role: "operator" }))
    await flush()
    expect(streams).toHaveLength(2)
    expect(requests[1].headers["X-Hark-Role"]).toBe("operator")
    expect(stored()).toMatchObject({ role: "operator" })
    streams[1].write(status({ ...SNAP, role: "operator", on_air: false, live: null }))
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
    expect(command(controls()[0])).toEqual({ command: "next" })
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
    expect(command(controls()[0])).toEqual({ command: "show", value: 9 })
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

  it("tells the phone to check the screen when the relay heard nothing back from Hark", async () => {
    answers["/api/v1/control"] = () => Response.json({ error: "hark_unreachable" }, { status: 504 })
    await ready()
    click('[data-a="next"]')
    await flush()
    expect(text()).toContain("No answer from Hark. Check the screen before you try again.")
    expect(text()).not.toContain("couldn't do that")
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

  it("tells the preacher what Next waits for while the words are cleared or the logo is up", async () => {
    await ready({ ...SNAP, cleared: true, logo: false })
    const next = () => root().querySelector<HTMLButtonElement>('[data-a="next"]')!
    expect(next().disabled).toBe(true)
    expect(text()).toContain("Next and Previous wait until the booth brings the words back.")

    const live = { ...SNAP.live, kind: "media", title: "Logo", text: "Church front" }
    streams[0].write(status({ ...SNAP, cleared: false, logo: true, live, next: null }))
    await flush()
    expect(next().disabled).toBe(true)
    expect(text()).toContain("Next and Previous wait until the booth takes the logo down.")
    expect(text()).not.toContain("Nothing more in this item")
    expect(root().querySelector('[data-a="clear"], [data-a="logo"]')).toBeNull()

    streams[0].write(status({ ...SNAP, cleared: false, logo: false }))
    await vi.advanceTimersByTimeAsync(100)
    expect(next().disabled).toBe(false)
    expect(announced()).toBe("Logo down")
  })

  it("says nothing of what comes next while nothing is on screen", async () => {
    await ready({ ...SNAP, on_air: false, live: null, next: null })
    expect(text()).toContain("Nothing on screen.")
    expect(text()).not.toMatch(/up next|nothing after/i)
  })

  it("counts slides in a presentation, and parts in a hymn or a passage", async () => {
    const at = { slide_index: 2, slide_count: 4 }
    await ready({ ...SNAP, live: { ...SNAP.live, kind: "slide", ...at } })
    expect(text()).toContain("Slide 3 of 4")
    for (const kind of ["hymn", "song", "verse"]) {
      streams[0].write(status({ ...SNAP, live: { ...SNAP.live, kind, ...at } }))
      await flush()
      expect(text()).toContain("Part 3 of 4")
      expect(text()).not.toContain("Slide")
    }
  })

  it("speaks of a last slide only when the item on screen has slides", async () => {
    const last = { slide_index: 7, slide_count: 8 }
    await ready({ ...SNAP, next: null, live: { ...SNAP.live, kind: "slide", ...last } })
    expect(text()).toContain("This is the last slide of this item.")
    streams[0].write(status({ ...SNAP, next: null, live: { ...SNAP.live, kind: "hymn", ...last } }))
    await flush()
    expect(text()).toContain("This is the last part of this item.")
    streams[0].write(status({ ...SNAP, next: null, live: { ...SNAP.live, kind: "countdown" } }))
    await flush()
    expect(text()).toContain("Nothing more in this item.")
    expect(text()).not.toContain("last slide")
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

    expect(command(controls()[0])).toEqual({ command: "blank", value: true, screen_rev: 0 })
    expect(text()).toContain("The booth hasn't allowed this from the pulpit.")
  })

  it("sends the screen it saw with an unblank, so Hark can refuse a late one", async () => {
    await ready({
      ...SNAP,
      blanked: true,
      screen_rev: 7,
      policy: { preacher_heard: false, preacher_blank: true },
    })
    click('[data-a="blank"]')
    await flush()
    expect(command(controls()[0])).toEqual({ command: "blank", value: false, screen_rev: 7 })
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

  it("tells two hymns of one name apart by their numbers", async () => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
    const schedule = {
      items: [
        { id: "a", kind: "hymn", title: "Amazing Grace", state: null, number: 108 },
        { id: "b", kind: "hymn", title: "Amazing Grace", state: null, number: 295 },
        { id: "c", kind: "verse", title: "John 3:16", state: null },
      ],
      index: null,
    }
    await ready({ ...SNAP, role: "operator", schedule })
    click('[data-a="sheet"]')
    await flush()
    const facts = () => [...document.querySelectorAll(".item small")].map((e) => e.textContent)
    expect(facts()).toEqual(["Hymn 108", "Hymn 295", "Verse"])

    click('[data-a="sheetx"]')
    click('[data-a="find"]')
    await flush()
    expect(facts()).toEqual(["Hymn 108 · In today's schedule", "Hymn 295 · In today's schedule"])
  })

  it("keeps the schedule's On screen tag off red once it loses touch with Hark", async () => {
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
    expect(root().querySelector(".tag.air")).not.toBeNull()

    answers["/api/v1/events"] = () => Promise.reject(new TypeError("offline"))
    streams[0].close()
    await flush()
    expect(root().querySelector(".tag.air")).toBeNull()
  })

  it("takes its view from Hark when it kept none, and sends that role from then on", async () => {
    localStorage.setItem("hark-remote", JSON.stringify({ key: "k3y", host: null, role: null }))
    await open("/")
    expect(requests[0].headers["X-Hark-Role"]).toBeUndefined()
    streams[0].write(status(SNAP))
    await flush()

    expect(stored()).toMatchObject({ role: "preacher" })
    expect(requests.at(-1)!.headers["X-Hark-Role"]).toBe("preacher")
    expect(text()).toContain("John 3:16")
    click('[data-a="menu"]')
    expect(text()).toContain("This code opens Preacher only.")
    expect(root().querySelector('[data-a="switch"]')).toBeNull()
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

describe("phone page: search", () => {
  const HYMN = {
    id: "sda:108",
    kind: "hymn",
    title: "Amazing Grace",
    detail: "SDA Hymnal 108 · Amazing grace!",
  }
  const SONG = { id: "user:7", kind: "song", title: "Amazing Love", detail: "Song · I'm forgiven" }
  const OP = {
    ...SNAP,
    role: "operator",
    can_show: true,
    preview: { kind: "song", title: "Amazing Grace", text: null, slide_index: 0, slide_count: 5 },
    schedule: {
      items: [
        { id: "s1", kind: "song", title: "Opening hymn", state: "none" },
        { id: "v1", kind: "verse", title: "John 3:16", state: "none" },
      ],
      index: 0,
    },
  }
  const sheet = () => document.getElementById("fnd")
  const field = () => document.getElementById("qi") as HTMLInputElement
  const searches = () => requests.filter((r) => r.url.startsWith("/api/v1/search"))
  const controls = () => requests.filter((r) => r.url === "/api/v1/control")
  const asSearch = (results: object[], extra: object = {}) =>
    Response.json({ results, next: [], ...extra })

  async function opened(snap: object = OP) {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
    await open("/")
    streams[0].write(status(snap))
    await flush()
    click('[data-a="find"]')
  }

  async function type(value: string) {
    field().value = value
    field().dispatchEvent(new Event("input"))
    await flush()
  }

  const settle = () => vi.advanceTimersByTimeAsync(200)

  it("gives the preacher no Search button", async () => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "preacher" }),
    )
    await open("/")
    streams[0].write(status(SNAP))
    await flush()
    expect(root().querySelector('[data-a="find"]')).toBeNull()
    expect(text()).not.toContain("Search")
  })

  it("puts Search beside the schedule for the operator", async () => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
    await open("/")
    streams[0].write(status(OP))
    await flush()
    const dock = root().querySelector(".docks")!
    expect(dock.textContent).toContain("Schedule")
    expect(dock.textContent).toContain("1 of 2")
    expect(dock.textContent).toContain("Search")
  })

  it("opens without focusing the field, and sends one search after typing stops", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN, SONG])
    await opened()
    expect(sheet()).not.toBeNull()
    expect(document.activeElement).not.toBe(field())

    await type("am")
    await type("amazing")
    expect(searches()).toHaveLength(0)
    await settle()

    expect(searches().map((r) => r.url)).toEqual(["/api/v1/search?kind=songs&q=amazing"])
    expect(searches()[0].headers["X-Hark-Role"]).toBe("operator")
    expect(sheet()!.textContent).toContain("2 songs")
    expect(sheet()!.textContent).toContain("SDA Hymnal 108")
  })

  it("puts a tapped result in Preview through its command, and marks it when Hark says so", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN, SONG])
    await opened()
    await type("amazing")
    await settle()

    const rows = () => sheet()!.querySelectorAll<HTMLElement>('[data-a="hit"]')
    expect(rows()[0].classList.contains("prev")).toBe(true)
    expect(rows()[0].textContent).toContain("In Preview")
    expect(rows()[1].classList.contains("prev")).toBe(false)

    rows()[1].click()
    await flush()
    expect(controls().map(command)).toEqual([{ command: "cue_song", value: "user:7" }])
    expect(sheet()).not.toBeNull()

    // Hark took it, but hasn't said yet what came of it.
    await vi.advanceTimersByTimeAsync(100)
    expect(announced()).not.toContain("is in Preview")

    streams[0].write(
      status({
        ...OP,
        preview: { kind: "song", title: "Amazing Love", text: null },
        outcomes: [{ req: reqOf(controls()[0]), why: null }],
      }),
    )
    await vi.advanceTimersByTimeAsync(100)
    expect(announced()).toBe("Amazing Love is in Preview")
    expect(rows()[1].classList.contains("prev")).toBe(true)
    expect(rows()[0].classList.contains("prev")).toBe(false)
  })

  it("shows why Hark didn't put a pick in Preview, and never says it did", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN, SONG])
    await opened()
    await type("amazing")
    await settle()
    sheet()!.querySelectorAll<HTMLElement>('[data-a="hit"]')[1].click()
    await flush()

    const why = "Preview changed while that loaded. Pick it again if you still want it."
    streams[0].write(status({ ...OP, outcomes: [{ req: reqOf(controls()[0]), why }] }))
    await vi.advanceTimersByTimeAsync(100)
    expect(sheet()!.textContent).toContain(why)
    expect(announced()).not.toContain("is in Preview")
  })

  it("says so when Hark never tells it what came of a pick", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN, SONG])
    await opened()
    await type("amazing")
    await settle()
    sheet()!.querySelectorAll<HTMLElement>('[data-a="hit"]')[1].click()
    await flush()

    await vi.advanceTimersByTimeAsync(10_100)
    expect(sheet()!.textContent).toContain(
      "No answer from Hark. Check the screen before you try again.",
    )
    expect(announced()).not.toContain("is in Preview")
  })

  it("marks only the hymn Hark has in Preview when two share a title", async () => {
    const POPULAR = { ...HYMN, id: "popular:14", detail: "Popular Hymns 14 · Amazing grace!" }
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([POPULAR, HYMN])
    await opened({ ...OP, preview: { ...OP.preview, kind: "hymn", song_id: "sda:108" } })
    await type("amazing")
    await settle()

    const rows = sheet()!.querySelectorAll<HTMLElement>('[data-a="hit"]')
    expect(rows[0].classList.contains("prev")).toBe(false)
    expect(rows[1].classList.contains("prev")).toBe(true)
  })

  it("keeps the field and its text when Hark sends a new status", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN])
    await opened()
    const before = field()
    await type("amazing")
    await settle()

    streams[0].write(status({ ...OP, on_air: false }))
    await flush()
    expect(field()).toBe(before)
    expect(field().value).toBe("amazing")
  })

  it("drops an old answer that lands after a newer one", async () => {
    let late!: (r: Response) => void
    answers["/api/v1/search?kind=songs&q=a"] = () => new Promise<Response>((r) => (late = r))
    answers["/api/v1/search?kind=songs&q=ab"] = () => asSearch([SONG])
    await opened()
    await type("a")
    await settle()
    await type("ab")
    await settle()
    expect(sheet()!.textContent).toContain("Amazing Love")

    late(asSearch([HYMN]))
    await flush()
    expect(sheet()!.textContent).toContain("Amazing Love")
    expect(sheet()!.textContent).not.toContain("SDA Hymnal 108")
  })

  it("says nothing matched only when the search worked", async () => {
    answers["/api/v1/search?kind=songs&q=xyz"] = () => asSearch([])
    await opened()
    await type("xyz")
    await settle()

    expect(sheet()!.textContent).toContain("No songs match “xyz”.")
    expect(sheet()!.textContent).not.toContain("Search didn't work.")
  })

  it("says the search failed, never nothing found, and tries again on request", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () =>
      Response.json({ error: "search_failed" }, { status: 500 })
    await opened()
    await type("amazing")
    await settle()

    expect(sheet()!.textContent).toContain("Search didn't work.")
    expect(sheet()!.textContent).toContain("Try again")
    expect(sheet()!.textContent).not.toContain("No songs match")

    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN])
    sheet()!.querySelector<HTMLElement>('[data-a="fretry"]')!.click()
    await flush()
    expect(searches()).toHaveLength(2)
    expect(sheet()!.textContent).toContain("1 song")
    expect(sheet()!.textContent).not.toContain("Search didn't work.")
  })

  it("gives up on a search that Hark never answers", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = (init) =>
      new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError"))),
      )
    await opened()
    await type("amazing")
    await settle()
    expect(sheet()!.textContent).toContain("Searching")

    await vi.advanceTimersByTimeAsync(10_000)
    expect(sheet()!.textContent).toContain("Search didn't work.")
    expect(sheet()!.textContent).toContain("Hark didn't answer.")
  })

  it("reads the Bible tab as a verse with the verses after it", async () => {
    answers["/api/v1/search?kind=bible&q=john%203%3A16"] = () =>
      asSearch(
        [
          {
            id: "1:43:3:16",
            kind: "verse",
            title: "John 3:16",
            detail: "Scripture · KJV",
            text: "For God so loved",
          },
        ],
        {
          version: "KJV",
          next: [
            {
              id: "1:43:3:17",
              kind: "verse",
              title: "John 3:17",
              detail: "Scripture · KJV",
              text: "For God sent not",
            },
          ],
        },
      )
    await opened()
    sheet()!.querySelector<HTMLElement>("#t-bible")!.click()
    await type("john 3:16")
    await settle()

    const t = sheet()!.textContent!
    expect(t).toContain("Bible version: KJV")
    expect(t).toContain("For God so loved")
    expect(t).toContain("Next verses")
    expect(t).toContain("John 3:17")
    sheet()!.querySelectorAll<HTMLElement>('[data-a="hit"]')[1].click()
    await flush()
    expect(command(controls()[0])).toEqual({ command: "cue_verse", value: "1:43:3:17" })
  })

  it("dims results and sends nothing while the screen is blanked", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN, SONG])
    await opened({ ...OP, blanked: true })
    await type("amazing")
    await settle()

    expect(sheet()!.textContent).toContain("Items wait while the screen is blanked.")
    const rows = sheet()!.querySelectorAll<HTMLButtonElement>('[data-a="hit"]')
    expect([...rows].every((r) => r.disabled)).toBe(true)
    rows[1].click()
    await flush()
    expect(controls()).toHaveLength(0)
  })

  it("shows why Hark refused a tap, inside the sheet", async () => {
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([SONG])
    answers["/api/v1/control"] = () => Response.json({ error: "gate_closed" }, { status: 503 })
    await opened()
    await type("amazing")
    await settle()
    sheet()!.querySelector<HTMLElement>('[data-a="hit"]')!.click()
    await flush()

    expect(sheet()!.textContent).toContain("Hark isn't connected.")
  })

  it("shows what is in today's schedule when the field is empty, and cues it by its schedule id", async () => {
    await opened()
    expect(sheet()!.textContent).toContain("Recent")
    expect(sheet()!.textContent).toContain("Opening hymn")
    expect(sheet()!.textContent).not.toContain("John 3:16")

    sheet()!.querySelector<HTMLElement>('[data-a="hit"]')!.click()
    await flush()
    expect(command(controls()[0])).toEqual({ command: "cue_item", value: "s1" })
  })

  it("keeps two hymns of one name in Recent, picked here or in the schedule", async () => {
    const other = { ...HYMN, id: "sda:109", detail: "SDA Hymnal 109 · Amazing grace, how" }
    answers["/api/v1/search?kind=songs&q=amazing"] = () => asSearch([HYMN, other])
    const row = (id: string, number: number) => ({
      id,
      kind: "hymn",
      title: HYMN.title,
      number,
      state: "none",
    })
    const items = [row("a", 108), row("b", 109), row("c", 110)]
    await opened({ ...OP, schedule: { items, index: 0 } })
    await type("amazing")
    await settle()
    const rows = () => [...sheet()!.querySelectorAll<HTMLElement>('[data-a="hit"]')]
    const facts = () => rows().map((r) => r.querySelector("small")!.textContent)
    for (const pick of [0, 1]) {
      rows()[pick].click()
      await flush()
      const outcomes = [{ req: reqOf(controls().at(-1)!), why: null }]
      streams[0].write(status({ ...OP, schedule: { items, index: 0 }, outcomes }))
      await vi.advanceTimersByTimeAsync(100)
    }
    sheet()!.querySelector<HTMLElement>('[data-a="fclr"]')!.click()

    // Both picked, newest first, then the one of the schedule not picked yet.
    expect(facts()).toEqual([other.detail, HYMN.detail, "Hymn 110 · In today's schedule"])
  })

  it("says what to type when there is nothing recent, and closes on Escape", async () => {
    await opened({ ...OP, schedule: null })
    expect(sheet()!.textContent).toContain("Type a song title")

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    expect(sheet()).toBeNull()
    expect((root() as HTMLElement & { inert: boolean }).inert).toBe(false)
  })
})

describe("phone page: Blank, Clear and Logo for the operator", () => {
  const OP = { ...SNAP, role: "operator", cleared: false, logo: false, screen_rev: 4 }
  async function operator(snap: object = OP) {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
    await open("/")
    streams[0].write(status(snap))
    await flush()
  }
  const button = (name: string) =>
    root().querySelector<HTMLButtonElement>(`.dock [data-a="${name}"]`)!
  const sent = () => requests.filter((r) => r.url === "/api/v1/control").map(command)
  const press = (key: string) => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
  }

  it("sends each with the screen it saw", async () => {
    await operator()
    for (const name of ["clear", "logo"]) {
      click(`[data-a="${name}"]`)
      await flush()
    }
    expect(sent()).toEqual([
      { command: "clear", value: true, screen_rev: 4 },
      { command: "logo", value: true, screen_rev: 4 },
    ])
  })

  it.each([
    ["blank", "blanked", "Tap Blank to bring it back."],
    ["clear", "cleared", "Tap Clear to bring them back."],
    ["logo", "logo", "Tap Logo to take it down."],
  ])(
    "makes %s white while in use, never red, and takes it off again",
    async (name, field, hint) => {
      await operator({ ...OP, [field]: true })
      const on = [...root().querySelectorAll<HTMLElement>(".dock .cv.sel")]
      expect(on.map((b) => b.dataset.a)).toEqual([name])
      expect(on[0].getAttribute("aria-pressed")).toBe("true")
      expect(button("next").disabled && button("prev").disabled).toBe(true)
      expect(text()).toContain(hint)
      click(`[data-a="${name}"]`)
      await flush()
      expect(sent()).toEqual([{ command: name, value: false, screen_rev: 4 }])
    },
  )

  it("answers C and L, and keeps the arrows still while the words are off", async () => {
    await operator({ ...OP, cleared: true })
    press("ArrowRight")
    press("c")
    press("l")
    await flush()
    expect(sent().map((c) => [c.command, c.value])).toEqual([
      ["clear", false],
      ["logo", true],
    ])
  })

  it("says Hark's reason when there is no logo", async () => {
    await operator()
    click('[data-a="logo"]')
    await flush()
    const why = "No logo chosen yet. Choose one on the computer."
    const req = reqOf(requests.at(-1)!)
    streams[0].write(status({ ...OP, outcomes: [{ req, why }] }))
    await flush()
    expect(text()).toContain(why)
  })

  it("offers only Blank to a Hark from before Clear and Logo", async () => {
    await operator({ ...SNAP, role: "operator" })
    expect(root().querySelector('[data-a="clear"], [data-a="logo"]')).toBeNull()
    expect(button("blank").textContent).toBe("Blank screen")
    press("c")
    press("l")
    await flush()
    expect(sent()).toEqual([])
  })
})

describe("phone page: a video on screen", () => {
  const clip = (video: object) => ({
    ...SNAP,
    role: "operator",
    live: {
      kind: "media",
      title: "Choir anthem",
      text: null,
      slide_index: null,
      slide_count: null,
      video,
    },
  })

  beforeEach(() => {
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
  })

  it("counts the time on by itself while the clip plays, and stops at its end", async () => {
    await open("/")
    streams[0].write(status(clip({ pos: 134, dur: 136, playing: true })))
    await flush()
    expect(text()).toContain("2:14 / 2:16")

    await vi.advanceTimersByTimeAsync(1_000)
    expect(text()).toContain("2:15 / 2:16")
    await vi.advanceTimersByTimeAsync(5_000)
    expect(text()).toContain("2:16 / 2:16")
    expect(requests).toHaveLength(1)
  })

  it("holds the time while the clip is paused", async () => {
    await open("/")
    streams[0].write(status(clip({ pos: 61, dur: 270, playing: false })))
    await flush()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(text()).toContain("1:01 / 4:30")
  })

  it("stops counting where Hark was last heard when the stream drops", async () => {
    await open("/")
    streams[0].write(status(clip({ pos: 10, dur: 270, playing: true })))
    await flush()
    await vi.advanceTimersByTimeAsync(2_000)
    answers["/api/v1/events"] = () => Promise.reject(new TypeError("offline"))
    streams[0].close()
    await flush()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(text()).toContain("0:12 / 4:30")
  })

  it("stops showing red On air once it loses touch with Hark", async () => {
    await open("/")
    streams[0].write(status(clip({ pos: 10, dur: 270, playing: true })))
    await flush()
    expect(document.querySelector(".pill.air")).not.toBeNull()
    answers["/api/v1/events"] = () => Promise.reject(new TypeError("offline"))
    streams[0].close()
    await flush()
    expect(document.querySelector(".pill.air")).toBeNull()
    expect(text()).toContain("Was on air")
  })
})

describe("phone page: the live picture", () => {
  /** Hark's word of a picture, and the screen_rev it was taken at. */
  const picture = (seq: number, state = "ok", rev = 0) =>
    `event: picture\ndata: ${JSON.stringify(state === "ok" ? { seq, state, rev } : { seq, state })}\n\n`
  /** The JPEG Hark answers with, and the screen it shows. */
  const jpeg = (seq: number, rev = 0, body = "jpeg") =>
    new Response(body, {
      headers: { "X-Hark-Picture": String(seq), "X-Hark-Picture-Rev": String(rev) },
    })
  const fetched = () => requests.filter((r) => r.url === "/api/v1/picture")
  const shown = () => document.querySelector("img.pimg")

  async function as(role: string) {
    localStorage.setItem("hark-remote", JSON.stringify({ key: "k3y", host: null, role }))
    answers["/api/v1/picture"] = () => jpeg(1)
    await open("/")
    streams[0].write(status({ ...SNAP, role }))
    await flush()
  }

  it("fetches the picture once when Hark says there is a new one, and never polls", async () => {
    await as("operator")
    streams[0].write(picture(1))
    await flush()
    expect(fetched()).toHaveLength(1)
    expect(fetched()[0].headers["X-Hark-Key"]).toBe("k3y")

    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetched()).toHaveLength(1)
  })

  it("never fetches a picture for a preacher", async () => {
    await as("preacher")
    streams[0].write(picture(1))
    await flush()
    expect(fetched()).toHaveLength(0)
  })

  /** Pictures that load, as a phone's browser would, so the page shows them. */
  function loadable() {
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null
        set src(_: string) {
          setTimeout(() => this.onload?.(), 0)
        }
      },
    )
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:picture")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
  }

  it("tries a picture that won't load twice more, then marks the old one with its time", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".pic img.pimg")).not.toBeNull()
    expect(document.querySelector(".pic.stale")).toBeNull()

    answers["/api/v1/picture"] = () => new Response(null, { status: 500 })
    streams[0].write(picture(2))
    await vi.advanceTimersByTimeAsync(2_500)
    expect(fetched()).toHaveLength(4)
    expect(document.querySelector(".pic.stale")).not.toBeNull()
    expect(text()).toContain("Last picture")

    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetched()).toHaveLength(4)

    answers["/api/v1/picture"] = () => jpeg(3)
    streams[0].write(picture(3))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".pic.stale")).toBeNull()
  })

  it("marks the picture as old when fetches keep failing while the screen keeps changing", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".pic.air")).not.toBeNull()

    // Each failed fetch has a newer frame queued behind it, so none is retried.
    answers["/api/v1/picture"] = () =>
      new Promise((done) => setTimeout(() => done(new Response(null, { status: 500 })), 300))
    for (let seq = 2; seq <= 5; seq++) {
      streams[0].write(picture(seq))
      await vi.advanceTimersByTimeAsync(200)
    }
    await vi.advanceTimersByTimeAsync(400)
    expect(document.querySelector(".pic.stale")).not.toBeNull()
    expect(text()).toContain("Last picture")
  })

  it("keeps the newer picture when an older one finishes decoding last", async () => {
    // The first picture takes longer to decode than the one fetched after it.
    const waits = [500, 10]
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null
        set src(_: string) {
          setTimeout(() => this.onload?.(), waits.shift() ?? 0)
        }
      },
    )
    let made = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:p${++made}`)
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    await as("operator")
    answers["/api/v1/picture"] = () => jpeg(made + 1)
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(5)
    streams[0].write(picture(2))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(made).toBe(2)
    expect(document.querySelector<HTMLImageElement>(".pic img.pimg")?.getAttribute("src")).toBe(
      "blob:p2",
    )
    expect(revoked).toHaveBeenCalledWith("blob:p1")
  })

  it("drops the red outline from the picture once it loses touch with Hark", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".pic.air")).not.toBeNull()

    answers["/api/v1/events"] = () => Promise.reject(new TypeError("offline"))
    streams[0].close()
    await flush()
    expect(document.querySelector(".pic.air")).toBeNull()
    expect(document.querySelector(".pic.stale")).not.toBeNull()
  })

  it("says the main screen is closed and keeps the words", async () => {
    await as("operator")
    streams[0].write(picture(0, "closed"))
    await flush()
    expect(text()).toContain("No picture. The main screen is closed in Hark.")
    expect(text()).toContain("John 3:16")
    expect(fetched()).toHaveLength(0)
  })

  it("shows no red while the main screen is closed", async () => {
    await as("operator")
    const schedule = {
      items: [{ id: "a", kind: "song", title: "Opening", state: "on_screen" }],
      index: 0,
    }
    streams[0].write(status({ ...SNAP, role: "operator", schedule }))
    streams[0].write(picture(0, "closed"))
    await flush()
    click('[data-a="sheet"]')
    await flush()
    expect(text()).toContain("Main screen closed")
    expect(root().querySelector(".card .hd i")).toBeNull()
    expect(root().querySelector(".tag.air")).toBeNull()
    expect(root().querySelector(".pill.air")).toBeNull()
    expect(text()).toContain("On screen")
  })

  it("shows a preacher no red while the main screen is closed", async () => {
    await as("preacher")
    streams[0].write(status({ ...SNAP, screen_closed: true }))
    await flush()
    expect(text()).toContain("Main screen closed")
    expect(root().querySelector(".pill.air")).toBeNull()
    expect(root().querySelector(".card .hd i")).toBeNull()
    expect(text()).toContain("John 3:16")
  })

  it("shows the held item's words behind Blank, not a picture that may be another slide", async () => {
    // John 3:16's picture is slow, so it finishes loading after John 3:17 goes up.
    const waits = [1_500]
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null
        set src(_: string) {
          setTimeout(() => this.onload?.(), waits.shift() ?? 0)
        }
      },
    )
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:picture")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    await as("operator")
    answers["/api/v1/picture"] = () => jpeg(1, 1)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 1 }))
    streams[0].write(picture(1, "ok", 1))
    await vi.advanceTimersByTimeAsync(100)
    const next = { ...SNAP.next, text: "For God sent not his Son" }
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, live: next }))
    await vi.advanceTimersByTimeAsync(2_200)
    expect(shown()).toBeNull()
    streams[0].write(
      status({ ...SNAP, role: "operator", screen_rev: 3, live: next, blanked: true }),
    )
    await flush()
    expect(document.querySelector("img.pimg")).toBeNull()
    expect(text()).toContain("held behind Blank")
    expect(text()).toContain("John 3:17")

    // Hark's picture from before Blank, told again, is not taken after it.
    const before = fetched().length
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 4, live: next }))
    streams[0].write(picture(1, "ok", 1))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetched()).toHaveLength(before)
    expect(document.querySelector("img.pimg")).toBeNull()
    // The first frame Hark takes after Blank is.
    answers["/api/v1/picture"] = () => jpeg(2, 4)
    streams[0].write(picture(2, "ok", 4))
    await vi.advanceTimersByTimeAsync(100)
    expect(fetched()).toHaveLength(before + 1)
    expect(document.querySelector(".pic.air img.pimg")).not.toBeNull()
  })

  it("fetches nothing during Blank, so its black frame can't come back after it", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, blanked: true }))
    await flush()
    const before = fetched().length
    answers["/api/v1/picture"] = () => jpeg(2, 2, "black")
    streams[0].write(picture(2, "ok", 2))
    await vi.advanceTimersByTimeAsync(100)
    expect(fetched()).toHaveLength(before)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 3 }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetched()).toHaveLength(before)
    expect(document.querySelector("img.pimg")).toBeNull()
    expect(text()).toContain("John 3:16")
  })

  it("drops a picture older than the unblank even when it arrives after it", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(5))
    await vi.advanceTimersByTimeAsync(10)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, blanked: true }))
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 3 }))
    await flush()
    // Told of a new one, but the fetch answers with the picture from before Blank.
    answers["/api/v1/picture"] = () => jpeg(5, 0)
    streams[0].write(picture(6, "ok", 3))
    await vi.advanceTimersByTimeAsync(100)
    expect(fetched().at(-1)).toBeDefined()
    await vi.advanceTimersByTimeAsync(100)
    expect(document.querySelector("img.pimg")).toBeNull()
  })

  it("keeps full screen open behind Blank, with the held words and no picture", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    click('[data-a="full"]')
    await flush()
    expect(document.querySelector(".full img.pimg")).not.toBeNull()
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, blanked: true }))
    await flush()
    expect(document.querySelector(".full")).not.toBeNull()
    expect(document.querySelector(".full img")).toBeNull()
    expect(document.querySelector(".full .wd")?.textContent).toContain("Held behind Blank")
    expect(document.querySelector(".full .wd")?.textContent).toContain("John 3:16")
    // After Blank, until Hark's new picture comes, the words show, not an empty box.
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 3 }))
    await flush()
    expect(document.querySelector(".full img")).toBeNull()
    expect(document.querySelector(".full .wd")?.textContent).toContain("John 3:16")
    expect(document.querySelector(".full .wd")?.textContent).not.toContain("Blank")
    answers["/api/v1/picture"] = () => jpeg(2, 3)
    streams[0].write(picture(2, "ok", 3))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".full .pic.air img.pimg")).not.toBeNull()
  })

  it("drops the last item's picture the moment Show puts up the next", async () => {
    loadable()
    await as("operator")
    answers["/api/v1/picture"] = () => jpeg(1, 1)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 1 }))
    streams[0].write(picture(1, "ok", 1))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".pic.air img.pimg")).not.toBeNull()

    const next = { ...SNAP.next, text: "For God sent not his Son" }
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, live: next }))
    await flush()
    expect(shown()).toBeNull()
    expect(text()).toContain("John 3:17")
    expect(text()).toContain("For God sent not his Son")

    // Hark's old picture, fetched late or told again, is of John 3:16.
    streams[0].write(picture(1, "ok", 1))
    await vi.advanceTimersByTimeAsync(10)
    expect(shown()).toBeNull()
    // John 3:17's own picture shows.
    answers["/api/v1/picture"] = () => jpeg(2, 2)
    streams[0].write(picture(2, "ok", 2))
    await vi.advanceTimersByTimeAsync(10)
    expect(document.querySelector(".pic.air img.pimg")).not.toBeNull()
  })

  it("never shows a phone that joins a picture Hark kept from an earlier screen", async () => {
    loadable()
    // Hark still has the picture from before a Blank, taken at screen 1. The screen is at 4.
    localStorage.setItem(
      "hark-remote",
      JSON.stringify({ key: "k3y", host: null, role: "operator" }),
    )
    answers["/api/v1/picture"] = () => jpeg(1, 1)
    await open("/")
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 4 }))
    streams[0].write(picture(1, "ok", 1))
    await vi.advanceTimersByTimeAsync(10)
    expect(fetched()).toHaveLength(0)
    expect(shown()).toBeNull()
    expect(text()).toContain("John 3:16")
  })

  it("forgets the picture on a reconnect, so a missed Blank can't leave it up", async () => {
    loadable()
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(shown()).not.toBeNull()
    // The stream drops through a Blank and an unblank.
    streams[0].close()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(streams).toHaveLength(2)
    streams[1].write(status({ ...SNAP, role: "operator", screen_rev: 2 }))
    streams[1].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(shown()).toBeNull()
    expect(text()).toContain("John 3:16")
    // Hark restarted with the screen at 0 again: its first picture is fetched and shown.
    streams[1].close()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(streams).toHaveLength(3)
    streams[2].write(status({ ...SNAP, role: "operator", screen_rev: 0 }))
    answers["/api/v1/picture"] = () => jpeg(1, 0)
    streams[2].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(shown()).not.toBeNull()
  })

  it("doesn't let a retry from before Blank fetch during it", async () => {
    loadable()
    await as("operator")
    answers["/api/v1/picture"] = () => new Response(null, { status: 500 })
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(10)
    const before = fetched().length
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, blanked: true }))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetched()).toHaveLength(before)
  })

  it("drops a picture still loading when Blank comes", async () => {
    const waits = [1_000]
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null
        set src(_: string) {
          setTimeout(() => this.onload?.(), waits.shift() ?? 0)
        }
      },
    )
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:picture")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    await as("operator")
    streams[0].write(picture(1))
    await vi.advanceTimersByTimeAsync(100)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, blanked: true }))
    await flush()
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 3 }))
    await vi.advanceTimersByTimeAsync(1_000)
    // It was fetched before Blank, so it isn't shown after it either.
    expect(document.querySelector("img.pimg")).toBeNull()
  })

  it("doesn't announce On air while the main screen is closed", async () => {
    await as("preacher")
    streams[0].write(status({ ...SNAP, on_air: false, screen_closed: true }))
    await flush()
    streams[0].write(status({ ...SNAP, on_air: true, screen_closed: true }))
    await vi.advanceTimersByTimeAsync(100)
    expect(announced()).toBe("Off air")
  })

  it("shows the held item's words when Blank comes before its picture", async () => {
    loadable()
    await as("operator")
    answers["/api/v1/picture"] = () => jpeg(1, 1)
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 1 }))
    streams[0].write(picture(1, "ok", 1))
    await vi.advanceTimersByTimeAsync(2_500)
    expect(shown()).not.toBeNull()
    // Next, then Blank before John 3:17's picture arrives. The picture is still John 3:16.
    const next = { ...SNAP.next, text: "For God sent not his Son" }
    streams[0].write(status({ ...SNAP, role: "operator", screen_rev: 2, live: next }))
    await vi.advanceTimersByTimeAsync(300)
    streams[0].write(
      status({ ...SNAP, role: "operator", screen_rev: 3, live: next, blanked: true }),
    )
    await flush()
    expect(document.querySelector("img.pimg")).toBeNull()
    expect(text()).toContain("held behind Blank")
    expect(text()).toContain("John 3:17")
    // What comes in during the blank is the black screen, so it isn't held either.
    answers["/api/v1/picture"] = () => jpeg(2, 3, "black")
    streams[0].write(picture(2, "ok", 3))
    await vi.advanceTimersByTimeAsync(100)
    expect(document.querySelector("img.pimg")).toBeNull()
  })
})

describe("phone page: Sermon", () => {
  const OP = { ...SNAP, role: "operator" }
  const sermon = (over: object = {}) => ({
    on: false,
    hearing: false,
    after_end: "timer",
    ...over,
  })
  const chip = () => root().querySelector<HTMLElement>('[data-a="sermon"]')
  const sheet = () => root().querySelector<HTMLElement>(".es")
  const controls = () => requests.filter((r) => r.url === "/api/v1/control")
  const banner = () => root().querySelector<HTMLElement>(".sb")

  async function as(role: string, snap: object) {
    localStorage.setItem("hark-remote", JSON.stringify({ key: "k3y", host: null, role }))
    await open("/")
    streams[0].write(status({ ...snap, role }))
    await flush()
  }

  it("shows no chip, banner or End sheet when Hark sends no Sermon block", async () => {
    await as("operator", OP)
    expect(chip()).toBeNull()
    expect(banner()).toBeNull()
    expect(root().querySelector(".meta")!.textContent).toBe("Operator")
  })

  it("gives the chip its place and lets the role word step aside, keeping the dot", async () => {
    await as("operator", { ...OP, sermon: sermon() })
    expect(chip()!.textContent).toBe("Sermon")
    const meta = root().querySelector(".meta")!
    expect(meta.querySelector(".dot")).not.toBeNull()
    expect(meta.querySelector(".sr")!.textContent).toBe("Operator")
  })

  it("never shows a preacher the chip, even if a block arrives", async () => {
    await as("preacher", { ...SNAP, sermon: sermon({ on: true, hearing: true }) })
    expect(chip()).toBeNull()
    expect(banner()).toBeNull()
  })

  it("draws Glacier while hearing, white while on and not hearing, plain while off", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ on: true, hearing: true, timer: { elapsed: 2050, running: true } }),
    })
    expect(chip()!.className).toBe("sc hear")
    expect(chip()!.textContent).toBe("Sermon34:10")
    streams[0].write(
      status({
        ...OP,
        sermon: sermon({ on: true, hearing: false, timer: { elapsed: 2050, running: true } }),
      }),
    )
    await flush()
    expect(chip()!.className).toBe("sc on")
    streams[0].write(status({ ...OP, sermon: sermon() }))
    await flush()
    expect(chip()!.className).toBe("sc")
  })

  it("counts the time on itself between statuses and stops when out of touch", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ on: true, hearing: true, timer: { elapsed: 3599, running: true } }),
    })
    expect(chip()!.textContent).toBe("Sermon59:59")
    await vi.advanceTimersByTimeAsync(2000)
    expect(chip()!.textContent).toBe("Sermon1:00:01")
  })

  it("holds the time still when the timer isn't running", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ on: true, timer: { elapsed: 60, running: false } }),
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(chip()!.textContent).toBe("Sermon1:00")
  })

  it("starts Sermon from the chip when it is off", async () => {
    await as("operator", { ...OP, sermon: sermon() })
    chip()!.click()
    await flush()
    expect(controls().map(command)).toEqual([{ command: "sermon_start" }])
  })

  it("says Resume sermon for the ten minutes after End and sends a resume", async () => {
    await as("operator", { ...OP, sermon: sermon({ resume: { minutes: 34 } }) })
    expect(chip()!.textContent).toBe("Resume sermon")
    chip()!.click()
    await flush()
    expect(controls().map(command)).toEqual([{ command: "sermon_resume" }])
  })

  it("opens the End sheet above the controls without a backdrop or dimming", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({
        on: true,
        hearing: true,
        timer: { elapsed: 2050, running: true },
        after_end: "save",
      }),
    })
    chip()!.click()
    await flush()
    expect(controls()).toHaveLength(0)
    const s = sheet()!
    expect(s.parentElement!.className).toBe("dock")
    expect(s.textContent).toContain("End the sermon?")
    expect(s.textContent).toContain("34 minutes in. Hark writes the summary and saves it.")
    expect(s.textContent).toContain("You can resume within 10 minutes.")
    expect(s.querySelector(".btn.gr")!.textContent).toBe("End sermon")
    expect(s.querySelector(".btn.go")).toBeNull()
    expect(root().querySelector(".back")).toBeNull()
    expect(root().querySelector(".scroll")!.className).toBe("scroll")
    expect(root().querySelector(".pill.air")).not.toBeNull()
    // Show stays live behind it.
    expect(root().querySelector<HTMLButtonElement>('[data-a="show"]')).not.toBeNull()
  })

  it("words the End sheet for summaries off and for saving on the computer", async () => {
    const on = { on: true, timer: { elapsed: 60, running: true } }
    await as("operator", { ...OP, sermon: sermon({ ...on, after_end: "timer" }) })
    chip()!.click()
    await flush()
    expect(sheet()!.textContent).toContain(
      "1 minute in. Summaries are off, so this only ends the timer.",
    )
    streams[0].write(status({ ...OP, sermon: sermon({ ...on, after_end: "ask" }) }))
    await flush()
    expect(sheet()!.textContent).toContain("Hark writes the summary. Save it on the computer.")
  })

  it("closes the sheet with Keep going, a tap outside, Escape and a press on the chip", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ on: true, timer: { elapsed: 600, running: true } }),
    })
    for (const close of [
      () => click('[data-a="endx"]'),
      () => document.body.click(),
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
      () => chip()!.click(),
    ]) {
      chip()!.click()
      await flush()
      expect(sheet()).not.toBeNull()
      close()
      await flush()
      expect(sheet()).toBeNull()
    }
    expect(controls()).toHaveLength(0)
  })

  it("sends End only from the End sermon button and closes the sheet once Hark has done it", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ on: true, timer: { elapsed: 600, running: true } }),
    })
    chip()!.click()
    await flush()
    click('[data-a="endgo"]')
    await flush()
    expect(controls().map(command)).toEqual([{ command: "sermon_end" }])
    expect(sheet()).not.toBeNull()
    streams[0].write(
      status({ ...OP, sermon: sermon(), outcomes: [{ req: reqOf(controls()[0]), why: null }] }),
    )
    await flush()
    expect(sheet()).toBeNull()
    expect(chip()!.textContent).toBe("Sermon")
  })

  it("drops the sheet when the sermon ends on the computer", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ on: true, timer: { elapsed: 600, running: true } }),
    })
    chip()!.click()
    await flush()
    streams[0].write(status({ ...OP, sermon: sermon({ resume: { minutes: 10 } }) }))
    await flush()
    expect(sheet()).toBeNull()
    streams[0].write(
      status({ ...OP, sermon: sermon({ on: true, timer: { elapsed: 5, running: true } }) }),
    )
    await flush()
    expect(sheet()).toBeNull()
  })

  it("lets Show and Blank work while the sheet is open", async () => {
    await as("operator", {
      ...OP,
      can_show: true,
      preview: { kind: "verse", title: "John 3:17", text: null },
      sermon: sermon({ on: true, timer: { elapsed: 600, running: true } }),
    })
    chip()!.click()
    await flush()
    click('[data-a="blank"]')
    await flush()
    expect(controls().map(command)).toEqual([{ command: "blank", value: true, screen_rev: 0 }])
  })

  it("shows a problem banner with an amber dot and no close button", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({
        on: true,
        timer: { elapsed: 600, running: true },
        banner: {
          title: "Hark can't hear the sermon",
          detail: "Mic disconnected on the computer. Fix the mic on the computer.",
          tone: "problem",
        },
      }),
    })
    expect(banner()!.className).toBe("sb problem")
    expect(banner()!.textContent).toContain("Hark can't hear the sermon")
    expect(banner()!.querySelector("button")).toBeNull()
    await vi.advanceTimersByTimeAsync(100)
    expect(announced()).toContain("Hark can't hear the sermon")
  })

  it("shows an ask or news banner with a grey dot, and takes it away when it goes", async () => {
    const info = { title: "Sign in on the computer for a summary", detail: null, tone: "info" }
    await as("operator", { ...OP, sermon: sermon({ on: true, banner: info }) })
    expect(banner()!.className).toBe("sb")
    streams[0].write(status({ ...OP, sermon: sermon({ on: true }) }))
    await flush()
    expect(banner()).toBeNull()
  })

  it("keeps Show, Blank and the screen controls under the banner at the bottom", async () => {
    await as("operator", {
      ...OP,
      sermon: sermon({ banner: { title: "Sermon didn't start", detail: "x", tone: "problem" } }),
    })
    const kids = [...root().children].map((c) => c.className.split(" ")[0])
    expect(kids.indexOf("sb")).toBeLessThan(kids.indexOf("scroll"))
    expect(kids.at(-1)).toBe("dock")
    expect(root().querySelector(".dock")!.querySelector('[data-a="show"]')).not.toBeNull()
  })
})
