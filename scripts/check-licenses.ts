/**
 * Fails when an npm package that ships with Hark has a licence nobody has read
 * yet. cargo-deny does the same for the crates. Both use the list in
 * src-tauri/deny.toml, so a licence is allowed in one place.
 *
 * Run: bun run scripts/check-licenses.ts
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { npmPackages, ROOT } from "./collect-licenses.ts"

/** The interface fonts. It lets a font ship inside an app, and no crate has it. */
const FONTS = "OFL-1.1"

/** Whether the allowed licences are enough to ship under this SPDX expression.
 * One with brackets inside it isn't worked out, so somebody reads it. */
export function allows(expression: string, allowed: ReadonlySet<string>): boolean {
  const bare = expression.replace(/^\(([^()]*)\)$/, "$1")
  if (/[()]/.test(bare)) return false
  return bare
    .split(" OR ")
    .some((choice) => choice.split(" AND ").every((licence) => allowed.has(licence)))
}

function main() {
  const deny = Bun.TOML.parse(readFileSync(join(ROOT, "src-tauri", "deny.toml"), "utf8")) as {
    licenses: { allow: string[] }
  }
  const allowed = new Set([...deny.licenses.allow, FONTS])
  const packages = npmPackages()
  const unread = packages.filter((p) => !allows(p.license, allowed))
  for (const p of unread) {
    console.error(
      `${p.name} ${p.version}: "${p.license}" isn't in src-tauri/deny.toml. Read the licence before adding it there.`,
    )
  }
  if (unread.length > 0) process.exit(1)
  console.log(`${packages.length} npm packages ship with Hark, all under licences we allow`)
}

if (import.meta.main) main()
