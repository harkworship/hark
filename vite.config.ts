import { readFileSync } from "fs"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { configDefaults, defineConfig } from "vitest/config"
import { bundleLimits } from "./scripts/bundle-limits"

/** The app version lives in the Tauri config, which the installer reads too. */
const { version } = JSON.parse(
  readFileSync(path.resolve(__dirname, "src-tauri/tauri.conf.json"), "utf8"),
) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), bundleLimits()],
  define: {
    __HARK_VERSION__: JSON.stringify(version),
  },
  server: {
    port: 3000,
    strictPort: true,
  },
  build: {
    outDir: "build",
    rollupOptions: {
      // The output, stage and installer windows get their own small entries.
      input: {
        main: path.resolve(__dirname, "index.html"),
        output: path.resolve(__dirname, "output.html"),
        stage: path.resolve(__dirname, "stage.html"),
        install: path.resolve(__dirname, "install.html"),
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Radix's scroll lock kills touchpad scrolling in WebKitGTK. See the file.
      "react-remove-scroll": path.resolve(__dirname, "./src/lib/no-scroll-lock.tsx"),
    },
  },
  test: {
    // Agent worktrees carry their own copies of the test suite — never run
    // them from the main checkout (stale tests against evolved stores).
    exclude: [...configDefaults.exclude, "**/.worktrees/**"],
    // No test waits on the real clock, so only a hang gets this far. The
    // 5 second default fails good tests when several agents share the machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // A new order every run, so a test that leans on the one before it fails.
    // Each run prints its seed, and `--sequence.seed=N` runs that order again.
    sequence: { shuffle: { tests: true } },
    // Node 25 and newer have a `localStorage` of their own, always empty here,
    // which hides the one jsdom gives each test.
    execArgv: ["--no-experimental-webstorage"],
  },
})
