import { useEffect, useState } from "react"
import { CircleAlertIcon, PlayIcon, PlusIcon, SquareIcon } from "lucide-react"
import { RoomPicture } from "@/components/broadcast/screens-parts"
import { Choice, Field } from "@/components/settings/parts"
import { ColourPicker, Swatch } from "@/components/studio/colour-picker"
import { BUNDLED_FONTS, familyName } from "@/components/studio/theme/fonts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Monitor } from "@/components/ui/monitor"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Slider } from "@/components/ui/slider"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  LEAVES,
  leavesLabel,
  lookName,
  READY_LOOKS,
  SIZE,
  SPEED,
  spell,
  STRENGTH,
  TIMES,
  type AlertLook,
} from "@/lib/alert"
import { hardToRead } from "@/lib/alert-contrast"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { reducedMotion } from "@/lib/motion"
import { cn } from "@/lib/utils"
import { useAlerts } from "@/stores/alert-store"
import { useOutputStore } from "@/stores/output-store"
import { AlertBand } from "./alert-band"
import { Segments } from "./alert-fields"
import { useAlertPlan } from "./use-alert-plan"

const SHORT = "Parent of 214, please come to the nursery"
const LONG =
  "A black wallet was handed in at the welcome desk. Please see an usher after the service."

type Tab = "look" | "movement" | "place"

const set = (change: Partial<AlertLook>) => useAlerts.getState().setLook(change)

/** Alerts in Set up screens: how they look, how they move, and where and how long they show. */
export function AlertsPane() {
  const look = useAlerts((s) => s.look)
  const [tab, setTab] = useState<Tab>("look")
  const [playing, setPlaying] = useState<number | null>(null)
  const words = tab === "movement" ? LONG : SHORT
  const plan = useAlertPlan(words, look)
  const { passMs } = plan
  const plays = playing !== null && tab === "movement" && passMs !== null

  // One trip across, then it stops by itself.
  useEffect(() => {
    if (playing === null || !passMs) return
    const timer = setTimeout(() => setPlaying(null), playing + passMs - Date.now())
    return () => clearTimeout(timer)
  }, [playing, passMs])

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex-1 gap-5">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="-mb-1 truncate pb-1 font-display text-[28px] leading-none">Alerts</h3>
          <p className="text-compact text-text-2">
            Words that go over whatever the room is seeing.
          </p>
        </div>
        <TabsList aria-label="Alert settings">
          <TabsTrigger value="look">Look</TabsTrigger>
          <TabsTrigger value="movement">Movement</TabsTrigger>
          <TabsTrigger value="place">Place and time</TabsTrigger>
        </TabsList>
      </div>
      <div className="flex flex-1 gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Picture
            alert={{ words, look: { ...look, size: plan.size }, passMs, start: playing ?? 0 }}
            moving={plays}
          />
          {tab === "look" && <ReadyLooks look={look} />}
          {tab === "movement" && (
            <Run
              look={look}
              passMs={passMs}
              playing={plays}
              onPlay={() => setPlaying(plays ? null : Date.now())}
            />
          )}
        </div>
        <div className="w-[352px] shrink-0">
          <TabsContent value="look" className="flex flex-col gap-4">
            <LookFields look={look} />
          </TabsContent>
          <TabsContent value="movement" className="flex flex-col gap-4">
            <MovementFields look={look} />
          </TabsContent>
          <TabsContent value="place" className="flex flex-col gap-4">
            <PlaceFields look={look} />
          </TabsContent>
        </div>
      </div>
    </Tabs>
  )
}

function Picture({
  alert,
  moving,
}: {
  alert: React.ComponentProps<typeof AlertBand>["alert"]
  moving: boolean
}) {
  const size = useOutputStore((s) => s.shownOn.live?.size)
  return (
    <Monitor
      tag={<Badge>Only you see this</Badge>}
      tagLow={alert.look.place === "top"}
      className="aspect-video shrink-0"
    >
      <RoomPicture size={size}>
        <AlertBand alert={alert} moving={moving} />
      </RoomPicture>
    </Monitor>
  )
}

function ReadyLooks({ look }: { look: AlertLook }) {
  const now = lookName(look)
  return (
    <section className="flex flex-col gap-2" aria-label="Ready-made looks">
      <h4 className="text-compact font-medium text-text-2">Ready-made looks</h4>
      <div className="grid grid-cols-5 gap-2">
        {READY_LOOKS.map(({ name, colour, band }) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === now}
            onClick={() => set({ colour, band, strength: 100 })}
            className={cn(
              "flex flex-col gap-1.5 rounded-md border p-1.5 text-center text-compact font-semibold outline-none focus-visible:shadow-focus",
              name === now
                ? "border-sel-edge bg-sel text-sel-text"
                : "border-card-edge bg-inset text-text hover:bg-raised",
            )}
          >
            <span
              aria-hidden
              className="rounded-sm border border-control-line py-2 font-display text-base leading-none forced-color-adjust-none"
              style={{ background: band, color: colour }}
            >
              Car 21
            </span>
            {name}
          </button>
        ))}
      </div>
    </section>
  )
}

const WORD_COLOURS = ["#ffffff", "#fff4d6", "#ffd23f", "#9fdcff", "#000000"]
const BAND_COLOURS = ["#1b458f", "#000000", "#ffffff", "#ffd23f", "#1e5b3a", "#4a2a7a"]
const COLOUR_NAMES: Record<string, string> = {
  "#ffffff": "White",
  "#fff4d6": "Cream",
  "#ffd23f": "Yellow",
  "#9fdcff": "Light blue",
  "#000000": "Black",
  "#1b458f": "Blue",
  "#1e5b3a": "Green",
  "#4a2a7a": "Purple",
}

function LookFields({ look }: { look: AlertLook }) {
  const hard = hardToRead(look)
  return (
    <>
      <Field id="alert-font" label="Font">
        <Choice
          id="alert-font"
          value={look.font}
          disabled={false}
          options={BUNDLED_FONTS.map(({ family }) => [family, familyName(family)])}
          onChange={(font) => set({ font })}
        />
      </Field>
      <Range
        label="Size"
        says={`${look.size} pt`}
        {...SIZE}
        step={2}
        value={look.size}
        onChange={(size) => set({ size })}
      />
      <Colours
        label="Words"
        value={look.colour}
        colours={WORD_COLOURS}
        onChange={(colour) => set({ colour })}
      />
      <div className="flex flex-col gap-2">
        <Colours
          label="Band"
          value={look.band}
          colours={BAND_COLOURS}
          onChange={(band) => set({ band })}
        />
        <p
          role="status"
          className="flex items-center gap-1.5 text-compact text-warning empty:hidden"
        >
          {hard && (
            <>
              <CircleAlertIcon aria-hidden className="size-4 shrink-0" />
              {hard}
            </>
          )}
        </p>
      </div>
      <Range
        label="Band strength"
        says={`${look.strength}%`}
        {...STRENGTH}
        step={5}
        value={look.strength}
        onChange={(strength) => set({ strength })}
      />
      <Segments
        label="Shape"
        value={look.shape}
        options={[
          ["full", "Full width"],
          ["box", "Box"],
        ]}
        onPick={(shape) => set({ shape })}
      />
    </>
  )
}

const MOTIONS = [
  ["still", "Stay still", "Long words take a second line."],
  ["fit", "Scroll only if they don't fit", "Short words stay still."],
  ["always", "Always scroll", "Like the strip under the news."],
] as const

function MovementFields({ look }: { look: AlertLook }) {
  const key = useKeyLabel("removeAlert")
  const moves = look.motion !== "still"
  return (
    <>
      <div role="group" aria-label="Movement" className="flex flex-col gap-2">
        {MOTIONS.map(([motion, name, line]) => (
          <label
            key={motion}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border p-3 has-focus-visible:shadow-focus",
              look.motion === motion
                ? "border-sel-edge bg-sel text-sel-text"
                : "border-card-edge bg-inset text-text hover:bg-raised",
            )}
          >
            <input
              type="radio"
              name="alert-motion"
              checked={look.motion === motion}
              onChange={() => set({ motion })}
              className="mt-0.5 size-4 shrink-0 accent-current outline-none"
            />
            <span className="flex flex-col">
              <span className="text-sm font-semibold">{name}</span>
              <span className="text-compact">{line}</span>
            </span>
          </label>
        ))}
      </div>
      {reducedMotion() && (
        <p className="text-compact text-warning">
          This computer is set to show less motion, so words stay still.
        </p>
      )}
      {moves && (
        <>
          <Range
            label="Speed"
            says={`${look.speed} s to cross the screen`}
            {...SPEED}
            step={1}
            // To the right is faster, which is fewer seconds.
            value={SPEED.min + SPEED.max - look.speed}
            onChange={(v) => set({ speed: SPEED.min + SPEED.max - v })}
            ends={["Slow", "Fast"]}
          />
          <Segments
            label="Times across"
            value={look.times}
            options={TIMES.map((n) => [n, n ? String(n) : "Till I remove it"] as const)}
            onPick={(times) => set({ times })}
          />
          <p className="text-compact text-text-2">
            {look.times
              ? "Then it leaves by itself. Moving words make this computer work harder."
              : `Moves until you ${key ? `press ${key}` : "remove it"}. This computer works harder the whole time.`}
          </p>
        </>
      )}
    </>
  )
}

function PlaceFields({ look }: { look: AlertLook }) {
  const key = useKeyLabel("removeAlert")
  return (
    <>
      <Segments
        label="Where"
        value={look.place}
        options={[
          ["top", "Top"],
          ["bottom", "Bottom"],
        ]}
        onPick={(place) => set({ place })}
      />
      <Segments
        label="Leaves after"
        value={look.leaves}
        options={LEAVES.map((n) => [n, leavesLabel(n)] as const)}
        onPick={(leaves) => set({ leaves })}
      />
      <p className="text-compact text-text-2">
        With Till I remove it, the alert stays until you {key ? `press ${key}` : "remove it"}. You
        can change this for one alert before you show it.
      </p>
      <Field id="alert-enter" label="Comes in with">
        <Choice
          id="alert-enter"
          value={look.enter}
          disabled={false}
          options={[
            ["fade", "Fade · 0.3 s"],
            ["cut", "Nothing, it just appears"],
          ]}
          onChange={(enter) => set({ enter })}
        />
      </Field>
      <dl className="flex flex-col gap-3 text-compact text-text-2">
        <dt className="font-medium">Shows on</dt>
        <dd>
          <b className="block text-sm font-semibold text-text">Main screen</b>
          Always. The stage screen keeps its own message.
        </dd>
        <dd>
          <b className="block text-sm font-semibold text-text">Not on the NDI stream</b>
          People watching online don&apos;t see alerts.
        </dd>
      </dl>
    </>
  )
}

function Range({
  label,
  says,
  value,
  ends,
  onChange,
  ...range
}: {
  label: string
  says: string
  value: number
  min: number
  max: number
  step: number
  ends?: [string, string]
  onChange: (value: number) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between text-compact text-text-2">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">{says}</span>
      </div>
      <Slider
        aria-label={`${label}, ${says}`}
        value={[value]}
        onValueChange={([v]) => onChange(v!)}
        {...range}
      />
      {ends && (
        <div className="flex justify-between text-compact text-text-2">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </div>
      )}
    </div>
  )
}

function Colours({
  label,
  value,
  colours,
  onChange,
}: {
  label: string
  value: string
  colours: string[]
  onChange: (colour: string) => void
}) {
  const custom = !colours.includes(value)
  const pick = (hex: string) => onChange(hex.toLowerCase())
  return (
    <div role="group" aria-label={`${label} colour`} className="flex flex-col gap-2">
      <span className="text-compact font-medium text-text-2">{label}</span>
      <div className="flex gap-2">
        {colours.map((c) => (
          <Swatch key={c} colour={c} on={c === value} label={COLOUR_NAMES[c]} onPick={pick} />
        ))}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label={custom ? `More colours, now ${value}` : "More colours"}
              aria-pressed={custom}
              className={cn(
                "size-9 border-field-edge",
                custom && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
              )}
              style={custom ? { background: value } : undefined}
            >
              {!custom && <PlusIcon />}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" aria-label={`${label} colour`} className="w-80">
            <ColourPicker value={value} onChange={pick} documentColours={[]} />
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}

const nth = (n: number) => `${n}${["st", "nd", "rd"][n - 1] ?? "th"} time`

/** Plays one trip here, and shows how long the whole alert takes. */
function Run({
  look,
  passMs,
  playing,
  onPlay,
}: {
  look: AlertLook
  passMs: number | null
  playing: boolean
  onPlay: () => void
}) {
  const key = useKeyLabel("removeAlert")
  if (!passMs) {
    return (
      <p className="text-compact text-text-2">
        {look.leaves
          ? `These words stay still for ${spell(look.leaves)}, then leave.`
          : `These words stay still until you ${key ? `press ${key}` : "remove them"}.`}
      </p>
    )
  }
  const at = (n: number) => Math.round((n * passMs) / 1000)
  const trips = Array.from({ length: look.times || 2 }, (_, i) => i)
  return (
    <>
      <div className="flex items-center gap-3">
        <Button variant="secondary" size="sm" onClick={onPlay}>
          {playing ? <SquareIcon /> : <PlayIcon />}
          {playing ? "Stop" : "Play it here"}
        </Button>
        <p className="text-compact text-text-2">Nothing goes to the room.</p>
      </div>
      <ol className="flex gap-1 text-compact">
        {trips.map((i) => (
          <li
            key={i}
            className="flex min-w-0 flex-1 flex-col rounded-sm bg-control px-2 py-1.5 tabular-nums"
          >
            <b className="truncate font-semibold">{nth(i + 1)}</b>
            <span className="truncate text-text-2">
              {at(i)} to {at(i + 1)} s
            </span>
          </li>
        ))}
        <li className="flex min-w-0 flex-1 flex-col rounded-sm border border-dashed border-hairline px-2 py-1.5">
          <b className="truncate font-semibold">{look.times ? "Gone" : "And again"}</b>
          <span className="truncate text-text-2">
            {look.times
              ? `After ${spell(at(look.times))}`
              : key
                ? `Till you press ${key}`
                : "Till you remove it"}
          </span>
        </li>
      </ol>
    </>
  )
}
