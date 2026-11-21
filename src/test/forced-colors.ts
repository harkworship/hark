import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * The rules inside index.css's `@media (forced-colors: active)` block, keyed
 * by selector, with comments dropped. jsdom cannot match the media query, so
 * tests read the rules and check each one targets what the app renders.
 */
export function forcedColorRules(): Map<string, string> {
  const here = dirname(fileURLToPath(import.meta.url))
  const css = readFileSync(join(here, "../index.css"), "utf8")
  const start = css.indexOf("@media (forced-colors: active) {")
  let depth = 0
  let end = start
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0
    if (depth === 0) {
      end = i
      break
    }
  }
  const body = css.slice(css.indexOf("{", start) + 1, end).replace(/\/\*[\s\S]*?\*\//g, "")
  const rules = new Map<string, string>()
  for (const [, sel, decl] of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const s of sel.split(",")) {
      const key = s.trim()
      rules.set(key, `${rules.get(key) ?? ""}${decl}`)
    }
  }
  return rules
}
