import { useRef, useState, type ReactNode, type RefObject } from "react"
import {
  CheckIcon,
  CastIcon,
  ChurchIcon,
  EllipsisIcon,
  MonitorOffIcon,
  MoonIcon,
  PaletteIcon,
  PlusIcon,
  RemoveFormattingIcon,
  SettingsIcon,
  SmartphoneIcon,
  SunIcon,
  TimerIcon,
  TimerOffIcon,
} from "lucide-react"
import { BroadcastSettings } from "@/components/broadcast/broadcast-settings"
import { ScreensMenu } from "@/components/broadcast/screens-menu"
import { CountdownDialog } from "@/components/controls/countdown-dialog"
import { DeskButton } from "@/components/desks/desk-menu"
import { ThemeDesigner } from "@/components/lazy"
import { Overlay } from "@/components/overlay"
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
import { screenSummary, useScreenRows } from "@/engine/screen-status"
import { isKeyboardHome } from "@/engine/key-focus"
import { pressClear, toggleLogo } from "@/engine/logo"
import { keysTaken } from "@/lib/close-focus"
import { useAriaKeys, useKeyLabel } from "@/lib/hotkeys-live"
import { toggleMode, useMode } from "@/lib/mode"
import { openSettings, restoreSettingsFocus, useSettingsDialogStore } from "@/lib/settings-dialog"
import { cn } from "@/lib/utils"
import { isCleared, isHeld, isLogoUp, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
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

const useSettingsOpen = () => useSettingsDialogStore((s) => s.isOpen)

/**
 * The top of the main window: the mark and the desk button, the island in the
 * middle, and the screen controls on the right. The island stays centred
 * because both sides take an equal share of what is left, except below 1280 px
 * with the phone remote on. While a desk is
 * being edited the right side holds Blank and Clear, Add piece and Done.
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
      className="mx-4 mt-2 grid h-18 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 max-[1279px]:grid-cols-[minmax(0,1fr)_auto_200px] max-[1279px]:gap-2 max-[1279px]:has-[[data-remote],[data-add-piece]]:grid-cols-[minmax(0,1fr)_auto_252px]"
    >
      <div className="flex min-w-0 items-center gap-5 max-[1439px]:gap-3">
        {/* A long desk name gives way before the date does. */}
        <div className="flex shrink-0 items-center gap-3">
          <img src={markUrl} alt="" className="size-10 shrink-0" draggable={false} />
          {/* Below 1280 px the Main button needs the room, so the mark stands alone. */}
          <div className="min-w-0 max-[1279px]:hidden">
            <p className="truncate font-display text-xl leading-[1.1] font-medium text-on-canvas">
              Hark
            </p>
            <p ref={bindDate} className="truncate text-sm font-semibold text-on-canvas-muted" />
          </div>
        </div>
        <DeskButton />
      </div>

      <Island />

      {/* Below 1280 px five circles only fit closer together, and take more than
          an equal share. The island moves left to match. */}
      <div
        data-slot="bar-side"
        className="flex min-w-0 items-center justify-end gap-2 max-[1279px]:gap-1"
      >
        {editing ? (
          <>
            <CoverButtons />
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
            <RemoteButton />
            <CoverButtons />
            <ScreensButton />
            <Button
              variant="secondary"
              size="icon"
              // Below 1280 px Settings is in More, so the screen buttons stay on the bar.
              className={cn(ON_CANVAS, "max-[1279px]:hidden")}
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

      <Overlay
        name="Settings"
        useOpen={useSettingsOpen}
        close={() => useSettingsDialogStore.getState().closeSettings()}
        onCloseAutoFocus={(e) => {
          if (restoreSettingsFocus()) e.preventDefault()
        }}
      >
        <SettingsDialog />
      </Overlay>
      <Overlay
        name="Countdown setup"
        useOpen={() => countdownOpen}
        close={() => setCountdownOpen(false)}
        onCloseAutoFocus={backToMore}
      >
        <CountdownDialog
          open={countdownOpen}
          onOpenChange={setCountdownOpen}
          onCloseAutoFocus={backToMore}
        />
      </Overlay>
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
 * the island and both sides. The labelled buttons need up to 350 px, which
 * the island's slot leaves from 1440 px up (it is narrower than 752 px below 1540).
 * Remote beside them needs a wider window, and so does editing a desk.
 * `bar-tight` in index.css holds the widths. Screen readers still get the label.
 */
const NARROW_CIRCLE = "bar-tight:size-10 bar-tight:p-0 bar-tight:has-[>svg:first-child]:pl-0"

/**
 * While the phone server runs: a Glacier pill that opens Settings > Remote
 * control, with the number of phones connected. Narrow, it is the icon alone
 * with the count as a small badge on its top corner. It is never red, because
 * it says nothing about what the room sees.
 */
function RemoteButton() {
  const running = useRemoteStore((s) => s.servers.running)
  const phones = useRemoteStore((s) => s.clients.preacher + s.clients.operator)
  if (!running) return null
  return (
    <Button
      variant="secondary"
      className={cn(ON_CANVAS, NARROW_CIRCLE, "relative border-action")}
      data-remote
      title={phones > 0 ? `Remote: ${phones} connected` : "Remote"}
      onClick={() => openSettings("remote")}
    >
      <SmartphoneIcon className="text-action" />
      <Label>Remote</Label>
      {phones > 0 && (
        <span
          className="grid h-5 min-w-5 place-items-center rounded-full bg-action px-1 text-xs font-semibold text-on-action tabular-nums bar-tight:absolute bar-tight:-top-1.5 bar-tight:-right-1.5 bar-tight:h-[18px] bar-tight:min-w-[18px] bar-tight:ring-2 bar-tight:ring-canvas"
          aria-label={`${phones} connected`}
        >
          {phones}
        </span>
      )}
    </Button>
  )
}

/** Off, only the icon and label dim, since the group's dark fill is behind them. */
const COVER_OFF = "aria-disabled:bg-transparent aria-disabled:text-off aria-disabled:opacity-100"

function Label({ children }: { children: string }) {
  return <span className="bar-tight:sr-only">{children}</span>
}

/**
 * Opens the Screens dialog, and focus goes back to it on close. A lost screen
 * marks it amber and opens the Output tab. The icon says it alone, so Blank and
 * Clear keep their words.
 */
function ScreensButton() {
  const screens = useUiStore((s) => s.screens)
  const closeScreens = useUiStore((s) => s.closeScreens)
  const rows = useScreenRows()
  const { problems } = screenSummary(rows)
  const button = useRef<HTMLButtonElement>(null)
  const backToButton = (e: Event) => {
    e.preventDefault()
    if (!keysTaken()) button.current?.focus()
  }
  return (
    <>
      <ScreensMenu onCloseAutoFocus={backToButton}>
        <Button
          ref={button}
          variant="secondary"
          size="icon"
          className={ON_CANVAS}
          title={problems > 0 ? "Screens: a screen needs attention" : "Screens"}
          data-tour="screens"
        >
          <CastIcon />
          <span className="sr-only">Screens</span>
          {problems > 0 && (
            <>
              <span
                aria-hidden
                className="absolute -top-1 -right-1 size-3 rounded-full bg-warning ring-2 ring-canvas"
              />
              <span className="sr-only">, a screen needs attention</span>
            </>
          )}
        </Button>
      </ScreensMenu>
      <Overlay
        name="Screens settings"
        useOpen={() => screens !== null}
        close={closeScreens}
        onCloseAutoFocus={backToButton}
      >
        <BroadcastSettings
          open={screens !== null}
          tab={screens ?? undefined}
          onCloseAutoFocus={backToButton}
          onOpenChange={(open) => {
            if (!open) closeScreens()
          }}
        />
      </Overlay>
    </>
  )
}

/**
 * What covers the item on screen. White is the one in use, and pressing it
 * brings the item back. Only one is ever on: pressing another switches to it.
 */
function CoverButtons() {
  const onAir = useBroadcastStore(isOnAir)
  const held = useBroadcastStore(isHeld)
  const cleared = useBroadcastStore(isCleared)
  const logo = useBroadcastStore(isLogoUp)
  const blank = held && !logo
  // The room screen kept a frame across a reload of this window. Blank clears it.
  const retained = useOutputStore(roomShowsRetained)
  const automatic = useSettingsStore((s) => s.autoTake)
  const { toggleBlack } = useBroadcastStore.getState()

  return (
    <div
      role="group"
      aria-label="Cover the screen"
      className={cn(
        ON_CANVAS,
        "flex h-10 shrink-0 items-center rounded-full border bg-control px-px",
      )}
    >
      <CoverButton
        action="blank"
        label="Blank"
        icon={<MonitorOffIcon />}
        on={blank}
        off={!onAir && !held && !retained && !automatic}
        title={blank ? "Bring the screens back" : "Blank every screen"}
        press={toggleBlack}
      />
      <CoverButton
        action="clear"
        label="Clear"
        icon={<RemoveFormattingIcon />}
        on={cleared}
        off={!onAir && !held}
        title={cleared ? "Bring the words back" : "Clear the words and keep the background"}
        press={pressClear}
      />
      {/* Never off: with no logo it says how to choose one. */}
      <CoverButton
        action="logo"
        label="Logo"
        icon={<ChurchIcon />}
        on={logo}
        off={false}
        title={logo ? "Take the logo down" : "Show your logo"}
        press={() => void toggleLogo()}
      />
    </div>
  )
}

/** One of the group. Its key does the same. */
function CoverButton({
  action,
  label,
  icon,
  on,
  off,
  title,
  press,
}: {
  action: "blank" | "clear" | "logo"
  label: string
  icon: ReactNode
  on: boolean
  /** Nothing to press it for. Not disabled: it can go off while it has focus,
      and a disabled button that has focus would eat the keys the keymap needs. */
  off: boolean
  title: string
  press: () => void
}) {
  const keys = useAriaKeys(action)
  const key = useKeyLabel(action)
  return (
    <Button
      variant={on ? "selected" : "ghost"}
      data-slot={`cover-${action}`}
      className={cn("h-9 px-3 bar-tight:w-9 bar-tight:px-0", ARIA_OFF, COVER_OFF)}
      aria-pressed={on}
      aria-keyshortcuts={keys}
      title={key ? `${title} (${key})` : title}
      aria-disabled={off}
      onClick={() => {
        if (!off) press()
      }}
    >
      <span className="hidden bar-tight:contents">{icon}</span>
      <Label>{label}</Label>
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

/** Things used once a service: the countdown, the theme designer, the mode and, in a narrow window, Settings. */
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
          variant="ghost"
          size="icon"
          aria-label="More"
          data-more
          className="text-on-canvas hover:bg-on-canvas/10 aria-expanded:bg-on-canvas/10"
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
        <DropdownMenuItem className="min-[1280px]:hidden" onSelect={() => openSettings()}>
          <SettingsIcon />
          Settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
