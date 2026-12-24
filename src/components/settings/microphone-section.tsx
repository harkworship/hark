import { useState, type ReactNode } from "react"
import { AudioLinesIcon, InfoIcon, MicIcon, MicOffIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { micTest, switchToDefaultMic, useMicCheck, useMicTest } from "@/engine/mic"
import { all } from "@/engine/tauri"
import { litBars } from "@/lib/level"
import { DEFAULT, systemDefault, useMicChoices } from "@/lib/mic-choices"
import { cn } from "@/lib/utils"
import { useAudioStore } from "@/stores/audio-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { keepInSight } from "./keep-in-sight"
import { Card, FieldLabel, Rule, SectionHead } from "./parts"

export function MicrophoneSection() {
  const lost = useAudioStore((s) => s.sourceLost)
  return (
    <>
      <SectionHead
        title="Microphone"
        intro="Pick the mic Hark listens to, then check that it hears the room."
      />
      {lost ? <FixMic /> : <MicCard />}
    </>
  )
}

function MicCard() {
  const [trouble, setTrouble] = useState(false)
  return (
    <Card>
      <div className="flex flex-col gap-2">
        <FieldLabel htmlFor="mic-device">Hark listens to</FieldLabel>
        <DeviceSelect id="mic-device" />
      </div>
      <MicMeter />
      <div className="-mt-2 flex flex-col">
        <button
          type="button"
          aria-expanded={trouble}
          onClick={() => setTrouble(!trouble)}
          className="h-9 w-fit cursor-pointer rounded-sm text-compact text-text-3 underline underline-offset-3 outline-none hover:text-text-2 focus-visible:shadow-focus"
        >
          Having trouble?
        </button>
        {trouble && (
          <p className="-ml-1 flex items-start gap-2 text-compact text-text-2">
            <InfoIcon className="mt-px size-4 shrink-0" aria-hidden />
            Check that the mic is on, unmuted and the one in the room. If the meter barely moves,
            slide Mic boost toward Louder.
          </p>
        )}
      </div>
      <Rule />
      <MicBoost />
      <Rule />
      <MicTest />
    </Card>
  )
}

/** Shown while the mic Hark was using has gone away. */
function FixMic() {
  const fallback = systemDefault(useAudioStore((s) => s.devices))

  return (
    <>
      <p
        role="alert"
        className="flex items-center gap-2.5 rounded-tile bg-warning/12 px-4 py-3 text-sm font-semibold text-text"
      >
        <TriangleAlertIcon className="size-5 shrink-0 text-warning" aria-hidden />
        Mic disconnected. Hark can't hear the sermon.
      </p>
      <Card>
        <ol className="flex flex-col">
          <Step n={1} title="Check the mic's power and cable" />
          <Step n={2} title="Choose a working mic">
            <DeviceSelect id="fix-mic-device" aria-label="Mic" />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button size="sm" onClick={switchToDefaultMic}>
                Use System default
              </Button>
              {fallback && (
                <span className="text-compact text-text-2">
                  Picks {fallback}, this computer's default.
                </span>
              )}
            </div>
            <MicMeter />
            <p className="text-compact text-text-2">Speak and check the meter moves.</p>
          </Step>
          <Step n={3} title="Test the mic" last>
            <div className="flex items-center gap-3">
              <Button size="sm" disabled>
                <MicIcon />
                Test mic
              </Button>
              <span className="text-compact text-text-3">
                Available once a working mic is chosen.
              </span>
            </div>
          </Step>
        </ol>
      </Card>
      <p className="text-compact text-text-2">
        Verse detection starts again by itself as soon as Hark hears the mic.
      </p>
    </>
  )
}

function Step({
  n,
  title,
  last = false,
  children,
}: {
  n: number
  title: string
  last?: boolean
  children?: React.ReactNode
}) {
  return (
    <li className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
      <div className="flex flex-col items-center">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-control text-compact font-semibold text-text ring-1 ring-control-line">
          {n}
        </span>
        {!last && <span className="w-px flex-1 bg-hairline" aria-hidden />}
      </div>
      <div className={cn("flex flex-col gap-3", !last && "pb-5")}>
        <p className="flex min-h-7 items-center text-sm font-semibold text-text">{title}</p>
        {children}
      </div>
    </li>
  )
}

/** The mic choice. A saved mic that is no longer plugged in shows as not found. */
export function DeviceSelect(props: { id: string; "aria-label"?: string }) {
  const { devices, lost, fallback, missing, value, choose } = useMicChoices()

  return (
    <Select value={value} onValueChange={choose}>
      <SelectTrigger
        {...props}
        aria-invalid={missing !== null || lost || undefined}
        className="w-full"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value={DEFAULT}>System default{fallback ? ` (${fallback})` : ""}</SelectItem>
        {devices.map((d) => (
          <SelectItem key={d.id} value={d.id}>
            {d.name}
          </SelectItem>
        ))}
        {missing !== null && (
          <SelectItem value={missing} disabled>
            {missing} · not found
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  )
}

const SEGMENTS = 48
/** The last segments mean the mic is too loud. */
const LOUD_FROM = 42
/** Lit segments that count as hearing something. */
const HEARD = 3
/**
 * How long after the last sound the meter still says it hears you. Long enough
 * that a pause between sentences doesn't flip the status, which screen readers
 * announce.
 */
const HEARD_FOR_MS = 3000

/**
 * Watches the level for one meter. Levels arrive many times a second, so the
 * meter subscribes to the store itself and flips attributes instead of
 * re-rendering. It lives outside the component so React binds it only once.
 */
function bindMeter(el: HTMLDivElement | null) {
  if (!el) return
  const bar = el.querySelector<HTMLElement>("[role=meter]")!
  const spans = Array.from(bar.children).filter((c) => c.tagName === "SPAN") as HTMLElement[]
  const lines = el.querySelectorAll<HTMLElement>("[data-hearing-status]")
  let shown = -1
  let heardAt = -Infinity
  let said = ""
  const paint = (rms: number) => {
    const lit = litBars(rms, spans.length)
    if (lit >= HEARD) heardAt = performance.now()
    if (lit === shown) return
    shown = lit
    bar.setAttribute("aria-valuenow", String(Math.round((lit / spans.length) * 100)))
    spans.forEach((s, i) => s.toggleAttribute("data-lit", i < lit))
  }
  // The status only changes when it flips, so it is announced once per change.
  const status = () => {
    const now = useMicCheck.getState().failed
      ? "failed"
      : performance.now() - heardAt < HEARD_FOR_MS
        ? "hearing"
        : "quiet"
    if (now === said) return
    said = now
    lines.forEach((line) => (line.hidden = line.dataset.hearingStatus !== now))
  }
  paint(useAudioStore.getState().level.rms)
  status()
  const timer = window.setInterval(status, 500)
  return all([
    useAudioStore.subscribe((s) => paint(s.level.rms)),
    useMicCheck.subscribe(status),
    () => window.clearInterval(timer),
  ])
}

/** Bar heights for the small meter, as a share of its height. */
const SMALL_BARS = [30, 45, 35, 60, 45, 75, 55, 100, 65, 85, 50, 40, 55, 30, 20, 35]

/** What the small meter says, when the standard words don't fit. */
interface MeterWords {
  hearing?: string
  quiet?: string
  /** The quiet line is a warning, in amber with a triangle. */
  quietWarns?: boolean
}

/**
 * The input level as 48 segments, with the zone speech should reach. First
 * launch setup uses it too, and shows `small`: a short row of bars with the
 * status beside it.
 */
export function MicMeter({ small = false, words }: { small?: boolean; words?: MeterWords }) {
  if (small) return <SmallMeter words={words} />
  return (
    <div ref={bindMeter} className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-compact font-medium text-text-2">Input level</span>
        <span role="status" className="text-compact font-semibold">
          <span
            data-hearing-status="hearing"
            hidden
            className="flex items-center gap-1.5 text-action"
          >
            <AudioLinesIcon className="size-4" aria-hidden />
            Hearing you
          </span>
          <span
            data-hearing-status="quiet"
            hidden
            className="flex items-center gap-1.5 text-warning"
          >
            <TriangleAlertIcon className="size-4" aria-hidden />
            Not hearing anything
          </span>
          <span
            data-hearing-status="failed"
            hidden
            className="flex items-center gap-1.5 text-warning"
          >
            <TriangleAlertIcon className="size-4" aria-hidden />
            Can't open this mic. Trying again.
          </span>
        </span>
      </div>
      <div
        role="meter"
        aria-label="Input level"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        className="relative flex h-5 gap-[3px]"
      >
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <span
            key={i}
            className={cn(
              "flex-1 rounded-xs transition-[background-color] duration-(--duration-instant)",
              i < LOUD_FROM
                ? "bg-meter-off data-lit:bg-action"
                : "bg-warning/30 data-lit:bg-warning",
            )}
          />
        ))}
        <div
          aria-hidden
          className="pointer-events-none absolute -inset-y-1 left-[35.5%] w-[33.5%] rounded border border-dashed border-text-3"
        />
      </div>
      <div className="relative flex justify-between text-compact text-text-2">
        <span>Too quiet</span>
        <span className="absolute left-[52%] -translate-x-1/2">Speech should land here</span>
        <span>Too loud</span>
      </div>
    </div>
  )
}

/** Bar heights for the wide meter: a still wave, lit from the left as the level rises. */
const WAVE_BARS = Array.from({ length: 72 }, (_, i) =>
  Math.round(28 + 34 * Math.abs(Math.sin(i * 0.55)) * (0.6 + 0.4 * Math.abs(Math.sin(i * 0.13)))),
)

/**
 * The input level as a wide wave for setup, with what `head` says above it and
 * the status at its right.
 */
export function MicWave({ head, quiet }: { head: ReactNode; quiet: string }) {
  return (
    <div ref={bindMeter} className="flex flex-col gap-4 tight:gap-2">
      <div className="flex items-start justify-between gap-4">
        {head}
        <span role="status" className="shrink-0 pt-1 text-sm font-semibold">
          <span data-hearing-status="hearing" hidden className="flex items-center gap-2 text-hear">
            <span aria-hidden className="size-2 rounded-full bg-hear" />
            Hearing you
          </span>
          <span data-hearing-status="quiet" hidden className="text-text-3">
            {quiet}
          </span>
          <span
            data-hearing-status="failed"
            hidden
            className="flex items-center gap-1.5 text-warning"
          >
            <TriangleAlertIcon className="size-4" aria-hidden />
            Can't open this mic. Trying again.
          </span>
        </span>
      </div>
      <div
        role="meter"
        aria-label="Input level"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        className="flex h-24 items-center gap-[3px] short:h-16 tight:h-12"
      >
        {WAVE_BARS.map((h, i) => (
          <span
            key={i}
            style={{ height: `${h}%` }}
            className="max-w-1.5 min-w-0.5 flex-1 rounded-full bg-meter-off transition-[background-color] duration-(--duration-instant) data-lit:bg-hear"
          />
        ))}
      </div>
    </div>
  )
}

function SmallMeter({ words }: { words?: MeterWords }) {
  const warns = words?.quietWarns ?? true
  return (
    <div ref={bindMeter} className="flex items-center gap-4">
      <span role="status" className="text-compact font-semibold">
        <span data-hearing-status="hearing" hidden className="text-action">
          {words?.hearing ?? "Hearing you"}
        </span>
        <span
          data-hearing-status="quiet"
          hidden
          className={cn("flex items-center gap-1.5", warns ? "text-warning" : "text-text-3")}
        >
          {warns && <TriangleAlertIcon className="size-4" aria-hidden />}
          {words?.quiet ?? "Not hearing anything"}
        </span>
        <span
          data-hearing-status="failed"
          hidden
          className="flex items-center gap-1.5 text-warning"
        >
          <TriangleAlertIcon className="size-4" aria-hidden />
          Can't open this mic. Trying again.
        </span>
      </span>
      <div
        role="meter"
        aria-label="Input level"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        className="flex h-6 items-end gap-0.5"
      >
        {SMALL_BARS.map((h, i) => (
          <span
            key={i}
            style={{ height: `${h}%` }}
            className="w-1 rounded-xs bg-meter-off transition-[background-color] duration-(--duration-instant) data-lit:bg-action"
          />
        ))}
      </div>
    </div>
  )
}

function MicBoost() {
  const gain = useSettingsStore((s) => s.gain)
  const setGain = useSettingsStore((s) => s.setGain)
  // Gain runs 0 to 2 with 1 leaving the mic as it is. It shows as 0 to 100%.
  const percent = Math.round((gain / 2) * 100)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-compact">
        <FieldLabel id="mic-boost-label">Mic boost</FieldLabel>
        <span className="font-medium text-text tabular-nums">{percent}%</span>
      </div>
      <div className="relative">
        <span
          aria-hidden
          className="absolute top-1/2 left-1/2 h-7 w-px -translate-y-1/2 bg-text-3"
        />
        <Slider
          aria-labelledby="mic-boost-label"
          min={0}
          max={100}
          step={1}
          value={[percent]}
          onValueChange={([v]) => setGain((v! / 100) * 2)}
        />
      </div>
      <div className="flex justify-between text-compact text-text-2">
        <span>Quieter</span>
        <span>Normal</span>
        <span>Louder</span>
      </div>
      <p className="text-compact text-text-2">
        The middle mark leaves the mic as it is. Slide toward Louder if the meter barely moves.
      </p>
    </div>
  )
}

function MicTest() {
  const open = useMicTest((s) => s.open)
  // A stop failed, so the backend may still be listening and no test can start.
  const stopError = useTranscriptStore((s) => s.stopError)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-semibold text-text">Test the mic</p>
          <p role="status" className="text-compact text-text-2">
            {stopError === null ? (
              "Say a sentence out loud. Hark shows the words it heard."
            ) : (
              <span className="flex items-start gap-2 font-medium text-warning">
                <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
                Listening may still be on. Hark couldn't stop it: {stopError}
              </span>
            )}
          </p>
        </div>
        {/* A failed stop's retry comes first, even with a test open over the service. */}
        {open && stopError === null ? (
          <Button variant="outline" onClick={() => void micTest.stop()}>
            Stop test
          </Button>
        ) : (
          // The same button either way, so focus stays on it once the stop goes through.
          <Button onClick={() => void (stopError === null ? micTest.start() : micTest.retryStop())}>
            {stopError === null ? <MicIcon /> : <MicOffIcon />}
            {stopError === null ? "Test mic" : "Try stopping again"}
          </Button>
        )}
      </div>
      {/* Behind a failed stop nothing more is heard for the test, so its card goes. */}
      {open && stopError === null && <HeardWords />}
    </div>
  )
}

/**
 * The words Hark heard since the test began. The words still being heard
 * change many times a second, so the card itself is not read out. A screen
 * reader hears each finished phrase once, from a separate region.
 */
function HeardWords() {
  const from = useMicTest((s) => s.from)
  const words = useTranscriptStore((s) =>
    [...s.segments.slice(from).map((seg) => seg.text), s.currentPartial].join(" ").trim(),
  )
  const newest = useTranscriptStore((s) => (s.segments.length > from ? s.segments.at(-1) : null))
  return (
    <>
      <p
        ref={keepInSight}
        className={cn(
          "min-h-12 scroll-mb-5 rounded-tile bg-inset px-4 py-3 text-sm",
          words ? "text-text" : "text-text-3",
        )}
      >
        {words || "Listening. Say a sentence."}
      </p>
      <p aria-live="polite" className="sr-only" data-heard-phrase>
        {newest && <span key={newest.id}>{newest.text}</span>}
      </p>
    </>
  )
}
