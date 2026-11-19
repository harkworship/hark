import { useRef, useState } from "react"
import {
  CheckIcon,
  EllipsisIcon,
  MonitorIcon,
  MonitorOffIcon,
  MoonIcon,
  PaletteIcon,
  PlusIcon,
  SunIcon,
  TimerIcon,
  TimerOffIcon,
  TvIcon,
} from "lucide-react"
import { BroadcastSettings } from "@/components/broadcast/broadcast-settings"
import { CountdownDialog } from "@/components/controls/countdown-dialog"
import { DeskButton } from "@/components/desks/desk-menu"
import { ThemeDesigner } from "@/components/lazy"
import { SettingsDialog } from "@/components/settings-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { missingPieces, PIECE_NAME } from "@/desks/model"
import { changeEdit } from "@/desks/focus"
import { holdSaid } from "@/desks/said"
import { desks, useDesks } from "@/desks/store"
import { toggleMode, useMode } from "@/lib/mode"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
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
  const [screensOpen, setScreensOpen] = useState(false)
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
            {/* Done and Screens sit in the same place. Their keys keep React
                from turning one into the other, so focus on Done never lands
                on Screens. */}
            <Button
              key="done"
              onClick={() => changeEdit(desks.finishEdit)}
              aria-keyshortcuts="Alt+E"
            >
              <CheckIcon />
              Done
            </Button>
          </>
        ) : (
          <>
            <MoreMenu onCountdown={() => setCountdownOpen(true)} />
            <BlankButton />
            <Button
              key="screens"
              variant="secondary"
              className={NARROW_CIRCLE}
              title="Screens"
              onClick={() => setScreensOpen(true)}
            >
              <TvIcon />
              <Label>Screens</Label>
            </Button>
            <SettingsDialog />
          </>
        )}
      </div>

      <BroadcastSettings open={screensOpen} onOpenChange={setScreensOpen} />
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

/** Blank every screen, or bring back what was on them (the B key does the same). */
function BlankButton() {
  const onAir = useBroadcastStore(isOnAir)
  const held = useBroadcastStore(
    (s) => s.preBlackProgram !== null || s.preBlackMedia !== null || s.preBlackSlide !== null,
  )
  const blank = !onAir && held

  return (
    <Button
      variant="secondary"
      className={NARROW_CIRCLE}
      aria-pressed={blank}
      aria-keyshortcuts="B"
      title={blank ? "Bring the screens back (B)" : "Blank every screen (B)"}
      disabled={!onAir && !held}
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
  // While the menu is open the rest of the window is hidden from screen
  // readers, so "added" would go unheard. The piece goes in on select, and
  // what it says waits until the menu has let go of the window.
  const said = useRef<(() => void) | null>(null)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" className={NARROW_CIRCLE} title="Add piece" data-add-piece>
          <PlusIcon />
          <Label>Add piece</Label>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56 bg-popover"
        onCloseAutoFocus={() => {
          const speak = said.current
          said.current = null
          speak?.()
        }}
      >
        {ids.length === 0 ? (
          <DropdownMenuItem disabled>Every piece is on this desk</DropdownMenuItem>
        ) : (
          ids.map((id) => (
            <DropdownMenuItem
              key={id}
              onSelect={() => (said.current = holdSaid(() => desks.add(id)))}
            >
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
