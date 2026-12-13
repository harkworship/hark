import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { flushSync } from "react-dom"
import {
  BookOpenIcon,
  CheckIcon,
  ChevronLeftIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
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
import { MicMeter, MicWave } from "@/components/settings/microphone-section"
import { KeyField } from "@/components/settings/keys-section"
import { AddPackTiles } from "@/components/settings/add-packs"
import { SpeechModel } from "@/components/settings/speech-model"
import { Button } from "@/components/ui/button"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { focusHoldsKeys, keepFocus } from "@/engine/keymap"
import { useMicCheck } from "@/engine/mic"
import { bibleActions } from "@/hooks/use-bible"
import { songActions } from "@/hooks/use-songs"
import {
  STAGES,
  setup,
  speechCanContinue,
  tourOffer,
  useSetup,
  type SetupStage,
} from "@/lib/first-launch"
import { formatBinding, matchAction, type ActionId } from "@/lib/hotkeys"
import { useBindings } from "@/lib/hotkeys-live"
import { visibleHymnals } from "@/lib/hymnal-visibility"
import { DEFAULT, useMicChoices } from "@/lib/mic-choices"
import {
  START as PRACTICE,
  TILES,
  press,
  previewPart,
  screenPart,
  type PracticeKey,
  type Tile,
} from "@/lib/practice"
import { useSetupCovers } from "@/lib/setup-covers"
import { usePacks } from "@/lib/packs"
import { megabytes, speechModel, useSpeechModel, verdictWords } from "@/lib/speech-model"
import { useServiceKeys } from "@/lib/service-keys"
import { tour, useTour, useTourBlocked } from "@/lib/tour"
import { cn } from "@/lib/utils"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore } from "@/stores/bible-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongStore } from "@/stores/song-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DeviceInfo } from "@/types"
import { Loader } from "@/components/ui/loader"

/**
 * First launch: a window of its own, over the whole app, with a welcome and
 * five steps. It goes once the operator opens Hark from Try it, and right
 * after that the tour starts, once. If something blocks it, it is offered instead.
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

/** Starts the tour from a setup button. Taking it counts as the one offer. */
function startTour() {
  if (tour.start(null)) useSettingsStore.getState().setTourOffered(true)
}

/**
 * Puts focus on the setup heading when the screens open and nothing else has
 * focus, so a screen reader starts here. When they come back after the tour,
 * the tour has already handed focus back, and they leave it there.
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
 * Open Hark from Try it, straight into the tour, which counts as its one
 * offer. When something blocks the tour, the offer takes the screens' place
 * instead and focus moves to its Not now. Focus never drops to the page,
 * where the next Space is Take.
 */
function openHark() {
  const held = focusHoldsKeys()
  flushSync(() => setup.open())
  const settings = useSettingsStore.getState()
  if (!settings.tourOffered && tour.start(focusHome())) {
    settings.setTourOffered(true)
    return
  }
  // The offer's first button is Not now, which is never disabled.
  const to = document.querySelector<HTMLElement>('[data-slot="tour-offer"] button') ?? focusHome()
  if (to) keepFocus(to, held)
}

/**
 * Hark started listening from somewhere else, such as the island, while an
 * early screen showed. That finishes setup as much as Try it would, so the
 * tour is still offered. Try it does its own listening, and settings loading
 * with setup already done, as for a copy of Hark from before setup, isn't
 * listening, so neither offers anything.
 */
function finishFromElsewhere(card: HTMLElement | null) {
  if (!card) return
  return useSettingsStore.subscribe((s, prev) => {
    const t = useTranscriptStore.getState()
    const listening = t.isTranscribing && t.connectionStatus === "connected"
    if (s.setupDone && !prev.setupDone && listening && useSetup.getState().stage !== "try") {
      // Focus in the screens goes with them, so it moves to the offer that
      // takes their place. Left to drop to the page, the next Space is Take.
      const active = document.activeElement
      const lost = active === null || active === document.body || card.contains(active)
      const held = focusHoldsKeys()
      flushSync(() => useSetup.setState({ choosingMic: false, finished: true }))
      if (!lost) return
      const to =
        document.querySelector<HTMLElement>('[data-slot="tour-offer"] button') ?? focusHome()
      if (to) keepFocus(to, held)
    }
  })
}

type Step = Exclude<SetupStage, "welcome">

const STEP_NAMES: Record<Step, string> = {
  mic: "Microphone",
  speech: "Hearing",
  library: "Bibles and songs",
  keys: "Keys",
  try: "Try it",
}

function Setup() {
  const stage = useSetup((s) => s.stage)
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
      <header className="grid h-24 shrink-0 grid-cols-[1fr_auto_1fr] items-start gap-6 px-10 pt-6 low:h-20 low:px-8 short:h-16 short:pt-4 tight:h-14 tight:pt-3">
        <div className="flex items-center gap-2.5">
          <img src={markUrl} alt="" className="size-8 shrink-0 short:size-7" draggable={false} />
          <span className="font-display text-2xl font-semibold short:text-xl">Hark</span>
        </div>
        {stage === "welcome" ? <span /> : <StepBar stage={stage} />}
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-end text-on-canvas-muted hover:bg-on-canvas/10 hover:text-on-canvas active:bg-on-canvas/10"
          onClick={() => closeCard(() => setup.hide())}
        >
          Skip setup for now
        </Button>
      </header>
      {stage === "welcome" ? (
        <Welcome />
      ) : stage === "mic" ? (
        <MicStep />
      ) : stage === "speech" ? (
        <HearingStep />
      ) : stage === "library" ? (
        <LibraryStep />
      ) : stage === "keys" ? (
        <KeysStep />
      ) : (
        <TryStep />
      )}
    </div>
  )
}

/** The five steps across the top, done and current in ink, the rest pale. */
function StepBar({ stage }: { stage: Step }) {
  const at = STAGES.indexOf(stage)
  const steps = STAGES.slice(1) as Step[]
  return (
    <ol aria-label="Setup steps" className="flex w-[min(740px,52vw)] gap-2.5 pt-2">
      {steps.map((s, i) => {
        const n = i + 1
        const done = at > n
        const current = at === n
        return (
          <li
            key={s}
            data-step={n}
            aria-current={current ? "step" : undefined}
            className="flex min-w-0 flex-1 flex-col gap-2"
          >
            <span
              aria-hidden
              className={cn(
                "h-[3px] rounded-full",
                done || current ? "bg-on-canvas" : "bg-on-canvas/15",
              )}
            />
            <span
              className={cn(
                "truncate text-sm short:text-compact",
                current
                  ? "font-semibold text-on-canvas"
                  : done
                    ? "text-on-canvas"
                    : "text-on-canvas-muted",
              )}
            >
              {STEP_NAMES[s]}
              {done && <span className="sr-only">, done</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** A soft Glacier light in a black card's top edge. Painted once, it never moves. */
function Glow() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(45%_60%_at_58%_0%,color-mix(in_oklab,var(--color-hear)_17%,transparent),transparent)]"
    />
  )
}

/** The black card on the right of each step. */
const CARD =
  "relative isolate flex min-h-0 flex-col overflow-hidden rounded-card bg-surface p-8 text-text short:p-6 tight:p-5"

/** The words and the card side by side, the card a little wider. */
const COLUMNS =
  "grid h-full w-full max-w-[1248px] grid-cols-[minmax(0,400fr)_minmax(0,776fr)] items-center gap-x-[72px] low:gap-x-12"

/**
 * A step: its words on the left, its card on the right, and Back and the next
 * action along the bottom.
 */
function Layout({
  n,
  title,
  intro,
  card,
  below,
  back,
  hint,
  action,
}: {
  n: number
  title: string
  intro: ReactNode
  card: ReactNode
  below?: ReactNode
  back?: SetupStage
  hint?: string | null
  action: ReactNode
}) {
  return (
    <>
      <main className="flex min-h-0 flex-1 justify-center px-10 low:px-8">
        <div className={COLUMNS}>
          <div className="flex flex-col gap-4 short:gap-3 tight:gap-2">
            <p className="text-sm font-semibold text-on-canvas-muted">Step {n} of 5</p>
            <h2
              id="setup-title"
              data-setup-heading
              tabIndex={-1}
              className="font-display text-[64px] leading-[1.02] font-semibold tracking-tight outline-none focus-visible:shadow-none low:text-[56px] short:text-5xl tight:text-4xl"
            >
              {title}
            </h2>
            <p className="text-lg leading-relaxed text-on-canvas-muted short:text-base">{intro}</p>
          </div>
          <div className="flex max-h-full min-h-0 flex-col gap-4 py-3 short:gap-3">
            {card}
            {below}
          </div>
        </div>
      </main>
      <footer className="flex h-24 shrink-0 items-center gap-5 px-10 low:h-20 low:px-8 short:h-16 tight:h-14">
        {back && (
          <Button
            variant="secondary"
            size="lg"
            className="short:h-10"
            onClick={() => setup.goto(back)}
          >
            <ChevronLeftIcon />
            Back
          </Button>
        )}
        <span className="flex-1" />
        {hint && <p className="text-sm text-on-canvas-muted">{hint}</p>}
        {action}
      </footer>
    </>
  )
}

/** A still wave for the welcome, as Hark draws one while it hears. */
const WELCOME_WAVE = Array.from({ length: 56 }, (_, i) =>
  Math.round(30 + 60 * Math.abs(Math.sin(i * 0.7)) * Math.abs(Math.cos(i * 0.17))),
)

function Welcome() {
  const blocked = useTourBlocked()
  return (
    <main className="flex min-h-0 flex-1 justify-center px-10 pb-24 low:px-8 low:pb-20 short:pb-12 tight:pb-8">
      <div className={COLUMNS}>
        <div className="flex flex-col items-start">
          <h2
            id="setup-title"
            data-setup-heading
            tabIndex={-1}
            className="font-display text-[88px] leading-[0.95] font-semibold tracking-tight outline-none focus-visible:shadow-none low:text-7xl short:text-6xl tight:text-5xl"
          >
            Welcome to Hark
          </h2>
          <p className="mt-6 text-lg leading-relaxed text-on-canvas-muted short:mt-4 short:text-base">
            Hark listens to the sermon and has the verse ready before the preacher finishes saying
            it.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3 short:mt-5">
            <Button size="lg" onClick={() => setup.goto("mic")}>
              Set up Hark
            </Button>
            <Button
              variant="secondary"
              size="lg"
              disabled={blocked !== null}
              title={blocked ?? undefined}
              onClick={startTour}
            >
              <PlayIcon />
              Take the tour first
            </Button>
          </div>
          <p className="mt-4 text-sm text-on-canvas-muted">
            Takes about two minutes. You can change everything later in Settings.
          </p>
        </div>
        <section
          data-slot="first-launch-card"
          className="relative isolate overflow-hidden rounded-card bg-surface px-8 text-text short:px-6"
        >
          <Glow />
          <ol className="flex flex-col divide-y divide-hairline">
            <HowRow n={1} art={soundUrl} title="It listens">
              <span aria-hidden className="flex h-6 items-center gap-[3px]">
                {WELCOME_WAVE.map((h, i) => (
                  <span
                    key={i}
                    style={{ height: `${h}%` }}
                    className="w-[3px] rounded-full bg-hear"
                  />
                ))}
              </span>
              <span className="text-sm text-text-2">“…turn with me to John chapter three…”</span>
            </HowRow>
            <HowRow n={2} art={foundUrl} title="It finds the verse">
              <span className="flex items-baseline gap-3">
                <span className="text-sm font-semibold text-hear">Hark found it</span>
                <span className="text-base font-semibold">John 3:16</span>
              </span>
              <span className="text-sm text-text-2">
                It waits in Preview, where only you can see it.
              </span>
            </HowRow>
            <HowRow n={3} art={screenUrl} title="You show it">
              <span className="text-sm text-text-2">
                Nothing goes on screen until you press Show.
              </span>
            </HowRow>
          </ol>
        </section>
      </div>
    </main>
  )
}

function HowRow({
  n,
  art,
  title,
  children,
}: {
  n: number
  art: string
  title: string
  children: ReactNode
}) {
  return (
    <li className="flex items-center gap-7 py-8 short:py-5 tight:py-4">
      <img
        src={art}
        alt=""
        draggable={false}
        className="size-16 shrink-0 short:size-12 tight:size-10"
      />
      <span className="flex min-w-0 flex-col gap-1.5">
        <span className="font-display text-3xl leading-tight font-semibold short:text-2xl">
          <span className="mr-3">{n}</span>
          {title}
        </span>
        {children}
      </span>
    </li>
  )
}

/** The chosen mic's name, or the system default's. */
function useMicName(): string {
  const id = useSettingsStore((s) => s.audioDeviceId)
  const { devices } = useMicChoices()
  if (id === null) return "System default"
  return devices.find((d) => d.id === id)?.name ?? id
}

/** What a mic is, said short: its channels and sample rate, as the backend reports them. */
function kindOf(d: DeviceInfo): string {
  const channels =
    d.channels === 1 ? "Mono" : d.channels === 2 ? "Stereo" : `${d.channels} channels`
  return `${channels} · ${Math.round(d.sample_rate / 100) / 10} kHz`
}

function MicStep() {
  const { devices, fallback, missing, value, choose } = useMicChoices()
  const listed = useAudioStore((s) => s.listed)
  const checkFailed = useMicCheck((s) => s.failed)
  const failed = useSetup((s) => s.micListFailed)
  const cards = [
    { id: DEFAULT, name: "System default", kind: fallback ?? "This computer's default mic" },
    ...devices.map((d) => ({ id: d.id, name: d.name, kind: kindOf(d) })),
  ]
  const lost = missing !== null && value === missing
  const noMics = listed && devices.length === 0 && failed === null && value === DEFAULT
  const chosen = cards.find((c) => c.id === value) ?? cards[0]
  return (
    <Layout
      n={1}
      title="Which mic should Hark listen to?"
      intro="Pick the mic nearest the pulpit, or the feed from the sound desk. Talk for a moment and watch the line move."
      action={
        <Button
          size="lg"
          className="short:h-10"
          disabled={lost || noMics || checkFailed}
          onClick={() => setup.goto("speech")}
        >
          Use this mic
        </Button>
      }
      card={
        <section data-slot="first-launch-card" className={cn(CARD, "gap-6 short:gap-4")}>
          <Glow />
          <MicWave
            quiet="Talk for a moment"
            head={
              <div className="flex min-w-0 items-center gap-5">
                <img src={soundUrl} alt="" draggable={false} className="size-12 shrink-0" />
                <div className="flex min-w-0 flex-col">
                  <p className="truncate font-display text-3xl leading-tight font-semibold short:text-2xl">
                    {lost ? missing : chosen.name}
                  </p>
                  <p
                    className={cn(
                      "truncate text-sm",
                      lost || noMics ? "text-warning" : "text-text-2",
                    )}
                  >
                    {lost
                      ? "Not found. Pick another, or plug it back in."
                      : noMics
                        ? "No microphone found. Plug one in, then look again."
                        : chosen.kind}
                  </p>
                </div>
              </div>
            }
          />
          {/* More mics than fit scroll here, never the page. The padding keeps
              the chosen ring from being cut. */}
          <RadioGroup
            aria-labelledby="setup-title"
            value={value}
            onValueChange={choose}
            className="-m-1 min-h-0 gap-1 overflow-y-auto p-1"
          >
            {cards.map((c) => (
              <MicRow key={c.id} id={c.id} name={c.name} kind={c.kind} chosen={value === c.id} />
            ))}
            {missing !== null && (
              <MicRow id={missing} name={missing} kind="Not found" chosen={false} missing />
            )}
          </RadioGroup>
          <div role="status" className="empty:hidden">
            {failed && (
              <p className="flex items-start gap-2 text-sm text-warning">
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  Hark couldn't list the mics, so this list may be out of date. Press Look again in
                  a moment. Error: {failed}
                </span>
              </p>
            )}
          </div>
        </section>
      }
      below={
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-2">
          <span className="text-sm text-on-canvas-muted">
            Mic not listed? Check it is plugged in and turned on.
          </span>
          <Button variant="secondary" onClick={() => void setup.lookAgain()}>
            <RotateCcwIcon />
            Look again
          </Button>
        </div>
      }
    />
  )
}

function MicRow({
  id,
  name,
  kind,
  chosen,
  missing = false,
}: {
  id: string
  name: string
  kind: string
  chosen: boolean
  missing?: boolean
}) {
  return (
    <label
      htmlFor={`mic-${id}`}
      data-chosen={chosen}
      className={cn(
        "flex shrink-0 items-center gap-4 rounded-full px-4 py-3 short:py-2",
        chosen ? "bg-raised ring-[1.5px] ring-sel-edge" : "cursor-pointer hover:bg-raised",
        missing && "cursor-default opacity-70 hover:bg-transparent",
      )}
    >
      <RadioGroupItem id={`mic-${id}`} value={id} disabled={missing} />
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</span>
      <span className={cn("truncate text-compact", missing ? "text-warning" : "text-text-2")}>
        {kind}
      </span>
    </label>
  )
}

/** Where the speed check puts this computer, on a three-part scale. */
const SCALE = ["Too slow", "Just enough", "Comfortable"] as const

/** The speed check's verdict, which it starts itself the first time it shows. */
function Verdict() {
  const check = useSpeechModel((s) => s.check)
  const checking = useSpeechModel((s) => s.checking)
  const failed = useSpeechModel((s) => s.check === null && !s.checking && s.error !== null)

  useEffect(() => {
    void speechModel.refresh()
    const s = useSpeechModel.getState()
    if (s.check === null && !s.checking && s.error === null) void speechModel.checkSpeed()
  }, [])

  const v = check?.verdict
  const busy = checking || (!check && !failed)
  const warn = v !== undefined && v !== "good" && v !== "slow"
  const level = v === "good" ? 2 : v === "slow" ? 1 : v === undefined ? -1 : 0
  const title = busy
    ? "Timing a short clip…"
    : failed
      ? "Hark couldn't time this computer"
      : v === "good"
        ? "This computer can keep up"
        : v === "slow"
          ? "This computer just keeps up"
          : v === "too_slow"
            ? "Too slow on this computer"
            : v === "old_processor"
              ? "This processor is too old"
              : "Not enough free memory"
  return (
    <section
      role="status"
      data-slot="setup-verdict"
      data-verdict={busy ? "checking" : failed ? "failed" : v}
      className={cn(CARD, "shrink-0 gap-4 py-6 short:gap-3 short:py-5 tight:py-4")}
    >
      <Glow />
      <div className="flex items-center gap-3">
        {busy ? (
          <LoaderCircleIcon aria-hidden className="size-6 shrink-0 animate-spin text-text-2" />
        ) : warn || failed ? (
          <TriangleAlertIcon aria-hidden className="size-6 shrink-0 text-warning" />
        ) : (
          <CircleCheckIcon aria-hidden className="size-6 shrink-0" />
        )}
        <h3
          className={cn(
            "font-display text-3xl leading-tight font-semibold short:text-2xl",
            (warn || failed) && "text-warning",
          )}
        >
          {title}
        </h3>
        {failed && (
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            onClick={() => void speechModel.checkSpeed()}
          >
            Check again
          </Button>
        )}
      </div>
      {check && !checking && <p className="text-sm text-text-2">{verdictWords(check)}</p>}
      <div aria-hidden className="grid grid-cols-3 gap-1.5">
        {SCALE.map((label, i) => (
          <span key={label} className="flex flex-col gap-2">
            <span
              className={cn(
                "h-1 rounded-full",
                i !== level ? "bg-meter-off" : warn ? "bg-warning" : "bg-chalk",
              )}
            />
            <span
              className={cn(
                "text-compact",
                i !== level ? "text-text-3" : warn ? "font-semibold text-warning" : "font-semibold",
              )}
            >
              {label}
            </span>
          </span>
        ))}
      </div>
    </section>
  )
}

/** One of Hearing's two choices: the radio, what it means, and what opens under it. */
function Choice({
  value,
  chosen,
  title,
  detail,
  points,
  children,
}: {
  value: string
  chosen: boolean
  title: string
  detail: string
  points: string[]
  children?: ReactNode
}) {
  return (
    <div
      data-chosen={chosen}
      data-choice={value}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-card bg-surface p-6 text-text short:gap-2 short:p-5 tight:p-4",
        chosen && "ring-2 ring-sel-edge",
      )}
    >
      <div className="flex items-center gap-3">
        <RadioGroupItem id={`speech-${value}`} value={value} />
        <label htmlFor={`speech-${value}`} className="cursor-pointer text-base font-semibold">
          {title}
        </label>
      </div>
      <p className="text-sm text-text-2">{detail}</p>
      <p className="flex flex-wrap gap-x-3 text-sm font-semibold tight:hidden">
        {points.map((p) => (
          <span key={p}>{p}</span>
        ))}
      </p>
      {children}
    </div>
  )
}

function HearingStep() {
  const offline = useSetup((s) => s.offline)
  const key = useSettingsStore((s) => s.deepgramApiKey)
  const rejected = useServiceKeys((s) => s.deepgram.status === "rejected")
  const modelReady = useSpeechModel((s) => s.status?.ready ?? false)
  const verdict = useSpeechModel((s) => s.check?.verdict)
  const checkFailed = useSpeechModel((s) => s.check === null && !s.checking && s.error !== null)
  const downloading = useSpeechModel((s) => s.received !== null)
  const ready = speechCanContinue(
    key,
    offline,
    modelReady,
    downloading,
    verdict === "old_processor",
  )
  return (
    <Layout
      n={2}
      title="How should Hark hear the sermon?"
      intro="Hark writes down what the preacher says, then looks for verses in it. It times a short clip on this computer to help you choose."
      back="mic"
      hint={
        offline && downloading && !modelReady
          ? "The model keeps downloading while you carry on."
          : null
      }
      action={
        ready ? (
          <Button
            size="lg"
            className="short:h-10"
            onClick={() => {
              useSettingsStore.getState().setSttProvider(offline ? "whisper" : "deepgram")
              setup.goto("library")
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
        )
      }
      card={
        <>
          <Verdict />
          <RadioGroup
            aria-labelledby="setup-title"
            value={offline ? "whisper" : "deepgram"}
            onValueChange={(v) => (v === "whisper" ? setup.useOffline() : setup.useKey())}
            className="grid min-h-0 grid-cols-2 items-start gap-4 overflow-y-auto p-0.5 short:gap-3"
          >
            <Choice
              value="whisper"
              chosen={offline}
              title="On this computer"
              detail="Uses Whisper. Nothing leaves this computer, and it keeps working if the internet drops."
              points={["Works offline", "No key needed"]}
            >
              {/* A download keeps its progress and Cancel in view after a switch to Deepgram. */}
              {(offline || downloading) && (
                <SpeechModel autoCheck verdict={false} onUseDeepgram={setup.useKey} />
              )}
            </Choice>
            <Choice
              value="deepgram"
              chosen={!offline}
              title="Online with Deepgram"
              detail="The most accurate option. Needs an internet connection and a free Deepgram key."
              points={["Most accurate", "Needs a key"]}
            >
              {!offline && (
                <>
                  <KeyField service="deepgram" />
                  {!key && (
                    <div className="flex flex-col items-start gap-2 text-compact text-text-2">
                      <span>
                        No key yet? Sign up free at console.deepgram.com, then copy one from API
                        Keys.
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
        </>
      }
    />
  )
}

/** A small heading row inside a card, with a count at its right. */
function CardHead({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      <span className="text-compact text-text-2">{count} installed</span>
    </div>
  )
}

type Load = "loading" | "failed" | "done"

/**
 * Loads a list Hark loads when it starts, again if it came up empty, since a
 * failed start only reaches the island, which setup covers.
 */
function useLoad(have: boolean, load: () => Promise<boolean>): [Load, () => void] {
  const [state, setState] = useState<Load>(have ? "done" : "loading")
  const run = useCallback(() => {
    setState("loading")
    void load().then((ok) => setState(ok ? "done" : "failed"))
  }, [load])
  // Once, when the step opens.
  useEffect(() => {
    if (!have) run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return [have ? "done" : state, run]
}

const loadBibles = () =>
  bibleActions.loadTranslations().then(
    () => true,
    (e: unknown) => (console.error(e), false),
  )

/** Amber, with what to do about it. */
function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="flex items-start gap-2 text-sm text-warning">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{text}</span>
      </p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RotateCcwIcon />
        Try again
      </Button>
    </div>
  )
}

function LibraryStep() {
  const translations = useBibleStore((s) => s.translations)
  const active = useBibleStore((s) => s.activeTranslationId)
  const hymnals = useSongStore((s) => s.hymnals)
  const bibles = translations.filter((t) => t.is_downloaded || t.id === active)
  const books = visibleHymnals(hymnals)
  const [biblesLoad, reloadBibles] = useLoad(translations.length > 0, loadBibles)
  const [hymnalsLoad, reloadHymnals] = useLoad(hymnals.length > 0, songActions.loadHymnals)
  // The Bible being switched to, and one that wouldn't switch, with why.
  const switching = useSetup((s) => s.switchingBible)
  const failed = useSetup((s) => s.bibleFailed)
  const choose = (id: number) => void setup.chooseBible(id)
  const failedName = translations.find((t) => t.id === failed?.id)?.abbreviation ?? "that Bible"
  const adding = usePacks((s) => Object.keys(s.adding).length > 0)
  return (
    <Layout
      n={3}
      title="Your Bibles and hymnals"
      intro="These came with Hark and work without internet. Pick the Bible Hark finds verses in. Add more Bibles and hymnals with one press, now or later."
      back="speech"
      hint={adding ? "What you add keeps downloading while you carry on." : null}
      action={
        // Not before Hark has the Bible the operator picked.
        <Button
          size="lg"
          className="short:h-10"
          disabled={switching !== null}
          onClick={() => setup.goto("keys")}
        >
          Continue
        </Button>
      }
      card={
        <section data-slot="first-launch-card" className={cn(CARD, "p-0 short:p-0 tight:p-0")}>
          <Glow />
          {/* The list scrolls inside the card, held in from its edge so the
              scrollbar and a half-scrolled tile stay clear of the round corners. */}
          <div
            data-library-scroll
            className="m-3 flex min-h-0 flex-col gap-6 overflow-y-auto p-5 short:gap-4 short:p-3 tight:p-2"
          >
            <div className="flex flex-col gap-3">
              <CardHead title="Bibles" count={bibles.length} />
              <div role="status" data-slot="bibles-problem" className="empty:hidden">
                {failed && (
                  <Problem
                    text={`Hark couldn't switch to ${failedName}, so it still uses the one ticked. ${failed.why}`}
                    onRetry={() => choose(failed.id)}
                  />
                )}
                {biblesLoad === "failed" && bibles.length === 0 && (
                  <Problem text="The Bibles on this computer didn't load." onRetry={reloadBibles} />
                )}
              </div>
              {bibles.length > 0 ? (
                <RadioGroup
                  aria-label="Bible Hark finds verses in"
                  value={String(switching ?? active)}
                  onValueChange={(v) => choose(Number(v))}
                  className="grid grid-cols-3 gap-2.5 p-0.5"
                >
                  {bibles.map((t) => {
                    const chosen = t.id === (switching ?? active)
                    return (
                      <label
                        key={t.id}
                        htmlFor={`bible-${t.id}`}
                        data-chosen={chosen}
                        className={cn(
                          "flex min-w-0 cursor-pointer flex-col gap-1 rounded-tile bg-raised p-4 tight:p-3",
                          chosen && "ring-[1.5px] ring-sel-edge",
                        )}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-display text-3xl leading-none font-semibold short:text-2xl">
                            {t.abbreviation}
                          </span>
                          <RadioGroupItem id={`bible-${t.id}`} value={String(t.id)} />
                        </span>
                        <span className="truncate text-compact text-text-2">{t.title}</span>
                        <span className="mt-2 text-compact text-text-3 tight:mt-1">
                          {t.id === switching
                            ? "Switching…"
                            : t.id === active
                              ? "Hark uses this one"
                              : t.built_in
                                ? "Built in"
                                : "Added"}
                        </span>
                      </label>
                    )
                  })}
                </RadioGroup>
              ) : biblesLoad === "loading" ? (
                <p className="text-sm text-text-2">Looking for the Bibles on this computer…</p>
              ) : biblesLoad === "done" ? (
                <p className="text-sm text-text-2">
                  Hark found no Bibles on this computer. Reinstalling Hark brings back the ones it
                  comes with.
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-3">
              <CardHead title="Hymnals" count={books.length} />
              {books.length > 0 ? (
                <ul className="grid grid-cols-2 gap-2.5">
                  {books.map((h) => (
                    <li
                      key={h.slug}
                      className="flex min-w-0 flex-col gap-1 rounded-tile bg-raised p-4 tight:p-3"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-display text-2xl leading-tight font-semibold">
                          {h.name}
                        </span>
                        <CheckIcon aria-hidden className="size-4 shrink-0 text-text-2" />
                      </span>
                      <span className="text-compact text-text-2">
                        {h.songCount === 1 ? "1 hymn" : `${h.songCount} hymns`}
                      </span>
                      <span className="mt-2 text-compact text-text-3 tight:mt-1">
                        {h.builtin ? "Built in" : "Added"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : hymnalsLoad === "loading" ? (
                <p className="text-sm text-text-2">Looking for the hymnals on this computer…</p>
              ) : hymnalsLoad === "failed" ? (
                <div role="status">
                  <Problem
                    text="The hymnals on this computer didn't load."
                    onRetry={reloadHymnals}
                  />
                </div>
              ) : (
                <p className="text-sm text-text-2">
                  No hymnals yet. Add one below, or import your own later with Manage hymnals in
                  Library &gt; Songs.
                </p>
              )}
            </div>
            <div className="border-t border-hairline pt-6 short:pt-4">
              <AddPackTiles />
            </div>
          </div>
        </section>
      }
    />
  )
}

/** What each tile on the Keys step shows. */
const TILE_INFO: Record<Tile, { keys: Array<ActionId | "take">; title: string; detail: string }> = {
  take: { keys: ["take"], title: "Show", detail: "Preview goes on screen" },
  blank: { keys: ["blank"], title: "Blank", detail: "Press again to bring it back" },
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

function KeysStep() {
  const [p, setP] = useState(PRACTICE)
  const bindings = useBindings()

  // The app's own keys are quiet while setup shows, so the step hears them
  // first, on the way down, and keeps them from anything else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key === "Escape" || controlKeeps(e)) return
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
      const key: PracticeKey | null =
        plain && (e.key === " " || e.key === "Enter") ? "take" : matchAction(bindings, e)
      if (!key) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat && (key === "take" || key === "blank")) return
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
                text={p.blank ? "Blank" : (onScreen ?? "Nothing yet")}
                dim={p.blank || onScreen === null}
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
    id === "take" ? ["Space"] : formatBinding(bindings[id]).split(" "),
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

/** How long Hark listens with nothing heard before Try it says so. */
const NOTHING_HEARD_MS = 15_000

/** The words Hark heard since Try it began, newest last. */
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

/** The most of what Hark heard that Try it shows, from the end. */
const CLIP = 150

function TryStep() {
  const starting = useSetup((s) => s.starting)
  const listening = useSetup((s) => s.listening)
  const waiting = useSetup((s) => s.waitingForModel)
  const error = useSetup((s) => s.error)
  const found = useSetup((s) => s.found)
  const offline = useSetup((s) => s.offline)
  const from = useSetup((s) => s.from)
  const mic = useMicName()
  const words = useWordsHeard()
  const late = useTranscriptStore((s) => s.late)
  const lateDeepgram = !offline && late
  const quiet = useNothingHeard(listening, words !== "" || found !== null)
  // The speed check already said words would come late here, so no words yet
  // is that, not a mic fault.
  const slow = useSpeechModel((s) => (s.check?.verdict === "too_slow" ? s.check : null))
  const newest = useTranscriptStore((s) => (s.segments.length > from ? s.segments.at(-1) : null))

  return (
    <Layout
      n={5}
      title="Try it. Say a verse out loud."
      intro="Read a verse, or just say “John 3:16”. Hark finds it and puts it in Preview. Nothing goes on screen until you press Show."
      back="keys"
      action={
        error ? (
          <Button size="lg" className="short:h-10" onClick={() => void setup.listen()}>
            Try again
          </Button>
        ) : quiet || waiting ? (
          // Once Hark is listening, setup is done even with no words yet, so
          // this leaves like Open Hark, into the tour.
          <Button
            size="lg"
            className="short:h-10"
            onClick={listening ? openHark : () => closeCard(() => setup.hide())}
          >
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
        )
      }
      card={
        <section data-slot="first-launch-card" className={cn(CARD, "gap-5 short:gap-3")}>
          <Glow />
          {/* Polite, and always there, so the reason is read when it appears. The
              assertive alert is kept for crashes and a lost screen. */}
          <div role="status" data-slot="setup-error" className="empty:hidden">
            {error && (
              <div className="flex flex-col items-start gap-3">
                <p className="flex items-start gap-2 text-base text-warning">
                  <TriangleAlertIcon className="mt-1 size-4 shrink-0" aria-hidden />
                  <span>{error}</span>
                </p>
                {offline && <UseKeyInstead />}
              </div>
            )}
          </div>
          {waiting && !error && <ModelWait />}
          {!error && !waiting && (
            <>
              <div className="flex flex-col gap-3 border-b border-hairline pb-5 short:gap-2 short:pb-3">
                <div className="flex items-center justify-between gap-4">
                  <MicMeter
                    small
                    words={{
                      hearing: "Hearing you",
                      quiet: starting
                        ? "Starting"
                        : lateDeepgram
                          ? "Listening, words late"
                          : quiet
                            ? offline && slow
                              ? "Waiting for words"
                              : "Not hearing anything"
                            : "Listening",
                      quietWarns: quiet || lateDeepgram,
                    }}
                  />
                  <span className="truncate text-sm text-text-2">{mic}</span>
                </div>
                <p
                  className={cn(
                    "line-clamp-2 text-xl leading-snug short:text-lg",
                    words ? "text-text" : "text-text-3",
                  )}
                >
                  {words
                    ? `“${words.length > CLIP ? `…${words.slice(-CLIP)}` : words}”`
                    : "Waiting for words…"}
                </p>
                {listening && lateDeepgram && !quiet && (
                  <p className="flex items-start gap-2 text-compact text-warning">
                    <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>Using a backup connection, so words arrive a few seconds late.</span>
                  </p>
                )}
                <p aria-live="polite" className="sr-only" data-heard-phrase>
                  {newest && <span key={newest.id}>{newest.text}</span>}
                </p>
              </div>
              {quiet && !found ? (
                offline && slow ? (
                  <SlowWords seconds={slow.phraseSeconds} />
                ) : lateDeepgram ? (
                  <LateWords />
                ) : (
                  <NothingHeard />
                )
              ) : (
                <Found />
              )}
            </>
          )}
        </section>
      }
    />
  )
}

/** Back to Hearing with a key, for when speech on this computer can't start. */
function UseKeyInstead() {
  return (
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
  )
}

/** The model is still downloading, and Try it listens as soon as it lands. */
function ModelWait() {
  const received = useSpeechModel((s) => s.received ?? 0)
  const bytes = useSpeechModel((s) => s.status?.bytes ?? 0)
  const verifying = useSpeechModel((s) => s.verifying)
  const pct = bytes > 0 ? Math.min(100, Math.round((received / bytes) * 100)) : 0
  return (
    <div data-slot="setup-model-wait" className="flex flex-col items-start gap-3 py-4">
      <h3 className="font-display text-3xl leading-tight font-semibold">Almost there</h3>
      <p className="text-sm text-text-2">
        The speech model is still downloading. Hark starts listening as soon as it lands.
      </p>
      <div className="flex w-full flex-col gap-2">
        <span className="text-compact text-text-2">
          {verifying ? "Checking the download…" : `${megabytes(received)} of ${megabytes(bytes)}`}
        </span>
        <div
          role="progressbar"
          aria-label="Speech model download"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-1.5 overflow-hidden rounded-full bg-control-hover"
        >
          <div className="h-full bg-text-2" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <UseKeyInstead />
    </div>
  )
}

/** The verse Hark found, or what it is waiting for, beside Preview. */
function Found() {
  const found = useSetup((s) => s.found)
  const title = useBibleStore(
    (s) => s.translations.find((t) => t.id === found?.translation_id)?.title,
  )
  // Practice only: Show here changes nothing but this box.
  const shown = useSetup((s) => s.shown)
  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,220px)_minmax(0,1fr)] gap-6 short:gap-4">
      <section
        role="status"
        data-slot={found ? "setup-found" : undefined}
        className="flex flex-col gap-1.5"
      >
        {found ? (
          <>
            <p className="flex items-center gap-2 text-sm font-semibold text-hear">
              <BookOpenIcon className="size-4" aria-hidden />
              Hark found it
            </p>
            <p className="font-display text-4xl leading-tight font-semibold text-balance short:text-3xl">
              {bareRef(found.verse_ref)}
            </p>
            {title && <p className="text-sm text-text-2">{title}</p>}
            <Button
              variant="secondary"
              className="mt-auto self-start"
              disabled={shown}
              onClick={() => useSetup.setState({ shown: true })}
            >
              <PlayIcon />
              {shown ? "Shown" : "Show"}
            </Button>
            <p className="text-compact text-text-3">
              Setup uses a practice screen. In Hark, the verse also waits in Heard today.
            </p>
          </>
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm text-text-2">
              <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
              Waiting for a verse
            </p>
            <p className="text-sm text-text-3">When Hark finds one, it shows up here.</p>
            <p className="mt-auto text-compact text-text-3">
              Try another: Psalm 23, or “the Lord is my shepherd”.
            </p>
          </>
        )}
      </section>
      <div className="flex min-h-0 flex-col gap-2">
        <p className="text-sm">
          <span className="font-semibold">{shown ? "Practice screen" : "Preview"}</span>
          <span className="ml-2 text-text-2">
            {shown ? "Nobody else sees it" : "Only you can see this"}
          </span>
        </p>
        <div
          data-slot="setup-preview"
          className="flex aspect-video max-h-64 min-h-0 flex-col items-center justify-center gap-3 overflow-hidden rounded-md border border-hairline bg-ink px-8 text-center short:max-h-44"
        >
          {found ? (
            <>
              <p className="line-clamp-4 text-base leading-snug short:line-clamp-3 short:text-sm">
                {found.verse_text}
              </p>
              <p className="text-compact font-semibold text-text-2">{found.verse_ref}</p>
            </>
          ) : (
            <p className="text-sm text-text-3">Empty</p>
          )}
        </div>
      </div>
    </div>
  )
}

/** A verse reference with its translation cut off: "John 3:16 (KJV)" is "John 3:16". */
function bareRef(reference: string): string {
  return reference.replace(/\s*\([^()]*\)$/, "")
}

function NothingHeard() {
  return (
    <section role="status" className="flex flex-col items-start gap-2">
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        Nothing heard for 15 seconds
      </p>
      <p className="font-display text-3xl leading-tight font-semibold">Hark can't hear you</p>
      <p className="text-sm text-text-2">
        Check that the mic is plugged in and turned on, and that the bar moves when you speak. If it
        moves but no words appear, speak a little closer and read slowly.
      </p>
      <Button variant="secondary" size="sm" className="mt-2" onClick={() => setup.goto("mic")}>
        <ChevronLeftIcon />
        Check the microphone
      </Button>
    </section>
  )
}

/** No words yet on a computer the speed check found too slow for Whisper. */
function SlowWords({ seconds }: { seconds: number | null }) {
  return (
    <section role="status" className="flex flex-col items-start gap-2">
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        No words yet
      </p>
      <p className="font-display text-3xl leading-tight font-semibold">
        Words are slow on this computer
      </p>
      <p className="text-sm text-text-2">
        {seconds === null
          ? "Speech on this computer is too slow here, so words may take a long time to show up."
          : `Each phrase takes about ${Math.round(seconds)} seconds to turn into words here, so they may take a long time to show up.`}{" "}
        Deepgram is much quicker.
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        onClick={() => {
          setup.useKey()
          setup.goto("speech")
        }}
      >
        Use Deepgram instead
      </Button>
    </section>
  )
}

/** No words yet while Deepgram's live socket is blocked and REST carries them. */
function LateWords() {
  return (
    <section role="status" className="flex flex-col items-start gap-2">
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        No words yet
      </p>
      <p className="font-display text-3xl leading-tight font-semibold">Words are arriving late</p>
      <p className="text-sm text-text-2">
        Deepgram's live connection is blocked on this network, so Hark is using a backup connection.
        Words take a few seconds to show up after you speak, or you can switch to speech on this
        computer.
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        onClick={() => {
          setup.useOffline()
          setup.goto("speech")
        }}
      >
        Use speech on this computer
      </Button>
    </section>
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
            {blocked ?? "Want a short walk around the live screen? Six stops, about a minute."}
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
