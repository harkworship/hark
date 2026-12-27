import { useEffect, useState, type ReactNode } from "react"
import { ChevronRightIcon, MonitorIcon, RotateCcwIcon, SettingsIcon, XIcon } from "lucide-react"
import { outputs } from "@/engine"
import { identifyScreens, useIdentify } from "@/engine/identify"
import { useIsland } from "@/engine/island"
import { retryScreen } from "@/engine/screen-watch"
import { mainSwitch, useMainSwitch } from "@/engine/main-switch"
import {
  SCREEN_NAMES,
  type ScreenName,
  firstProblem,
  screenSummary,
  setUpScreen,
  useScreenRows,
  type ScreenRow,
} from "@/engine/screen-status"
import { AlertThumb } from "@/components/broadcast/alert-thumb"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import { MainOffAsk } from "@/components/broadcast/main-off-ask"
import { ScreenThumb, StatusDot } from "@/components/broadcast/screens-parts"
import { FieldLabel } from "@/components/settings/parts"
import { useAriaKeys, useKeyLabel } from "@/lib/hotkeys-live"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { applyNdiOutput } from "@/lib/ndi-lifecycle"
import { ndiErrorText } from "@/lib/ndi-status"
import { useStageStore } from "@/lib/stage-sync"
import { useAlerts } from "@/stores/alert-store"
import { useNdiFeeds } from "@/stores/ndi-store"
import { useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"

const PLACE = { main: "projector", stage: "stage screen", ndi: "" } as const

/**
 * The quick menu on the top bar's Screens button: what each screen is doing,
 * a switch for each, the stage message, and the way into the setup window.
 * `children` is the button that opens it.
 */
export function ScreensMenu({
  children,
  onCloseAutoFocus,
}: {
  children: ReactNode
  onCloseAutoFocus?: (e: Event) => void
}) {
  const open = useUiStore((s) => s.screensMenu)
  const rows = useScreenRows()
  const { onCount, problems } = screenSummary(rows)
  const main = useMainSwitch()
  const left = useIdentify((s) => s.left)
  const ndi = useNdiOutput("audience")
  const feed = useNdiFeeds((s) => s.audience)

  // A closed menu forgets a question it asked.
  useEffect(() => {
    if (!open) mainSwitch.keepOn()
  }, [open])

  const toggle = (screen: ScreenName, on: boolean) => {
    if (screen === "main") main.change(on)
    else if (screen === "stage") void outputs.toggle("stage")
    else ndi.toggle(on)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) =>
        next ? useUiStore.getState().openScreensMenu() : useUiStore.getState().closeScreensMenu()
      }
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-label="Screens"
        className="max-h-(--radix-popover-content-available-height) w-[400px] max-w-[96vw] gap-4 overflow-y-auto p-4"
        onOpenAutoFocus={(e) => {
          // On screen's More opens this with the ask up, and that menu takes
          // focus back as it closes, before the ask's own button can keep it.
          if (!mainSwitch.isAsking()) return
          e.preventDefault()
          main.keepRef.current?.focus()
        }}
        onEscapeKeyDown={(e) => {
          // Esc closes the ask first, and the menu on the next press.
          if (mainSwitch.isAsking()) {
            e.preventDefault()
            main.keepOn()
          }
        }}
        onCloseAutoFocus={(e) => {
          // The setup or Alert window opens in the same moment and keeps focus.
          const { screens, alertOpen } = useUiStore.getState()
          if (screens !== null || alertOpen) e.preventDefault()
          else onCloseAutoFocus?.(e)
        }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-[22px] leading-none font-semibold text-text">Screens</h2>
          <p className="text-compact text-text-2">
            {onCount} of 3 on
            {problems > 0 && (
              <span className="text-warning">
                {" · "}
                {problems} {problems === 1 ? "problem" : "problems"}
              </span>
            )}
          </p>
        </div>

        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.screen} className="flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <ScreenThumb screen={row.screen} problem={row.problem} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span id={`menu-${row.screen}`} className="truncate text-sm font-semibold">
                    {SCREEN_NAMES[row.screen]}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-compact text-text-2">
                    <StatusDot dot={row.dot} />
                    <span className="truncate">{row.status}</span>
                  </span>
                </div>
                <Switch
                  aria-labelledby={`menu-${row.screen}`}
                  checked={row.on}
                  onCheckedChange={(on) => toggle(row.screen, on)}
                  ref={row.screen === "main" ? main.switchRef : undefined}
                />
              </div>
              {row.screen === "main" && <MainOffAsk main={main} />}
              <Problem row={row} error={feed.unknown ? null : feed.error} failed={feed.failed} />
            </li>
          ))}
        </ul>

        <AlertRow />

        <StageMessage />

        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="flex-1"
            onClick={() => identifyScreens()}
          >
            <MonitorIcon />
            {left > 0 ? `Showing numbers · ${left}s` : "Identify screens"}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="flex-1"
            onClick={() => setUpScreen(firstProblem(rows))}
          >
            <SettingsIcon />
            Set up screens
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function AlertRow() {
  const look = useAlerts((s) => s.look)
  const keys = useAriaKeys("openAlert")
  const label = useKeyLabel("openAlert")
  return (
    <button
      type="button"
      aria-keyshortcuts={keys}
      onClick={() => useUiStore.getState().openAlert()}
      className="flex items-center gap-3 rounded-md bg-control p-3 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus"
    >
      <AlertThumb look={look} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-semibold text-text">Alert the room</span>
        <span className="truncate text-compact text-text-2">Words over whatever is on</span>
      </span>
      {label && <Kbd className="bg-inset">{label}</Kbd>}
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-text-3" />
    </button>
  )
}

/** What went wrong with a screen, and the one way to deal with it. */
function Problem({
  row,
  error,
  failed,
}: {
  row: ScreenRow
  error: string | null
  failed?: "start" | "stop"
}) {
  if (!row.problem) return null
  if (row.screen === "ndi" && error && failed === "stop") {
    return (
      <div className="flex flex-col items-start gap-2 rounded-md bg-inset p-3">
        <p className="text-compact text-text-2">
          NDI couldn&apos;t stop, so it may still be sending: {ndiErrorText(error)}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            // The note goes once the stop is asked for, so focus moves to the switch first.
            document
              .querySelector<HTMLElement>('[role="switch"][aria-labelledby="menu-ndi"]')
              ?.focus()
            void applyNdiOutput("audience")
          }}
        >
          <RotateCcwIcon />
          Try stopping again
        </Button>
      </div>
    )
  }
  if (row.screen === "ndi") {
    return (
      <div className="flex flex-col items-start gap-2 rounded-md bg-inset p-3">
        <p className="text-compact text-text-2">
          {error
            ? `NDI couldn't start: ${ndiErrorText(error)}`
            : "Hark can't tell whether NDI is still sending."}
        </p>
        <Button variant="secondary" size="sm" onClick={() => setUpScreen("ndi")}>
          Set up NDI
        </Button>
      </div>
    )
  }
  const name = row.lost ?? SCREEN_NAMES[row.screen]
  const place = PLACE[row.screen]
  const text =
    row.lostWhy === "unconfirmed"
      ? `${name} is connected, but Hark couldn't confirm the ${place} is showing on it.`
      : row.lostWhy === "unsure"
        ? `One of the two ${name} displays went, and Hark can't tell which. Check both, then choose the screen again.`
        : `${name} went away. Check the cable at the laptop and at the ${place}. The switch stays on, and the picture comes back by itself when it returns.`
  return (
    <div className="flex flex-col items-start gap-2 rounded-md bg-inset p-3">
      <p className="text-compact text-text-2">{text}</p>
      <div className="flex flex-wrap gap-2">
        {row.lostWhy === "unconfirmed" && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => retryScreen(row.screen === "main" ? "live" : "stage")}
          >
            <RotateCcwIcon />
            Try again
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={() => setUpScreen(row.screen)}>
          Choose another display
        </Button>
      </div>
    </div>
  )
}

/** A line to the stage that goes out on Enter, so half a sentence never reaches the preacher. */
function StageMessage() {
  const message = useStageStore((s) => s.message)
  // A lost stage display can't show it either, so it counts as off here.
  const stageOpen = useOutputStore((s) => s.stageOpen)
  const stageLost = useIsland((s) => !!s.screenLost?.screens.some((l) => l.screen === "stage"))
  const stageShows = stageOpen && !stageLost
  const [draft, setDraft] = useState(message)
  const sent = draft.trim() === message
  const helper =
    message === ""
      ? "Press Enter to send it to the stage."
      : !sent
        ? "Press Enter to send the change."
        : stageShows
          ? "Sent to the stage screen. Press Enter to send a change."
          : "Saved. The stage shows it when the stage screen is on."
  return (
    <div className="flex flex-col gap-2">
      <FieldLabel htmlFor="screens-menu-message">Message to the stage</FieldLabel>
      <div className="flex gap-2">
        <Input
          id="screens-menu-message"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return
            e.preventDefault()
            useStageStore.getState().setMessage(draft.trim())
          }}
          placeholder="Type a message, like Wrap up in 2 min"
        />
        {message !== "" && (
          <Button
            variant="secondary"
            className="h-10"
            onClick={() => {
              // The button goes with the message, so focus moves to the box first.
              document.getElementById("screens-menu-message")?.focus()
              useStageStore.getState().setMessage("")
              setDraft("")
            }}
          >
            <XIcon />
            Clear
          </Button>
        )}
      </div>
      <p className="text-compact text-text-3">{helper}</p>
    </div>
  )
}
