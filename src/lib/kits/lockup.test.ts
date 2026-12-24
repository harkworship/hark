import { describe, expect, it } from "vitest"
import { KITS, KIT_IDS } from "./index"
import {
  LOCKUP_FLOOR,
  MAIN_FLOOR,
  buildLockup,
  chooseTitleFrame,
  isConnector,
  lockupSize,
  parseTitle,
  readLockup,
} from "./lockup"
import type { Piece } from "./lockup"
import type { Box, Frame } from "./types"

const TITLES = [
  "Jesus the Creator",
  "Faith",
  "The Lord Is My Shepherd",
  "The Lantern on the Path",
  "Unshakeable: Standing Firm in Hard Times",
  "Grace and Truth",
  "Fruit of the Spirit",
]

const titleFrames = (id: (typeof KIT_IDS)[number]): Frame[] =>
  KITS[id].frames.filter((f) => f.role === "title" || f.role === "title-2")

describe("parseTitle", () => {
  it("puts connectors before the next main word", () => {
    expect(parseTitle("Jesus the Creator").words).toEqual([
      { text: "Jesus", before: null },
      { text: "Creator", before: "the" },
    ])
    expect(parseTitle("Fruit of the Spirit").words[1].before).toBe("of the")
    expect(parseTitle("The Lantern on the Path").words).toEqual([
      { text: "Lantern", before: "the" },
      { text: "Path", before: "on the" },
    ])
    expect(isConnector("The")).toBe(true)
    expect(isConnector("on")).toBe(true)
    expect(isConnector("Faith")).toBe(false)
  })
})

describe("buildLockup", () => {
  for (const id of KIT_IDS) {
    it(`sets every title in ${id}`, () => {
      const frames = titleFrames(id)
      expect(frames.length).toBeGreaterThan(0)
      for (const frame of frames) {
        if (!readLockup(frame)) continue
        for (const t of TITLES) {
          const l = buildLockup(KITS[id], frame, t)
          expect(l, `${frame.id} ${t}`).not.toBeNull()
          expect(l!.pieces.length).toBeGreaterThan(0)
          for (const s of l!.sizes)
            expect(s).toBeGreaterThanOrEqual(
              t.split(" ").length >= 5 ? MAIN_FLOOR - 10 : LOCKUP_FLOOR - 1,
            )
        }
      }
    })
  }
})

describe("chooseTitleFrame", () => {
  const LONG = "Unshakeable: Standing Firm in Hard Times and Easy Ones Together"

  for (const id of KIT_IDS) {
    it(`keeps a wanted ${id} frame that holds the title, and never picks a smaller one`, () => {
      const kit = KITS[id]
      for (const wanted of titleFrames(id)) {
        if (!readLockup(wanted)) continue
        for (const t of [...TITLES, LONG]) {
          const got = chooseTitleFrame(kit, t, wanted)
          const size = (f: Frame) => {
            const l = buildLockup(kit, f, t)
            return l ? lockupSize(l) : 0
          }
          expect(size(got), `${wanted.id} ${t}`).toBeGreaterThanOrEqual(size(wanted))
          if (size(wanted) >= LOCKUP_FLOOR) expect(got).toBe(wanted)
        }
      }
    })
  }
})

describe("the chosen title frame", () => {
  for (const id of KIT_IDS) {
    it(`sets every ${id} title at ${MAIN_FLOOR} px or more, whichever frame was wanted`, () => {
      const kit = KITS[id]
      for (const wanted of titleFrames(id)) {
        if (!readLockup(wanted)) continue
        for (const t of TITLES) {
          const got = chooseTitleFrame(kit, t, wanted)
          const l = buildLockup(kit, got, t)!
          expect(lockupSize(l), `${wanted.id} -> ${got.id} ${t}`).toBeGreaterThanOrEqual(MAIN_FLOOR)
        }
      }
    })
  }
})

describe("lockup lines", () => {
  const overlap = (a: Box, b: Box) =>
    a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
  const boxOf = (p: Piece): Box => ({ x: p.x, y: p.y, w: p.w, h: p.h })
  const MORE = [
    "Grace and Truth and Mercy and Peace",
    "Unshakeable: Standing Firm in Hard Times and Easy Ones",
  ]

  for (const id of KIT_IDS) {
    it(`never lets two ${id} lines overlap, or leave the lockup's box`, () => {
      for (const frame of titleFrames(id)) {
        const design = readLockup(frame)
        if (!design) continue
        for (const t of [...TITLES, ...MORE]) {
          const l = buildLockup(KITS[id], frame, t)!
          const label = `${frame.id} ${t}`
          const mains = l.pieces.filter((p) => p.kind === "main")
          const conns = l.pieces.filter((p) => p.kind === "connector")
          // Capitals and descenders need about a size between line tops, whatever the line box.
          for (let i = 0; i + 1 < mains.length; i++)
            expect(mains[i + 1].y - mains[i].y, `${label} pitch ${i}`).toBeGreaterThanOrEqual(
              mains[i].size * 0.85,
            )
          for (let i = 0; i < mains.length; i++) {
            for (let j = i + 1; j < mains.length; j++)
              expect(overlap(boxOf(mains[i]), boxOf(mains[j])), `${label} lines ${i} ${j}`).toBe(
                false,
              )
            // A beside connector sits clear of every line's text.
            if (design.mode === "beside")
              for (const c of conns)
                expect(overlap(boxOf(c), boxOf(mains[i])), `${label} connector ${c.text}`).toBe(
                  false,
                )
          }
          for (let i = 0; i < conns.length; i++)
            for (let j = i + 1; j < conns.length; j++)
              expect(overlap(boxOf(conns[i]), boxOf(conns[j])), `${label} connectors`).toBe(false)
          for (const p of l.pieces) {
            expect(p.x, label).toBeGreaterThanOrEqual(design.box.x - 0.5)
            expect(p.x + p.w, label).toBeLessThanOrEqual(design.box.x + design.box.w + 0.5)
          }
        }
      }
    })
  }
})

describe("connector drop", () => {
  it("keeps every word of the title, whether connectors stay small or join the flow", () => {
    for (const id of KIT_IDS) {
      for (const frame of titleFrames(id)) {
        if (!readLockup(frame)) continue
        for (const t of [
          ...TITLES,
          "Grace and Truth and Mercy and Peace",
          "Something to Hope For",
        ]) {
          const l = buildLockup(KITS[id], frame, t)
          if (!l) continue
          const shown = l.pieces.flatMap((p) => p.text.toLowerCase().split(/\s+/))
          for (const w of t.toLowerCase().split(/\s+/))
            expect(shown, `${frame.id} ${t}`).toContain(w)
        }
      }
    }
  })
})
