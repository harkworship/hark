import { useState } from "react"
import {
  CheckIcon,
  EllipsisIcon,
  MonitorIcon,
  MonitorOffIcon,
  MoonIcon,
  PaletteIcon,
  PlusIcon,
  SettingsIcon,
  SunIcon,
  TimerIcon,
  TimerOffIcon,
  TriangleAlertIcon,
  TvIcon,
} from "lucide-react"
import { BroadcastSettings } from "@/components/broadcast/broadcast-settings"
import { CountdownDialog } from "@/components/controls/countdown-dialog"
import { DeskButton } from "@/components/desks/desk-menu"
import { ThemeDesigner } from "@/components/lazy"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { missingPieces, PIECE_NAME } from "@/desks/model"
import { refocusAfterEdit } from "@/desks/focus"
import { desks, useDesks } from "@/desks/store"
import { useIsland } from "@/engine/island"
import { toggleMode, useMode } from "@/lib/mode"
import { openSettings } from "@/lib/settings-dialog"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import markUrl from "@/assets/brand/hark-mark.svg"
import { Island } from "./island"

const today = new Date().toLocaleDateString([], {
  weekday: "short",
  month: "short",
  day: "numeric",
})

/**
 * The top of the main window: the mark and the desk button, the island in the
 * middle, and the screen controls on the right. The island stays centred
 * because both sides take an equal share of what is left. While a desk is
 * being edited the right side holds Blank screen, Add piece and Done.
 */
export function TopBar() {
  const screens = useUiStore((s) => s.screens)
  const [countdownOpen, setCountdownOpen] = useState(false)
  const editing = useDesks((s) => s.edit !== null)

  return (
    <header
      data-slot="top-bar"
      className="grid h-16 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-4 px-4 pt-1.5"
    >
      <div className="flex h-13 min-w-0 items-center gap-3">
        <img src={markUrl} alt="" className="size-8 shrink-0" draggable={false} />
        <div className="min-w-0 leading-tight">
          <p className="font-display text-xl font-semibold text-on-canvas">Hark</p>
          <p className="truncate text-xs font-medium text-on-canvas-muted">{today}</p>
        </div>
        <DeskButton />
      </div>

      <Island />

      <div className="flex h-13 min-w-0 items-center justify-end gap-2">
        {editing ? (
          <>
            <BlankButton />
            <AddPiece />
            <Button
              onClick={() => {
                desks.finishEdit()
                refocusAfterEdit()
              }}
              aria-keyshortcuts="Alt+E"
              data-focus-home
            >
              <CheckIcon />
              Done
            </Button>
          </>
        ) : (
          <>
            <MoreMenu onCountdown={() => setCountdownOpen(true)} />
            <BlankButton />
            <ScreensButton />
            <Button
              variant="secondary"
              size="icon"
              aria-label="Settings"
              title="Settings"
              data-tour="settings"
              data-focus-home
              onClick={() => openSettings()}
            >
              <SettingsIcon />
            </Button>
          </>
        )}
      </div>

      <BroadcastSettings
        open={screens !== null}
        tab={screens ?? undefined}
        onOpenChange={(open) => {
          if (!open) useUiStore.getState().closeScreens()
        }}
      />
      <SettingsDialog />
      <CountdownDialog open={countdownOpen} onOpenChange={setCountdownOpen} />
      <ThemeDesigner />
    </header>
  )
}

/**
 * A button label that gives way to the icon when the window is too narrow for
 * the island and both sides. Screen readers still get it.
 */
const NARROW_CIRCLE = "max-[1439px]:size-10 max-[1439px]:p-0"

function Label({ children }: { children: string }) {
  return <span className="max-[1439px]:sr-only">{children}</span>
}

/** Opens the Screens dialog. A lost screen marks it amber and opens the Output tab. */
function ScreensButton() {
  const lost = useIsland((s) => s.screenLost !== null)
  return (
    <Button
      variant="secondary"
      className={NARROW_CIRCLE}
      title={lost ? "Screens: a screen is disconnected" : "Screens"}
      data-tour="screens"
      onClick={() => useUiStore.getState().openScreens(lost ? "output" : undefined)}
    >
      {lost ? <TriangleAlertIcon className="text-warning" /> : <TvIcon />}
      <Label>Screens</Label>
      {lost && <span className="sr-only">, a screen is disconnected</span>}
    </Button>
  )
}

/** Blank every screen, or bring back what was on them (the B key does the same). */
function BlankButton() {
  const onAir = useBroadcastStore(isOnAir)
  const held = useBroadcastStore(
    (s) => s.preBlackProgram !== null || s.preBlackMedia !== null || s.preBlackSlide !== null,
  )
  const blank = !onAir && held
  // The room screen kept a frame across a reload of this window. Blank clears it.
  const retained = useOutputStore(roomShowsRetained)

  return (
    <Button
      variant="secondary"
      className={NARROW_CIRCLE}
      aria-pressed={blank}
      aria-keyshortcuts="B"
      title={blank ? "Bring the screens back (B)" : "Blank every screen (B)"}
      disabled={!onAir && !held && !retained}
      onClick={() => useBroadcastStore.getState().toggleBlack()}
    >
      {blank ? <MonitorIcon /> : <MonitorOffIcon />}
      <Label>{blank ? "Show screens" : "Blank screen"}</Label>
    </Button>
  )
}

/** The pieces this desk does not have yet. Each goes in the first free spot. */
function AddPiece() {
  const draft = useDesks((s) => s.edit?.draft)
  const ids = draft ? missingPieces(draft) : []

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" className={NARROW_CIRCLE} title="Add piece">
          <PlusIcon />
          <Label>Add piece</Label>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 bg-popover">
        {ids.length === 0 ? (
          <DropdownMenuItem disabled>Every piece is on this desk</DropdownMenuItem>
        ) : (
          ids.map((id) => (
            <DropdownMenuItem key={id} onSelect={() => desks.add(id)}>
              {PIECE_NAME[id]}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Things used once a service: the countdown, the theme designer and the mode. */
function MoreMenu({ onCountdown }: { onCountdown: () => void }) {
  const mode = useMode()
  const counting = useBroadcastStore((s) => s.programCountdown !== null)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="More"
          className="text-on-canvas hover:bg-on-canvas/10 aria-expanded:bg-on-canvas/10"
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem
          onSelect={() => (counting ? useBroadcastStore.getState().stopCountdown() : onCountdown())}
        >
          {counting ? <TimerOffIcon /> : <TimerIcon />}
          {counting ? "Stop the countdown" : "Start a countdown"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => useBroadcastStore.getState().setDesignerOpen(true)}>
          <PaletteIcon />
          Theme designer
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={toggleMode}>
          {mode === "booth" ? <SunIcon /> : <MoonIcon />}
          {mode === "booth" ? "Switch to Light" : "Switch to Booth"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
