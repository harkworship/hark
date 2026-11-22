import { useRef, useState, type RefObject } from "react"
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
import { changeEdit } from "@/desks/focus"
import { desks, useDesks } from "@/desks/store"
import { useHeldSaid } from "@/desks/use-held-said"
import { useIsland } from "@/engine/island"
import { isKeyboardHome } from "@/engine/keymap"
import { useAriaKeys, useKeyLabel } from "@/lib/hotkeys-live"
import { toggleMode, useMode } from "@/lib/mode"
import { openSettings } from "@/lib/settings-dialog"
import { cn } from "@/lib/utils"
import { isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import markUrl from "@/assets/brand/hark-mark.svg"
import { ARIA_OFF, Island } from "./island"

function today(): string {
  return new Date().toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })
}

/**
 * Writes today's date into its node and checks it once a minute, so a window
 * left open overnight shows the right day. It only touches the node when the
 * day changes.
 */
function bindDate(el: HTMLElement | null) {
  if (!el) return
  const paint = () => {
    const date = today()
    if (el.textContent !== date) el.textContent = date
  }
  paint()
  const timer = setInterval(paint, 60_000)
  return () => clearInterval(timer)
}

/**
 * The top of the main window: the mark and the desk button, the island in the
 * middle, and the screen controls on the right. The island stays centred
 * because both sides take an equal share of what is left. While a desk is
 * being edited the right side holds Blank screen, Add piece and Done.
 */
export function TopBar() {
  const [countdownOpen, setCountdownOpen] = useState(false)
  const editing = useDesks((s) => s.edit !== null)
  const editKeys = useAriaKeys("editDesk")
  const more = useRef<HTMLButtonElement>(null)
  // The countdown and the designer open from a More menu item, which is gone
  // by the time they close, so Radix would drop focus to the page and Enter
  // would take Preview. Focus goes back to More when More had the keys. Opened
  // with the mouse, focus stays on the page, where Space takes, since More
  // would keep Space and Enter for its menu.
  const backToMore = (e: Event) => {
    e.preventDefault()
    if (more.current && isKeyboardHome(more.current)) more.current.focus()
  }

  return (
    <header
      data-slot="top-bar"
      className="grid h-16 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-4 px-4 pt-1.5"
    >
      <div className="flex h-13 min-w-0 items-center gap-3">
        <img src={markUrl} alt="" className="size-10 shrink-0" draggable={false} />
        {/* Below 1366 px the island leaves too little room for the name and
            the Desk button, so only the mark stays. */}
        <div className="min-w-0 leading-tight max-[1365px]:hidden">
          <p className="font-display text-xl leading-6 font-medium text-on-canvas">Hark</p>
          <p
            ref={bindDate}
            className="truncate text-sm leading-[18px] font-semibold text-on-canvas-muted"
          />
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
              aria-keyshortcuts={editKeys}
              data-focus-home
            >
              <CheckIcon />
              Done
            </Button>
          </>
        ) : (
          <>
            <MoreMenu trigger={more} onCountdown={() => setCountdownOpen(true)} />
            <BlankButton />
            <ScreensButton />
            <Button
              variant="secondary"
              size="icon"
              className={ON_CANVAS}
              aria-label="Settings"
              title="Settings"
              data-tour="settings"
              data-focus-home
              data-settings-gear
              onClick={() => openSettings()}
            >
              <SettingsIcon />
            </Button>
          </>
        )}
      </div>

      <SettingsDialog />
      <CountdownDialog
        open={countdownOpen}
        onOpenChange={setCountdownOpen}
        onCloseAutoFocus={backToMore}
      />
      <ThemeDesigner onCloseAutoFocus={backToMore} />
    </header>
  )
}

/**
 * These buttons sit on the canvas, so their edge is drawn to stand out from
 * it: the usual control edge is under 3:1 on the Booth canvas.
 */
const ON_CANVAS = "border-canvas-edge"

/**
 * A button label that gives way to the icon when the window is too narrow for
 * the island and both sides. The labelled buttons need about 350 px, which
 * the island's 720 px slot leaves only from 1536 px up. Screen readers still
 * get the label. The button's leading-icon padding (`has-[>svg:first-child]`)
 * out-ranks plain `p-0`, so it is cleared by the same kind of selector, or the
 * icon sits off centre in the circle.
 */
const NARROW_CIRCLE =
  "max-[1535px]:size-10 max-[1535px]:p-0 max-[1535px]:has-[>svg:first-child]:pl-0"

/**
 * Off, Blank keeps its dark fill and dims only its icon and label. ARIA_OFF's
 * opacity would turn the dark circle into a grey disc on the Light canvas.
 */
const BLANK_OFF = "aria-disabled:text-off aria-disabled:opacity-100"

function Label({ children }: { children: string }) {
  return <span className="max-[1535px]:sr-only">{children}</span>
}

/**
 * Opens the Screens dialog, and focus goes back to it on close. A lost screen
 * marks it amber and opens the Output tab.
 */
function ScreensButton() {
  const screens = useUiStore((s) => s.screens)
  const lost = useIsland((s) => s.screenLost !== null)
  return (
    <BroadcastSettings
      key="screens"
      open={screens !== null}
      tab={screens ?? undefined}
      onOpenChange={(open) =>
        open
          ? useUiStore.getState().openScreens(lost ? "output" : undefined)
          : useUiStore.getState().closeScreens()
      }
    >
      <Button
        variant="secondary"
        className={cn(ON_CANVAS, NARROW_CIRCLE)}
        title={lost ? "Screens: a screen is disconnected" : "Screens"}
        data-tour="screens"
      >
        {lost ? <TriangleAlertIcon className="text-warning" /> : <TvIcon />}
        <Label>Screens</Label>
        {lost && <span className="sr-only">, a screen is disconnected</span>}
      </Button>
    </BroadcastSettings>
  )
}

/** Blank every screen, or bring back what was on them (the B key does the same). */
function BlankButton() {
  const onAir = useBroadcastStore(isOnAir)
  const held = useBroadcastStore(isHeld)
  const blank = !onAir && held
  // The room screen kept a frame across a reload of this window. Blank clears it.
  const retained = useOutputStore(roomShowsRetained)
  // Not disabled: it can empty while it has focus, and a disabled button that
  // has focus would eat the keys the keymap needs.
  const off = !onAir && !held && !retained
  const keys = useAriaKeys("blank")
  const label = useKeyLabel("blank")

  return (
    <Button
      variant="secondary"
      className={cn(ON_CANVAS, NARROW_CIRCLE, ARIA_OFF, BLANK_OFF)}
      aria-pressed={blank}
      aria-keyshortcuts={keys}
      title={blank ? `Bring the screens back (${label})` : `Blank every screen (${label})`}
      aria-disabled={off}
      onClick={() => {
        if (!off) useBroadcastStore.getState().toggleBlack()
      }}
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
  const { hold, release } = useHeldSaid()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" className={NARROW_CIRCLE} title="Add piece" data-add-piece>
          <PlusIcon />
          <Label>Add piece</Label>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 bg-popup" onCloseAutoFocus={release}>
        {ids.length === 0 ? (
          <DropdownMenuItem disabled>Every piece is on this desk</DropdownMenuItem>
        ) : (
          ids.map((id) => (
            <DropdownMenuItem key={id} onSelect={() => hold(() => desks.add(id))}>
              {PIECE_NAME[id]}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Things used once a service: the countdown, the theme designer and the mode. */
function MoreMenu({
  trigger,
  onCountdown,
}: {
  trigger: RefObject<HTMLButtonElement | null>
  onCountdown: () => void
}) {
  const mode = useMode()
  // A countdown held behind Blank screen counts too, so it can be stopped without going back on air.
  const counting = useBroadcastStore(
    (s) => s.programCountdown !== null || s.preBlackCountdown !== null,
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="secondary"
          size="icon"
          aria-label="More"
          className={ON_CANVAS}
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56"
        // Radix puts focus back on More when the menu closes. After a pick with
        // the mouse More would then keep Space and Enter for its menu, so focus
        // stays on the page instead, where Space takes.
        onCloseAutoFocus={(e) => {
          if (!trigger.current || !isKeyboardHome(trigger.current)) e.preventDefault()
        }}
      >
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
