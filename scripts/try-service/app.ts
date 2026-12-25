import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"
import { type HarkWindow, openWindow, type WindowName } from "./window"

const ID = "com.hijackermills.hark"

/** What Hark's log says once the Bible library, the page and the verse model all work. */
const STARTED = ["Library opened from", "Active translation set to", "Verse embeddings loaded"]

const started = new Set<ChildProcess>()
const stopAll = () => {
  for (const child of started) child.kill()
}
process.on("exit", stopAll)
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1))

/** Reads until `good` says yes, and says what it last saw if that never comes. */
export async function until<T>(
  what: string,
  read: () => T | Promise<T>,
  good: (seen: T) => boolean = Boolean,
  seconds = 15,
): Promise<T> {
  const end = performance.now() + seconds * 1000
  for (;;) {
    const seen = await read()
    if (good(seen)) return seen
    if (performance.now() > end)
      throw new Error(
        `Waited ${String(seconds)} seconds for ${what}. Last seen: ${JSON.stringify(seen)?.slice(0, 1500)}`,
      )
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/**
 * Where this run keeps Hark's files. Linux and its log follow the folders they're
 * given. Windows and macOS always use the account's own, so there this only runs
 * on a computer that has never had Hark, and never touches anybody's services.
 */
export function placeFor(home: string) {
  if (process.platform === "linux") {
    const folders = {
      XDG_DATA_HOME: join(home, "data"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
    }
    for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true })
    return { env: folders, log: join(folders.XDG_DATA_HOME, ID, "logs/Hark.log") }
  }
  const { APPDATA = "", LOCALAPPDATA = "" } = process.env
  const [used, log] =
    process.platform === "win32"
      ? [[join(APPDATA, ID), join(LOCALAPPDATA, ID)], join(LOCALAPPDATA, ID, "logs/Hark.log")]
      : [
          [join(homedir(), "Library/Application Support", ID), join(homedir(), "Library/Logs", ID)],
          join(homedir(), "Library/Logs", ID, "Hark.log"),
        ]
  const mine = used.find((folder) => existsSync(folder))
  if (mine)
    throw new Error(`Hark has been used on this computer, and this would change its files: ${mine}`)
  return { env: {}, log }
}

/** A screen of our own on Linux, so nothing opens on the one somebody is using. */
export async function ownScreen(): Promise<Record<string, string>> {
  if (process.platform !== "linux") return {}
  if (spawnSync("Xvfb", ["-help"]).error)
    throw new Error("This needs Xvfb. On Ubuntu: sudo apt install xvfb")
  const screen = spawn(
    "Xvfb",
    ["-displayfd", "3", "-screen", "0", "1366x768x24", "-nolisten", "tcp", "-noreset"],
    { stdio: ["ignore", "ignore", "ignore", "pipe"] },
  )
  started.add(screen)
  let number = ""
  screen.stdio[3]!.on("data", (part: Buffer) => (number += part.toString()))
  await until("a screen to open Hark on", () => number.endsWith("\n"))
  return {
    DISPLAY: `:${number.trim()}`,
    GDK_BACKEND: "x11",
    WAYLAND_DISPLAY: "",
    // The desktop's own services can't reach this screen, and Hark would wait 25 seconds for them.
    DBUS_SESSION_BUS_ADDRESS: "disabled:",
    NO_AT_BRIDGE: "1",
  }
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as { port: number }
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** One start of Hark, from its first line in the log to its last. */
export interface Hark {
  /** One of its windows, waiting for it to be there. */
  window: (name: WindowName) => Promise<HarkWindow>
  /** What it has written to its log since it started. */
  log: () => string
  /** Throws if it has closed or panicked. */
  check: () => void
  /** Waits for it to close by itself. */
  closed: () => Promise<void>
}

export async function startHark(
  program: string,
  place: ReturnType<typeof placeFor>,
  screen: Record<string, string>,
): Promise<Hark> {
  const before = existsSync(place.log) ? statSync(place.log).size : 0
  const port = await freePort()
  const app = spawn(program, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      ...screen,
      ...place.env,
      // The way in for a developer's inspector, one for each kind of web view.
      WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${String(port)}`,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${String(port)}`,
    },
  })
  started.add(app)
  let ended: string | null = null
  app.on("error", (error) => (ended = error.message))
  app.on("exit", (code, signal) => (ended = signal ?? String(code)))

  const log = () => {
    if (!existsSync(place.log)) return ""
    const all = readFileSync(place.log)
    return all.subarray(all.length < before ? 0 : before).toString()
  }
  const check = () => {
    const panic = log()
      .split("\n")
      .find((line) => line.includes("[PANIC]"))
    if (panic) throw new Error(`Hark hit a fault of its own: ${panic}`)
    if (ended !== null) throw new Error(`Hark closed by itself (${ended})`)
  }
  await until(
    "Hark to start",
    () => {
      check()
      const said = log()
      return STARTED.filter((line) => !said.includes(line))
    },
    (missing) => missing.length === 0,
    180,
  )
  return {
    log,
    check,
    async window(name) {
      const found = await until(`the ${name} window`, () => openWindow(port, name), Boolean, 30)
      return found!
    },
    async closed() {
      await until("Hark to close", () => ended !== null)
      started.delete(app)
      if (ended !== "0") throw new Error(`Hark closed with a fault (${String(ended)})`)
    },
  }
}
