import { beforeEach, describe, expect, it, vi } from "vitest"

const { info, warn, open } = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), open: vi.fn() }))
vi.mock("@/engine/notify", () => ({ notify: { info, warn } }))
vi.mock("@/lib/settings-dialog", () => ({ openSettings: open }))

import { announceKeyChanges } from "./key-notice"
import { parseBinding } from "./hotkeys"

beforeEach(() => vi.clearAllMocks())

describe("the key notice", () => {
  it("says where the keys went, and opens Shortcuts from its button", () => {
    announceKeyChanges({ moved: true, clashed: [] })
    expect(warn).not.toHaveBeenCalled()
    const [title, o] = info.mock.calls[0]
    expect(title).toBe("The arrow keys changed")
    expect(o.detail).toBe(
      "← → step Preview, ↑ ↓ step the screen, PgUp and PgDn cue schedule items.",
    )
    expect(o.ms).toBe(0)
    o.action.run()
    expect(open).toHaveBeenCalledWith("shortcuts")
  })

  it("names the operator's keys a clash put back", () => {
    announceKeyChanges({
      moved: true,
      clashed: [{ action: "livePrev", oldKey: parseBinding("ArrowLeft")!, nowRuns: "prevSlide" }],
    })
    expect(info.mock.calls[0][1].detail).toContain(
      '← now runs "Previous part in Preview". "Previous part on screen" is back to ↑.',
    )
  })

  it("names the keys the operator rebound", () => {
    announceKeyChanges({ moved: true, clashed: [] }, { prevItem: "Alt+KeyP", nextItem: "Alt+KeyN" })
    expect(info.mock.calls[0][1].detail).toContain("Alt P and Alt N cue schedule items.")
  })

  it("warns the operator when their old Blank key now Shows", () => {
    announceKeyChanges({
      moved: false,
      clashed: [{ action: "blank", oldKey: parseBinding("Alt+Enter")!, nowRuns: "showTopHeard" }],
    })
    expect(info).not.toHaveBeenCalled()
    expect(warn.mock.calls[0][0]).toBe("Some of your keys are back to their defaults")
    expect(warn.mock.calls[0][1].detail).toBe(
      'Alt Enter now runs "Show the top of Heard today". "Blank screen" is back to B.',
    )
    expect(warn.mock.calls[0][1].ms).toBe(0)
  })

  it("says nothing when nothing changed", () => {
    announceKeyChanges(null)
    expect(info).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})
