/**
 * What the Rust side takes from a page, read from its source: every command
 * with its parameters, and the structs and enums those parameters are made of,
 * under the names serde gives them.
 */
const raw = import.meta.glob<string>(
  ["/src-tauri/src/**/*.rs", "/src-tauri/crates/*/src/**/*.rs", "!**/tests/**", "!**/tests.rs"],
  { query: "?raw", import: "default", eager: true },
)

/** Each file without its comments and its own tests. */
export const rust = new Map(
  Object.entries(raw).map(([path, text]) => [
    path.slice(1),
    text
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/^( *)#\[cfg\(test\)\]\n(?:\1#\[.*\n)*\1mod \w+ \{\n[\s\S]*?^\1\}$/gm, ""),
  ]),
)

export interface Command {
  file: string
  /** What the page sends, by the name it sends it under, with its Rust type. */
  takes: Map<string, string>
  /** Whether it reads a raw body and headers in place of named values. */
  raw: boolean
}

/** Values Tauri hands a command itself, so no page sends them. */
const INJECTED = /^(?:tauri::)?(?:AppHandle|State|Window|WebviewWindow|Webview)\b/

const camel = (name: string) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())

/** The parts of `text` between the commas that stand outside any bracket. */
function parts(text: string): string[] {
  const out = [""]
  let depth = 0
  for (const c of text) {
    if ("<([{".includes(c)) depth++
    else if (">)]}".includes(c)) depth--
    if (c === "," && depth === 0) out.push("")
    else out[out.length - 1] += c
  }
  return out.map((part) => part.trim()).filter(Boolean)
}

/** A name and its type, from `name: Type`. */
function typed(field: string): [name: string, type: string] {
  const at = field.indexOf(":")
  return [
    field.slice(0, at).trim(),
    field
      .slice(at + 1)
      .replace(/\s+/g, " ")
      .trim(),
  ]
}

const COMMAND =
  /#\[tauri::command[^\]]*\]\s*(?:#\[[\s\S]*?\)\]\s*)?(?:pub )?(?:async )?fn (\w+)(?:<[^>]*>)?\(([\s\S]*?)\)\s*(?:->|\{|where)/g

function commandsIn(file: string, text: string): [string, Command][] {
  return [...text.matchAll(COMMAND)].map(([, name, params]) => {
    const all = parts(params!).map(typed)
    const sent = all.filter(([, type]) => !INJECTED.test(type))
    const isRaw = sent.some(([, type]) => type.includes("ipc::Request"))
    const takes = new Map(isRaw ? [] : sent.map(([param, type]) => [camel(param), type]))
    return [name!, { file, takes, raw: isRaw }]
  })
}

/** Every command, by the name a page calls it with. */
export const commands = new Map([...rust].flatMap(([file, text]) => commandsIn(file, text)))

/** How often `#[tauri::command]` stands in the source, to check that none was missed. */
export const commandMarks = [...rust.values()].flatMap(
  (t) => t.match(/#\[tauri::command/g) ?? [],
).length

const lib = rust.get("src-tauri/src/lib.rs")!

/** The commands Hark answers as they arrive, with the file of the function that does. */
export const onArrival = new Map(
  [...lib.matchAll(/^ {8}"(\w+)" => commands::(\w+)::\w+\(invoke\),$/gm)].map(([, name, file]) => [
    name!,
    `src-tauri/src/commands/${file}.rs`,
  ]),
)

/** Every string in the source, which is where an event's name stands. */
export const strings = new Set(
  [...rust.values()].flatMap((text) => [...text.matchAll(/"([\w:-]+)"/g)].map(([, s]) => s!)),
)

/** The commands in a `generate_handler!`. A command left out of it answers no page. */
export const registered = new Set(
  [...rust.values()]
    .flatMap((text) => [...text.matchAll(/generate_handler!\[([^\]]*)\]/g)])
    .flatMap(([, list]) => [...list!.matchAll(/(\w+),?$/gm)].map(([, name]) => name!)),
)

export type Shape =
  | { fields: Map<string, { type: string; optional: boolean }> }
  | { names: Set<string>; open: boolean }

/** `text` up to the bracket that closes the one it starts inside. */
function body(text: string): string {
  let depth = 1
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") depth++
    else if (text[i] === "}" && --depth === 0) return text.slice(0, i)
  }
  return text
}

const crateOf = (file: string) => /^src-tauri\/(?:crates\/\w+|src)/.exec(file)![0]

/** Where the type `name` that `file` uses is declared: there, or in the crate it comes from. */
function declared(name: string, file: string) {
  const start = new RegExp(
    `((?:^#\\[[^\\n]*\\n)*)^(?:pub(?:\\([^)]*\\))? )?(struct|enum) ${name} \\{`,
    "m",
  )
  const from = new RegExp(`^use hark_(\\w+)::[^;]*\\b${name}\\b`, "m").exec(rust.get(file)!)?.[1]
  const near = (other: string) => {
    if (other === file) return 0
    return crateOf(other) === (from ? `src-tauri/crates/${from}` : crateOf(file)) ? 1 : 2
  }
  const found = [...rust]
    .flatMap(([at, text]) => {
      const hit = start.exec(text)
      if (!hit) return []
      const [whole, attributes, kind] = hit
      return [{ at, attributes, kind, body: body(text.slice(hit.index + whole.length)) }]
    })
    .sort((a, b) => near(a.at) - near(b.at))
  if (found.length > 1 && near(found[0]!.at) === near(found[1]!.at)) {
    throw new Error(`${file} uses a ${name}, and there are two: ${found[0]!.at}, ${found[1]!.at}`)
  }
  return found[0]
}

/** The name serde gives a field or a variant under `rename_all = "how"`. */
function renamed(name: string, how: string | undefined): string {
  if (how === "camelCase") return camel(name[0]!.toLowerCase() + name.slice(1))
  if (how === "lowercase") return name.toLowerCase()
  if (how === "snake_case") return name.replace(/(?!^)[A-Z]/g, "_$&").toLowerCase()
  if (how) throw new Error(`no rule here for rename_all = "${how}"`)
  return name
}

/** What serde reads for the type `name` that `file` uses, and the file it is declared in. */
export function shapeOf(name: string, file: string): (Shape & { file: string }) | undefined {
  const found = declared(name, file)
  if (!found) return undefined
  const { at, attributes, kind } = found
  const all = /rename_all = "(\w+)"/.exec(attributes!)?.[1]
  const everyDefault = /serde\([^)]*\bdefault\b/.test(attributes!)
  const members = parts(found.body).map((member) => {
    const [, marks, rest] = /^((?:\s*#\[[^\n]*\]\s*?\n)*)([\s\S]*)$/.exec(member)!
    return { marks: marks!, rest: rest!.trim().replace(/^pub(?:\([^)]*\))? /, "") }
  })
  const nameIn = (marks: string, own: string) =>
    /\brename = "([^"]+)"/.exec(marks)?.[1] ?? renamed(own, all)
  if (kind === "enum") {
    const names = new Set(members.map(({ marks, rest }) => nameIn(marks, rest)))
    return { file: at, names, open: members.some(({ marks }) => /serde\(other\)/.test(marks)) }
  }
  const fields = new Map<string, { type: string; optional: boolean }>()
  for (const { marks, rest } of members) {
    const [own, type] = typed(rest)
    if (/serde\([^)]*\bflatten\b/.test(marks)) {
      const inner = shapeOf(type.split("::").at(-1)!, at)
      if (inner && "fields" in inner) for (const [k, v] of inner.fields) fields.set(k, v)
      continue
    }
    const optional =
      everyDefault || type.startsWith("Option<") || /serde\([^)]*\bdefault\b/.test(marks)
    fields.set(nameIn(marks, own), { type, optional })
  }
  return { file: at, fields }
}
