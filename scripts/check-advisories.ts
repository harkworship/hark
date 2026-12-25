/**
 * Fails when a crate in Cargo.lock has a hole GitHub rates medium or worse, the
 * bar `bun audit` holds the npm packages to. cargo-deny alone isn't enough: it
 * reads RustSec's list, which leaves out some holes on GitHub's, Tauri's among
 * them, and it passes over crates that are in the lock but in no build.
 *
 * An `ignore` in src-tauri/deny.toml covers both.
 *
 * Run: bun run scripts/check-advisories.ts
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./collect-licenses.ts"

export interface Advisory {
  ghsa_id: string
  html_url: string
  severity: string
  references: string[]
  vulnerabilities: { package: { name: string }; vulnerable_version_range: string }[]
}

/** Many more in one address and GitHub refuses it as too long. */
const CRATES_AT_ONCE = 200
/** The most GitHub sends back for one question. */
const PAGE = 100

/** Whether a hole stops the check. RustSec's name for it is only in its links. */
export function stops(hole: Advisory, ignored: readonly string[]): boolean {
  if (hole.severity === "low") return false
  return !ignored.some(
    (id) => hole.ghsa_id === id || hole.references.some((link) => link.includes(id)),
  )
}

async function holesIn(crates: string[]): Promise<Advisory[]> {
  const question = new URLSearchParams({
    ecosystem: "rust",
    affects: crates.join(","),
    per_page: String(PAGE),
  })
  const token = process.env.GH_TOKEN
  const answer = await fetch(`https://api.github.com/advisories?${question}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}: ${await answer.text()}`)
  const holes = (await answer.json()) as Advisory[]
  if (holes.length === PAGE)
    throw new Error("GitHub has more to say than fits. Ask in smaller lots.")
  return holes
}

async function main() {
  const read = (file: string) =>
    Bun.TOML.parse(readFileSync(join(ROOT, "src-tauri", file), "utf8")) as unknown
  const { advisories } = read("deny.toml") as { advisories: { ignore: { id: string }[] } }
  const ignored = advisories.ignore.map(({ id }) => id)
  const lock = read("Cargo.lock") as {
    package: { name: string; version: string; source?: string }[]
  }
  const crates = lock.package.filter(({ source }) => source)

  const names = crates.map(({ name, version }) => `${name}@${version}`)
  const lots = Array.from({ length: Math.ceil(names.length / CRATES_AT_ONCE) }, (_, at) =>
    names.slice(at * CRATES_AT_ONCE, (at + 1) * CRATES_AT_ONCE),
  )
  // Two versions of one crate can fall in different lots and bring the same hole twice.
  const holes = new Map((await Promise.all(lots.map(holesIn))).flat().map((h) => [h.ghsa_id, h]))

  for (const hole of holes.values()) {
    const where = hole.vulnerabilities
      .filter(({ package: { name } }) => crates.some((crate) => crate.name === name))
      .map(({ package: { name }, vulnerable_version_range: range }) => `${name} ${range}`)
    const line = `${where.join(" or ")} has a ${hole.severity} hole: ${hole.html_url}`
    if (stops(hole, ignored)) {
      console.error(line)
      process.exitCode = 1
    } else {
      console.log(`Let through: ${line}`)
    }
  }
  if (!process.exitCode) console.log(`Nothing else known against ${crates.length} crates`)
}

if (import.meta.main) await main()
