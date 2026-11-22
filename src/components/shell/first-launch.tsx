import { invoke } from "@tauri-apps/api/core"
import { flushSync } from "react-dom"
import {
  CheckIcon,
  ExternalLinkIcon,
  LockIcon,
  MicIcon,
  PlayIcon,
  SparklesIcon,
} from "lucide-react"
import { DeviceSelect, MicMeter } from "@/components/settings/microphone-section"
import { KeyField } from "@/components/settings/keys-section"
import { Button } from "@/components/ui/button"
import { focusHoldsKeys, keepFocus, tabbedAway } from "@/engine/keymap"
import { setup, speechReady, tourOffer, useSetup } from "@/lib/first-launch"
import { tour, useTour, useTourBlocked } from "@/lib/tour"
import { cn } from "@/lib/utils"
import { useAudioStore } from "@/stores/audio-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/**
 * First launch: a card over the desk with the three things Hark needs before
 * it can listen. It goes for good once Start listening has Hark listening.
 * Right after that, the tour offers itself once.
 */
export function FirstLaunch() {
  const done = useSettingsStore((s) => s.setupDone)
  const offered = useSettingsStore((s) => s.tourOffered)
  const hidden = useSetup((s) => s.hidden)
  const finished = useSetup((s) => s.finished)
  const touring = useTour((s) => s.steps !== null)
  if (touring) return null
  if (tourOffer(done, offered, finished)) return <TourOffer />
  if (done || hidden) return null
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
 * Puts focus on the setup heading when the card opens and nothing else has
 * focus, so a screen reader starts here. When the card comes back after the
 * tour, the tour has already handed focus back, and the card leaves it there.
 * A heading is not a control, so Space and Enter still go to Take.
 */
function takeFocus(heading: HTMLHeadingElement | null) {
  const active = document.activeElement
  if (heading && (active === null || active === document.body)) heading.focus()
}

/**
 * The top bar control that stays when a card goes: Settings, or Done while
 * a desk is being edited.
 */
function focusHome(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-focus-home]")
}

/**
 * Close a card from one of its buttons. The card goes, so focus moves first
 * to the top bar, which stays. Without this it drops to the page, where the
 * next Space is Take.
 */
function closeCard(close: () => void) {
  const to = focusHome()
  if (to) keepFocus(to, focusHoldsKeys())
  close()
}

/**
 * Start listening. When it works the card goes, so focus moves to Not now
 * on the tour offer that takes its place, or to the top bar when there is
 * none. Without this it drops to the page, where the next Space is Take. If
 * focus went somewhere else while Hark started, it stays there.
 */
async function startListening() {
  // Read before the card goes, while focus is still on the button.
  const held = focusHoldsKeys()
  await setup.finish()
  if (!useSetup.getState().finished) return
  // Render the offer now, rather than count on React having done so already.
  flushSync(() => {})
  const active = document.activeElement
  if (active !== null && active !== document.body) return
  // The offer's first button is Not now, which is never disabled.
  const to = document.querySelector<HTMLElement>('[data-slot="tour-offer"] button') ?? focusHome()
  // The operator may have tabbed to another card control while Hark started.
  if (to) keepFocus(to, held || tabbedAway())
}

/**
 * Hark started listening from somewhere else, such as the island, while the
 * card showed. That finishes setup as much as Start listening would, so the
 * tour is still offered. Settings loading with setup already done, as for a
 * copy of Hark from before setup, isn't listening, so it offers nothing.
 */
function finishFromElsewhere(card: HTMLElement | null) {
  if (!card) return
  return useSettingsStore.subscribe((s, prev) => {
    const t = useTranscriptStore.getState()
    const listening = t.isTranscribing && t.connectionStatus === "connected"
    if (s.setupDone && !prev.setupDone && listening) {
      useSetup.setState({ choosingMic: false, finished: true })
    }
  })
}

function Setup() {
  const blocked = useTourBlocked()
  return (
    // The scrim dims the window with the same tint as a dialog. The island sits
    // above it, so its Start listening stays lit and usable, as step 3 says.
    // pt-22 keeps the card clear of the island.
    <div
      data-slot="first-launch-scrim"
      className="absolute inset-0 z-30 flex animate-in justify-center overflow-y-auto bg-black/55 p-6 pt-22 duration-(--duration-fast) fade-in-0 booth:bg-black/60"
    >
      <section
        ref={finishFromElsewhere}
        aria-labelledby="setup-title"
        data-slot="first-launch"
        className="flex h-fit w-[min(780px,100%)] flex-col gap-6 rounded-card border border-card-edge bg-ink p-8 text-text shadow-[0_12px_32px_#00000066]"
      >
        <header className="flex items-start justify-between gap-6">
          <div className="flex flex-col gap-1">
            <h2
              id="setup-title"
              ref={takeFocus}
              tabIndex={-1}
              className="rounded-sm font-display text-3xl leading-tight font-semibold outline-none focus-visible:shadow-focus"
            >
              Get Hark ready
            </h2>
            <p className="text-sm text-text-2">
              Three steps. You can change all of it later in Settings.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              disabled={blocked !== null}
              title={blocked ?? undefined}
              onClick={startTour}
            >
              <PlayIcon />
              Take the tour
            </Button>
            <Button variant="ghost" onClick={() => closeCard(() => setup.hide())}>
              Hide for now
            </Button>
          </div>
        </header>
        <ol className="flex flex-col">
          <MicStep />
          <SpeechStep />
          <ListenStep />
        </ol>
      </section>
    </div>
  )
}

function Step({
  n,
  title,
  detail,
  done = false,
  locked = false,
  last = false,
  children,
}: {
  n: number
  title: string
  detail: string
  done?: boolean
  locked?: boolean
  last?: boolean
  children?: React.ReactNode
}) {
  return (
    <li data-step={n} className="grid grid-cols-[32px_minmax(0,1fr)] gap-x-4">
      <div className="flex flex-col items-center">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
            done ? "bg-chalk text-ink" : "bg-control text-text ring-1 ring-control-line",
            locked && "text-text-3",
          )}
        >
          {done ? (
            <CheckIcon className="size-4" aria-label="Done" />
          ) : locked ? (
            <LockIcon className="size-4" aria-label="Locked" />
          ) : (
            n
          )}
        </span>
        {!last && <span className="mt-2 w-px flex-1 bg-hairline" aria-hidden />}
      </div>
      <div className={cn("flex min-w-0 flex-col gap-3", !last && "pb-7")}>
        <div className="flex flex-col gap-0.5">
          <h3
            className={cn(
              "flex min-h-8 items-center text-base font-semibold",
              locked ? "text-text-3" : "text-text",
            )}
          >
            {title}
          </h3>
          <p className={cn("text-compact", locked ? "text-text-3" : "text-text-2")}>{detail}</p>
        </div>
        {children}
      </div>
    </li>
  )
}

const NEXT = ["input", "button", "select"]
  .map((t) => `[data-step="2"] ${t}:not([disabled])`)
  .join(",")

/**
 * Keep the mic. Its button goes away, so focus moves on to the speech step
 * first, while keepFocus can still see the button had it. Without this it
 * drops to the page, where the next Space is Take.
 */
function keepMic(from: HTMLElement) {
  const next = from.closest("ol")?.querySelector<HTMLElement>(NEXT)
  if (next) keepFocus(next, focusHoldsKeys())
  setup.keepMic()
}

/**
 * Switch between a key and speech on this computer. The pressed button goes
 * away with the switch, so the switch renders at once and focus moves to the
 * speech step's first control. Without this it drops to the page, where the
 * next Space is Take.
 */
function switchSpeech(from: HTMLElement, to: "key" | "offline") {
  const list = from.closest("ol")
  const held = focusHoldsKeys()
  flushSync(() => (to === "key" ? setup.useKey() : setup.useOffline()))
  const next = list?.querySelector<HTMLElement>(NEXT)
  if (next) keepFocus(next, held)
}

/**
 * Open the mic choice. The pressed button goes away, so the choice renders
 * at once and focus moves to the mic list. Without this it drops to the
 * page, where the next Space is Take.
 */
function chooseMic(from: HTMLElement) {
  const list = from.closest("ol")
  const held = focusHoldsKeys()
  flushSync(() => setup.chooseMic())
  const select = list?.querySelector<HTMLElement>("#setup-mic")
  if (select) keepFocus(select, held)
}

/** The chosen mic's name, or the system default's. */
function useMicName(): string {
  const id = useSettingsStore((s) => s.audioDeviceId)
  const devices = useAudioStore((s) => s.devices)
  if (id === null) return "System default"
  return devices.find((d) => d.id === id)?.name ?? id
}

function MicStep() {
  const choosing = useSetup((s) => s.choosingMic)
  const chosen = useSetup((s) => s.micChosen)
  const name = useMicName()

  return (
    <Step
      n={1}
      title="Choose your microphone"
      detail="Pick the mic nearest the pastor or the sound desk. Speak, and the level bar should move."
      done={chosen && !choosing}
    >
      {choosing ? (
        <div className="flex flex-col gap-4 rounded-tile bg-control p-5">
          <DeviceSelect id="setup-mic" aria-label="Microphone" />
          <MicMeter />
          <Button className="w-fit" onClick={(e) => keepMic(e.currentTarget)}>
            <CheckIcon />
            Use this mic
          </Button>
        </div>
      ) : chosen ? (
        <p className="flex items-center gap-3 text-sm">
          <span className="min-w-0 truncate font-medium">{name}</span>
          <Button variant="outline" size="sm" onClick={(e) => chooseMic(e.currentTarget)}>
            Change
          </Button>
        </p>
      ) : (
        <Button className="w-fit" onClick={(e) => chooseMic(e.currentTarget)}>
          <MicIcon />
          Choose microphone
        </Button>
      )}
    </Step>
  )
}

function SpeechStep() {
  const chosen = useSetup((s) => s.micChosen)
  const choosing = useSetup((s) => s.choosingMic)
  const offline = useSetup((s) => s.offline)
  const key = useSettingsStore((s) => s.deepgramApiKey)
  const ready = speechReady(key, offline)

  return (
    <Step
      n={2}
      title="Connect speech recognition"
      detail={
        offline
          ? "Hark turns what it hears into text, so it can find the verses."
          : "Hark needs a Deepgram key to hear the sermon. Paste it once and it stays on this computer."
      }
      done={ready}
    >
      {offline ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-2">
          <span>
            Hark will use Whisper on this computer, if this copy of Hark includes it. Start
            listening checks.
          </span>
          <Button variant="ghost" size="sm" onClick={(e) => switchSpeech(e.currentTarget, "key")}>
            Use a key instead
          </Button>
        </p>
      ) : (
        <>
          {/* One Glacier button at a time: Check key waits while the mic step is open. */}
          <KeyField service="deepgram" quiet={!chosen || choosing} />
          {!key && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-compact text-text-2">
              <span>Ask whoever set up Hark for your church's Deepgram key.</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void invoke("open_key_page", { service: "deepgram" })}
              >
                <ExternalLinkIcon />
                Get a key
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => switchSpeech(e.currentTarget, "offline")}
              >
                No key? Try speech on this computer
              </Button>
            </div>
          )}
        </>
      )}
    </Step>
  )
}

function ListenStep() {
  const chosen = useSetup((s) => s.micChosen)
  const choosing = useSetup((s) => s.choosingMic)
  const offline = useSetup((s) => s.offline)
  const starting = useSetup((s) => s.starting)
  const error = useSetup((s) => s.error)
  const key = useSettingsStore((s) => s.deepgramApiKey)
  const ready = chosen && !choosing && speechReady(key, offline)

  return (
    <Step
      n={3}
      title="Press Start listening"
      detail="The bar at the top lights up. Verses Hark hears are listed in Heard today, ready to show."
      locked={!ready}
      last
    >
      <div className="flex flex-col">
        <div className="flex items-center gap-3">
          {/* While starting it is only marked disabled. A disabled button
              loses focus, which drops it to the page, where Space is Take. */}
          <Button
            disabled={!ready}
            aria-disabled={starting || undefined}
            className="aria-disabled:cursor-default aria-disabled:border-field-edge aria-disabled:bg-transparent aria-disabled:text-off"
            onClick={() => {
              if (!starting) void startListening()
            }}
          >
            <MicIcon />
            {starting ? "Starting…" : "Start listening"}
          </Button>
          {!ready && (
            <span className="text-compact text-text-3">Complete steps 1 and 2 to unlock.</span>
          )}
        </div>
        {/* Polite, and always there, so the reason is read when it appears. The
            assertive alert is kept for crashes and a lost screen. */}
        <div role="status" data-slot="setup-error">
          {error && (
            <p className="mt-3 flex flex-wrap items-center gap-x-2 text-sm text-warning">
              <span>{error}</span>
              {offline && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(e) => switchSpeech(e.currentTarget, "key")}
                >
                  Use a key instead
                </Button>
              )}
            </p>
          )}
        </div>
      </div>
    </Step>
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
