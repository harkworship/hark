/** The row that always shows: listening, what is on air, and the clock. */
import { SermonButton, SummaryChip } from "../island-sermon"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useIsland, island } from "@/engine/island"
import { AlertCircleIcon, MicOffIcon, MicIcon, Undo2Icon, ChevronDownIcon } from "lucide-react"
import { LevelMeter } from "@/components/ui/level-meter"
import { transcription } from "@/engine/transcription"
import { cn } from "@/lib/utils"
import { RemoveAlert } from "@/components/broadcast/remove-alert"
import { Button } from "@/components/ui/button"
import { useDesks, activeDesk, desks } from "@/desks/store"
import { clockText } from "@/lib/clock-text"
import { AirOrLost } from "./air"
import { ARIA_OFF } from "./press"

/**
 * The row hugs what it holds, so the pill has no empty padding beside it, and
 * a side with nothing in it takes no room. When space runs short the pill's
 * label truncates, the sides give way, and their text truncates while the
 * buttons stay whole. The row never grows past its slot, so nothing runs out
 * of it over the top bar's buttons.
 */
export function StatusRow() {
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
        <RemoveAlert brief />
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
