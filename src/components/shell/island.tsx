import { createPortal } from "react-dom"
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
  XIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { LevelMeter } from "@/components/ui/level-meter"
import { elapsed, HEARD_MS, island, useIsland, type Notice } from "@/engine/island"
import { transcription } from "@/engine/transcription"
import { cn } from "@/lib/utils"
import { isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { ScheduleItem } from "@/types"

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
 * is a fixed box with its own stacking context. From there its notices can
 * rise above the dim of an open dialog, which would otherwise hide them. They
 * stay under the dialog itself: both are z-50 and the island comes first on
 * the body, so where they overlap the dialog wins, and a notice never covers
 * its controls or takes its clicks. The portal node comes before the app
 * root, so the island is first in tab and reading order, as it is first on
 * screen.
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
  const open = hasHeard || problemOpen || hasNotice

  // The status row stays put. The dark card behind it widens and grows down
  // over the panels when something opens, without moving anything else.
  // While a dialog is open only the notices show, above its dim and under it.
  return (
    <section
      ref={pauseUnderDialogs}
      aria-label="Status"
      data-slot="island"
      className={cn(
        "fixed top-1.5 left-1/2 z-40 flex h-13 -translate-x-1/2 justify-center text-text modal-open:z-50",
        ROW_WIDTH,
      )}
    >
      {/* Screen readers hear the island through these two lines. They are
          always there, and the explicit aria-live keeps them readable while a
          dialog hides the rest of the page from screen readers. */}
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>
      <p role="alert" aria-live="assertive" className="sr-only">
        {alarm}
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
    <div className="grid h-13 max-w-full shrink-0 grid-cols-[minmax(min-content,1fr)_minmax(0,auto)_minmax(min-content,1fr)] items-center gap-3 px-4 modal-open:invisible">
      <span className="flex min-w-0 items-center justify-end gap-3">
        <Hearing />
      </span>
      <AirPill />
      <span className="flex min-w-0 items-center gap-3">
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
  // meter, so hide it: nothing is being heard.
  const dropped = listening && (status === "disconnected" || status === "error")

  return (
    <span className="flex items-center gap-2.5 border-r border-hairline pr-3">
      {dropped ? (
        <span className="flex items-center gap-1.5 text-sm font-semibold whitespace-nowrap text-warning">
          <AlertCircleIcon className="size-4" aria-hidden />
          Reconnecting…
        </span>
      ) : listening || status === "connecting" ? (
        <>
          <LevelMeter tone="hear" bars={10} className="items-center" />
          <span className="text-sm font-semibold whitespace-nowrap">
            {listening ? "Listening" : "Connecting…"}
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

const NOTICE_ICON = {
  info: InfoIcon,
  success: CheckIcon,
  warn: AlertCircleIcon,
  error: AlertCircleIcon,
  busy: LoaderIcon,
} satisfies Record<Notice["tone"], unknown>

/** Errors show this many at a time. Older ones wait behind "Dismiss all". */
const ERRORS_SHOWN = 3

/**
 * A notice's buttons hide while a dialog is open. The dialog keeps keyboard
 * focus inside itself, so Tab could never reach them up here. The notices
 * still show, and their buttons come back when the dialog closes. Inside a
 * full-screen editor's own slot they stay, since that is in the dialog.
 */
const OUTSIDE_DIALOG = "modal-open:hidden"

/**
 * Errors, then the latest short or busy notice, in full under the row. While
 * a dialog is open they show alone between its dim and the dialog, and a
 * click on them must not count as a click outside the dialog, which would
 * close it. `inDialog` is the copy in a full-screen editor's slot.
 */
function Notices({ inDialog = false }: { inDialog?: boolean }) {
  const errors = useIsland((s) => s.errors)
  const notice = useIsland((s) => s.notice)
  if (errors.length === 0 && !notice) return null
  const older = errors.length - ERRORS_SHOWN
  const buttons = inDialog ? undefined : OUTSIDE_DIALOG

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className={
        inDialog
          ? "rounded-3xl border border-card-edge bg-ink shadow-[0_8px_24px_#0000004d]"
          : "modal-open:pointer-events-auto modal-open:visible modal-open:-order-1 modal-open:rounded-3xl modal-open:border modal-open:border-card-edge modal-open:bg-ink modal-open:shadow-[0_8px_24px_#0000004d]"
      }
    >
      {errors.slice(0, ERRORS_SHOWN).map((n) => (
        <NoticeLine key={n.id} notice={n} buttons={buttons} />
      ))}
      {older > 0 && (
        <div className="mx-4 flex items-center gap-3 border-t border-hairline py-2 text-sm text-text-2">
          {older === 1 ? "1 older error" : `${older} older errors`}
          <Button
            variant="secondary"
            size="sm"
            className={cn("ml-auto", buttons)}
            onClick={island.clearErrors}
          >
            Dismiss all
          </Button>
        </div>
      )}
      {notice && <NoticeLine key={notice.id} notice={notice} buttons={buttons} />}
    </div>
  )
}

/**
 * A full-screen editor covers the island, notices and all. This slot shows
 * the same notices inside the editor, under its toolbar, so "Theme saved"
 * is seen where it was pressed. It shows only while there is a notice.
 */
export function DialogNotices() {
  const has = useIsland((s) => s.errors.length > 0 || s.notice !== null)
  if (!has) return null
  return (
    <div
      data-slot="dialog-notices"
      className="absolute top-16 left-1/2 z-10 w-[min(640px,calc(100%-32px))] -translate-x-1/2 text-text"
    >
      <Notices inDialog />
    </div>
  )
}

function NoticeLine({ notice, buttons }: { notice: Notice; buttons?: string }) {
  const Icon = NOTICE_ICON[notice.tone]
  const alarm = notice.tone === "warn" || notice.tone === "error"

  return (
    // The island's live lines read notices out, so this one stays quiet.
    <div
      data-slot="notice"
      className="mx-4 flex items-start gap-3 border-t border-hairline py-3 modal-open:first:border-t-0"
    >
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          alarm && "text-warning",
          notice.tone === "busy" && "animate-spin",
        )}
      />
      <div className="min-w-0 flex-1 select-text">
        <p className={cn("text-sm font-semibold break-words", alarm && "text-warning")}>
          {notice.title}
        </p>
        {notice.detail && (
          <p className="line-clamp-4 text-sm break-words text-text-2" title={notice.detail}>
            {notice.detail}
          </p>
        )}
      </div>
      {notice.action && (
        <Button
          variant="secondary"
          size="sm"
          className={buttons}
          onClick={() => {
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
          className={buttons}
          onClick={() => island.clearNotice(notice.id)}
        >
          <XIcon />
        </Button>
      )}
    </div>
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
