import { describe, expect, it } from "vitest"
import { extract } from "./extract"
import { NEW_LOOK_SCHEMA, NEW_LOOK_SYSTEM, newLookRequest } from "./look-prompts"
import { LAYOUTS } from "./look-plan"
import { photoDeck, sermonDeck } from "./test-decks"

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

describe("New look schema", () => {
  const schema = NEW_LOOK_SCHEMA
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

  it("lets the model use all twelve layouts, ids in every slot", () => {
    const p = (
      NEW_LOOK_SCHEMA.properties.slides.items as unknown as {
        properties: Record<string, { enum?: string[]; type: string }>
      }
    ).properties
    expect(p.layout.enum).toEqual([...LAYOUTS])
    for (const slot of ["title", "body", "second", "picture", "table", "chart", "notes"]) {
      expect(p[slot].type, slot).toBe("array")
    }
  })
})

describe("New look instructions", () => {
  it("never say the name Claude or Anthropic", () => {
    expect(NEW_LOOK_SYSTEM + JSON.stringify(NEW_LOOK_SCHEMA)).not.toMatch(/claude|anthropic/i)
  })

  it("name every layout the schema allows", () => {
    for (const l of LAYOUTS) expect(NEW_LOOK_SYSTEM, l).toContain(l)
  })

  it("tell New look to write no words of its own", () => {
    expect(NEW_LOOK_SYSTEM).toMatch(/never write words/i)
    expect(NEW_LOOK_SYSTEM).toMatch(/every id exactly once/i)
  })
})

describe("requests", () => {
  it("builds the New look request with the pieces, the feel and the still pictures", () => {
    const ex = extract(photoDeck())
    const req = newLookRequest(ex, "  warm, for Easter ")
    expect(req.system).toBe(NEW_LOOK_SYSTEM)
    expect(req.schema).toBe(NEW_LOOK_SCHEMA)
    expect(req.user).toContain("How the deck should feel: warm, for Easter")
    expect(req.user).toContain("P1 [")
    expect(req.pictures.map((p) => p.id)).toEqual(["I1", "I2", "I4"])
    expect(JSON.stringify(req)).not.toMatch(/claude|anthropic/i)
  })

  it("leaves the feel line out when none was given", () => {
    const req = newLookRequest(extract(sermonDeck()), "   ")
    expect(req.user).not.toContain("How the deck should feel")
    expect(req.pictures).toEqual([])
  })
})
