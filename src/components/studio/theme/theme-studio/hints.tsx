/** The lines under the stage: keys, readability and sample verses. */
import type { ThemePanel } from "../studio-ui"
import { keysToSlideWhenGone } from "../focus"
import { useThemeUi, themeUi, chorusOnShow } from "../studio-ui"
import { useBroadcastStore } from "@/stores"
import { hasPicture, darkenPhoto, edit } from "../actions"
import { KEY } from "../../keys"
import { HintRow, Chip } from "../../shell"
import { Button } from "@/components/ui/button"
import { SAMPLES } from "../samples"
import { LayersIcon } from "lucide-react"

type Hint = [string, string]

const PANEL_HINTS: Record<ThemePanel, Hint[]> = {
  fonts: [
    ["Click", "Use this font"],
    ["Esc", "Close"],
  ],
  effects: [
    ["Click", "Use this effect"],
    ["Esc", "Close"],
  ],
  adjust: [
    ["Drag", "Set a slider"],
    ["Esc", "Close"],
  ],
  filters: [
    ["Click", "Use this filter"],
    ["Esc", "Close"],
  ],
  colour: [
    ["Drag", "Move a stop"],
    ["Esc", "Close"],
  ],
}

/** The hint row under the slide: what the keys and mouse do right now. */
function useHints(): Hint[] {
  const menuOpen = useThemeUi((s) => s.menuOpen)
  const trial = useThemeUi((s) => !!s.trial)
  const compare = useThemeUi((s) => s.compare)
  const panel = useThemeUi((s) => s.panel)
  const sel = useThemeUi((s) => s.sel)
  const movePhoto = useThemeUi((s) => s.movePhoto)
  const looks = useThemeUi((s) => s.tab === "looks" && s.drawerOpen)
  const layouts = useThemeUi((s) => s.mode === "song" && s.tab === "layouts" && s.drawerOpen)
  const song = useThemeUi((s) => s.mode === "song")
  const picture = useBroadcastStore((s) => hasPicture(s.draftTheme))
  const video = useBroadcastStore((s) => s.draftTheme?.background.type === "video")
  if (menuOpen) return [["Esc", "Close"]]
  if (movePhoto)
    return [
      ["Drag", "Move the photo inside"],
      ["Arrow keys", "Nudge, Shift for more"],
      ["Esc", "Done"],
    ]
  if (trial)
    return [
      ["Hover", "Preview"],
      ["Click", "Try another look"],
      ["Esc", "Go back"],
    ]
  if (compare)
    return [
      ["Drag", "Move the split"],
      ["Esc", "Stop comparing"],
    ]
  if (panel) return PANEL_HINTS[panel]
  if (sel === "logo")
    return [
      ["Drag", "Move the logo"],
      ["Shift-drag a corner", "Keep its shape"],
      ["Right-click", "More options"],
    ]
  if (sel === "verse" || sel === "reference" || sel === "label")
    return [
      ["Drag", "Move"],
      ["Arrow keys", "Nudge, Shift for 10"],
      ["Right-click", "More options"],
    ]
  if (sel === "background" && picture)
    return [
      ["Double-click", "Move the photo inside"],
      ["Del", video ? "Remove video" : "Remove photo"],
      ["Esc", "Clear the pick"],
    ]
  if (sel === "background" || sel === "shade")
    return [
      ["Click the words", "Pick the text"],
      ["Esc", "Clear the pick"],
    ]
  if (looks)
    return [
      ["Hover", "Preview"],
      ["Click", "Try this look"],
      [KEY.undo, "Undo"],
    ]
  if (layouts)
    return [
      ["Hover", "Preview"],
      ["Click", "Use this layout"],
      [KEY.undo, "Undo"],
    ]
  if (song)
    return [
      ["Click", "Pick a layer"],
      ["PgDn PgUp", "Next or last slide"],
      [KEY.undo, "Undo"],
    ]
  return [
    ["Click", "Pick a layer"],
    [KEY.zoom, "Zoom"],
    [KEY.undo, "Undo"],
  ]
}

/** Its own component so a change of hint doesn't re-render the stage. */
export function StageHints() {
  return <HintRow hints={useHints()} />
}

/** "Easy to read" or the amber "Hard to read" banner for the sample on show. */
export function ReadabilityLine() {
  const name = useThemeUi((s) => (s.samples[s.sample] ?? s.samples[0])?.name ?? "")
  const result = useThemeUi((s) => s.readability[s.sample] ?? null)
  const skipped = useThemeUi((s) => s.readSkipped)
  const picture = useBroadcastStore((s) => hasPicture(s.draftTheme))
  const previewing = useThemeUi((s) => !!s.trial)
  const shadeOn = useBroadcastStore((s) => !!s.draftTheme?.textBox.enabled)
  if (skipped) {
    return (
      <p className="text-compact text-text-2" role="status">
        Not checked · The readability check does not cover video
      </p>
    )
  }
  if (!result) {
    return (
      <p className="text-compact text-text-2" role="status">
        Checking how easy {name} is to read
      </p>
    )
  }
  if (result.ok) {
    return (
      <p className="flex items-center gap-2 text-compact text-text-2" role="status">
        <span aria-hidden className="size-2 rounded-full bg-text-2" />
        Easy to read · {name}
      </p>
    )
  }
  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-3 rounded-full border border-warning/60 bg-warning/10 py-1 pr-1 pl-3"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      <span className="truncate text-compact text-text">
        <span className="font-semibold">Hard to read · {name}</span>
        <span className="text-text-2">
          {" "}
          · {picture ? "Darken the photo or add a shade" : "Change the text or background colour"}
        </span>
      </span>
      {!previewing &&
        (picture ? (
          <Button ref={keysToSlideWhenGone} size="sm" variant="secondary" onClick={darkenPhoto}>
            Darken photo
          </Button>
        ) : !shadeOn ? (
          <Button
            ref={keysToSlideWhenGone}
            size="sm"
            variant="secondary"
            onClick={() => {
              edit((t) => ({
                ...t,
                textBox: { ...t.textBox, enabled: true },
                layers: { ...t.layers, shade: { ...t.layers?.shade, hidden: false } },
              }))
              themeUi.set({ sel: "shade" })
            }}
          >
            Add a shade
          </Button>
        ) : null)}
    </div>
  )
}

export function SampleChips() {
  const sample = useThemeUi((s) => s.sample)
  const results = useThemeUi((s) => s.readability)
  return (
    // Narrow stages drop "Try it with" and use short names. Past that the row
    // scrolls, so it never runs under the zoom controls.
    <div
      className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1"
      role="group"
      aria-label="Try it with"
    >
      <span aria-hidden className="shrink-0 text-compact text-text-2 @max-[896px]/stage:hidden">
        Try it with
      </span>
      {SAMPLES.map((s, i) => {
        const bad = results[i] && !results[i].ok
        return (
          <Chip
            key={s.id}
            on={sample === i}
            className="h-8"
            aria-label={bad ? `${s.chip}, hard to read` : s.chip}
            onClick={() => themeUi.set({ sample: i })}
          >
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              {bad && <span aria-hidden className="size-2 rounded-full bg-warning" />}
              <span className="@max-[896px]/stage:hidden">{s.chip}</span>
              <span className="hidden @max-[896px]/stage:inline">{s.name}</span>
            </span>
          </Chip>
        )
      })}
    </div>
  )
}

/** "All hymns", and the text picked on the slide: "All hymns · Verse text". */
export function ScopeLine() {
  const part = useThemeUi((s) =>
    s.sel === "reference"
      ? "Title"
      : s.sel === "verse"
        ? chorusOnShow(s)
          ? "Chorus text"
          : "Verse text"
        : null,
  )
  return (
    <span
      className="flex min-w-0 items-center gap-2 pl-2 text-[14px] text-text"
      data-testid="hymn-scope"
    >
      <LayersIcon aria-hidden className="size-4 shrink-0 text-text-2" />
      <span className="truncate">
        All hymns
        {part && <span className="text-text-2"> · {part}</span>}
      </span>
    </span>
  )
}
