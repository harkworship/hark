import { useCallback, useState } from "react"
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
  RotateCcwIcon,
  TriangleAlertIcon,
  TvIcon,
  Undo2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { LevelMeter } from "@/components/ui/level-meter"
import { activeDesk, desks, useDesks } from "@/desks/store"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { HEARD_MS, island, useIsland, type Heard, type LostScreen } from "@/engine/island"
import { clockText } from "@/lib/clock-text"
import { retryScreen } from "@/engine/screen-watch"
import { summaryPillFor, useSummaryDeck } from "@/engine/summary-deck"
import { transcription } from "@/engine/transcription"
import { useSetupCovers } from "@/engine/setup-covers"
import { cn } from "@/lib/utils"
import { feedCarries, isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useNdiFeeds } from "@/stores/ndi-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useRemoteStore } from "@/stores/remote-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import type { ScheduleItem } from "@/types"
import { SermonButton, SummaryChip } from "./island-sermon"
import { Notices } from "./notices"

/**
 * The widest the status row gets. The top bar keeps a slot this wide, so its
 * sides never run under the island. Below 1280 px each side is four circles
 * wide (184 px) with 8 px beside the slot, which leaves 608 px at the 1024 px
 * minimum. The phone's Remote button makes the right side five circles, so the
 * slot gives up 24 px and moves 20 px left (see BESIDE_REMOTE). From 1280 to
 * 1365 px it narrows so the name, the date and the desk button (about 290 px)
 * fit on the left. From 1440 px the buttons on the right have their labels, and
 * the slot leaves them and the gap the 378 px that "Show screens" needs. 752 px
 * keeps the Service clock up beside "Room screen off" and a verse.
 * max-[N] stops just below N, so each step starts at the N before it.
 */
const ROW_WIDTH =
  "w-[min(752px,calc(100vw-416px))] max-[1279px]:data-remote:w-[calc(100vw-440px)] min-[1279px]:max-[1365px]:w-[calc(100vw-624px)] min-[1439px]:w-[min(752px,calc(100vw-788px))]"

/** The slot's middle, left of the window's while Remote takes room on the right. */
const BESIDE_REMOTE = "max-[1279px]:data-remote:left-[calc(50%-20px)]"

/** Whether the top bar shows its Remote button. It goes while a desk is edited. */
function useRemoteShown() {
  const running = useRemoteStore((s) => s.servers.running)
  const editing = useDesks((s) => s.edit !== null)
  return (running && !editing) || undefined
}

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
  const remote = useRemoteShown()
  const [host, setHost] = useState<HTMLElement | null>(null)
  // The island's own node at the start of the body. It is made when the slot
  // mounts, not during render, and goes when the slot does.
  const slot = useCallback((el: HTMLElement | null) => {
    if (!el) return
    const node = document.createElement("div")
    node.id = "island"
    document.body.prepend(node)
    setHost(node)
    return () => {
      node.remove()
      setHost(null)
    }
  }, [])
  return (
    <>
      <div ref={slot} aria-hidden data-remote={remote} className={cn("h-13", ROW_WIDTH)} />
      {host && createPortal(<IslandBody />, host)}
    </>
  )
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
  const lostOpen = useIsland((s) => s.screenLost?.open ?? false)
  const hasNotice = useIsland((s) => s.errors.length > 0 || s.notice !== null)
  const open = hasHeard || problemOpen || lostOpen || hasNotice
  // The setup screens cover the window, island included. Hidden, it can't be
  // clicked or tabbed to behind them, and it comes back when they go.
  const covered = useSetupCovers()
  const remote = useRemoteShown()

  // The status row stays put. The dark card behind it widens and grows down
  // over the panels when something opens, without moving anything else.
  return (
    <>
      {/* While the island is open the whole window dims, top bar too, so the
          card stands off the black pieces. Clicks still reach what's under it. */}
      <div
        aria-hidden
        data-slot="island-dim"
        data-open={open && !covered ? "" : undefined}
        className="pointer-events-none fixed inset-0 z-30 bg-black/30 opacity-0 transition-opacity duration-(--duration-fast) data-open:opacity-100 booth:bg-black/40 modal-open:hidden"
      />
      <section
        ref={pauseUnderDialogs}
        aria-label="Status"
        data-slot="island"
        data-remote={remote}
        className={cn(
          // Centred in the 72 px top bar, which starts 8 px down.
          "fixed top-4.5 left-1/2 z-40 flex h-13 -translate-x-1/2 justify-center text-text",
          ROW_WIDTH,
          BESIDE_REMOTE,
          covered && "invisible",
        )}
      >
        {/* Screen readers hear the island through these lines. They are always
          there, and the explicit aria-live keeps them readable while a dialog
          hides the rest of the page from screen readers. The last one is the
          standing problem's own, so a notice can't clear it. */}
        <SaidLine />
        <AlarmLine />
        <ProblemLine />
        <div
          ref={keepFocusHome}
          tabIndex={-1}
          // The padding is here and not on the row: a row's scrollWidth leaves out
          // what runs into its own padding, so fitRow would miss it.
          className="relative isolate flex h-13 max-w-full min-w-0 justify-center rounded-2xl px-4"
        >
          <StatusRow />
          <div
            data-open={open ? "" : undefined}
            data-heard={hasHeard && !problemOpen && !lostOpen ? "" : undefined}
            className={cn(
              "absolute top-0 left-1/2 -z-10 flex h-full w-full min-w-full -translate-x-1/2 flex-col rounded-2xl border border-card-edge bg-ink shadow-[0_8px_24px_#0000004d]",
              // The open card stops short of the top bar's side columns. Below
              // 1200 px each column is 208 px wide after the 16 px gutter, and the
              // desk button can fill the left one, so the card, centred, is 100vw
              // minus twice (16 + 208 + 8) wide, keeping 8 px clear of it. At the
              // 1024 px minimum this is 560 px. The card also stops short of the
              // window's foot, and what is under the status row scrolls.
              "data-open:h-auto data-open:max-h-[calc(100dvh-12px)] data-open:w-[min(640px,calc(100vw-464px))] data-open:rounded-3xl data-open:bg-raised",
              "data-heard:border-hear data-heard:shadow-hear",
              // Under a dialog the open card folds back to the bar, so the status
              // row keeps its dark surface. The card's time is paused there, and
              // the dialog shows the notices itself. These outrank data-open.
              "modal-open:h-full modal-open:w-full modal-open:rounded-2xl modal-open:border-card-edge modal-open:bg-ink modal-open:shadow-[0_8px_24px_#0000004d]",
            )}
          >
            {open && (
              <>
                <div aria-hidden className="h-13 shrink-0" />
                <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain modal-open:hidden">
                  {problemOpen && <ProblemCard />}
                  {lostOpen && <ScreenLostCard />}
                  {hasHeard && <HeardCard below={problemOpen || lostOpen} />}
                  <Notices />
                </div>
              </>
            )}
          </div>
        </div>
      </section>
    </>
  )
}

function SaidLine() {
  const said = useIsland((s) => s.said)
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {said}
    </p>
  )
}

function AlarmLine() {
  const alarm = useIsland((s) => s.alarm)
  return (
    <p role="alert" aria-live="assertive" className="sr-only">
      {alarm}
    </p>
  )
}

function ProblemLine() {
  const problemSaid = useIsland((s) => s.problemSaid)
  return (
    <p role="alert" aria-live="assertive" data-slot="problem-alert" className="sr-only">
      {problemSaid}
    </p>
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
 * The row hugs what it holds, so the pill has no empty padding beside it, and
 * a side with nothing in it takes no room. When space runs short the pill's
 * label truncates, the sides give way, and their text truncates while the
 * buttons stay whole. The row never grows past its slot, so nothing runs out
 * of it over the top bar's buttons.
 */
function StatusRow() {
  return (
    <div
      ref={fitRow}
      className="group/row flex h-13 max-w-full min-w-0 shrink-0 items-center gap-3 data-snug:gap-2"
    >
      <span className="flex shrink-0 items-center justify-end gap-3 border-r border-hairline pr-3 group-data-[snug]/row:gap-2 group-data-[snug]/row:pr-2">
        <Hearing />
        <SermonButton />
        <SummaryChip />
        <Editing />
      </span>
      <span className="flex shrink-0 items-center group-data-[shrink]/row:min-w-0 group-data-[shrink]/row:shrink [&>*]:min-w-0">
        <AirOrLost />
      </span>
      <span className="flex shrink-0 items-center gap-3 group-data-[snug]/row:gap-2 empty:hidden">
        <UndoEdit />
        <ServiceClock />
        <ProblemToggle />
      </span>
    </div>
  )
}

const LADDER = [
  "noword",
  "short",
  "noversion",
  "brief",
  "snug",
  "cut",
  "tight",
  "noclock",
  "shrink",
] as const

/**
 * Narrow rooms give way in a fixed order: the Listening word, the chip's long
 * label, the Bible version, the longer wording, some of the spacing with
 * Sermon's icon and the dot, the end of a long name with Undo's word,
 * Listen's mic with "is held", the Service clock, then Listen (its mic comes
 * back) and as much of the name as it takes. Sermon and its timer never
 * shrink. The row sets one flag at a time until it fits, and starts over
 * whenever its slot or its contents change. Ticking text counts only when it
 * changes the width, as 9:59 turning 10:00 does.
 */
function fitRow(row: HTMLElement | null) {
  if (!row || typeof ResizeObserver === "undefined") return
  // The pill hugs the row, so only the slot around it tells of new room.
  const slot = row.closest('[data-slot="island"]')
  let frame = 0
  const fit = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    for (const flag of LADDER) delete row.dataset[flag]
    for (const flag of LADDER) {
      if (row.scrollWidth <= row.clientWidth) break
      row.dataset[flag] = ""
    }
  }
  const queue = () => {
    if (!frame) frame = requestAnimationFrame(fit)
  }
  // A resized window is fitted before it is drawn, so the pill never shows a
  // row that is too wide. The parts wait a frame: fitting resizes them, and
  // doing that while they report would set off another round.
  const room = new ResizeObserver(fit)
  if (slot) room.observe(slot)
  const watch = new ResizeObserver(queue)
  for (const part of row.children) watch.observe(part)
  const mutations = new MutationObserver((list) => {
    const real = list.some((m) => {
      const node = m.target instanceof Element ? m.target : m.target.parentElement
      return !node?.closest("[data-tick]")
    })
    if (real) queue()
  })
  mutations.observe(row, { childList: true, subtree: true, characterData: true })
  queue()
  return () => {
    room.disconnect()
    watch.disconnect()
    mutations.disconnect()
    if (frame) cancelAnimationFrame(frame)
  }
}

/** With no room left at all, Start listening is its mic alone, so what is on air keeps its name. */
const LISTEN_CIRCLE =
  "group-data-[shrink]/row:size-8 group-data-[shrink]/row:p-0 group-[[data-tight]:not([data-shrink])]/row:has-[>svg:first-child]:pl-3.5 group-data-[shrink]/row:has-[>svg:first-child]:pl-0"

/** Just before that, the mic goes and the word stays, which keeps the clock up. */
const LISTEN_MIC = "group-[[data-tight]:not([data-shrink])]/row:hidden"

/** Mic meter and whether Hark is listening, or the mic problem when there is one. */
function Hearing() {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const status = useTranscriptStore((s) => s.connectionStatus)
  const late = useTranscriptStore((s) => s.late)
  const stopFailed = useTranscriptStore((s) => s.stopError !== null)
  const problem = useIsland((s) => s.problem)
  const screenLost = useIsland((s) => s.screenLost !== null)

  if (problem) {
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold text-warning">
        {!problem.open && <AlertCircleIcon className="size-4 shrink-0" aria-hidden />}
        <span className="whitespace-nowrap" title={problem.label}>
          {problem.label}
        </span>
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
    <span className="flex shrink-0 items-center gap-2.5">
      {dropped ? (
        <span className="flex items-center gap-1.5 text-sm font-semibold whitespace-nowrap text-warning">
          <AlertCircleIcon className="size-4" aria-hidden />
          Reconnecting…
        </span>
      ) : connecting ? (
        <>
          <LevelMeter tone="hear" bars={10} className="items-center" />
          <span className="text-sm font-semibold whitespace-nowrap">Connecting…</span>
        </>
      ) : listening ? (
        // A click on the meter stops listening. Start listening comes back in
        // its place, so the same spot turns it on again.
        <button
          type="button"
          title="Stop listening"
          aria-label={`${screenLost ? "Still listening" : "Listening"}${late ? ", words arrive late" : ""}. Stop listening`}
          onClick={() => void transcription.stop()}
          className="-mx-2 flex h-8 cursor-pointer items-center gap-2.5 rounded-full px-2 outline-none hover:bg-white/8 focus-visible:shadow-focus"
        >
          <LevelMeter tone="hear" bars={10} className="items-center" />
          <span
            className={cn(
              "text-sm font-semibold whitespace-nowrap group-data-[noword]/row:sr-only",
              late && "text-warning",
            )}
          >
            {screenLost ? "Still listening" : "Listening"}
            {late && ", words late"}
          </span>
        </button>
      ) : (
        // The button says it all, and keeps the row narrow enough for the pill.
        // After a failed stop it tries the stop again, and stays the same
        // button when that works, so focus stays on it.
        <>
          {stopFailed && (
            <span
              className="min-w-0 truncate text-sm font-semibold text-warning"
              title="Listening may still be on"
            >
              <span className="group-data-[brief]/row:hidden">Listening may still be on</span>
              <span className="hidden group-data-[brief]/row:inline">Mic may be on</span>
            </span>
          )}
          <Button
            size="sm"
            title={stopFailed ? undefined : "Start listening"}
            className={cn(!stopFailed && LISTEN_CIRCLE)}
            onClick={() => void (stopFailed ? transcription.stop() : transcription.start())}
          >
            {stopFailed ? <MicOffIcon /> : <MicIcon className={LISTEN_MIC} />}
            {stopFailed ? (
              <>
                <span className="group-data-[brief]/row:hidden">Try stopping again</span>
                <span className="hidden group-data-[brief]/row:inline">Stop again</span>
              </>
            ) : (
              <>
                <span className="group-data-[brief]/row:hidden">Start listening</span>
                <span className="hidden group-data-[brief]/row:inline group-data-[shrink]/row:sr-only">
                  Listen
                </span>
              </>
            )}
          </Button>
        </>
      )}
    </span>
  )
}

/**
 * Which desk is being edited. Listening, on air and the clock stay put. Short
 * of room it goes unseen: the desk button, Add piece and Done still say it.
 */
function Editing() {
  const name = useDesks((s) => (s.edit ? activeDesk(s).name : null))
  if (name === null) return null
  return (
    <span
      className="truncate text-sm font-semibold text-action group-data-[cut]/row:sr-only"
      title={`Editing ${name}`}
    >
      Editing<span className="group-data-[brief]/row:hidden"> {name}</span>
    </span>
  )
}

function UndoEdit() {
  const editing = useDesks((s) => s.edit !== null)
  const canUndo = useDesks((s) => (s.edit?.undo.length ?? 0) > 0)
  if (!editing) return null
  return (
    // Not disabled: a disabled button that has focus would eat the keys the
    // keymap needs, so it stays focusable and the press does nothing.
    <Button
      variant="secondary"
      size="sm"
      aria-disabled={!canUndo}
      className={cn(ARIA_OFF, "group-data-[cut]/row:size-8 group-data-[cut]/row:p-0")}
      title="Undo"
      onClick={() => {
        if (canUndo) desks.undo()
      }}
    >
      {/* The icon comes second: Button makes room for one that comes first. */}
      <span className="group-data-[cut]/row:sr-only">Undo</span>
      <Undo2Icon className="hidden group-data-[cut]/row:block" />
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

/** "I Timothy 5:9-10 (KJV)" as the book, the chapter and verses, and the version. */
const VERSE_NAME = /^(.+?)( \d+:\d[\d:,\s–-]*)( \([^)]+\))?$/

/**
 * What is on air, by name. Short of room, a verse gives up its version, then
 * the end of its book name. The chapter and verse stay, since they are what
 * tells it from the next one. A long name is cut to keep the Service clock up,
 * and gets its room back when the clock has to go anyway.
 */
function AirName({ name, className }: { name: string; className?: string }) {
  const verse = VERSE_NAME.exec(name)
  if (!verse)
    return (
      <span
        className={cn(
          "max-w-48 truncate group-[[data-cut]:not([data-noclock])]/row:max-w-31",
          className,
        )}
        title={name}
      >
        {name}
      </span>
    )
  const [, book, verses, version] = verse
  return (
    <span className={cn("flex max-w-64 min-w-0 whitespace-pre", className)} title={name}>
      <span className="min-w-0 overflow-hidden text-ellipsis group-[[data-cut]:not([data-noclock])]/row:max-w-14">
        {book}
      </span>
      <span className="shrink-0">{verses}</span>
      {version && <span className="shrink-0 group-data-[noversion]/row:hidden">{version}</span>}
    </span>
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
  const air = useBroadcastStore((s) => (isOnAir(s) ? "on" : isHeld(s) ? "held" : "off"))
  const label = useBroadcastStore((s) => {
    const held = !isOnAir(s)
    if (held ? s.preBlackCountdown : s.programCountdown) return "Countdown"
    const verse = held ? s.preBlackProgram : s.program
    const media = held ? s.preBlackMedia : s.programMedia
    return verse?.reference ?? media?.name ?? null
  })
  const liveTitle = useScheduleStore((s) => itemLabel(s.liveItem))
  const retained = useOutputStore((s) => roomShowsRetained(s) && s.retainedKept)
  // Main and its NDI feed are what the room sees. With both off, what was
  // taken reaches nobody, and red would say it does.
  const mainOn = useOutputStore((s) => s.outputOpen)
  // The feed draws verses and song words only.
  const feedRuns = useNdiFeeds((s) => s.audience.on || s.audience.unknown)
  const feedOn = useBroadcastStore(feedCarries) && feedRuns
  const hasSlide = useBroadcastStore((s) => !!(s.programSlide ?? s.preBlackSlide))
  const what = label ?? (hasSlide ? liveTitle : null)
  const onAirSlide = useBroadcastStore((s) => (isOnAir(s) ? (s.programSlide?.id ?? null) : null))
  const stale = useSummaryDeck((s) => s.stale)
  const summary = onAirSlide ? summaryPillFor(onAirSlide, stale) : null

  if (air === "off" && retained) {
    return (
      <span
        role="group"
        aria-label="Still on room screen. Hark reloaded, and the room screen kept what was showing. Press Clear slide in On screen to clear it, or take something from Preview."
        title="Hark reloaded, and the room screen kept what was showing. Press Clear slide in On screen to clear it, or take something from Preview."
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
      <span className="flex h-9 min-w-0 items-center gap-2 rounded-full border border-chalk px-3.5 text-sm font-semibold whitespace-nowrap group-data-[snug]/row:px-2.5">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-text-3 group-data-[snug]/row:hidden"
        />
        <span className="hidden text-text-3 group-data-[brief]/row:inline">Blank</span>
        <span className="text-text-3 group-data-[brief]/row:hidden">Screens blank</span>
        {what && (
          <span className="flex min-w-0">
            <AirName name={what} />
            <span className="group-data-[tight]/row:sr-only">&nbsp;is held</span>
          </span>
        )}
      </span>
    )
  }
  if (!mainOn && !feedOn) {
    const why = feedRuns
      ? "Main is off, and the NDI feed carries only verses and song words, so the room sees nothing. Turn Main on in Set up screens."
      : "Main and its NDI feed are off, so the room sees nothing. Turn Main on in Set up screens."
    return (
      <span
        role="group"
        aria-label={`Room screen off. ${what ? `${what} is taken. ` : ""}${why}`}
        title={why}
        className="flex h-9 min-w-0 items-center gap-2 rounded-full border-2 border-warning px-3.5 text-sm font-semibold whitespace-nowrap group-data-[snug]/row:px-2.5"
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-warning group-data-[snug]/row:hidden"
        />
        <span className="hidden group-data-[brief]/row:inline">Screen off</span>
        <span className="group-data-[brief]/row:hidden">Room screen off</span>
        {what && <AirName name={what} className="font-medium text-text-2" />}
      </span>
    )
  }
  return (
    <span className="flex h-9 min-w-0 items-center gap-2 rounded-full bg-live px-3.5 text-sm font-semibold whitespace-nowrap text-on-live">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-on-live" />
      On air
      {summary ? (
        <span
          data-slot="summary-pill"
          className={
            stale
              ? "max-w-48 truncate rounded-full bg-warning px-2 py-0.5 text-xs font-semibold text-on-live"
              : "max-w-48 truncate font-medium"
          }
          title={summary}
        >
          {summary}
        </span>
      ) : (
        what && <AirName name={what} className="font-medium" />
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
      el.textContent = clockText(Date.now() - start)
    }
    paint()
    const timer = setInterval(paint, 1000)
    return () => clearInterval(timer)
  }

  return (
    <span className="flex shrink-0 flex-col items-center border-l border-hairline pl-3 leading-tight group-data-[noclock]/row:hidden group-data-[snug]/row:pl-2">
      <span className="text-xs text-text-2">Service</span>
      <span ref={bind} data-tick="" className="text-sm font-semibold tabular-nums" />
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
        <Button
          onClick={() =>
            useUiStore
              .getState()
              .openScreens(lost.screens[0]?.screen === "stage" ? "stage" : "main")
          }
        >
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
    if (home) keepFocus(home, focusHoldsKeys())
  }
}

/**
 * Hide the lost-screen card. Its Hide details button goes with it, so focus
 * moves to the lost pill that stays. Without this it drops to the page,
 * where the next Space is Take.
 */
function hideLostDetails(from: HTMLElement) {
  const held = focusHoldsKeys()
  const pill = from
    .closest('[data-slot="island"]')
    ?.querySelector<HTMLElement>("button[aria-expanded]")
  if (pill) keepFocus(pill, held)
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

/**
 * A button that is off but stays focusable. Enter on it never falls through to
 * Take, and the keys keep working while it has focus. Its click must check.
 */
export const ARIA_OFF = "aria-disabled:cursor-default aria-disabled:opacity-40"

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
                className={ARIA_OFF}
                onClick={() => island.turn(-1)}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Older"
                aria-disabled={page === heard.length - 1}
                className={ARIA_OFF}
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
