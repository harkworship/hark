/** Settings > Sound background: the light behind the words that moves with the music. */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { useReducedMotion } from "motion/react"
import { AudioLinesIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"
import { ColourPicker } from "@/components/studio/colour-picker"
import { Button } from "@/components/ui/button"
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { behindNow, toggleSoundBackground } from "@/engine/sound-background"
import { useSoundLight } from "@/hooks/use-sound-light"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { COLOUR_NAMES, LOOK_NAMES } from "@/lib/sound-background"
import { DEFAULT_SOUND_COLOURS, SOUND_COLOURS } from "@/lib/sound-colours"
import { paintStill } from "@/lib/sound-drawer"
import { cn } from "@/lib/utils"
import { useAudioStore } from "@/stores/audio-store"
import { useBrandStore } from "@/stores/brand-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import type { SoundColours, SoundLight, SoundLook } from "@/types/sound-background"
import { Card, CardHead, Rule, SectionHead, SwitchRow } from "./parts"

export function SoundSection() {
  const on = useSettingsStore((s) => s.soundBackground)
  const setOn = useSettingsStore((s) => s.setSoundBackground)
  const readings = useSettingsStore((s) => s.soundOnReadings)
  return (
    <>
      <SectionHead
        title="Sound background"
        intro="The background moves with the music while the church sings. Hark only follows how loud it is. Nothing is recorded or sent."
      />
      <Card>
        <SwitchRow
          id="sound-background"
          title="Move with the music"
          detail={readings ? "Behind hymns, songs, verses and slides." : "Behind hymns and songs."}
        >
          <Switch id="sound-background" checked={on} onCheckedChange={setOn} />
        </SwitchRow>
        {on && <WhyStill />}
      </Card>
      {on && <Choices />}
    </>
  )
}

/** Why the background is still while its switch is on. */
function WhyStill() {
  const paused = useSoundBackground((s) => s.paused)
  const stuck = useSoundBackground((s) => s.stuck)
  const lessMotion = useReducedMotion()
  const key = useKeyLabel("soundBackground")
  if (lessMotion)
    return (
      <Warning>
        This computer is set to show less movement, so the background stays still. Turn animations
        on in the computer's own settings to see it move.
      </Warning>
    )
  if (!stuck && !paused) return null
  return (
    <div className="flex items-center justify-between gap-4">
      {stuck ? (
        <Warning>
          {stuck === "busy"
            ? "It stopped moving because this computer is busy. The words come first."
            : "This computer's graphics couldn't draw it."}
        </Warning>
      ) : (
        <p className="text-compact text-text-2">Paused for now. {key} sets it moving again.</p>
      )}
      <Button variant="outline" size="sm" onClick={toggleSoundBackground}>
        {stuck ? "Try again" : "Resume"}
      </Button>
    </div>
  )
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2 text-compact font-medium text-text">
      <TriangleAlertIcon className="mt-px size-4 shrink-0 text-warning" aria-hidden />
      <span>{children}</span>
    </p>
  )
}

function Choices() {
  const light = useSoundLight(behindNow)
  const readings = useSettingsStore((s) => s.soundOnReadings)
  const setReadings = useSettingsStore((s) => s.setSoundOnReadings)
  return (
    <>
      <Card>
        <Looks light={light} />
      </Card>
      <Card>
        <Colours shown={light.colours} />
      </Card>
      <Card>
        <Movement />
      </Card>
      <Card>
        <MusicSound />
      </Card>
      <Card>
        <SwitchRow
          id="sound-readings"
          title="Include verses and slides"
          detail={
            readings
              ? "It moves behind readings and slides too, whenever there is sound."
              : "Off, so readings and the sermon stay still."
          }
        >
          <Switch id="sound-readings" checked={readings} onCheckedChange={setReadings} />
        </SwitchRow>
      </Card>
    </>
  )
}

const LOOKS = Object.entries(LOOK_NAMES) as [SoundLook, string][]

function Looks({ light }: { light: SoundLight }) {
  const setLook = useSettingsStore((s) => s.setSoundLook)
  return (
    <>
      <CardHead
        id="sound-look"
        title="Look"
        detail="It rises with the singing and settles when the music stops."
      />
      <RadioGroupPrimitive.Root
        aria-labelledby="sound-look"
        value={light.look}
        onValueChange={(v) => setLook(v as SoundLook)}
        className="grid grid-cols-3 gap-3"
      >
        {LOOKS.map(([look, name]) => (
          <RadioGroupPrimitive.Item
            key={look}
            value={look}
            className="group flex cursor-pointer flex-col gap-2 rounded-tile text-left text-sm text-text outline-none focus-visible:shadow-focus data-checked:font-semibold"
          >
            <LookPicture light={{ ...light, look }} />
            {name}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </>
  )
}

/** A still of one look, on the dark or light the words have behind them. */
function LookPicture({ light }: { light: SoundLight }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawn = JSON.stringify(light)
  useEffect(() => {
    paintStill(canvasRef.current!, JSON.parse(drawn) as SoundLight)
  }, [drawn])
  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={cn(
        "aspect-video w-full rounded-tile ring-1 ring-hairline group-data-checked:ring-2 group-data-checked:ring-sel-edge",
        // A contrast theme drops the ring.
        "forced-colors:group-data-checked:outline-3 forced-colors:group-data-checked:outline-[Highlight]",
        light.light ? "bg-white" : "bg-black",
      )}
    />
  )
}

const FROM = Object.entries(COLOUR_NAMES) as [SoundColours, string][]

function Colours({ shown }: { shown: string[] }) {
  const from = useSettingsStore((s) => s.soundColours)
  const setFrom = useSettingsStore((s) => s.setSoundColours)
  const church = useBrandStore((s) => s.colours)
  const line = {
    match: "Taken from the background behind the words.",
    church:
      church.length > 0
        ? "Your church's colours, from Studio."
        : "No church colours yet. Add them to the brand kit in the theme designer. Until then it matches the background.",
    own: "Press a colour to change it.",
  }[from]
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <CardHead id="sound-colours" title="Colours" detail={line} />
        {from === "own" ? <OwnColours /> : <Dots colours={shown} />}
      </div>
      <Tabs value={from} onValueChange={(v) => setFrom(v as SoundColours)}>
        <TabsList aria-labelledby="sound-colours">
          {FROM.map(([value, name]) => (
            <TabsTrigger key={value} value={value}>
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  )
}

function Dots({ colours }: { colours: string[] }) {
  return (
    <div className="flex h-9 items-center gap-2" aria-hidden>
      {colours.map((c, i) => (
        <span key={i} className="size-5 rounded-full" style={{ background: c }} />
      ))}
    </div>
  )
}

/** One to four colours, each opening the picker. */
function OwnColours() {
  const colours = useSettingsStore((s) => s.soundOwnColours)
  const setColours = useSettingsStore((s) => s.setSoundOwnColours)
  const add = DEFAULT_SOUND_COLOURS.find((c) => !colours.includes(c)) ?? DEFAULT_SOUND_COLOURS[0]!
  return (
    <div className="flex items-center gap-2">
      {colours.map((c, i) => (
        <OwnColour
          key={i}
          name={`Colour ${i + 1}`}
          colour={c}
          onChange={(hex) => setColours(colours.map((old, n) => (n === i ? hex : old)))}
          onRemove={
            colours.length > 1 ? () => setColours(colours.filter((_, n) => n !== i)) : undefined
          }
        />
      ))}
      {colours.length < SOUND_COLOURS && (
        <Button
          variant="outline"
          size="icon"
          className="size-9"
          aria-label="Add a colour"
          onClick={() => setColours([...colours, add])}
        >
          <PlusIcon className="size-4" />
        </Button>
      )}
    </div>
  )
}

function OwnColour({
  name,
  colour,
  onChange,
  onRemove,
}: {
  name: string
  colour: string
  onChange: (hex: string) => void
  onRemove?: () => void
}) {
  // The room gets a dragged colour once, when it's let go.
  const [moving, setMoving] = useState<string | null>(null)
  const shown = moving ?? colour
  return (
    <Popover onOpenChange={() => setMoving(null)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${name}, now ${shown}`}
          className="size-9 cursor-pointer rounded-full border border-control-line outline-none focus-visible:shadow-focus"
          style={{ background: shown }}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={name}
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto"
      >
        <ColourPicker
          value={shown}
          onChange={(hex, final) => {
            const done = final === "end" || final === "once"
            setMoving(done ? null : hex)
            if (done) onChange(hex)
          }}
        />
        {onRemove && (
          <PopoverClose asChild>
            <Button variant="outline" size="sm" className="self-start" onClick={onRemove}>
              <Trash2Icon />
              Remove this colour
            </Button>
          </PopoverClose>
        )}
      </PopoverContent>
    </Popover>
  )
}

function Movement() {
  const strength = useSettingsStore((s) => s.soundStrength)
  const setStrength = useSettingsStore((s) => s.setSoundStrength)
  const [moving, setMoving] = useState<number | null>(null)
  return (
    <>
      <CardHead id="sound-movement" title="Movement" detail="How strongly it follows the music." />
      <Slider
        aria-labelledby="sound-movement"
        min={0}
        max={100}
        step={5}
        value={[moving ?? strength]}
        onValueChange={([v]) => setMoving(v!)}
        onValueCommit={([v]) => {
          setStrength(v!)
          setMoving(null)
        }}
      />
      <div className="flex justify-between text-compact text-text-2">
        <span>Calm</span>
        <span>Lively</span>
      </div>
    </>
  )
}

const SAME = "__same__"

function MusicSound() {
  const devices = useAudioStore((s) => s.devices)
  const listed = useAudioStore((s) => s.listed)
  const device = useSettingsStore((s) => s.soundDeviceId)
  const setDevice = useSettingsStore((s) => s.setSoundDeviceId)
  const lost = useSoundBackground((s) => s.lost)
  const missing =
    device !== null && (devices.length > 0 || listed) && !devices.some((d) => d.id === device)
  return (
    <>
      <CardHead
        id="sound-input"
        title="Music sound"
        detail="An input from the mixer follows the music best."
      />
      <Select value={device ?? SAME} onValueChange={(v) => setDevice(v === SAME ? null : v)}>
        <SelectTrigger
          aria-labelledby="sound-input"
          aria-invalid={missing || lost || undefined}
          className="w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={SAME}>Same as microphone</SelectItem>
          {devices.map((d) => (
            <SelectItem key={d.id} value={d.id}>
              {d.name}
            </SelectItem>
          ))}
          {missing && (
            <SelectItem value={device} disabled>
              {device} · not found
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <Rule />
      {lost || missing ? (
        <Warning>This input isn't sending any sound. Plug it in, or choose another.</Warning>
      ) : (
        <Meter />
      )}
    </>
  )
}

const BARS = 48
/** How long after the last sound it still says it hears the music, so a rest doesn't flip it. */
const HEARD_FOR_MS = 3000

/** Levels come 25 times a second, so the bars follow the store without a render. */
function bindMeter(el: HTMLDivElement | null) {
  if (!el) return
  const bars = Array.from(el.children)
  let shown = -1
  return useSoundBackground.subscribe(({ level }) => {
    const lit = Math.round(Math.max(level.low, level.mid, level.high) * BARS)
    if (lit === shown) return
    shown = lit
    el.setAttribute("aria-valuenow", String(Math.round((lit / BARS) * 100)))
    bars.forEach((bar, i) => bar.toggleAttribute("data-lit", i < lit))
  })
}

function Meter() {
  const [hearing, setHearing] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = useSoundBackground.subscribe(({ level }) => {
      if (Math.max(level.low, level.mid, level.high) < 0.05) return
      setHearing(true)
      clearTimeout(timer)
      timer = setTimeout(() => setHearing(false), HEARD_FOR_MS)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [])
  return (
    <div className="flex flex-col gap-2">
      <span
        role="status"
        className={cn(
          "flex items-center gap-1.5 text-compact font-semibold",
          hearing ? "text-action" : "text-text-3",
        )}
      >
        {hearing && <AudioLinesIcon className="size-4" aria-hidden />}
        {hearing ? "Hearing the music" : "No music yet"}
      </span>
      <div
        ref={bindMeter}
        role="meter"
        aria-label="Music level"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        className="flex h-4 gap-[3px]"
      >
        {Array.from({ length: BARS }, (_, i) => (
          <span
            key={i}
            className="flex-1 rounded-xs bg-meter-off forced-color-adjust-none data-lit:bg-action forced-colors:bg-[CanvasText]/30 forced-colors:data-lit:bg-[Highlight]"
          />
        ))}
      </div>
    </div>
  )
}
