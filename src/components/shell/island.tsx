import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  InfoIcon,
  LoaderIcon,
  MicIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
  TvIcon,
  XIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { LevelMeter } from "@/components/ui/level-meter"
import { activeDesk, desks, useDesks } from "@/desks/store"
import { keepFocus } from "@/engine/keymap"
import { elapsed, HEARD_MS, island, useIsland, type LostScreen, type Notice } from "@/engine/island"
import { retryScreen } from "@/engine/screen-watch"
import { transcription } from "@/engine/transcription"
import { cn } from "@/lib/utils"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import type { ScheduleItem } from "@/types"

/**
 * The island: one dark pill at the top of the window that says what Hark hears
 * and what is on air, and opens downward over the panels for the heard card or
 * a problem. It looks the same in Light and Booth.
 */
export function Island() {
  const hasHeard = useIsland((s) => s.heard.length > 0)
  const problemOpen = useIsland((s) => s.problem?.open ?? false)
  const lostOpen = useIsland((s) => s.screenLost?.open ?? false)
  const urgent = problemOpen || lostOpen
  const body = urgent ? (
    <>
      {problemOpen && <ProblemCard />}
      {lostOpen && <ScreenLostCard />}
    </>
  ) : hasHeard ? (
    <HeardCard />
  ) : null

  // The status row stays in the flow, so the top bar keeps room for it alone.
  // The dark card behind it is positioned, and when it opens it widens and
  // grows down over the panels without moving anything else.
  return (
    <section
      aria-label="Status"
      data-slot="island"
      className="relative isolate z-40 flex h-13 min-w-0 justify-center text-text"
    >
      <StatusRow />
      <div
        data-open={body ? "" : undefined}
        data-heard={!urgent && hasHeard ? "" : undefined}
        className={cn(
          "absolute top-0 left-1/2 -z-10 h-full w-full min-w-full -translate-x-1/2 rounded-[26px] border border-card-edge bg-ink shadow-[0_8px_24px_#0000004d]",
          "data-open:h-auto data-open:w-[min(640px,calc(100vw-32px))] data-open:rounded-3xl",
          "data-heard:border-hear data-heard:shadow-hear",
        )}
      >
        {body && (
          <>
            <div aria-hidden className="h-13" />
            {body}
          </>
        )}
      </div>
    </section>
  )
}

/**
 * Both sides of the on-air pill take equal widths, so the pill sits in the
 * same place in every state. The sides can shrink below their content, and
 * the notice and pill labels truncate, so the row never outgrows its cap.
 */
function StatusRow() {
  return (
    <div className="grid h-13 max-w-[min(720px,calc(100vw-480px))] shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4">
      <span className="flex min-w-0 items-center justify-end gap-3">
        <Hearing />
        <Editing />
      </span>
      <AirOrLost />
      <span className="flex min-w-0 items-center gap-3">
        <UndoEdit />
        <ServiceClock />
        <NoticeSlot />
        <ProblemToggle />
      </span>
    </div>
  )
}

/** Mic meter and whether Hark is listening, or the mic problem when there is one. */
function Hearing() {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const connecting = useTranscriptStore((s) => s.connectionStatus === "connecting")
  const problem = useIsland((s) => s.problem)
  const screenLost = useIsland((s) => s.screenLost !== null)

  if (problem) {
    return (
      <span className="flex items-center gap-1.5 text-sm font-semibold text-warning">
        {!problem.open && <AlertCircleIcon className="size-4" aria-hidden />}
        Mic disconnected
      </span>
    )
  }

  return (
    <span className="flex items-center gap-2.5 border-r border-hairline pr-3">
      {listening || connecting ? (
        <>
          <LevelMeter tone="hear" bars={10} className="items-center" />
          <span className="text-sm font-semibold whitespace-nowrap">
            {listening ? (screenLost ? "Still listening" : "Listening") : "Connecting…"}
          </span>
        </>
      ) : (
        // The button says it all, and keeps the row narrow enough for the pill.
        <Button size="sm" onClick={() => void transcription.start()}>
          <MicIcon />
          Start listening
        </Button>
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

const NOTICE_ICON = {
  info: InfoIcon,
  success: CheckIcon,
  warn: AlertCircleIcon,
  error: AlertCircleIcon,
  busy: LoaderIcon,
} satisfies Record<Notice["tone"], unknown>

/** The newest notice, inline in the status row. */
function NoticeSlot() {
  const notice = useIsland((s) => s.notice)
  if (!notice) return null
  const Icon = NOTICE_ICON[notice.tone]
  const alarm = notice.tone === "warn" || notice.tone === "error"

  return (
    <span
      role={alarm ? "alert" : "status"}
      className="flex min-w-0 items-center gap-2 border-l border-hairline pl-3 first:border-l-0 first:pl-0"
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          alarm && "text-warning",
          notice.tone === "busy" && "animate-spin motion-reduce:animate-none",
        )}
      />
      <span className="flex min-w-0 flex-col leading-tight">
        <span className={cn("truncate text-sm font-semibold", alarm && "text-warning")}>
          {notice.title}
        </span>
        {notice.detail && (
          <span className="max-w-72 truncate text-xs text-text-3" title={notice.detail}>
            {notice.detail}
          </span>
        )}
      </span>
      {notice.action && (
        <Button
          variant="secondary"
          size="sm"
          onClick={(e) => {
            handOffFocus(e.currentTarget, notice.action?.focus)
            island.clearNotice(notice.id)
            notice.action?.run()
          }}
        >
          {notice.action.label}
        </Button>
      )}
      {notice.tone !== "busy" && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={() => island.clearNotice(notice.id)}
        >
          <XIcon />
        </Button>
      )}
    </span>
  )
}

/**
 * A notice's button goes with the notice. If it has focus, move focus to the
 * first control `to` names, so it does not drop to the page.
 */
function handOffFocus(from: HTMLElement, to: string[] = []) {
  if (document.activeElement !== from) return
  for (const selector of to) {
    const control = document.querySelector<HTMLElement>(selector)
    if (control) return keepFocus(control, from)
  }
}

/** What a schedule item is called on the air pill. */
function itemLabel(item: ScheduleItem | null): string {
  if (!item) return ""
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  return item.title
}

/**
 * A lost room screen takes the pill's place, since what is on air may not be
 * showing. A lost stage screen sits beside the pill: the room still shows.
 */
function AirOrLost() {
  const lost = useIsland((s) => s.screenLost)
  const live = lost?.screens.find((l) => l.screen === "live")
  const stage = lost?.screens.find((l) => l.screen === "stage")
  if (!lost || (!live && !stage)) return <AirPill />
  return (
    <span className="flex min-w-0 items-center gap-2">
      {live ? <LostPill label="Screen lost" name={live.name} open={lost.open} /> : <AirPill />}
      {stage && <LostPill label="Stage lost" name={stage.name} open={lost.open} compact={!!live} />}
    </span>
  )
}

function LostPill({
  label,
  name,
  open,
  compact = false,
}: {
  label: string
  name: string
  open: boolean
  /** Beside the room's lost pill: the name goes, so the row keeps its width. */
  compact?: boolean
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      title={open ? "Hide details" : "Show details"}
      onClick={island.toggleScreenLost}
      className="flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-full border-2 border-warning px-3.5 text-sm font-semibold whitespace-nowrap outline-none focus-visible:shadow-focus"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      {label}
      {compact ? (
        <span className="sr-only">{name}</span>
      ) : (
        <span className="max-w-40 truncate font-medium" title={name}>
          {name}
        </span>
      )}
    </button>
  )
}

/**
 * On air with what, off air, or blank with something held to come back.
 * After this window reloads, Program is empty while the room screen can still
 * show the frame it had. That is not off air, so the pill says so in amber.
 * It says so only for that kept frame. Once the backend has taken a push
 * since, the pill follows Program.
 */
function AirPill() {
  const air = useBroadcastStore((s) =>
    isOnAir(s) ? "on" : s.preBlackProgram || s.preBlackMedia || s.preBlackSlide ? "held" : "off",
  )
  const label = useBroadcastStore((s) => {
    if (s.programCountdown) return "Countdown"
    const verse = air === "held" ? s.preBlackProgram : s.program
    const media = air === "held" ? s.preBlackMedia : s.programMedia
    return verse?.reference ?? media?.name ?? null
  })
  const liveTitle = useScheduleStore((s) => itemLabel(s.liveItem))
  const retained = useOutputStore((s) => roomShowsRetained(s) && s.retainedKept)
  const what = label ?? liveTitle

  if (air === "off" && retained) {
    return (
      <span
        title="Hark reloaded, and the room screen kept what was showing. Black clears it."
        className="flex h-9 items-center gap-2 rounded-full border-2 border-warning px-3.5 text-sm font-semibold whitespace-nowrap"
      >
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
        Still on room screen
      </span>
    )
  }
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

/** A hidden problem keeps its fix and a way to open it again. */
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
      <Button variant="secondary" size="sm" onClick={island.toggleProblem}>
        <ChevronDownIcon />
        Details
      </Button>
    </>
  )
}

function ProblemCard() {
  const problem = useIsland((s) => s.problem)
  if (!problem) return null

  return (
    <div role="alert" className="mx-4 flex items-center gap-4 border-t border-hairline py-4">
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
 * A screen's display went away. Hark only knows the display is missing and
 * what On screen held when it noticed, so that is what it says. Room and
 * stage each get their part, and the operator can fix either first.
 */
function ScreenLostCard() {
  const lost = useIsland((s) => s.screenLost)
  if (!lost) return null
  return (
    <div
      ref={keepFocusWhenGone}
      role="alert"
      className="mx-4 flex flex-col gap-4 border-t border-hairline py-4"
    >
      {lost.screens.map((l) => (
        <LostPart key={l.screen} lost={l} />
      ))}
      <div className="flex items-center justify-end gap-2">
        <Button onClick={() => useUiStore.getState().openScreens("output")}>
          <TvIcon />
          Choose screen
        </Button>
        <Button variant="secondary" onClick={(e) => hideLostDetails(e.currentTarget)}>
          <ChevronUpIcon />
          Hide details
        </Button>
      </div>
    </div>
  )
}

/**
 * Ref callback for the lost-screen card and each part of it. The screen poll
 * can clear the card or one part while the operator has tabbed to a button in
 * it. When that happens focus would drop to the page, where Space is Take, so
 * it goes to the top bar's home control instead. It is a module-level function
 * so React only calls it on mount, and runs the cleanup on unmount while the
 * node is still in the document.
 */
function keepFocusWhenGone(el: HTMLElement | null) {
  if (!el) return
  return () => {
    if (!el.contains(document.activeElement)) return
    const home = document.querySelector<HTMLElement>("[data-focus-home]")
    if (home) keepFocus(home)
  }
}

/**
 * Hide the lost-screen card. Its Hide details button goes with it, so focus
 * moves to the lost pill that stays. Without this it drops to the page,
 * where the next Space is Take.
 */
function hideLostDetails(from: HTMLElement) {
  const pill = from
    .closest('[data-slot="island"]')
    ?.querySelector<HTMLElement>("button[aria-expanded]")
  if (pill) keepFocus(pill, from)
  island.toggleScreenLost()
}

/** What the card says about one screen, by why it is in trouble. */
function lostCopy(l: LostScreen): { title: string; lines: string[] } {
  const what = l.screen === "live" ? "projector" : "stage screen"
  if (l.why === "unsure") {
    return {
      title: `One of the two ${l.name} displays went`,
      lines: [
        `They look the same to Hark, so it can't tell which one went or whether the ${what} is still showing.`,
        `Check both, then choose the screen again.`,
      ],
    }
  }
  if (l.why === "unconfirmed") {
    return {
      title: `Hark couldn't confirm the ${what} is on ${l.name}`,
      lines: [
        `${l.name} is connected, but the window wasn't read back on it.`,
        `Try again, or choose the screen again.`,
      ],
    }
  }
  return {
    title: `Hark can't find ${l.name}`,
    lines: [
      `The display is missing from this computer, so Hark can't check what the ${what} shows.`,
      `Check the cable and that the ${what} is on, then choose the screen again.`,
    ],
  }
}

function LostPart({ lost }: { lost: LostScreen }) {
  const { title, lines } = lostCopy(lost)
  return (
    <div ref={keepFocusWhenGone} className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg leading-tight font-semibold text-warning">{title}</p>
          <p className="text-sm text-text-2">{lines[0]}</p>
          <p className="mt-1 text-sm text-text-2">{lines[1]}</p>
        </div>
      </div>
      {(lost.onScreen || lost.why === "unconfirmed") && (
        <div className="flex items-center gap-3 pl-8">
          {lost.onScreen && (
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden
                className="flex h-10 w-16 shrink-0 flex-col justify-center gap-1 rounded-md border border-hairline bg-control px-3 opacity-70"
              >
                <span className="h-0.5 rounded-full bg-text-3" />
                <span className="h-0.5 w-3/4 rounded-full bg-text-3" />
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="text-xs text-text-2">
                  {lost.kept ? "On screen when Hark noticed" : "Last sent"}
                </span>
                <span className="truncate text-sm font-semibold" title={lost.onScreen}>
                  {lost.onScreen}
                </span>
              </span>
            </div>
          )}
          {lost.why === "unconfirmed" && (
            <Button variant="outline" className="ml-auto" onClick={() => retryScreen(lost.screen)}>
              <RotateCcwIcon />
              Try again
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function HeardCard() {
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
      className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-6 px-5 pt-1 pb-4"
    >
      <div className="flex min-w-0 flex-col justify-center gap-1">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-hear">
          {heard.length > 1 ? (
            <>
              <span aria-live="polite">
                {word} · {page + 1} of {heard.length}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Newer"
                disabled={page === 0}
                onClick={() => island.turn(-1)}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Older"
                disabled={page === heard.length - 1}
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
      <div className="col-span-2 mt-3 flex items-center gap-2">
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

/** A draining bar and a seconds count until the heard card hides. */
function HidesIn({ at }: { at: number }) {
  const bind = (el: HTMLElement | null) => {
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
        <span
          className="block h-full origin-left rounded-full bg-hear motion-reduce:animate-none!"
          style={{ animation: `hark-countdown ${HEARD_MS}ms linear forwards` }}
        />
      </span>
      <span ref={bind} className="tabular-nums" />
    </span>
  )
}
