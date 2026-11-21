import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { configDefaults, defineConfig } from "vitest/config"

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 3000,
    strictPort: true,
  },
  build: {
    outDir: "build",
    rollupOptions: {
      // The output and stage windows get their own small entries.
      input: {
        main: path.resolve(__dirname, "index.html"),
        output: path.resolve(__dirname, "output.html"),
        stage: path.resolve(__dirname, "stage.html"),
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    // Agent worktrees carry their own copies of the test suite — never run
    // them from the main checkout (stale tests against evolved stores).
    exclude: [...configDefaults.exclude, "**/.worktrees/**"],
  },
})
