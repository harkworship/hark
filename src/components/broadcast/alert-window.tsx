import { useId, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { PaletteIcon, PlusIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react"
import { RoomPicture } from "@/components/broadcast/screens-parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { Monitor, OnAirTag } from "@/components/ui/monitor"
import { Textarea } from "@/components/ui/textarea"
import { alertBlocked, removeAlert, showAlert } from "@/engine/alert"
import {
  blankIn,
  describeLook,
  LEAVES,
  leavesLabel,
  lookName,
  MAX_SAVED_WORDS,
  MAX_WORDS,
  spell,
  tidyWords,
  TIMES,
  wordsWithGaps,
  type AlertLook,
  type AlertUp,
} from "@/lib/alert"
import { useFitScale } from "@/lib/use-fit-scale"
import { cn } from "@/lib/utils"
import { useAlerts } from "@/stores/alert-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import { AlertBand } from "./alert-band"
import { Segments } from "./alert-fields"
import { useAlertPlan } from "./use-alert-plan"
import { useTimeLeft } from "./use-time-left"

/** Words typed and not shown yet. They wait here while the look is changed, or the window is closed. */
let kept = ""

const TIME_NAMES = TIMES.map((n) => [n, n ? String(n) : "Till I remove it"] as const)
const LEAVE_NAMES = LEAVES.map((n) => [n, leavesLabel(n)] as const)

/** Where the operator writes an alert, sees it over the room's picture, and shows or removes it. */
export function AlertWindow({ open }: { open: boolean }) {
  const fitScale = useFitScale()
  const words = useRef<HTMLTextAreaElement>(null)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && useUiStore.getState().closeAlert()}>
      <DialogContent
        ref={fitScale}
        flush
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          words.current?.focus()
        }}
        onCloseAutoFocus={(e) => {
          // Set up screens opens in the same moment and keeps focus.
          if (useUiStore.getState().screens !== null) e.preventDefault()
        }}
        className="flex max-h-[calc(100vh-1rem)] w-[864px] max-w-none flex-col rounded-2xl bg-surface sm:max-w-none"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-card-edge px-6 py-3 short:py-2">
          <DialogTitle className="flex-1">Alert the room</DialogTitle>
          <DialogDescription className="sr-only">
            Put a line of words over whatever the room is seeing.
          </DialogDescription>
          <DialogClose asChild>
            <Button variant="outline" size="icon" className="short:size-9">
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogClose>
        </header>
        <Compose box={words} />
      </DialogContent>
    </Dialog>
  )
}

function Compose({ box }: { box: React.RefObject<HTMLTextAreaElement | null> }) {
  const id = useId()
  const up = useAlerts((s) => s.up)
  const saved = useAlerts((s) => s.look)
  const [draft, setDraft] = useState(() => kept || (up?.words ?? ""))
  // This alert only. The saved look keeps its own.
  const [own, setOwn] = useState<Partial<Pick<AlertLook, "leaves" | "times">>>(() =>
    up && !kept ? { leaves: up.look.leaves, times: up.look.times } : {},
  )
  const show = useRef<HTMLButtonElement>(null)
  const mainOn = useOutputStore((s) => s.outputOpen)
  const blocked = useBroadcastStore((s) => alertBlocked(s, mainOn))

  const look = { ...saved, ...own }
  const words = tidyWords(draft)
  const gap = blankIn(words)
  const plan = useAlertPlan(words, look)
  const next = { ...look, size: plan.size }
  const same = up !== null && up.words === words && JSON.stringify(up.look) === JSON.stringify(next)
  const ready = words !== "" && !gap && !blocked && !same

  const write = (text: string) => {
    kept = text
    setDraft(text)
  }
  const pick = (line: string) => {
    flushSync(() => write(line))
    const el = box.current
    const blank = blankIn(line)
    el?.focus()
    el?.setSelectionRange(blank?.from ?? line.length, blank?.to ?? line.length)
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 gap-6 overflow-y-auto p-6 short:py-4">
        <div className="flex w-[376px] shrink-0 flex-col gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-compact text-text-2">
              <label htmlFor={`${id}-words`} className="font-medium">
                Words
              </label>
              <span className="tabular-nums">
                {draft.length} of {MAX_WORDS}
              </span>
            </div>
            <Textarea
              ref={box}
              id={`${id}-words`}
              value={draft}
              maxLength={MAX_WORDS}
              placeholder="What should the room read?"
              aria-describedby={`${id}-tip`}
              className="min-h-20 resize-none text-base"
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                // An alert is one line. Enter goes on to Show, and a second press shows it.
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return
                e.preventDefault()
                if (!e.repeat) show.current?.focus()
              }}
            />
            <p id={`${id}-tip`} className="text-compact text-text-2">
              Use a number, not a child&apos;s name. The whole room can read this.
            </p>
          </div>
          <SavedWords words={words} onPick={pick} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Picture
            blocked={blocked}
            showing={same ? up : { words: wordsWithGaps(words), look: next, passMs: plan.passMs }}
            up={same}
          />
          {up && <UpNow key={up.id} alert={up} box={box} />}
          {!same && (
            <div className="flex items-center gap-3">
              <span
                aria-hidden
                className="size-9 shrink-0 rounded-full border border-control-line forced-color-adjust-none"
                style={{ background: look.band }}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold">{lookName(look)}</span>
                <span className="truncate text-compact text-text-2">{describeLook(look)}</span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => useUiStore.getState().openScreens("alerts")}
              >
                <PaletteIcon />
                Change look
              </Button>
            </div>
          )}
          {plan.passMs ? (
            <div className="flex flex-col gap-2">
              <Segments
                label="Times across"
                value={look.times}
                options={TIME_NAMES}
                onPick={(times) => setOwn({ ...own, times })}
              />
              <p className="text-compact text-text-2">
                {look.motion === "fit" && "Too long to stay still, so it moves. "}About{" "}
                {spell(Math.round(plan.passMs / 1000))} each time.
              </p>
            </div>
          ) : (
            <Segments
              label="Leaves after"
              value={look.leaves}
              options={LEAVE_NAMES}
              onPick={(leaves) => setOwn({ ...own, leaves })}
            />
          )}
          <p className="text-compact text-text-2">
            Goes to:{" "}
            <b className="font-semibold text-text">
              Main screen{blocked === "blank" ? ", once it is back" : ""}
            </b>
          </p>
        </div>
      </div>

      <footer className="flex shrink-0 items-center gap-4 border-t border-card-edge px-6 py-3 short:py-2">
        <p
          role="status"
          className={cn("min-w-0 flex-1 text-compact text-text-2", blocked && "text-warning")}
        >
          {blocked && same ? (
            "The room can't see this now. It comes back with the screen, if it has time left."
          ) : blocked === "blank" ? (
            "The screen is blank. Bring it back first, then show this."
          ) : blocked === "off" ? (
            "The main screen is off. Turn it on in Screens, then show this."
          ) : gap ? (
            `Fill in the ${gap.name}, then show it`
          ) : same ? (
            "Change the words to show a new alert in its place"
          ) : (
            <>
              <b className="font-semibold text-text">Esc</b> Close · The room sees nothing until you
              press Show
            </>
          )}
        </p>
        <Button
          ref={show}
          aria-disabled={!ready}
          variant={ready ? "default" : "outline"}
          className="aria-disabled:cursor-default aria-disabled:opacity-60"
          onKeyDown={(e) => {
            // The Enter held down in the words box must not press this too.
            if (e.repeat) e.preventDefault()
          }}
          onClick={() => {
            if (!ready) return
            void showAlert(words, look)
            kept = ""
          }}
        >
          <SendIcon />
          {up ? (up.words === words ? "Show it again" : "Show new words") : "Show to the room"}
        </Button>
      </footer>
    </>
  )
}

function Picture({
  blocked,
  showing,
  up,
}: {
  blocked: ReturnType<typeof alertBlocked>
  showing: Pick<AlertUp, "words" | "look" | "passMs">
  up: boolean
}) {
  const size = useOutputStore((s) => s.shownOn.live?.size)
  const tag = blocked ? (
    <Badge>{blocked === "blank" ? "Screen is blank" : "Main screen is off"}</Badge>
  ) : up ? (
    <OnAirTag />
  ) : (
    <Badge>Only you see this</Badge>
  )
  return (
    <Monitor
      live={up && !blocked}
      tag={tag}
      tagLow={showing.look.place === "top"}
      className="aspect-video shrink-0"
    >
      <RoomPicture size={size}>
        {blocked && <div className="absolute inset-0 bg-[#050508]" />}
        {!blocked && showing.words && <AlertBand alert={{ ...showing, start: 0 }} />}
      </RoomPicture>
    </Monitor>
  )
}

function UpNow({
  alert,
  box,
}: {
  alert: AlertUp
  box: React.RefObject<HTMLTextAreaElement | null>
}) {
  const left = useTimeLeft(alert)
  return (
    <div className="flex items-center gap-3 rounded-md bg-control p-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold" title={alert.words}>
          {alert.hidden ? "Waiting for the screen" : "On screen now"}
        </span>
        <span className="truncate text-compact text-text-2 tabular-nums">
          {alert.end === null ? left : `Leaves in ${left}`}
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          // This button goes with the alert, so focus moves first.
          box.current?.focus()
          removeAlert()
        }}
      >
        <XIcon />
        Remove
      </Button>
    </div>
  )
}

/** Lines the church uses again. The one in use can be saved, or deleted. */
function SavedWords({ words, onPick }: { words: string; onPick: (line: string) => void }) {
  const saved = useAlerts((s) => s.words)
  const setWords = useAlerts((s) => s.setWords)
  const has = saved.includes(words)
  const full = saved.length >= MAX_SAVED_WORDS
  return (
    <section aria-label="Saved words" className="flex min-h-0 flex-1 flex-col gap-2">
      <h3 className="text-compact font-medium text-text-2">Saved words</h3>
      <ul className="flex max-h-[232px] flex-col gap-1.5 overflow-y-auto">
        {saved.map((line) => {
          const on = line === words
          return (
            <li
              key={line}
              className={cn(
                "flex items-center rounded-md border",
                on
                  ? "border-sel-edge bg-sel text-sel-text"
                  : "border-transparent bg-control text-text hover:bg-control-hover",
              )}
            >
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onPick(line)}
                className="min-h-10 min-w-0 flex-1 rounded-md px-3 py-2 text-left text-sm outline-none focus-visible:shadow-focus"
              >
                <WithBlanks line={line} />
              </button>
              {on && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete the saved words ${line}`}
                  title="Delete these saved words"
                  className="mr-1 text-sel-text"
                  onClick={(e) => {
                    // The words stay in the box, so Save these words brings them back.
                    e.currentTarget.closest("section")?.querySelector("button")?.focus()
                    setWords(saved.filter((w) => w !== line))
                  }}
                >
                  <Trash2Icon />
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        disabled={!words || has || full}
        title={full ? "Delete one to save another" : undefined}
        onClick={() => setWords([...saved, words])}
      >
        <PlusIcon />
        Save these words
      </Button>
    </section>
  )
}

function WithBlanks({ line }: { line: string }) {
  return line.split(/(\[[^[\]]+\])/).map((part, i) =>
    /^\[.+\]$/.test(part) ? (
      <span key={i} className="rounded-sm border border-current/40 px-1">
        {part.slice(1, -1)}
      </span>
    ) : (
      part
    ),
  )
}
