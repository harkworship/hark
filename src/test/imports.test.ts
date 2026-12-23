import { expect, it } from "vitest"

/**
 * Which way code may lean on other code. Each folder may import from its own
 * step and the ones below it, never from one above. The picture is in
 * documentation/agents/architecture.md.
 */
const STEPS: readonly (readonly string[])[] = [
  ["types", "lib", "stores"],
  ["search", "desks"],
  ["engine"],
  ["hooks"],
  ["components"],
  ["app"],
]

/** Parts of the engine every folder may use: the island, its notices and the way to the backend. */
const FOR_EVERYONE = ["engine/island.ts", "engine/notify.ts", "engine/tauri.ts"]

const source = import.meta.glob<string>("/src/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
})

const files = new Map(
  Object.entries(source)
    .map(([path, text]) => [path.replace("/src/", ""), text] as const)
    .filter(([path]) => !/\.test\.tsx?$|\.d\.ts$|^test\//.test(path)),
)

function resolve(from: string, spec: string): string | null {
  let path: string
  if (spec.startsWith("@/")) path = spec.slice(2)
  else if (spec.startsWith(".")) path = new URL(spec, `file:///${from}`).pathname.slice(1)
  else return null
  const found = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`]
  return found.find((p) => files.has(p)) ?? null
}

/** The files `from` needs when it runs. A type leaves nothing behind, so it doesn't count. */
function importsOf(from: string): string[] {
  const out: string[] = []
  const statement = /^(?:import|export)\s+(type\s)?([^"'()]*?)(?:\sfrom\s+)?"([^"]+)"/gm
  for (const [, typeOnly, names, spec] of files.get(from)!.matchAll(statement)) {
    const listed = /^\{([^}]*)\}$/.exec(names!.trim())?.[1]
    const parts = listed?.split(",").filter((p) => p.trim())
    if (typeOnly || parts?.every((p) => p.trim().startsWith("type "))) continue
    const to = resolve(from, spec!)
    if (to) out.push(to)
  }
  return out
}

/** The files `from` loads later, with `import("…")`. Not the ones it only names a type from. */
function loadsLater(from: string): string[] {
  const specs = files.get(from)!.matchAll(/(?<!typeof )\bimport\("([^"]+)"\)(?!\.[A-Z])/g)
  return [...specs].flatMap(([, spec]) => resolve(from, spec!) ?? [])
}

const graph = new Map([...files.keys()].map((file) => [file, importsOf(file)]))

/** The step a file stands on. The files at the top of `src`, such as main.tsx, stand above all. */
function step(file: string): number {
  if (FOR_EVERYONE.includes(file)) return 0
  const at = STEPS.findIndex((folders) => folders.includes(file.split("/")[0]!))
  return at < 0 ? STEPS.length : at
}

it("reads the imports", () => {
  expect(files.size).toBeGreaterThan(300)
  expect(graph.get("engine/index.ts")).toContain("engine/keymap.ts")
  expect(graph.get("main.tsx")).toContain("lib/mode.ts")
  expect(loadsLater("main.tsx")).toContain("app/boot.tsx")
})

it("never imports from a step above", () => {
  const up = [...graph].flatMap(([from, tos]) =>
    [...tos, ...loadsLater(from)]
      .filter((to) => step(to) > step(from))
      .map((to) => `${from} imports ${to}`),
  )
  expect(up).toEqual([])
})

it("has no files that import each other in a circle", () => {
  const done = new Set<string>()
  const circles: string[] = []
  const walk = (file: string, trail: string[]) => {
    const at = trail.indexOf(file)
    if (at >= 0) circles.push([...trail.slice(at), file].join(" > "))
    if (at >= 0 || done.has(file)) return
    for (const to of graph.get(file)!) walk(to, [...trail, file])
    done.add(file)
  }
  for (const file of graph.keys()) walk(file, [])
  expect(circles).toEqual([])
})

it.each(["output.tsx", "stage.tsx"])("keeps the stores and the engine out of %s", (screen) => {
  const loaded = new Set([screen])
  // A set gives the files added while it is walked too, so this reaches them all.
  for (const file of loaded) for (const to of graph.get(file)!) loaded.add(to)
  expect(loaded).toContain("lib/screens.ts")
  const control = [...loaded].filter(
    (file) => /^(stores|engine)\//.test(file) && !FOR_EVERYONE.includes(file),
  )
  expect(control).toEqual([])
})
