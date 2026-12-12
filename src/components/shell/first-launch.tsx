import { useEffect, useRef, useState, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { flushSync } from "react-dom"
import {
  ArrowLeftIcon,
  CheckIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  InfoIcon,
  LoaderCircleIcon,
  PlayIcon,
  RotateCcwIcon,
  SparklesIcon,
  TriangleAlertIcon,
} from "lucide-react"
import markUrl from "@/assets/brand/hark-mark.svg"
import foundUrl from "@/assets/brand/object-found.svg"
import screenUrl from "@/assets/brand/object-screen.svg"
import soundUrl from "@/assets/brand/object-sound.svg"
import { MicMeter } from "@/components/settings/microphone-section"
import { KeyField } from "@/components/settings/keys-section"
import { SpeechModel } from "@/components/settings/speech-model"
import { Button } from "@/components/ui/button"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { focusHoldsKeys, keepFocus } from "@/engine/keymap"
import {
  STAGES,
  setup,
  speechReady,
  tourOffer,
  useSetup,
  type SetupStage,
} from "@/lib/first-launch"
import { DEFAULT, useMicChoices } from "@/lib/mic-choices"
import { useSetupCovers } from "@/lib/setup-covers"
import { useSpeechModel } from "@/lib/speech-model"
import { SPEED_CHOICES } from "@/lib/speed-choices"
import { refreshDevices } from "@/lib/settings-dialog"
import { useServiceKeys } from "@/lib/service-keys"
import { tour, useTour, useTourBlocked } from "@/lib/tour"
import { cn } from "@/lib/utils"
import { useBibleStore } from "@/stores/bible-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DeviceInfo } from "@/types"
import { Loader } from "@/components/ui/loader"

/**
 * First launch: a window of its own, over the whole app, with a welcome and
 * the three things Hark needs before it can listen. It goes once the operator
 * opens Hark from step 3, and right after that the tour offers itself once.
 */
export function FirstLaunch() {
  const done = useSettingsStore((s) => s.setupDone)
  const offered = useSettingsStore((s) => s.tourOffered)
  const finished = useSetup((s) => s.finished)
  const touring = useTour((s) => s.steps !== null)
  const covering = useSetupCovers()
  if (touring) return null
  if (tourOffer(done, offered, finished)) return <TourOffer />
  if (!covering) return null
  return <Setup />
}

/**
 * Starts the tour from a setup button. Taking it counts as the one offer. A
 * button pressed with Enter or Space clicks with detail 0.
 */
function startTour(e: { detail: number }) {
  if (tour.start(null, e.detail === 0)) useSettingsStore.getState().setTourOffered(true)
}

/**
 * Puts focus on the setup heading when the screens open and nothing else has
 * focus, so a screen reader starts here. When they come back after the tour,
 * the tour has already handed focus back, and they leave it there. A heading
 * is not a control, so Space and Enter still go to Take.
 */
function takeFocus(heading: HTMLElement | null) {
  const active = document.activeElement
  if (heading && (active === null || active === document.body)) heading.focus()
}

/**
 * The top bar control that stays when the screens go: Settings, or Done while
 * a desk is being edited.
 */
function focusHome(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-focus-home]")
}

/**
 * Close the screens from one of their buttons. They go, and the top bar was
 * out of reach until now, so focus moves to it once it is back. Without this
 * it drops to the page, where the next Space is Take.
 */
function closeCard(close: () => void) {
  const held = focusHoldsKeys()
  flushSync(close)
  const to = focusHome()
  if (to) keepFocus(to, held)
}

/**
 * Open Hark from step 3. The screens go, so focus moves to Not now on the tour
 * offer that takes their place, or to the top bar when there is none. Without
 * this it drops to the page, where the next Space is Take.
 */
function openHark() {
  const held = focusHoldsKeys()
  flushSync(() => setup.open())
  // The offer's first button is Not now, which is never disabled.
  const to = document.querySelector<HTMLElement>('[data-slot="tour-offer"] button') ?? focusHome()
  if (to) keepFocus(to, held)
}

/**
 * Hark started listening from somewhere else, such as the island, while an
 * early screen showed. That finishes setup as much as step 3 would, so the
 * tour is still offered. Step 3 does its own listening, and settings loading
 * with setup already done, as for a copy of Hark from before setup, isn't
 * listening, so neither offers anything.
 */
function finishFromElsewhere(card: HTMLElement | null) {
  if (!card) return
  return useSettingsStore.subscribe((s, prev) => {
    const t = useTranscriptStore.getState()
    const listening = t.isTranscribing && t.connectionStatus === "connected"
    if (s.setupDone && !prev.setupDone && listening && useSetup.getState().stage !== "try") {
      useSetup.setState({ choosingMic: false, finished: true })
    }
  })
}

function Setup() {
  const stage = useSetup((s) => s.stage)
  const blocked = useTourBlocked()
  const root = useRef<HTMLDivElement | null>(null)
  const first = useRef(true)

  // Each screen has its own heading, and a screen reader starts at it.
  useEffect(() => {
    const heading = root.current?.querySelector<HTMLElement>("[data-setup-heading]") ?? null
    if (first.current) {
      first.current = false
      takeFocus(heading)
    } else heading?.focus()
  }, [stage])

  return (
    // A dialog that is modal: while it shows, the app's shortcuts stay quiet.
    <div
      ref={(el) => {
        root.current = el
        return finishFromElsewhere(el)
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-title"
      data-slot="first-launch"
      className="absolute inset-0 z-50 flex animate-in flex-col bg-canvas text-on-canvas duration-(--duration-fast) fade-in-0"
    >
      <header className="flex h-28 shrink-0 items-start justify-between px-10 pt-7 low:h-16 low:pt-4 tight:h-12 tight:pt-2.5">
        {stage === "welcome" ? (
          <span />
        ) : (
          <div className="flex items-center gap-3">
            <img
              src={markUrl}
              alt=""
              className="size-9 shrink-0 cramped:size-7"
              draggable={false}
            />
            <span className="font-display text-2xl font-semibold cramped:text-xl">Hark</span>
          </div>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="text-on-canvas-muted hover:bg-on-canvas/10 hover:text-on-canvas active:bg-on-canvas/10"
          onClick={() => closeCard(() => setup.hide())}
        >
          Skip setup for now
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 pb-22 low:pb-6 cramped:pb-4">
        <section
          data-slot="first-launch-card"
          className="flex h-full max-h-[700px] w-full max-w-[1120px] flex-col overflow-hidden rounded-card border border-card-edge bg-surface text-text"
        >
          {stage === "welcome" ? <Welcome blocked={blocked} /> : <Steps stage={stage} />}
        </section>
      </div>
    </div>
  )
}

/** The three things Hark does, as the welcome tells them. */
const HOW = [
  { art: soundUrl, title: "It listens", detail: "To the mic you choose" },
  { art: foundUrl, title: "It finds the verse", detail: "Even when it is only quoted" },
  { art: screenUrl, title: "You show it", detail: "Nothing goes on screen until you say" },
]

function Welcome({ blocked }: { blocked: string | null }) {
  return (
    <div className="min-h-0 flex-1 squeezed:overflow-y-auto">
      <div className="flex min-h-full flex-col items-center justify-center px-8 py-10 text-center short:py-6 tight:py-4 cramped:py-3">
        <img
          src={markUrl}
          alt=""
          draggable={false}
          className="mb-6 h-26 w-auto short:mb-3 short:h-16 cramped:mb-2 cramped:h-12"
        />
        <h2
          id="setup-title"
          data-setup-heading
          tabIndex={-1}
          className="font-display text-7xl leading-[0.92] font-semibold tracking-tight outline-none short:text-6xl cramped:text-5xl"
        >
          Welcome to Hark
        </h2>
        <p className="mt-3 max-w-[560px] text-base leading-[1.45] text-text-2 tight:max-w-[680px] cramped:mt-2">
          Hark listens to the sermon, finds each verse the preacher reads, and has it ready for you
          to show.
        </p>
        <ol className="mt-11 flex w-full max-w-[816px] flex-wrap justify-center gap-4 short:mt-6 tight:mt-5 tight:gap-3 cramped:mt-3">
          {HOW.map((h, i) => (
            <li
              key={h.title}
              className="flex min-w-[220px] flex-1 flex-col items-center gap-1.5 rounded-tile bg-inset px-4 pt-5 pb-5.5 short:pt-4 short:pb-4 tight:gap-1 tight:pt-3 tight:pb-3.5 cramped:pt-2.5 cramped:pb-3"
            >
              <span className="relative mb-2 size-18 shrink-0 short:size-14 tight:mb-1 tight:size-12 cramped:mb-0 cramped:size-10">
                <img
                  src={h.art}
                  alt=""
                  draggable={false}
                  className="absolute top-0 left-0 size-full max-w-none"
                />
              </span>
              <p className="flex items-center gap-2 text-sm font-semibold">
                <span className="text-text-dim">{i + 1}</span>
                {h.title}
              </p>
              <p className="text-compact text-text-2">{h.detail}</p>
            </li>
          ))}
        </ol>
        <div className="mt-12 flex flex-wrap items-center justify-center gap-3 short:mt-6 tight:mt-5 cramped:mt-3">
          <Button size="lg" className="pr-6" onClick={() => setup.goto("mic")}>
            Set up Hark
          </Button>
          <Button
            variant="secondary"
            size="lg"
            className="pr-6"
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={startTour}
          >
            <PlayIcon />
            Take the tour first
          </Button>
        </div>
        <p className="mt-4 text-sm text-text-dim tight:mt-3 cramped:mt-2">
          Takes about two minutes. You can change everything later in Settings.
        </p>
      </div>
    </div>
  )
}

const RAIL: Array<{ stage: SetupStage; title: string; detail: string }> = [
  { stage: "mic", title: "Microphone", detail: "Pick what Hark listens to" },
  { stage: "speech", title: "Speech to text", detail: "Choose where words are made" },
  { stage: "try", title: "Try it", detail: "Say a verse out loud" },
]

/** The chosen mic's name, or the system default's. */
function useMicName(): string {
  const id = useSettingsStore((s) => s.audioDeviceId)
  const { devices } = useMicChoices()
  if (id === null) return "System default"
  return devices.find((d) => d.id === id)?.name ?? id
}

function Rail({ stage }: { stage: SetupStage }) {
  const at = STAGES.indexOf(stage)
  const mic = useMicName()
  const offline = useSetup((s) => s.offline)
  return (
    <nav
      aria-label="Setup steps"
      className="flex min-h-0 flex-col gap-6 bg-control p-8 short:gap-4 short:p-6 tight:gap-3 tight:p-5 cramped:p-4 squeezed:overflow-y-auto"
    >
      <div className="flex flex-col gap-1">
        <p className="font-display text-2xl leading-tight font-semibold">Get Hark ready</p>
        <p className="text-sm text-text-3">Three short steps.</p>
      </div>
      <ol className="flex flex-col gap-2 tight:gap-1">
        {RAIL.map((r) => {
          const n = STAGES.indexOf(r.stage)
          const done = at > n
          const current = at === n
          const detail = !done
            ? r.detail
            : r.stage === "mic"
              ? mic
              : r.stage === "speech"
                ? offline
                  ? "On this computer"
                  : "Deepgram"
                : r.detail
          return (
            <li
              key={r.stage}
              data-step={n}
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex items-center gap-3.5 rounded-2xl px-3.5 py-3 short:py-2.5 tight:py-2",
                current && "bg-control-hover",
              )}
            >
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-compact font-semibold",
                  done || current
                    ? "bg-chalk text-ink"
                    : "bg-surface text-text-3 ring-1 ring-control-line",
                )}
              >
                {done ? <CheckIcon className="size-4" aria-label="Done" /> : n}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold">{r.title}</span>
                <span className="text-compact text-text-2">{detail}</span>
              </span>
            </li>
          )
        })}
      </ol>
      <p className="mt-auto text-compact text-text-dim">
        Everything here can be changed later in Settings.
      </p>
    </nav>
  )
}

function Steps({ stage }: { stage: Exclude<SetupStage, "welcome"> }) {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(220px,30%)_minmax(0,1fr)]">
      <Rail stage={stage} />
      {stage === "mic" ? <MicStep /> : stage === "speech" ? <SpeechStep /> : <TryStep />}
    </div>
  )
}

/** A step's right side: the words, then Back and the next action pinned below. */
function Pane({
  n,
  title,
  intro,
  footer,
  children,
}: {
  n: number
  title: string
  intro: string
  footer: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-14 pt-8 pb-4 short:px-8 short:pt-6 tight:gap-2 tight:pt-4 tight:pb-2 cramped:pt-3">
        <p className="text-xs font-medium text-text-2">Step {n} of 3</p>
        <h2
          id="setup-title"
          data-setup-heading
          tabIndex={-1}
          className="font-display text-4xl leading-tight font-semibold outline-none short:text-3xl tight:text-2xl"
        >
          {title}
        </h2>
        <p className="text-base text-text-2 tight:text-sm">{intro}</p>
        <div className="mt-2 flex min-h-0 flex-col gap-3 short:mt-1 tight:gap-2">{children}</div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 px-14 pt-3 pb-8 short:px-8 short:pb-5 tight:pt-2 tight:pb-4 cramped:pb-3">
        {footer}
      </div>
    </div>
  )
}

function BackButton({ to }: { to: SetupStage }) {
  return (
    <Button variant="secondary" size="lg" className="short:h-10" onClick={() => setup.goto(to)}>
      <ArrowLeftIcon />
      Back
    </Button>
  )
}

/** A card the operator chooses by its radio. */
const CARD =
  "flex flex-col rounded-tile bg-control px-5 py-3 short:py-2 tight:px-4 tight:py-2 cramped:py-1.5 ring-1 ring-hairline transition-shadow data-[chosen=true]:ring-2 data-[chosen=true]:ring-sel-edge"

/** What a mic is, said short: its channels and sample rate, as the backend reports them. */
function kindOf(d: DeviceInfo): string {
  const channels =
    d.channels === 1 ? "Mono" : d.channels === 2 ? "Stereo" : `${d.channels} channels`
  return `${channels} · ${Math.round(d.sample_rate / 100) / 10} kHz`
}

function MicStep() {
  const { devices, fallback, missing, value, choose } = useMicChoices()
  const cards = [
    { id: DEFAULT, name: "System default", kind: fallback ?? "This computer's default mic" },
    ...devices.map((d) => ({ id: d.id, name: d.name, kind: kindOf(d) })),
  ]
  return (
    <Pane
      n={1}
      title="Which mic should Hark listen to?"
      intro="Pick the mic nearest the pulpit, or the feed from the sound desk. Talk for a moment and the bar should move."
      footer={
        <>
          <span />
          <Button size="lg" className="short:h-10" onClick={() => setup.goto("speech")}>
            Use this mic
          </Button>
        </>
      }
    >
      {/* More mics than fit scroll here, never the pane. The padding keeps the
          chosen ring from being cut. */}
      <RadioGroup
        aria-labelledby="setup-title"
        value={value}
        onValueChange={choose}
        className="-m-1 min-h-0 gap-2.5 overflow-y-auto p-1 short:gap-2 tight:gap-1.5"
      >
        {cards.map((c) => (
          <div
            key={c.id}
            data-chosen={value === c.id}
            className={cn(CARD, "flex-row items-center gap-3")}
          >
            <RadioGroupItem id={`mic-${c.id}`} value={c.id} />
            <label
              htmlFor={`mic-${c.id}`}
              className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5"
            >
              <span className="truncate text-sm font-semibold">{c.name}</span>
              <span className="truncate text-compact text-text-2">{c.kind}</span>
            </label>
            {value === c.id && <MicMeter small words={{ quietWarns: false }} />}
          </div>
        ))}
        {missing !== null && (
          <div className={cn(CARD, "flex-row items-center gap-3 opacity-70")}>
            <RadioGroupItem id="mic-missing" value={missing} disabled />
            <label htmlFor="mic-missing" className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-sm font-semibold">{missing}</span>
              <span className="text-compact text-warning">Not found</span>
            </label>
          </div>
        )}
      </RadioGroup>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-compact text-text-2">
        <InfoIcon className="size-4 shrink-0" aria-hidden />
        <span>Mic not listed? Check it is plugged in and turned on.</span>
        <Button variant="secondary" size="sm" onClick={() => void refreshDevices()}>
          <RotateCcwIcon />
          Look again
        </Button>
      </div>
    </Pane>
  )
}

function Chips({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-wrap gap-2 cramped:hidden">
      {items.map((c) => (
        <li key={c} className="rounded-full bg-control-hover px-3 py-1 text-compact text-text-2">
          {c}
        </li>
      ))}
    </ul>
  )
}

/** One of step 2's two choices: the radio, what it means, and what opens under it. */
function Choice({
  value,
  chosen,
  title,
  detail,
  chips,
  children,
}: {
  value: string
  chosen: boolean
  title: string
  detail: string
  chips: string[]
  children?: ReactNode
}) {
  return (
    <div data-chosen={chosen} className={cn(CARD, "gap-3 short:gap-2")}>
      <div className="flex items-start gap-3">
        <RadioGroupItem id={`speech-${value}`} value={value} className="mt-0.5" />
        <label
          htmlFor={`speech-${value}`}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5"
        >
          <span className="text-sm font-semibold">{title}</span>
          <span className="text-compact text-text-2">{detail}</span>
        </label>
      </div>
      <div className="ml-8 flex flex-col gap-3 short:gap-2">
        <Chips items={chips} />
        {children}
      </div>
    </div>
  )
}

function SpeedChoice() {
  const mode = useSettingsStore((s) => s.aiAcceleration)
  const setMode = useSettingsStore((s) => s.setAiAcceleration)
  return (
    <div className="flex flex-col gap-2">
      <p id="setup-speed" className="text-compact font-medium text-text-2">
        Speed
      </p>
      <RadioGroup
        aria-labelledby="setup-speed"
        value={mode}
        onValueChange={(v) => setMode(v as typeof mode)}
        className="flex flex-wrap gap-x-6 gap-y-2"
      >
        {SPEED_CHOICES.map(([value, label]) => (
          <div key={value} className="flex items-center gap-2">
            <RadioGroupItem id={`setup-speed-${value}`} value={value} />
            <label htmlFor={`setup-speed-${value}`} className="cursor-pointer text-compact">
              {label}
            </label>
          </div>
        ))}
      </RadioGroup>
      <p className="text-compact text-text-2 tight:hidden">
        Choose Processor only if the screens stutter.
      </p>
    </div>
  )
}

function SpeechStep() {
  const offline = useSetup((s) => s.offline)
  const key = useSettingsStore((s) => s.deepgramApiKey)
  const rejected = useServiceKeys((s) => s.deepgram.status === "rejected")
  const modelReady = useSpeechModel((s) => s.status?.ready ?? false)
  const verdict = useSpeechModel((s) => s.check?.verdict)
  const checkFailed = useSpeechModel((s) => s.check === null && !s.checking && s.error !== null)
  const downloading = useSpeechModel((s) => s.received !== null)
  const ready = speechReady(key, offline, modelReady, verdict === "old_processor")
  return (
    <Pane
      n={2}
      title="Where should Hark turn speech into words?"
      intro="Hark writes down what the preacher says, then looks for verses in it."
      footer={
        <>
          <BackButton to="mic" />
          {ready ? (
            <Button
              size="lg"
              className="short:h-10"
              onClick={() => {
                if (offline) useSettingsStore.getState().setSttProvider("whisper")
                setup.goto("try")
              }}
            >
              Continue
            </Button>
          ) : (
            // Disabled, so the label says what is missing.
            <Button size="lg" className="short:h-10" disabled>
              {offline
                ? verdict === "old_processor"
                  ? "Choose Deepgram to continue"
                  : verdict === "low_memory"
                    ? "Free some memory, or choose Deepgram"
                    : checkFailed
                      ? "Check again, or choose Deepgram"
                      : "Download the speech model to continue"
                : rejected
                  ? "Paste a working key to continue"
                  : "Paste a key to continue"}
            </Button>
          )}
        </>
      }
    >
      <RadioGroup
        aria-labelledby="setup-title"
        value={offline ? "whisper" : "deepgram"}
        onValueChange={(v) => (v === "whisper" ? setup.useOffline() : setup.useKey())}
      >
        <Choice
          value="whisper"
          chosen={offline}
          title="On this computer"
          detail="Uses Whisper. Nothing leaves this computer, and it keeps working if the internet drops."
          chips={["No key needed", "Works offline", "One-time download"]}
        >
          {/* A download keeps its progress and Cancel in view after a switch to Deepgram. */}
          {(offline || downloading) && <SpeechModel autoCheck onUseDeepgram={setup.useKey} />}
          {offline && <SpeedChoice />}
        </Choice>
        <Choice
          value="deepgram"
          chosen={!offline}
          title="Online with Deepgram"
          detail="The most accurate option. Needs an internet connection and a free Deepgram key."
          chips={["Most accurate", "Needs a key"]}
        >
          {!offline && (
            <>
              <KeyField service="deepgram" />
              {!key && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-compact text-text-2">
                  <span>
                    No key yet? Sign up free at console.deepgram.com, then copy one from API Keys.
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void invoke("open_key_page", { service: "deepgram" })}
                  >
                    <ExternalLinkIcon />
                    Open Deepgram
                  </Button>
                </div>
              )}
            </>
          )}
        </Choice>
      </RadioGroup>
    </Pane>
  )
}

/** How long Hark listens with nothing heard before step 3 says so. */
const NOTHING_HEARD_MS = 15_000

/** The words Hark heard since step 3 began, newest last. */
function useWordsHeard(): string {
  const from = useSetup((s) => s.from)
  return useTranscriptStore((s) =>
    [...s.segments.slice(from).map((seg) => seg.text), s.currentPartial].join(" ").trim(),
  )
}

/**
 * True once Hark has listened for 15 seconds and heard nothing. Words or a
 * verse end it, and listening again starts the count over.
 */
function useNothingHeard(listening: boolean, heard: boolean): boolean {
  const since = useSetup((s) => s.since)
  // The run that timed out, so listening again starts the count over.
  const [fired, setFired] = useState<number | null>(null)
  const waiting = listening && !heard
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setFired(since), NOTHING_HEARD_MS)
    return () => clearTimeout(timer)
  }, [waiting, since])
  return waiting && fired === since
}

const CLIP = 150

function TryStep() {
  const starting = useSetup((s) => s.starting)
  const listening = useSetup((s) => s.listening)
  const error = useSetup((s) => s.error)
  const found = useSetup((s) => s.found)
  const offline = useSetup((s) => s.offline)
  const words = useWordsHeard()
  const nothing = useNothingHeard(listening, words !== "" || found !== null)
  const newest = useTranscriptStore((s) => {
    const seg = s.segments.length > useSetup.getState().from ? s.segments.at(-1) : null
    return seg ?? null
  })

  const quiet = nothing && !found
  return (
    <Pane
      n={3}
      title="Say a verse out loud"
      intro="Read one aloud, the way a preacher would. Hark should find it within a few seconds."
      footer={
        <>
          <BackButton to="speech" />
          {error ? (
            <Button size="lg" className="short:h-10" onClick={() => void setup.listen()}>
              Try again
            </Button>
          ) : quiet ? (
            <Button size="lg" className="short:h-10" onClick={() => closeCard(() => setup.hide())}>
              Open Hark anyway
            </Button>
          ) : (
            <Button size="lg" className="short:h-10" disabled={!listening} onClick={openHark}>
              {starting ? (
                <>
                  <Loader />
                  Starting…
                </>
              ) : (
                "Open Hark"
              )}
            </Button>
          )}
        </>
      }
    >
      {/* Polite, and always there, so the reason is read when it appears. The
          assertive alert is kept for crashes and a lost screen. */}
      <div role="status" data-slot="setup-error">
        {error && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-warning">
            <TriangleAlertIcon className="size-4 shrink-0" aria-hidden />
            <span>{error}</span>
            {offline && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setup.useKey()
                  setup.goto("speech")
                }}
              >
                Use a key instead
              </Button>
            )}
          </p>
        )}
      </div>
      {!error && (
        <>
          <div className="grid gap-4 md:grid-cols-2 tight:gap-3">
            <section
              aria-label="What Hark hears"
              className="flex min-h-48 flex-col gap-4 rounded-tile bg-control p-5 short:min-h-40 short:p-4 tight:min-h-0 tight:gap-2 tight:p-3"
            >
              <MicMeter
                small
                words={{
                  hearing: "Hearing",
                  quiet: quiet ? "Not hearing anything" : starting ? "Starting" : "Listening",
                  quietWarns: quiet,
                }}
              />
              <p
                className={cn(
                  "text-lg leading-snug font-semibold tight:text-base",
                  words ? "text-text" : "text-text-3",
                )}
              >
                {words
                  ? `“${words.length > CLIP ? `…${words.slice(-CLIP)}` : words}”`
                  : "Waiting for words…"}
              </p>
              <p aria-live="polite" className="sr-only" data-heard-phrase>
                {newest && <span key={newest.id}>{newest.text}</span>}
              </p>
              <p className="mt-auto text-compact text-text-3 cramped:hidden">
                Try another: Psalm 23, or “the Lord is my shepherd”.
              </p>
            </section>
            {quiet ? <NothingHeard /> : <Found />}
          </div>
          {quiet ? <StillNothing /> : found && <HeardSample />}
          <p className="text-sm text-text-2">
            {quiet
              ? "You can open Hark now and check the microphone in Settings."
              : "Nothing goes on screen until you press Show."}
          </p>
        </>
      )}
    </Pane>
  )
}

/** The verse Hark found, or what it is waiting for. */
function Found() {
  const found = useSetup((s) => s.found)
  const abbreviation = useBibleStore(
    (s) => s.translations.find((t) => t.id === found?.translation_id)?.abbreviation,
  )
  if (!found) {
    return (
      <section
        role="status"
        className="flex min-h-48 flex-col gap-1.5 rounded-tile bg-control p-5 text-text-3 short:min-h-40 short:p-4 tight:min-h-0 tight:p-3"
      >
        <p className="flex items-center gap-2 text-compact">
          <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
          Waiting for a verse
        </p>
        <p className="text-sm">When Hark finds one, it shows up here.</p>
      </section>
    )
  }
  return (
    <section
      role="status"
      data-slot="setup-found"
      className="flex min-h-48 flex-col gap-2 rounded-tile bg-control p-5 ring-2 ring-action short:min-h-40 short:p-4 tight:min-h-0 tight:gap-1 tight:p-3"
    >
      <p className="flex items-center gap-2 text-compact text-action">
        <CircleCheckIcon className="size-4" aria-hidden />
        Hark found it
      </p>
      <p className="font-display text-3xl leading-tight font-semibold tight:text-2xl">
        {bareRef(found.verse_ref)}
      </p>
      <p className="line-clamp-4 text-sm text-text-2 tight:line-clamp-3 cramped:line-clamp-2">
        {found.verse_text}
      </p>
      <p className="mt-auto text-compact text-text-3">
        {abbreviation ? `${abbreviation} · waiting` : "Waiting"} for you in Heard today
      </p>
    </section>
  )
}

/** A verse reference with its translation cut off: "John 3:16 (KJV)" is "John 3:16". */
function bareRef(reference: string): string {
  return reference.replace(/\s*\([^()]*\)$/, "")
}

function NothingHeard() {
  return (
    <section
      role="status"
      className="flex min-h-48 flex-col items-start gap-2 rounded-tile bg-control p-5 short:min-h-40 short:p-4 tight:min-h-0 tight:gap-1 tight:p-3"
    >
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        Nothing heard for 15 seconds
      </p>
      <p className="font-display text-3xl leading-tight font-semibold tight:text-2xl">
        Hark can't hear you
      </p>
      <p className="text-sm text-text-2">
        Check that the mic is plugged in and turned on. The bar on the left should move when you
        speak.
      </p>
      <Button variant="secondary" size="sm" className="mt-auto" onClick={() => setup.goto("mic")}>
        <ArrowLeftIcon />
        Check the microphone
      </Button>
    </section>
  )
}

function StillNothing() {
  return (
    <section className="flex flex-col gap-1.5 rounded-tile bg-control p-5 short:p-4 tight:gap-1 tight:p-3">
      <h3 className="text-compact font-semibold">Still nothing?</h3>
      <p className="text-sm text-text-2">
        If the bar stays flat, go back to step 1 and pick another mic. If it moves but no words
        appear, speak a little closer and read slowly.
      </p>
    </section>
  )
}

/**
 * How the verse looks in Heard today. A picture only: Show here must not put
 * anything on screen during setup, so it is plain text, out of the tab order
 * and hidden from screen readers.
 */
function HeardSample() {
  const found = useSetup((s) => s.found)
  const abbreviation = useBibleStore(
    (s) => s.translations.find((t) => t.id === found?.translation_id)?.abbreviation,
  )
  if (!found) return null
  return (
    <div
      data-slot="setup-sample"
      className="flex flex-col gap-2 rounded-tile bg-control p-4 tight:gap-1.5 tight:p-3"
    >
      <p className="text-compact text-text-2">In Hark, it waits in Heard today</p>
      <div
        aria-hidden="true"
        className="flex items-center gap-4 rounded-2xl bg-control-hover px-4 py-3 select-none tight:py-2"
      >
        <span className="font-display text-xl font-semibold whitespace-nowrap">
          {bareRef(found.verse_ref)}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-text-2">{found.verse_text}</span>
        {abbreviation && <span className="text-compact text-text-3">{abbreviation}</span>}
        <span className="rounded-full bg-surface px-4 py-1.5 text-sm font-semibold">Show</span>
      </div>
    </div>
  )
}

/** Offered once, right after setup. Either answer counts as the offer. */
function TourOffer() {
  const blocked = useTourBlocked()
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-6">
      <section
        aria-labelledby="tour-offer-title"
        data-slot="tour-offer"
        className="pointer-events-auto flex w-[min(560px,100%)] items-center gap-4 rounded-card border border-card-edge bg-ink px-6 py-4 text-text shadow-[0_12px_32px_#00000066]"
      >
        <SparklesIcon aria-hidden className="size-6 shrink-0 text-text-2" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 id="tour-offer-title" className="text-sm font-semibold">
            Hark is set up
          </h2>
          <p id="tour-offer-ask" className="text-compact text-text-2">
            {blocked ?? "Want a short walk around the live screen? About two minutes."}
          </p>
        </div>
        {/* Focus lands on Not now after setup, so the buttons carry the offer. */}
        <Button
          variant="ghost"
          aria-describedby="tour-offer-ask"
          onClick={() => closeCard(() => useSettingsStore.getState().setTourOffered(true))}
        >
          Not now
        </Button>
        <Button disabled={blocked !== null} aria-describedby="tour-offer-ask" onClick={startTour}>
          Take the tour
        </Button>
      </section>
    </div>
  )
}
