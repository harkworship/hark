import { describe, expect, it } from "vitest"
import { screenRows, screenSummary, type StatusInput } from "./screen-status"

const base: StatusInput = {
  main: { open: false, lost: null, onAir: false, blanked: false, display: null },
  stage: { open: false, lost: null, message: false, display: null },
  ndi: {
    enabled: false,
    sourceName: "Hark (Audience)",
    feed: { on: false, unknown: false, error: null, busy: false },
  },
}
type Patch = {
  main?: Partial<StatusInput["main"]>
  stage?: Partial<StatusInput["stage"]>
  ndi?: Partial<Omit<StatusInput["ndi"], "feed">> & { feed?: Partial<StatusInput["ndi"]["feed"]> }
}
const rows = (patch: Patch) =>
  screenRows({
    main: { ...base.main, ...patch.main },
    stage: { ...base.stage, ...patch.stage },
    ndi: { ...base.ndi, ...patch.ndi, feed: { ...base.ndi.feed, ...patch.ndi?.feed } },
  })

describe("Main", () => {
  it.each([
    ["off", {}, { on: false, dot: "off", status: "Off", problem: false }],
    [
      "on, nothing showing",
      { open: true, display: "Epson" },
      { on: true, dot: "on", status: "On · Epson", problem: false },
    ],
    [
      "on air",
      { open: true, onAir: true, display: "Epson" },
      { on: true, dot: "live", status: "On air · Epson", problem: false },
    ],
    [
      "blanked",
      { open: true, blanked: true, display: "Epson" },
      { on: true, dot: "on", status: "Blanked · Epson", problem: false },
    ],
    [
      "on with no display name",
      { open: true },
      { on: true, dot: "on", status: "On", problem: false },
    ],
    [
      "lost, which stays on",
      { open: true, lost: "Epson", onAir: true },
      { on: true, dot: "warn", status: "Waiting for Epson", problem: true },
    ],
    [
      "lost while closed",
      { lost: "Epson" },
      { on: true, dot: "warn", status: "Waiting for Epson", problem: true },
    ],
  ])("%s", (_name, main, want) => {
    expect(rows({ main })[0]).toMatchObject({ screen: "main", ...want })
  })

  it("never marks a closed screen red", () => {
    expect(rows({ main: { onAir: true } })[0].dot).toBe("off")
  })

  it("keeps why the display watch lost it", () => {
    expect(rows({ main: { open: true, lost: "Epson", lostWhy: "unconfirmed" } })[0]).toMatchObject({
      lost: "Epson",
      lostWhy: "unconfirmed",
      problem: true,
    })
  })

  it.each(["unconfirmed", "unsure"] as const)(
    "waits for no display that may be there (%s)",
    (lostWhy) => {
      const lost = { open: true, lost: "Epson", lostWhy }
      expect(rows({ main: lost })[0].status).toBe("Check Epson")
      expect(rows({ stage: lost })[1].status).toBe("Check Epson")
    },
  )
})

describe("Stage", () => {
  it.each([
    ["off", {}, { on: false, dot: "off", status: "Off", problem: false }],
    [
      "on",
      { open: true, display: "Samsung TV" },
      { on: true, dot: "on", status: "On · Samsung TV", problem: false },
    ],
    [
      "with a message",
      { open: true, message: true },
      { on: true, dot: "on", status: "On · Message showing", problem: false },
    ],
    [
      "lost",
      { open: true, lost: "Samsung TV" },
      { on: true, dot: "warn", status: "Waiting for Samsung TV", problem: true },
    ],
  ])("%s", (_name, stage, want) => {
    expect(rows({ stage })[1]).toMatchObject({ screen: "stage", ...want })
  })
})

describe("NDI", () => {
  it.each([
    ["off", {}, { on: false, dot: "off", status: "Off · Hark (Audience)", problem: false }],
    [
      "sending",
      { enabled: true, feed: { on: true } },
      { on: true, dot: "on", status: "Sending as Hark (Audience)", problem: false },
    ],
    [
      "starting",
      { enabled: true, feed: { busy: true } },
      { on: true, dot: "on", status: "Starting", problem: false },
    ],
    [
      "stopping",
      { enabled: false, feed: { on: true } },
      { on: false, dot: "on", status: "Stopping", problem: false },
    ],
    [
      "failed to start",
      { enabled: false, feed: { error: "boom" } },
      { on: false, dot: "warn", status: "Couldn't start", problem: true },
    ],
    [
      "failed to stop while still sending",
      { enabled: false, feed: { on: true, error: "boom", failed: "stop" as const } },
      { on: false, dot: "warn", status: "Couldn't stop", problem: true },
    ],
    [
      "not known",
      { enabled: false, feed: { unknown: true } },
      { on: false, dot: "warn", status: "May still be on", problem: true },
    ],
  ])("%s", (_name, ndi, want) => {
    expect(rows({ ndi })[2]).toMatchObject({ screen: "ndi", ...want })
  })

  it("is not a problem when an error is left over from a feed that is sending", () => {
    expect(rows({ ndi: { enabled: true, feed: { on: true, error: "old" } } })[2].problem).toBe(
      false,
    )
  })
})

describe("screenSummary", () => {
  it("counts what is on and what is wrong", () => {
    const all = rows({
      main: { open: true },
      stage: { open: true, lost: "TV" },
      ndi: { enabled: false, feed: { error: "x" } },
    })
    expect(screenSummary(all)).toEqual({ onCount: 2, problems: 2 })
    expect(screenSummary(rows({}))).toEqual({ onCount: 0, problems: 0 })
  })
})
