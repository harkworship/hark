import { describe, expect, it } from "vitest"
import { BUILDER_SCHEMA, BUILDER_SYSTEM, builderRequest } from "./prompts"
import { BUILDER_ROLES, MAX_BUILDER_SLIDES } from "./plan"
import { KIT_IDS } from "@/lib/kits"

/** Every schema node, with the path to it. */
function walk(node: unknown, path = "$", out: [string, Record<string, unknown>][] = []) {
  if (node && typeof node === "object" && !Array.isArray(node)) {
    const n = node as Record<string, unknown>
    out.push([path, n])
    for (const [k, v] of Object.entries(n)) walk(v, `${path}.${k}`, out)
  } else if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, `${path}[${i}]`, out))
  }
  return out
}

describe("Hark Builder schema", () => {
  const schema = BUILDER_SCHEMA
  const nodes = walk(schema)

  it("closes every object and requires every field", () => {
    const objects = nodes.filter(([, n]) => n.type === "object")
    expect(objects.length).toBeGreaterThan(0)
    for (const [path, n] of objects) {
      expect(n.additionalProperties, path).toBe(false)
      expect(Object.keys(n.properties as object).sort(), path).toEqual(
        [...(n.required as string[])].sort(),
      )
    }
  })

  it("has no limits, patterns, formats or recursion", () => {
    const banned = [
      "minimum",
      "maximum",
      "minLength",
      "maxLength",
      "minItems",
      "maxItems",
      "pattern",
      "format",
      "$ref",
      "$defs",
      "definitions",
      "oneOf",
      "anyOf",
      "allOf",
      "default",
    ]
    for (const [path, n] of nodes) {
      for (const key of banned) expect(n, `${path}.${key}`).not.toHaveProperty(key)
    }
    expect(JSON.stringify(schema)).not.toContain("$ref")
  })

  it("is plain JSON", () => {
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema)
  })
})

describe("schema contents", () => {
  const slideProps = (s: typeof BUILDER_SCHEMA) =>
    (
      s.properties.slides.items as unknown as {
        properties: Record<string, { enum?: string[]; type: string }>
      }
    ).properties

  it("gives the Hark Builder the kit ids, the kit roles and one string for each field", () => {
    const props = BUILDER_SCHEMA.properties as unknown as Record<string, { enum?: string[] }>
    expect(props.kit.enum).toEqual([...KIT_IDS])
    const p = slideProps(BUILDER_SCHEMA)
    expect(p.role.enum).toEqual([...BUILDER_ROLES])
    for (const f of [
      "title",
      "sub",
      "kicker",
      "lyric",
      "reference",
      "what",
      "when",
      "where",
      "picture",
      "notes",
    ])
      expect(p[f].type, f).toBe("string")
    expect(p).not.toHaveProperty("layout")
  })

  it("limits the kit to the operator's pick", () => {
    const req = builderRequest({ brief: "x", pictures: [], kit: "collage" })
    const props = (req.schema as typeof BUILDER_SCHEMA).properties as unknown as Record<
      string,
      { enum?: string[] }
    >
    expect(props.kit.enum).toEqual(["collage"])
    expect(req.system).toContain('Put "collage" in kit')
  })
})

describe("prompts", () => {
  const strings = [BUILDER_SYSTEM]

  it("never say the name Claude or Anthropic, and never ask the model to talk about itself", () => {
    for (const s of strings) {
      expect(s).not.toMatch(/claude|anthropic/i)
      expect(s).not.toMatch(
        /\b(you are an? (ai|assistant|language model)|as an ai|introduce yourself|mention (that )?you)\b/i,
      )
    }
    const json = JSON.stringify(BUILDER_SCHEMA)
    expect(json).not.toMatch(/claude|anthropic/i)
  })

  it("name every role and kit the schema allows", () => {
    for (const r of BUILDER_ROLES) expect(BUILDER_SYSTEM, r).toContain(r)
    for (const k of KIT_IDS) expect(BUILDER_SYSTEM, k).toContain(k)
  })

  it("tell the Hark Builder never to write a verse, and give the slide cap", () => {
    expect(BUILDER_SYSTEM).toMatch(/Never write out a Bible verse/)
    expect(BUILDER_SYSTEM).toContain(String(MAX_BUILDER_SLIDES))
  })

  it("tell the Hark Builder to keep the speaker's labels, bullets and conclusion", () => {
    expect(BUILDER_SYSTEM).toMatch(/keeps that label at the start of its title/)
    expect(BUILDER_SYSTEM).toMatch(/give each one its own point-sub slide and repeat the heading/)
    expect(BUILDER_SYSTEM).toMatch(/Never make up a title/)
    expect(BUILDER_SYSTEM).toMatch(/Never drop such a heading/)
  })

  it("keep the instructions the same whatever the last decks used, so they stay cached", () => {
    const a = builderRequest({ brief: "x", pictures: [], recent: ["linocut"] })
    const b = builderRequest({ brief: "y", pictures: [], recent: [] })
    expect(a.system).toBe(b.system)
  })
})

describe("requests", () => {
  it("builds the Hark Builder request with the brief, the count and the picture list", () => {
    const req = builderRequest({
      brief: "  A short talk on hope.  ",
      slides: 8,
      pictures: [
        { id: "Y1", src: "/tmp/a.jpg", w: 4000, h: 3000 },
        { id: "Y2", src: "/tmp/b.jpg" },
      ],
    })
    expect(req.system).toBe(BUILDER_SYSTEM)
    expect(req.schema).toEqual(BUILDER_SCHEMA)
    expect(req.effort).toBe("medium")
    expect(req.user).toContain("A short talk on hope.")
    expect(req.user).toContain("Make exactly 8 slides.")
    expect(req.user).toContain("Y1 (4000x3000), Y2")
    expect(req.pictures).toEqual([
      { id: "Y1", src: "/tmp/a.jpg" },
      { id: "Y2", src: "/tmp/b.jpg" },
    ])
  })

  it("says there are no pictures when none were picked, and asks for no count on Auto", () => {
    const req = builderRequest({ brief: "Notes", pictures: [] })
    expect(req.user).toContain("There are no pictures to use.")
    expect(req.user).not.toContain("Make exactly")
    expect(req.notes).toBeUndefined()
  })

  it("sends the notes file's path, and builds from it when the brief is empty", () => {
    const withBrief = builderRequest({
      brief: "Easter morning",
      pictures: [],
      notes: "/home/me/Sermon.docx",
    })
    expect(withBrief.notes).toBe("/home/me/Sermon.docx")
    expect(withBrief.user).toContain("notes are attached")

    const bare = builderRequest({ brief: "  ", pictures: [], notes: "/home/me/Sermon.pdf" })
    expect(bare.notes).toBe("/home/me/Sermon.pdf")
    expect(bare.user).toContain("Make the deck from the attached notes.")
  })

  it("steers Auto away from the kits the last decks used, and leaves a pick alone", () => {
    const auto = builderRequest({ brief: "x", pictures: [], recent: ["linocut", "linocut"] })
    expect(auto.user).toContain("The last decks used linocut. Choose a different kit")
    const picked = builderRequest({ brief: "x", pictures: [], kit: "linocut", recent: ["linocut"] })
    expect(picked.user).not.toContain("The last decks used")
    expect(builderRequest({ brief: "x", pictures: [] }).user).not.toContain("The last decks used")
  })
})
