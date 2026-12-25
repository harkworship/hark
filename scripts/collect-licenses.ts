/**
 * Writes licenses/dependencies.txt: the licence text of every Rust crate and
 * npm package that ends up in Hark's installers. MIT, BSD and Apache all ask
 * for their notice to travel with the binary, so tauri.bundle.conf.json runs
 * this before every installer build and ships the result.
 *
 * Packages with the same licence text share one entry.
 *
 * Run: bun run scripts/collect-licenses.ts
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"

export const ROOT = join(import.meta.dirname, "..")
const OUT = join(ROOT, "licenses", "dependencies.txt")
const LICENSE_FILE = /^(licen[sc]e|copying|notice)/i

interface CargoPackage {
  id: string
  name: string
  version: string
  license: string | null
  source: string | null
  manifest_path: string
}

interface CargoNode {
  id: string
  deps: { pkg: string; dep_kinds: { kind: string | null }[] }[]
}

interface Pkg {
  name: string
  version: string
  license: string
  dir: string
}

function licenseTexts(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map((f) => readFileSync(join(dir, f), "utf8").trim())
}

/** Crates reached from the workspace through normal dependencies, so build
 * scripts and test-only crates are left out. */
function rustPackages(): Pkg[] {
  const proc = Bun.spawnSync(["cargo", "metadata", "--format-version", "1", "--locked"], {
    cwd: join(ROOT, "src-tauri"),
    stdout: "pipe",
    stderr: "inherit",
  })
  if (proc.exitCode !== 0) throw new Error("cargo metadata failed")
  const meta = JSON.parse(proc.stdout.toString()) as {
    packages: CargoPackage[]
    resolve: { nodes: CargoNode[] }
    workspace_members: string[]
  }
  const byId = new Map(meta.packages.map((p) => [p.id, p]))
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  const queue: string[] = [...meta.workspace_members]
  while (queue.length > 0) {
    const id = queue.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) queue.push(dep.pkg)
    }
  }
  return [...seen]
    .map((id) => byId.get(id))
    .filter((p): p is CargoPackage => p !== undefined && p.source !== null)
    .map((p) => ({
      name: p.name,
      version: p.version,
      license: p.license ?? "see licence file",
      dir: dirname(p.manifest_path),
    }))
}

/** package.json dependencies and everything they pull in. Dev tools stay out. */
export function npmPackages(): Pkg[] {
  const found = new Map<string, Pkg>()
  const visit = (name: string, from: string) => {
    let dir = from
    // Node's lookup: nearest node_modules/<name> walking up from the requirer.
    while (!existsSync(join(dir, "node_modules", name, "package.json"))) {
      if (dir === ROOT || dir === dirname(dir))
        throw new Error(`${name} isn't installed. Run bun install.`)
      dir = dirname(dir)
    }
    const pkgDir = join(dir, "node_modules", name)
    const json = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))
    const key = `${name}@${json.version}`
    if (found.has(key)) return
    const license = typeof json.license === "string" ? json.license : "see licence file"
    found.set(key, { name, version: json.version, license, dir: pkgDir })
    for (const dep of Object.keys(json.dependencies ?? {})) visit(dep, pkgDir)
  }
  const root = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
  for (const dep of Object.keys(root.dependencies ?? {})) visit(dep, ROOT)
  return [...found.values()]
}

function main() {
  const groups = new Map<string, { text: string; packages: string[] }>()
  const all = [...rustPackages(), ...npmPackages()]
  for (const pkg of all) {
    const texts = licenseTexts(pkg.dir)
    const text =
      texts.length > 0
        ? texts.join("\n\n")
        : `Licence: ${pkg.license} (no licence file in the package)`
    const hash = createHash("sha256").update(text).digest("hex")
    const group = groups.get(hash) ?? { text, packages: [] }
    group.packages.push(`${pkg.name} ${pkg.version} (${pkg.license})`)
    groups.set(hash, group)
  }

  const rule = "=".repeat(78)
  const sections = [...groups.values()]
    .sort((a, b) => a.packages[0].localeCompare(b.packages[0]))
    .map((g) => `${rule}\n${g.packages.sort().join("\n")}\n${rule}\n\n${g.text}\n`)
  const header =
    "Third-party software in Hark\n\n" +
    `Hark includes the ${all.length} open source packages listed below. Each group\n` +
    "of packages is followed by its licence text. MPL-2.0 packages are unmodified;\n" +
    "their source is at crates.io or npmjs.com under the same name and version.\n\n"
  writeFileSync(OUT, header + sections.join("\n"))
  console.log(`Wrote ${OUT}: ${all.length} packages, ${groups.size} licence texts`)
}

if (import.meta.main) main()
