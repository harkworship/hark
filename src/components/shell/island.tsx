import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react"
import { createPortal } from "react-dom"
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  MicIcon,
  MicOffIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { LevelMeter } from "@/components/ui/level-meter"
import { activeDesk, desks, useDesks } from "@/desks/store"
import { elapsed, HEARD_MS, island, useIsland, type Heard } from "@/engine/island"
import { transcription } from "@/engine/transcription"
import { cn } from "@/lib/utils"
import { isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { ScheduleItem } from "@/types"
import { Notices } from "./notices"

/**
 * The widest the status row gets. The top bar keeps a slot this wide, so its
 * sides never run under the island.
 */
const ROW_WIDTH = "w-[min(720px,calc(100vw-480px))]"

/**
 * The island: one dark pill at the top of the window that says what Hark hears
 * and what is on air, and opens downward over the panels for the heard card,
 * notices or a problem. It looks the same in Light and Booth.
 *
 * It sits in a portal on the body, not in the top bar, because the dashboard
 * is a fixed box with its own stacking context. An open dialog dims it like
 * the rest of the page, and shows the notices in its own slot instead (see
 * DialogNotices). The portal node comes before the app root, so the island is
 * first in tab and reading order, as it is first on screen.
 */
export function Island() {
  return (
    <>
      <div aria-hidden className={cn("h-13", ROW_WIDTH)} />
      {createPortal(<IslandBody />, islandHost())}
    </>
  )
}

/** The island's own node at the start of the body. */
function islandHost(): HTMLElement {
  const found = document.getElementById("island")
  if (found) return found
  const host = document.createElement("div")
  host.id = "island"
  document.body.prepend(host)
  return host
}

/**
 * While a dialog is open the heard card is hidden under it, so its items must
 * not run out unseen. Dialogs mount as children of the body.
 */
function pauseUnderDialogs(el: HTMLElement | null) {
  if (!el) return
  const check = () =>
    island.pauseHeard(!!document.querySelector('body > [role$="dialog"][data-state="open"]'))
  check()
  const watch = new MutationObserver(check)
  watch.observe(document.body, { childList: true })
  return () => {
    watch.disconnect()
    island.pauseHeard(false)
  }
}

function IslandBody() {
  const hasHeard = useIsland((s) => s.heard.length > 0)
  const problemOpen = useIsland((s) => s.problem?.open ?? false)
  const hasNotice = useIsland((s) => s.errors.length > 0 || s.notice !== null)
  const said = useIsland((s) => s.said)
  const alarm = useIsland((s) => s.alarm)
  const problemSaid = useIsland((s) => s.problemSaid)
  const open = hasHeard || problemOpen || hasNotice

  // The status row stays put. The dark card behind it widens and grows down
  // over the panels when something opens, without moving anything else.
  return (
    <section
      ref={pauseUnderDialogs}
      aria-label="Status"
      data-slot="island"
      className={cn(
        "fixed top-1.5 left-1/2 z-40 flex h-13 -translate-x-1/2 justify-center text-text",
        ROW_WIDTH,
      )}
    >
      {/* Screen readers hear the island through these lines. They are always
          there, and the explicit aria-live keeps them readable while a dialog
          hides the rest of the page from screen readers. The last one is the
          standing problem's own, so a notice can't clear it. */}
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>
      <p role="alert" aria-live="assertive" className="sr-only">
        {alarm}
      </p>
      <p role="alert" aria-live="assertive" data-slot="problem-alert" className="sr-only">
        {problemSaid}
      </p>
      <div
        ref={keepFocusHome}
        tabIndex={-1}
        className="relative isolate flex h-13 max-w-full min-w-0 justify-center rounded-[26px]"
      >
        <StatusRow />
        <div
          data-open={open ? "" : undefined}
          data-heard={hasHeard && !problemOpen ? "" : undefined}
          className={cn(
            // Under a dialog the open card hides. Its time is paused there, and
            // the dialog shows the notices itself.
            "absolute top-0 left-1/2 -z-10 flex h-full w-full min-w-full -translate-x-1/2 flex-col rounded-[26px] border border-card-edge bg-ink shadow-[0_8px_24px_#0000004d] modal-open:invisible",
            // The open card stops short of the top bar's buttons. With their
            // labels hidden, below 1536 px, they take 184 px plus the 16 px gutter.
            // It also stops short of the window's foot, and what is under the
            // status row scrolls.
            "data-open:h-auto data-open:max-h-[calc(100dvh-12px)] data-open:w-[min(640px,calc(100vw-416px))] data-open:rounded-3xl",
            "data-heard:border-hear data-heard:shadow-hear",
          )}
        >
          {open && (
            <>
              <div aria-hidden className="h-13 shrink-0" />
              <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain">
                {problemOpen && <ProblemCard />}
                {hasHeard && <HeardCard below={problemOpen} />}
                <Notices />
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

/**
 * When a part of the island closes while it has keyboard focus (a Hide or
 * Not now pressed with Enter, a card timing out), focus would fall to the
 * page, where the next Enter takes Preview live. Keep focus on the island
 * instead, and let that next Enter or Space do nothing. Focus left by a click
 * doesn't count, so Space after clicking Not now still takes.
 */
function keepFocusHome(home: HTMLElement | null) {
  if (!home) return
  let last: Element | null = null
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target instanceof Element ? e.target : null
    last = el?.matches(":focus-visible") ? el : null
  }
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget) last = null
    delete home.dataset.swallow
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== home || !("swallow" in home.dataset)) return
    if (e.key !== "Enter" && e.code !== "Space") return
    delete home.dataset.swallow
    e.preventDefault()
  }
  const watch = new MutationObserver(() => {
    if (!last || last.isConnected) return
    last = null
    const lost = document.activeElement === null || document.activeElement === document.body
    if (!lost) return
    home.focus()
    home.dataset.swallow = ""
  })
  watch.observe(home, { childList: true, subtree: true })
  home.addEventListener("focusin", onFocusIn)
  home.addEventListener("focusout", onFocusOut)
  home.addEventListener("keydown", onKeyDown)
  return () => {
    watch.disconnect()
    home.removeEventListener("focusin", onFocusIn)
    home.removeEventListener("focusout", onFocusOut)
    home.removeEventListener("keydown", onKeyDown)
  }
}

/**
 * Both sides of the on-air pill take equal widths when there is room, so the
 * pill sits in the same place. When there isn't, the pill's label truncates
 * first: the sides never shrink below their content, so nothing runs out of
 * the row over the top bar's buttons.
 */
function StatusRow() {
  return (
    <div className="grid h-13 max-w-full shrink-0 grid-cols-[minmax(min-content,1fr)_minmax(0,auto)_minmax(min-content,1fr)] items-center gap-3 px-4">
      <span className="flex min-w-0 items-center justify-end gap-3">
        <Hearing />
        <Editing />
      </span>
      <AirPill />
      <span className="flex min-w-0 items-center gap-3">
        <UndoEdit />
        <ServiceClock />
        <ProblemToggle />
      </span>
    </div>
  )
}

/** Mic meter and whether Hark is listening, or the mic problem when there is one. */
function Hearing() {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const status = useTranscriptStore((s) => s.connectionStatus)
  const stopFailed = useTranscriptStore((s) => s.stopError !== null)
  const problem = useIsland((s) => s.problem)

  if (problem) {
    return (
      <span className="flex items-center gap-1.5 text-sm font-semibold text-warning">
        {!problem.open && <AlertCircleIcon className="size-4" aria-hidden />}
        Mic disconnected
      </span>
    )
  }

  // The speech provider dropped and is retrying. The mic still moves the
  // meter, so hide it: nothing is being heard. Until the provider reports it
  // is connected, the start reply alone does not make it Listening.
  const dropped = listening && (status === "disconnected" || status === "error")
  // Whisper can report it is connected before the start reply lands. Only a
  // start in flight is connected without listening, so it still says Connecting.
  const connecting = status === "connecting" || (status === "connected" && !listening)

  return (
    <span className="flex items-center gap-2.5 border-r border-hairline pr-3">
      {dropped ? (
        <span className="flex items-center gap-1.5 text-sm font-semibold whitespace-nowrap text-warning">
          <AlertCircleIcon className="size-4" aria-hidden />
          Reconnecting…
        </span>
      ) : listening || connecting ? (
        <>
          <LevelMeter tone="hear" bars={10} className="items-center" />
          <span className="text-sm font-semibold whitespace-nowrap">
            {connecting ? "Connecting…" : "Listening"}
          </span>
        </>
      ) : (
        // The button says it all, and keeps the row narrow enough for the pill.
        // After a failed stop it tries the stop again, and stays the same
        // button when that works, so focus stays on it.
        <>
          {stopFailed && (
            <span className="text-sm font-semibold whitespace-nowrap text-warning">
              Listening may still be on
            </span>
          )}
          <Button
            size="sm"
            onClick={() => void (stopFailed ? transcription.stop() : transcription.start())}
          >
            {stopFailed ? <MicOffIcon /> : <MicIcon />}
            {stopFailed ? "Try stopping again" : "Start listening"}
          </Button>
        </>
      )}
    </span>
  )
}

/** Which desk is being edited. Listening, on air and the clock stay put. */
function Editing() {
  const name = useDesks((s) => (s.edit ? activeDesk(s).name : null))
  if (name === null) return null
  return (
    <span className="truncate text-sm font-semibold text-action" title={`Editing ${name}`}>
      Editing {name}
    </span>
  )
}

function UndoEdit() {
  const editing = useDesks((s) => s.edit !== null)
  const canUndo = useDesks((s) => (s.edit?.undo.length ?? 0) > 0)
  if (!editing) return null
  return (
    <Button variant="secondary" size="sm" disabled={!canUndo} onClick={desks.undo}>
      Undo
    </Button>
  )
}

/** What a schedule item is called on the air pill. */
function itemLabel(item: ScheduleItem | null): string {
  if (!item) return ""
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  return item.title
}

/** On air with what, off air, or blank with something held to come back. */
function AirPill() {
  const air = useBroadcastStore((s) => (isOnAir(s) ? "on" : isHeld(s) ? "held" : "off"))
  const label = useBroadcastStore((s) => {
    const held = !isOnAir(s)
    if (held ? s.preBlackCountdown : s.programCountdown) return "Countdown"
    const verse = held ? s.preBlackProgram : s.program
    const media = held ? s.preBlackMedia : s.programMedia
    return verse?.reference ?? media?.name ?? null
  })
  const liveTitle = useScheduleStore((s) => itemLabel(s.liveItem))
  const what = label ?? liveTitle

  if (air === "off") {
    return (
      <span className="flex items-center gap-2 text-sm font-semibold text-text-2">
        <span aria-hidden className="size-2 rounded-full bg-off" />
        Off air
      </span>
    )
  }
  if (air === "held") {
    return (
      <span className="flex h-9 items-center gap-2 rounded-full border border-chalk px-3.5 text-sm font-semibold whitespace-nowrap">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-text-3" />
        <span className="text-text-3">Screens blank</span>
        {what && (
          <span className="flex min-w-0">
            <span className="max-w-40 truncate" title={what}>
              {what}
            </span>
            &nbsp;is held
          </span>
        )}
      </span>
    )
  }
  return (
    <span className="flex h-9 min-w-0 items-center gap-2 rounded-full bg-live px-3.5 text-sm font-semibold whitespace-nowrap text-on-live">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-on-live" />
      On air
      {what && (
        <span className="max-w-48 truncate font-medium" title={what}>
          {what}
        </span>
      )}
    </span>
  )
}

/**
 * Time since listening first started. It ticks every second, so it writes the
 * text straight into its node instead of re-rendering.
 */
function ServiceClock() {
  const start = useIsland((s) => s.serviceStart)
  if (!start) return null

  const bind = (el: HTMLElement | null) => {
    if (!el) return
    const paint = () => {
      el.textContent = elapsed(Date.now() - start)
    }
    paint()
    const timer = setInterval(paint, 1000)
    return () => clearInterval(timer)
  }

  return (
    <span className="flex shrink-0 flex-col items-center border-l border-hairline pl-3 leading-tight">
      <span className="text-xs text-text-2">Service</span>
      <span ref={bind} className="text-sm font-semibold tabular-nums" />
    </span>
  )
}

/** A hidden problem keeps its fix and a way to open it again, as an icon to fit the row. */
function ProblemToggle() {
  const problem = useIsland((s) => s.problem)
  if (!problem || problem.open) return null
  return (
    <>
      {problem.action && (
        <Button size="sm" onClick={problem.action.run}>
          {problem.action.label}
        </Button>
      )}
      <Button
        variant="secondary"
        size="icon-sm"
        aria-label="Details"
        title="Details"
        onClick={island.toggleProblem}
      >
        <ChevronDownIcon />
      </Button>
    </>
  )
}

function ProblemCard() {
  const problem = useIsland((s) => s.problem)
  if (!problem) return null

  return (
    // The alarm line reads it out, so this is not an alert of its own.
    <div className="mx-4 flex items-center gap-4 border-t border-hairline py-4">
      <AlertCircleIcon aria-hidden className="size-5 shrink-0 self-start text-warning" />
      <div className="min-w-0 flex-1">
        <p className="font-display text-lg leading-tight font-semibold text-warning">
          {problem.title}
        </p>
        <p className="text-sm text-text-2">{problem.detail}</p>
      </div>
      {problem.action && (
        <Button onClick={problem.action.run}>
          <MicIcon />
          {problem.action.label}
        </Button>
      )}
      <Button variant="secondary" onClick={island.toggleProblem}>
        <ChevronUpIcon />
        Hide
      </Button>
    </div>
  )
}

/**
 * The item on screen when a press on the card's buttons began, or null with
 * no press under way. Space clicks when the key comes up and a pointer when
 * it lifts, so the card can move on to the next item during a held press.
 * The click then does nothing, and the operator presses again for the new
 * item. A press that never clicks, because the keymap took its key or it was
 * dragged off, clears its mark after it is released: one task after a key,
 * and POINTER_GRACE_MS after a pointer, since a touch's click can come a task
 * or more after it lifts. A click with no press of its own, from a screen
 * reader say, then acts.
 */
let pressedOn: Heard | undefined | null = null
/** Counts presses, so a release clears only its own press's mark. */
let presses = 0

/**
 * A held Enter repeats its keydown, and each one presses the focused button
 * again. Show keeps focus as the card moves to the next item, so a held Enter
 * would put that one on air too once its settle time passes. Only the first
 * keydown of a press counts here, and it marks the item that press is for.
 * The keymap always takes Shift+Enter for Show, so it never clicks and is not
 * marked.
 */
function onPressKey(e: ReactKeyboardEvent) {
  if (e.key !== "Enter" && e.code !== "Space") return
  if (e.repeat) e.preventDefault()
  else if (!(e.key === "Enter" && e.shiftKey)) markPress(["keyup"], e.code)
}

function onPressPointer() {
  markPress(["pointerup", "pointercancel"], undefined, POINTER_GRACE_MS)
}

/** How long a pointer press keeps its mark after it lifts, waiting for its click. */
const POINTER_GRACE_MS = 500

/**
 * Mark the item on screen for this press. A key's click follows its release
 * in the same task, so its mark is cleared one task later. A pointer's mark
 * waits `grace` ms for its click. The window losing focus also ends the
 * press, since its release goes elsewhere.
 */
function markPress(releases: string[], code?: string, grace = 0) {
  const { heard, page } = island.get()
  pressedOn = heard[page]
  const id = ++presses
  const types = [...releases, "blur"]
  const release = (e: Event) => {
    if (e.type === "blur" && e.target !== window) return
    if (e instanceof KeyboardEvent && e.code !== code) return
    for (const type of types) window.removeEventListener(type, release, true)
    setTimeout(() => {
      if (presses === id) pressedOn = null
    }, grace)
  }
  for (const type of types) window.addEventListener(type, release, true)
}

/** A click for an item the card no longer shows goes nowhere. */
function onPressClick(e: ReactMouseEvent) {
  const seen = pressedOn
  pressedOn = null
  if (seen !== null && !island.stillShows(seen)) e.stopPropagation()
}

/** A pager button at its end stays focusable, so Enter on it never falls through to Take. */
const PAGER_END = "aria-disabled:cursor-default aria-disabled:opacity-40"

/** `below` puts a rule between it and the problem card above. */
function HeardCard({ below }: { below: boolean }) {
  const heard = useIsland((s) => s.heard)
  const page = useIsland((s) => s.page)
  const hidesAt = useIsland((s) => s.hidesAt)
  const item = heard[page]
  if (!item) return null
  const word = item.maybe ? "Maybe" : "Heard"

  return (
    <div
      role="group"
      aria-label={`${word} ${item.title}`}
      className={cn(
        "mx-4 grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-6 px-1 pt-1 pb-4",
        below && "border-t border-hairline pt-4",
      )}
    >
      <div className="flex min-w-0 flex-col justify-center gap-1">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-hear">
          {heard.length > 1 ? (
            <>
              <span>
                {word} · {page + 1} of {heard.length}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Newer"
                aria-disabled={page === 0}
                className={PAGER_END}
                onClick={() => island.turn(-1)}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Older"
                aria-disabled={page === heard.length - 1}
                className={PAGER_END}
                onClick={() => island.turn(1)}
              >
                <ChevronRightIcon />
              </Button>
            </>
          ) : (
            `${word} just now`
          )}
        </div>
        <p className="line-clamp-2 font-display text-[28px] leading-tight font-semibold break-words">
          {item.title}
        </p>
        {item.tag && <p className="truncate text-xs font-semibold text-text-2">{item.tag}</p>}
      </div>
      <p className="line-clamp-3 self-center text-[15px] leading-snug whitespace-pre-line text-text-2">
        {item.text}
      </p>
      <div
        className="col-span-2 mt-3 flex items-center gap-2"
        onKeyDown={onPressKey}
        onPointerDown={onPressPointer}
        onClickCapture={onPressClick}
      >
        <HidesIn key={hidesAt} at={hidesAt} />
        <Button variant="secondary" size="sm" className="ml-auto" onClick={island.dismissHeard}>
          Not now
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void island.previewHeard()}>
          Preview
        </Button>
        <Button size="sm" onClick={() => void island.showHeard()}>
          <ArrowUpRightIcon />
          Show
          <kbd className="font-sans text-xs font-semibold" aria-label="Shift Enter">
            ⇧↵
          </kbd>
        </Button>
      </div>
    </div>
  )
}

/**
 * A draining bar and a seconds count until the heard card hides. The bar
 * keeps running under reduced motion (see index.css), because it carries
 * information. It starts from the time left, not from full.
 */
function HidesIn({ at }: { at: number }) {
  const bindBar = (el: HTMLElement | null) => {
    if (!el) return
    el.style.animation = `hark-countdown ${HEARD_MS}ms linear ${at - HEARD_MS - Date.now()}ms forwards`
  }
  const bindCount = (el: HTMLElement | null) => {
    if (!el) return
    const paint = () => {
      el.textContent = `Hides in ${Math.max(0, Math.ceil((at - Date.now()) / 1000))} s`
    }
    paint()
    const timer = setInterval(paint, 1000)
    return () => clearInterval(timer)
  }

  return (
    <span className="flex items-center gap-2 text-sm whitespace-nowrap text-text-2">
      <span aria-hidden className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-wash">
        <span ref={bindBar} className="block h-full origin-left rounded-full bg-hear" />
      </span>
      <span ref={bindCount} className="tabular-nums" />
    </span>
  )
}
