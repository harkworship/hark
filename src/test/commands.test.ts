import { readFileSync } from "node:fs"
import ts from "typescript"
import { expect, it } from "vitest"
import { callsOf, checker, namesGiven, without, type Call } from "./page-source"
import {
  commandMarks,
  commands,
  onArrival,
  registered,
  rust,
  shapeOf,
  strings,
} from "./rust-source"

const invokes = callsOf("invoke")
// The remote's own events are named by a table, which `crates/api/src/command.rs` tests.
const listens = callsOf("listen")
  .flatMap((call) => namesGiven(call, 0))
  .filter(({ text }) => !text.startsWith("`remote:${"))

/** Tauri's own window commands, which its package asks for only for the page's own window. */
const tauriWindow = readFileSync("node_modules/@tauri-apps/api/window.js", "utf8")

const BASE: Record<string, ts.TypeFlags> = {
  String: ts.TypeFlags.StringLike,
  PathBuf: ts.TypeFlags.StringLike,
  Uuid: ts.TypeFlags.StringLike,
  bool: ts.TypeFlags.BooleanLike,
}

/** What Rust can't read in a value of this type where it takes a `rustType`, in words. */
function wrong(type: ts.Type, rustType: string, file: string, name: string): string[] {
  const [, own, inner] = /^(?:\w+::)*(\w+)(?:<(.*)>)?$/.exec(rustType) ?? []
  if (own === "Value" || own === "Channel") return []
  const { types, empty } = without(type)
  if (own === "Option") return types.flatMap((t) => wrong(t, inner!, file, name))
  if (empty) return [`${name} can be null, and Rust takes a ${rustType}`]
  const base = BASE[own!] ?? (/^(?:[iu](?:\d+|size)|f\d+)$/.test(own!) && ts.TypeFlags.NumberLike)
  if (base) {
    return types.every((t) => t.flags & base) ? [] : [`${name} is no ${rustType} on the page`]
  }
  if (own === "Vec" || own === "HashMap") {
    const [item] = types.map((t) => t.getNumberIndexType() ?? t.getStringIndexType())
    const itemType = own === "Vec" ? inner! : inner!.replace(/^\w+, /, "")
    return item ? wrong(item, itemType, file, `${name}[]`) : [`${name} is no ${rustType}`]
  }
  const shape = shapeOf(own!, file)
  if (!shape) return [`${name} is a ${rustType}, which isn't declared anywhere`]
  if ("fields" in shape) {
    return types.flatMap((t) => wrongFields(t, shape.fields, shape.file, `${name}.`))
  }
  if (shape.open) return []
  const said = types.map((t) => (t.isStringLiteral() ? t.value : checker.typeToString(t)))
  return said.filter((s) => !shape.names.has(s)).map((s) => `${name} is no ${rustType}: ${s}`)
}

type Fields = Map<string, { type: string; optional: boolean }>

const VAGUE = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive

/** What an object sends by name. A field that can only be undefined never leaves the page. */
function sentIn(type: ts.Type): Map<string, ts.Symbol> {
  const sent = checker
    .getPropertiesOfType(type)
    .filter((p) => !(checker.getTypeOfSymbol(p).flags & ts.TypeFlags.Undefined))
  return new Map(sent.map((p) => [p.name, p]))
}

/** The same for an object: a name too many, one left out, or a value Rust can't read. */
function wrongFields(type: ts.Type, fields: Fields, file: string, within = ""): string[] {
  if (type.flags & VAGUE) return [`${within || "the arguments"} have no type to read names from`]
  const sent = sentIn(type)
  const extra = [...sent.keys()].filter((name) => !fields.has(name))
  const found = [...fields].flatMap(([name, { type: rustType, optional }]) => {
    const property = sent.get(name)
    if (!property) return optional ? [] : [`${within}${name} is left out`]
    const value = checker.getTypeOfSymbol(property)
    const canMiss = Boolean(property.flags & ts.SymbolFlags.Optional)
    if (canMiss && !optional) return [`${within}${name} can be left out`]
    return wrong(canMiss ? checker.getNonNullableType(value) : value, rustType, file, within + name)
  })
  return [...extra.map((name) => `Rust doesn't take ${within}${name}`), ...found]
}

/** What is wrong with values that the file `file` reads by itself: by a struct of its own, or one by one. */
function wrongRead(args: ts.Type, file: string): string[] {
  const text = rust.get(file)!
  const names = [...sentIn(args).keys()]
  for (const [, struct] of text.matchAll(/^(?:pub[^ ]* )?struct (\w+) \{/gm)) {
    const shape = shapeOf(struct!, file)!
    if ("fields" in shape && names.every((name) => shape.fields.has(name))) {
      return wrongFields(args, shape.fields, file)
    }
  }
  return names.filter((n) => !text.includes(`"${n}"`)).map((n) => `Rust never reads ${n}`)
}

/** What is wrong with the headers `invoke` sends with a raw body, in the options it takes last. */
function wrongHeaders(options: ts.Expression | undefined, file: string): string[] {
  const headers = options && checker.getTypeAtLocation(options).getProperty("headers")
  const sent = headers ? [...sentIn(checker.getTypeOfSymbol(headers)).keys()] : []
  // A dropped file is read in one place for all the commands that take one.
  const upload = rust.get(file)!.includes("Upload::of(") ? "src-tauri/src/commands/upload.rs" : file
  const unread = sent.filter((name) => !rust.get(upload)!.includes(`"${name}"`))
  const nameless = upload !== file && !sent.includes("name")
  return [
    ...unread.map((name) => `Rust never reads ${name}`),
    ...(nameless ? ["name is left out"] : []),
  ]
}

/** What is wrong with calling `name` with these arguments. */
function wrongCall(name: string, args: ts.Type | null, options?: ts.Expression): string[] {
  if (name.startsWith("plugin:window|")) {
    return tauriWindow.includes(`invoke('${name}'`) ? [] : ["Tauri has no such window command"]
  }
  const arrival = onArrival.get(name)
  if (arrival) return args ? wrongRead(args, arrival) : []
  const command = commands.get(name)
  if (!command || !registered.has(name)) return ["there is no such command"]
  if (command.raw) return wrongHeaders(options, command.file)
  const fields = new Map(
    [...command.takes].map(([n, type]) => [n, { type, optional: type.startsWith("Option<") }]),
  )
  if (args) return wrongFields(args, fields, command.file)
  return [...fields].filter(([, f]) => !f.optional).map(([n]) => `${n} is left out`)
}

const fewest = (lists: string[][]) => lists.reduce((a, b) => (b.length < a.length ? b : a))

/**
 * What is wrong with a call. Its name and its arguments can both depend on what
 * the operator did, so each name needs arguments that fit it, and the other way round.
 */
function wrongIn(call: Call): string[] {
  const { args } = call
  const type = args[1] && checker.getTypeAtLocation(args[1])
  const sent: (ts.Type | null)[] = !type ? [null] : type.isUnion() ? type.types : [type]
  return namesGiven(call, 0).flatMap(({ at, names }) => {
    if (!names) return [`${at}: the type of the command's name is only string`]
    const table = names.map((name) =>
      sent.map((one) => wrongCall(name, one, args[2]).map((why) => `${at}: ${name}: ${why}`)),
    )
    const byArgs = sent.map((_, i) => fewest(table.map((row) => row[i]!)))
    return [...new Set([...table.map(fewest), ...byArgs].flat())]
  })
}

it("reads both sides", () => {
  expect(commands.size + onArrival.size).toBeGreaterThan(100)
  expect(commands.size).toBe(commandMarks)
  expect(invokes.length).toBeGreaterThan(100)
  expect(listens.length).toBeGreaterThan(30)
})

it("only calls commands Rust has, with the names Rust takes", () => {
  expect(invokes.flatMap(wrongIn)).toEqual([])
})

it("only listens for events that Rust or a window sends", () => {
  const sent = new Set(
    callsOf("emit").flatMap((call) => namesGiven(call, 0).flatMap(({ names }) => names)),
  )
  const faults = listens.flatMap(({ at, names }) => {
    if (!names) return [`${at}: the type of the event's name is only string`]
    return names
      .filter((n) => !strings.has(n) && !sent.has(n))
      .map((n) => `${at}: nobody sends ${n}`)
  })
  expect(faults).toEqual([])
})
