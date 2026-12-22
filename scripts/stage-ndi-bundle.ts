// Runs before every installer build (tauri.bundle.conf.json beforeBuildCommand).
// Copies this platform's NDI runtime, NDI's license files and our end-user terms
// into sdk/ndi/bundle, which the installer ships as the `ndi` resource folder.
// The SDK isn't in git, so this stops the build when it hasn't been fetched:
// an installer without NDI must never go out by accident.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { join, relative } from "node:path"

const root = join(import.meta.dir, "..")
const sdk = join(root, "sdk/ndi")
const stage = join(sdk, "bundle")

// [source in sdk/ndi, name in the installer's ndi folder]. The names must match
// library_file_names() in src-tauri/crates/broadcast/src/ndi.rs. macOS ships
// its libndi.dylib as a framework (bundle.macOS.frameworks), not from here.
const runtime: Record<string, [string, string] | null> = {
  linux: ["linux/libndi.so", "libndi.so.6"],
  win32: ["windows/Processing.NDI.Lib.x64.dll", "Processing.NDI.Lib.x64.dll"],
  darwin: null,
}
const sdkPlatform: Record<string, string> = { linux: "linux", win32: "windows", darwin: "macos" }

const platform = process.platform
if (!(platform in runtime)) {
  console.error(`stage-ndi-bundle: no NDI runtime for ${platform}`)
  process.exit(1)
}

const lib = runtime[platform]
const files: [string, string][] = [
  ...(lib ? [lib] : []),
  ["NDI SDK License Agreement.txt", "NDI SDK License Agreement.txt"],
  ["libndi_licenses.txt", "libndi_licenses.txt"],
]
const needed = files.map(([from]) => join(sdk, from))
if (platform === "darwin") needed.push(join(sdk, "macos/libndi.dylib"))

const missing = needed.filter((p) => !existsSync(p))
if (missing.length > 0) {
  console.error(
    `The NDI SDK isn't in sdk/ndi, so this installer would ship without NDI.\n` +
      `Missing: ${missing.map((p) => relative(root, p)).join(", ")}\n` +
      `Fetch it from NDI first: bun run download:ndi-sdk ${sdkPlatform[platform]}\n` +
      `(in CI, set NDI_ACCEPT_LICENSE=yes to accept NDI's SDK license).`,
  )
  process.exit(1)
}

rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
for (const [from, to] of files) copyFileSync(join(sdk, from), join(stage, to))
copyFileSync(join(root, "src-tauri/EULA-NDI.txt"), join(stage, "EULA-NDI.txt"))
console.log(`Staged NDI for ${platform} in sdk/ndi/bundle`)
