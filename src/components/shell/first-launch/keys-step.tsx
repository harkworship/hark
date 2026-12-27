/** Setup: try the keys a service needs. */
import { useState, useEffect } from "react"
import {
  START as PRACTICE,
  press,
  TILES,
  screenPart,
  previewPart,
  type Tile,
  type PracticeKey,
} from "@/lib/practice"
import { useBindings } from "@/lib/hotkeys-live"
import { matchAction, formatBinding, type ActionId } from "@/lib/hotkeys"
import { isTab } from "@/lib/keys"
import { Button } from "@/components/ui/button"
import { setup } from "@/engine/first-launch"
import { cn } from "@/lib/utils"
import { CheckIcon } from "lucide-react"
import { Layout, CARD, Glow } from "./layout"

/** What each tile on the Keys step shows. */
const TILE_INFO: Record<Tile, { keys: Array<ActionId | "take">; title: string; detail: string }> = {
  take: { keys: ["take"], title: "Show", detail: "Preview goes on screen" },
  blank: {
    keys: ["blank", "clear"],
    title: "Blank or clear",
    detail: "Press again to bring it back",
  },
  heard: { keys: ["showHeard"], title: "Show what Hark heard", detail: "From the card at the top" },
  preview: {
    keys: ["prevSlide", "nextSlide"],
    title: "Step through Preview",
    detail: "The parts of what's cued",
  },
  screen: {
    keys: ["livePrev", "liveNext"],
    title: "Step through On screen",
    detail: "What the room sees",
  },
  schedule: {
    keys: ["prevItem", "nextItem"],
    title: "Schedule",
    detail: "Cue the previous or next item",
  },
  findSong: { keys: ["findSong"], title: "Hymns and songs", detail: "Find one from anywhere" },
  openBible: { keys: ["openBible"], title: "Bible", detail: "Open it from anywhere" },
  openLibrary: { keys: ["openLibrary"], title: "Library", detail: "Songs, media and slides" },
}

/** Whether a key press lands on a control that uses it, so practice leaves it alone. */
function controlKeeps(e: KeyboardEvent): boolean {
  const t = e.target instanceof Element ? e.target : null
  if (t?.closest("input, textarea, select, [contenteditable='true']")) return true
  const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
  return plain && (e.key === " " || e.key === "Enter") && !!t?.closest("button, a, [role='radio']")
}

export function KeysStep() {
  const [p, setP] = useState(PRACTICE)
  const bindings = useBindings()

  // The app's own keys are quiet while setup shows, so the step hears them
  // first, on the way down, and keeps them from anything else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTab(e) || e.key === "Escape" || controlKeeps(e)) return
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
      const key: PracticeKey | null =
        plain && (e.key === " " || e.key === "Enter") ? "take" : matchAction(bindings, e)
      if (!key) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat && (key === "take" || key === "blank" || key === "clear")) return
      setP((s) => press(s, key))
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [bindings])

  const next = TILES.find((t) => !p.tried.has(t))
  const onScreen = screenPart(p)
  const cuedName = previewPart(p)
  return (
    <Layout
      n={4}
      title="Learn the keys"
      intro="These keys run most of a service. Press each one and watch it work. This is practice, so nobody else sees it."
      back="library"
      action={
        <Button size="lg" className="short:h-10" onClick={() => setup.goto("try")}>
          Continue
        </Button>
      }
      card={
        <section
          data-slot="first-launch-card"
          className={cn(CARD, "gap-5 short:gap-3 tight:gap-2.5")}
        >
          <Glow />
          {/* The monitors drop under the heading when the card is too narrow for both. */}
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
              <h3 className="font-display text-3xl leading-tight font-semibold short:text-2xl">
                Press each key
              </h3>
              {/* What the last key did, in place of the line it replaces, so the
                  card keeps its height. The live region below reads it out. */}
              <p aria-hidden className="line-clamp-2 text-sm text-text-2" data-slot="keys-shown">
                {p.said || "The practice screen shows what each one does."}
              </p>
              <p data-slot="keys-tried" className="mt-2 text-sm font-semibold short:mt-1">
                {p.tried.size} of {TILES.length} tried
              </p>
            </div>
            <div className="flex shrink-0 gap-3">
              <Monitor
                slot="practice-preview"
                label="Preview"
                text={cuedName ?? "Nothing cued"}
                dim={cuedName === null}
              />
              <Monitor
                slot="practice-screen"
                label="Practice screen"
                text={
                  p.cover === "black"
                    ? "Blank"
                    : p.cover === "clear"
                      ? "Words cleared"
                      : (onScreen ?? "Nothing yet")
                }
                dim={p.cover !== "none" || onScreen === null}
              />
            </div>
          </div>
          <p aria-live="polite" className="sr-only" data-slot="keys-said">
            {p.said}
          </p>
          <ul className="grid min-h-0 grid-cols-3 gap-2.5 tight:gap-2">
            {TILES.map((t) => (
              <KeyTile key={t} tile={t} tried={p.tried.has(t)} next={t === next} />
            ))}
          </ul>
        </section>
      }
      below={
        <p className="px-2 text-sm text-on-canvas-muted">
          Press {formatBinding(bindings.help)} any time to see every key. You can change them in
          Settings, under Shortcuts.
        </p>
      }
    />
  )
}

/** Preview or the practice screen, shown small. Neither is the room. */
function Monitor({
  slot,
  label,
  text,
  dim = false,
}: {
  slot: string
  label: string
  text: string
  dim?: boolean
}) {
  return (
    <div className="flex w-36 flex-col gap-1.5 short:w-32">
      <span className="text-compact text-text-2">{label}</span>
      <span
        data-slot={slot}
        className={cn(
          "flex h-20 items-center justify-center rounded-md border border-hairline bg-ink px-2 text-center font-display text-lg leading-tight font-semibold short:h-14 short:text-base",
          dim && "text-text-3",
        )}
      >
        {text}
      </span>
    </div>
  )
}

function KeyTile({ tile, tried, next }: { tile: Tile; tried: boolean; next: boolean }) {
  const bindings = useBindings()
  const info = TILE_INFO[tile]
  // Each key as its keycaps, so "Ctrl K" is two caps and ← is one.
  const caps = info.keys.flatMap((id) =>
    id === "take" ? ["Space"] : formatBinding(bindings[id]).split(" ").filter(Boolean),
  )
  return (
    <li
      data-tile={tile}
      data-tried={tried}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-tile bg-raised p-4 short:gap-2 short:p-3",
        next && "ring-[1.5px] ring-sel-edge",
      )}
    >
      <span className="flex flex-wrap items-center gap-1.5">
        {caps.map((c, i) => (
          <kbd
            key={i}
            className="flex h-8 min-w-8 items-center justify-center rounded-md bg-ink px-2 font-sans text-sm font-semibold short:h-7 short:min-w-7"
          >
            {c}
          </kbd>
        ))}
        {tried && <CheckIcon aria-label="Tried" className="ml-auto size-4 text-text-2" />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-semibold">{info.title}</span>
        <span className="truncate text-compact text-text-2">
          {next ? "Try it now" : info.detail}
        </span>
      </span>
    </li>
  )
}
