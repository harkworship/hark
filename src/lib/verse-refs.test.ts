import { describe, expect, it } from "vitest"
import { splitVerseRefs } from "./verse-refs"

const refs = (text: string) =>
  splitVerseRefs(text)
    .filter((p) => p.ref)
    .map((p) => p.text)

describe("splitVerseRefs", () => {
  it("finds written and spoken references", () => {
    expect(refs("He tells him in John 3:16, for God so loved the world.")).toEqual(["John 3:16"])
    expect(refs("Romans 8:28-30 and First Peter 2 and 1 John 4:8")).toEqual([
      "Romans 8:28-30",
      "First Peter 2",
      "1 John 4:8",
    ])
    expect(refs("turn to John chapter 3 verse 16 with me")).toEqual(["John chapter 3 verse 16"])
    expect(refs("Psalm 23 and Song of Solomon 2:4")).toEqual(["Psalm 23", "Song of Solomon 2:4"])
  })

  it("leaves a name with no chapter, and a lower case word, alone", () => {
    expect(refs("John said it plainly. Mark my words.")).toEqual([])
    expect(refs("a job 2 days long")).toEqual([])
  })

  it("keeps every word, in order", () => {
    const text = "Paul says it again in Romans 8:28. All things work together."
    const parts = splitVerseRefs(text)
    expect(parts.map((p) => p.text).join("")).toBe(text)
    expect(parts).toEqual([
      { text: "Paul says it again in ", ref: false },
      { text: "Romans 8:28", ref: true },
      { text: ". All things work together.", ref: false },
    ])
  })
})
