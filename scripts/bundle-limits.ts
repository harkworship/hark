import { gzipSync } from "node:zlib"
import type { Plugin } from "vite"

/**
 * The most JavaScript each window may load at start, and all of Hark together, in KB
 * gzipped. It has to feel instant on an old laptop, and a size creeps up unseen. Raise a
 * number when what it buys is worth it, and say so in the pull request.
 */
const LIMITS: Record<string, number> = { main: 450, output: 165, stage: 80, everything: 650 }

export function bundleLimits(): Plugin {
  return {
    name: "hark-bundle-limits",
    apply: "build",
    // Last, once the other plugins have made the code small.
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const size = new Map<string, number>()
        for (const file of Object.values(bundle)) {
          if (file.type === "chunk") size.set(file.fileName, gzipSync(file.code).length / 1000)
        }
        const add = (file: string, seen: Set<string>) => {
          const chunk = bundle[file]
          if (chunk?.type !== "chunk" || seen.has(file)) return seen
          seen.add(file)
          for (const needed of chunk.imports) add(needed, seen)
          return seen
        }
        const starts = Object.values(bundle).filter((f) => f.type === "chunk" && f.isEntry)
        for (const [name, limit] of Object.entries(LIMITS)) {
          const entry = starts.find((f) => f.type === "chunk" && f.name === name)
          if (!entry && name !== "everything") this.error(`No window is called ${name}.`)
          const files = entry ? add(entry.fileName, new Set()) : new Set(size.keys())
          // The main window paints its loader first, and imports the app a moment later.
          if (name === "main" && entry?.type === "chunk")
            for (const file of entry.dynamicImports) add(file, files)
          const total = [...files].reduce((sum, file) => sum + (size.get(file) ?? 0), 0)
          const line = `JavaScript in ${name}: ${total.toFixed(0)} of ${limit} KB gzipped`
          if (total > limit) this.error(`${line}. See scripts/bundle-limits.ts.`)
          this.info(line)
        }
      },
    },
  }
}
