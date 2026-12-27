/**
 * Runs a short church service on the real Hark, from outside, and stops at the
 * first thing that goes wrong. Every pull request has to get through it.
 *
 * It presses what an operator presses and then looks at the room's own window.
 * After every step the room must show exactly what that step says and nothing
 * else on the way, so a change that puts something on screen by accident fails
 * here even when every other test passes.
 *
 * macOS gives no way into its web view, so there it only checks that Hark starts.
 *
 * Usage: bun run scripts/try-service.ts <the Hark program> [a folder for the evidence]
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { type Hark, ownScreen, placeFor, startHark, until } from "./try-service/app"
import type { HarkWindow } from "./try-service/window"

const [program, evidence] = process.argv.slice(2)
if (!program) throw new Error("Say which Hark to try, such as src-tauri/target/debug/Hark")

const home = mkdtempSync(join(tmpdir(), "hark-try-service-"))
const place = placeFor(home)
let hark: Hark
let main: HarkWindow
let room: HarkWindow
/** What the room is meant to be showing: "off", "nothing", or the item's name. */
let onAir = "off"

const why = (error: unknown) => (error instanceof Error ? error.message : String(error))
const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1)
const words = (part: string) => main.run((hands, part) => hands.words(part) ?? "", part)
const sees = (piece: string, wanted: string) =>
  until(
    `"${wanted}" in ${piece}`,
    () => words(piece),
    (seen) => seen.includes(wanted),
  )
const PREVIEW = "[data-piece=preview]"
/** What's in Preview, in words. Its own monitor draws them as a picture. */
const WAITING = "[data-piece=slides] [data-side=preview]"
const ON_SCREEN = "[data-piece=program]"
const SCHEDULE = "[data-piece=schedule]"
const ISLAND = "[data-slot=island]"
const DIALOG = "[role=dialog]"

const press = (name: string, within?: string) =>
  until(`"${name}" to press`, () =>
    main.run(
      (hands, [name, within]) => {
        if (!hands.has(name, within)) return false
        hands.press(name, within)
        return true
      },
      [name, within ?? "body"] as const,
    ),
  )
const key = (key: string, ctrlKey = false) =>
  main.run((hands, [key, ctrlKey]) => hands.key(key, { ctrlKey }), [key, ctrlKey] as const)
/** Closes the menu or finder that's open, and waits for it to go, as a person would. */
const closeDialog = async () => {
  await key("Escape")
  await until(
    "the dialog to close",
    () => words(DIALOG),
    (seen) => seen === "",
  )
}
const type = async (field: string, text: string) => {
  await until(`"${field}" to type in`, () => main.run((hands, name) => hands.has(name), field))
  await main.run((hands, [name, text]) => hands.type(name, text), [field, text] as const)
}
const isOpen = (which: "live_output_is_open" | "stage_display_is_open") =>
  main.run((hands, which) => hands.ask<boolean>(which), which)

/** What is painted in the room's window at this moment. */
async function roomShows(): Promise<string> {
  if (!(await isOpen("live_output_is_open"))) return "off"
  return room.run(async (hands) => {
    const layers = [...document.querySelectorAll<HTMLElement>("[data-frame-layer]")]
    const keyOf = (name: string) =>
      layers
        .filter((layer) => layer.dataset.frameLayer === name)
        .map((layer) => layer.dataset.frameKey)
        .join(" and ")
    const alert = document.querySelector<HTMLElement>("[data-slot=room-alert]")
    if ([...layers, alert].some((layer) => layer && getComputedStyle(layer).opacity !== "1"))
      return "a change halfway"
    const over = alert ? ` under the alert "${alert.innerText.trim()}"` : ""
    if (keyOf("background") === "__black__" && !keyOf("foreground")) return `nothing${over}`
    const sent = await hands.ask<{
      backgroundKey: string
      foregroundKey: string | null
      verse?: { reference: string; segments: { text: string }[] } | null
      media?: { name: string } | null
      slide?: object | null
    }>("get_live_output")
    if (
      sent.backgroundKey !== keyOf("background") ||
      (sent.foregroundKey ?? "") !== keyOf("foreground")
    )
      return "something it wasn't sent"
    // A slide says what it is in its own words, so those are read off the screen.
    const name = sent.slide
      ? document.body.innerText.trim()
      : (sent.media?.name ?? sent.verse?.reference ?? "something with no name")
    const front = layers.at(-1)!
    const picture = front.querySelector("img")
    const canvas = front.querySelector("canvas")
    // A verse and a hymn are drawn as a picture, so their words are checked as they're drawn.
    const letters = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase()
    const drawn = letters(canvas?.dataset.drew ?? "")
    if (sent.verse?.segments.some(({ text }) => !drawn.includes(letters(text))))
      return `${name} without all its words`
    const painted = canvas
      ? canvas
          .getContext("2d")!
          .getImageData(0, 0, canvas.width, canvas.height)
          .data.reduce((count, part, at) => count + Number(at % 4 === 3 && part > 200), 0)
      : picture
        ? picture.naturalWidth
        : front.innerText.trim().length
    return (painted > 0 ? name.replace(/\s+/g, " ") : `an empty frame for ${name}`) + over
  })
}

/** Keeps a list of every frame the room's window has put up, and the words drawn on each. */
const watchRoom = () =>
  room.run(() => {
    const drawing = CanvasRenderingContext2D.prototype
    const { fillText } = drawing
    drawing.fillText = function (text, ...where) {
      const { dataset } = this.canvas
      dataset.drew = `${dataset.drew ?? ""} ${text}`
      fillText.call(this, text, ...where)
    }
    const put: string[] = []
    Object.assign(window, { harkRoomPut: put })
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes)
        for (const node of addedNodes)
          if (node instanceof HTMLElement)
            for (const layer of [node, ...node.querySelectorAll<HTMLElement>("[data-frame-layer]")])
              if (layer.dataset.frameKey) put.push(layer.dataset.frameKey)
    }).observe(document.body, { childList: true, subtree: true })
  })
const roomHasPut = () =>
  room.run(() => (window as unknown as { harkRoomPut: string[] }).harkRoomPut.splice(0))

/** Waits until the room shows this and only this. */
async function roomIs(wanted: string) {
  await until(`the room to show ${wanted}`, roomShows, (seen) => seen === wanted)
  const put = await roomHasPut()
  if (wanted === onAir && wanted !== "off" && put.length > 0)
    throw new Error(`The room was meant to keep ${wanted}, and was also sent ${put.join(", ")}`)
  onAir = wanted
}

const problem = () =>
  main.run(() => document.querySelector("[data-slot=problem-alert]")?.textContent?.trim() ?? "")

/** One thing an operator does, and what the room must show once it's done. */
async function step(what: string, leaves: string, work: () => Promise<unknown>) {
  const began = performance.now()
  try {
    await work()
    await roomIs(leaves)
    hark.check()
    const told = await problem()
    if (told) throw new Error(`Hark reported a problem nobody expected: ${told}`)
    const errors = [...main.errors, ...room.errors]
    if (errors.length > 0) throw new Error(`The page logged errors: ${errors.join("; ")}`)
  } catch (error) {
    console.log(`  FAILED  ${what}`)
    const seen = await roomShows().catch(() => "no answer")
    throw new Error(`${why(error)} (The room: ${seen})`)
  }
  console.log(`  passed  ${what} (${seconds(began)} s)`)
}

async function open(screen: Record<string, string>) {
  hark = await startHark(resolve(program!), place, screen)
  if (process.platform === "darwin") return
  main = await hark.window("main")
  room = await hark.window("room")
  await watchRoom()
  await press("Skip setup for now")
  await sees(ON_SCREEN, "Nothing on screen")
}

async function service(screen: Record<string, string>) {
  await step("A verse goes to Preview and nowhere else", "off", async () => {
    await key("j", true)
    await type("Reference", "John 3:16")
    await key("Enter")
    await sees(WAITING, "In Preview · Verse 16 of 36")
    await sees(ON_SCREEN, "Nothing on screen")
  })
  await step(
    "The main screen turns on black, with the verse still waiting",
    "nothing",
    async () => {
      await press("Screens")
      await press("Main screen", DIALOG)
      await until("the main screen to open", () => isOpen("live_output_is_open"))
      await closeDialog()
    },
  )
  await step("Show puts the verse on screen", "John 3:16 (KJV)", async () => {
    await key(" ")
    await sees(ON_SCREEN, "On air John 3:16 (KJV)")
  })
  await step("Blank hides it and brings the same verse back", "John 3:16 (KJV)", async () => {
    await key("b")
    await roomIs("nothing")
    await sees(ON_SCREEN, "Screen is blank")
    await key("b")
  })
  await step("The down arrow shows the next verse", "John 3:17 (KJV)", () => key("ArrowDown"))
  await step("An alert being typed stays with the operator", onAir, async () => {
    await key("a")
    await type("Words", "Car 21 is blocking the gate")
  })
  const alerted = 'John 3:17 (KJV) under the alert "Car 21 is blocking the gate"'
  await step("Show puts the alert over the verse", alerted, async () => {
    await press("Show to the room", DIALOG)
    await closeDialog()
    await sees(ON_SCREEN, "Remove alert")
  })
  await step("Blank hides the alert with the verse, and brings both back", alerted, async () => {
    await key("b")
    await roomIs("nothing")
    await key("b")
  })
  await step("Shift and A takes the alert down and leaves the verse", "John 3:17 (KJV)", () =>
    main.run((hands) => hands.key("A", { shiftKey: true })),
  )
  await step("Turning the main screen off in a service asks first", "John 3:17 (KJV)", async () => {
    await press("Screens")
    await press("Main screen", DIALOG)
    await press("Keep it on", DIALOG)
  })
  await step("The stage screen shows the verse and a message", "off", async () => {
    await press("Main screen", DIALOG)
    await press("Turn off", DIALOG)
    await roomIs("off")
    await press("Stage screen", DIALOG)
    await until("the stage screen to open", () => isOpen("stage_display_is_open"))
    await type("Message to the stage", "Two minutes left")
    await key("Enter")
    const stage = await hark.window("stage")
    await until(
      "the verse and the message on the stage screen",
      () => stage.run(() => document.body.innerText.replace(/\s+/g, " ")),
      (seen) =>
        seen.includes("For God sent not his Son") &&
        /next: john 3:18/i.test(seen) &&
        seen.includes("Two minutes left"),
    )
    if (stage.errors.length > 0) throw new Error(stage.errors.join("; "))
    stage.close()
    await press("Stage screen", DIALOG)
    await until(
      "the stage screen to close",
      () => isOpen("stage_display_is_open"),
      (open) => !open,
    )
  })
  await step("The main screen comes back with the same verse", "John 3:17 (KJV)", async () => {
    await press("Main screen", DIALOG)
    await until("the main screen to open", () => isOpen("live_output_is_open"))
    await closeDialog()
  })
  await step("A hymn is found by name and waits in Preview", "John 3:17 (KJV)", async () => {
    await key("k", true)
    await type("Find a song", "amazing grace")
    await sees(DIALOG, "Amazing Grace")
    await key("Enter")
    await sees(WAITING, "Amazing Grace")
  })
  await step("Show puts the hymn on screen", "Amazing Grace · #14 · Verse 1", async () => {
    await press("Show", PREVIEW)
    await sees(ON_SCREEN, "On air Verse 1 of 4")
  })
  await step("A verse is found by what it means", onAir, async () => {
    await key("k", true)
    await press("Bible", DIALOG)
    await type("Find a song", "worry about tomorrow")
    await sees(DIALOG, "Matthew 6:34")
    await closeDialog()
  })
  await step("A verse heard in the sermon waits for the operator", onAir, async () => {
    await main.run((hands) =>
      hands.ask("plugin:event|emit", {
        event: "verse_detections",
        payload: {
          session: 1,
          data: [
            {
              verse_ref: "Romans 8:28",
              verse_text: "",
              book_name: "Romans",
              book_number: 45,
              chapter: 8,
              verse: 28,
              confidence: 0.97,
              source: "direct",
              auto_queued: true,
              transcript_snippet: "Romans 8 verse 28",
              is_chapter_only: false,
              translation_id: 0,
            },
          ],
        },
      }),
    )
    await sees(ISLAND, "Romans 8:28")
    await sees(SCHEDULE, "Romans 8:28")
    await press("Not now", ISLAND)
  })
  await step("Slides join the schedule, which goes to Preview in order", onAir, async () => {
    await key("l", true)
    await press("Add to schedule", DIALOG)
    await sees(SCHEDULE, "Welcome (sample)")
    await closeDialog()
    await key("PageDown")
    await sees(WAITING, "Romans 8")
    await key("PageDown")
    await sees(WAITING, "Welcome (sample)")
  })
  await step("Show puts the slide on screen", "Welcome to our worship service", () => key(" "))
  await step("A picture is brought in and waits in Preview", onAir, async () => {
    await key("l", true)
    await press("Media", DIALOG)
    await sees(DIALOG, "No media yet")
    await main.run((hands) => hands.dropPicture("Harvest.png", "No media yet"))
    await press("Harvest", DIALOG)
    await sees(WAITING, "Harvest")
    await closeDialog()
  })
  await step("Show puts the picture on screen", "Harvest", () => key(" "))
  await step("Clear slide empties the room", "nothing", async () => {
    await press("Clear slide")
    await sees(ON_SCREEN, "Nothing on screen")
  })
  await step("Listening with no speech model says why it can't", "nothing", async () => {
    await press("Start listening")
    await sees(ISLAND, "Couldn't start transcription")
    await press("Dismiss", ISLAND)
    await until("the message to go", problem, (told) => !told)
  })
  await step(
    "Hark closes when it's asked to, and opens with the schedule kept",
    "off",
    async () => {
      // The page goes with the window, so nothing is left to answer this.
      void main
        .run((hands) =>
          hands.ask("plugin:event|emit_to", {
            target: { kind: "Window", label: "main" },
            event: "tauri://close-requested",
            payload: null,
          }),
        )
        .catch(() => {})
      await hark.closed()
      main.close()
      room.close()
      await open(screen)
      await sees(SCHEDULE, "Romans 8:28")
      await sees(SCHEDULE, "Welcome (sample)")
      onAir = "off"
    },
  )
}

/** Pictures of both windows and Hark's log, for whoever has to find the fault. */
async function keepEvidence(folder: string) {
  mkdirSync(folder, { recursive: true })
  if (existsSync(place.log)) cpSync(place.log, join(folder, "Hark.log"))
  for (const [name, window] of Object.entries({ main, room })) {
    // A hidden window has no picture to give, and that mustn't hide the real fault.
    const picture = await window?.picture().catch(() => null)
    if (picture)
      writeFileSync(join(folder, `${name}.png`), Buffer.from(picture.split(",")[1]!, "base64"))
  }
}

const began = performance.now()
try {
  const screen = await ownScreen()
  await open(screen)
  console.log(
    `  passed  Hark starts with its Bible, its page and its verse model (${seconds(began)} s)`,
  )
  if (process.platform !== "darwin") await service(screen)
  console.log(`The service went well (${seconds(began)} s).`)
  process.on("exit", () => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
} catch (error) {
  console.log(process.env.GITHUB_ACTIONS ? `::error::${why(error)}` : why(error))
  if (evidence) await keepEvidence(evidence)
  process.exitCode = 1
}
process.exit()
