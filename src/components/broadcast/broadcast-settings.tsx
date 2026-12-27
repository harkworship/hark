import { useState, type KeyboardEvent, type RefCallback } from "react"
import { outputs } from "@/engine"
import { identifyScreens, useIdentify } from "@/engine/identify"
import { mainSwitch, useMainSwitch } from "@/engine/main-switch"
import {
  SCREEN_NAMES,
  lostStatus,
  screenSummary,
  type ScreenName,
  useScreenRows,
  type ScreenRow,
} from "@/engine/screen-status"
import { type Monitor } from "@tauri-apps/api/window"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useOutputStore } from "@/stores/output-store"
import { MainOffAsk } from "@/components/broadcast/main-off-ask"
import {
  FitPreview,
  MainPreview,
  NdiPreview,
  ScreenThumb,
  StagePicture,
  StatusDot,
} from "@/components/broadcast/screens-parts"
import { describeLook, HARK_LOOK } from "@/lib/alert"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { ndiErrorText } from "@/lib/ndi-status"
import { useFitScale } from "@/lib/use-fit-scale"
import { CheckIcon, MonitorIcon, ScanIcon, Undo2Icon, XIcon } from "lucide-react"
import { useAlerts } from "@/stores/alert-store"
import { useNdiFeeds } from "@/stores/ndi-store"
import { cn } from "@/lib/utils"
import { useUiStore, type ScreensTab } from "@/stores/ui-store"

import { AlertThumb } from "./alert-thumb"
import { AlertsPane } from "./alerts-pane"
import { DisplayField, Looks, NdiFields, TransitionField } from "./screens-fields"
import { useDisplays, type Displays } from "./use-displays"

const TABS: ScreensTab[] = ["main", "stage", "ndi", "alerts"]

const BLURB: Record<ScreenName, string> = {
  main: "The room sees this one.",
  stage: "For the preacher and the band. The room doesn't see it.",
  ndi: "Sends verses and lyrics to OBS, vMix or the stream PC over the network.",
}

/**
 * The Set up screens window: a rail with Main, Stage and NDI, and beside it
 * the picture and the fields of the one chosen. The fullscreen windows are
 * driven by the Rust backend.
 */
export function BroadcastSettings({
  open,
  onOpenChange,
  onCloseAutoFocus,
  tab = "main",
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where focus goes on close: the Screens button. */
  onCloseAutoFocus?: (e: Event) => void
  /** The screen it opens on. The content unmounts while closed, so each open reads it. */
  tab?: ScreensTab
}) {
  // A smaller window shows the whole window shrunk, with room around it,
  // instead of stretching it edge to edge.
  const fitScale = useFitScale()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={fitScale}
        flush
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(e) => {
          // The chosen screen, so the arrows walk the screens at once.
          e.preventDefault()
          document.getElementById(`screens-tab-${tab}`)?.focus()
        }}
        onEscapeKeyDown={(e) => {
          // Esc closes the ask first, and the window on the next press.
          if (mainSwitch.isAsking()) {
            e.preventDefault()
            mainSwitch.keepOn()
          }
        }}
        className="flex h-[700px] max-h-[calc(100vh-1rem)] w-[1160px] max-w-none flex-col rounded-2xl bg-surface sm:max-w-none"
      >
        <Setup initial={tab} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function Setup({ initial, onClose }: { initial: ScreensTab; onClose: () => void }) {
  const [selected, setSelected] = useState<ScreensTab>(initial)
  // A notice or the island can ask an open window for another screen.
  const [asked, setAsked] = useState(initial)
  if (initial !== asked) {
    setAsked(initial)
    setSelected(initial)
  }
  // The store keeps the shown tab, so asking for it again later still counts.
  const choose = (tab: ScreensTab) => {
    setSelected(tab)
    if (useUiStore.getState().screens !== null) useUiStore.getState().openScreens(tab)
  }
  const { attach, displays } = useDisplays()
  const rows = useScreenRows()

  return (
    <>
      <SetupHeader problems={screenSummary(rows).problems} mainSize={displays.main.at?.size} />
      <div className="flex min-h-0 flex-1">
        <ScreensRail rows={rows} selected={selected} onChoose={choose} />
        {selected === "alerts" ? (
          <div
            id="screens-panel"
            role="tabpanel"
            aria-labelledby="screens-tab-alerts"
            className="flex min-w-0 flex-1 flex-col overflow-y-auto p-6"
          >
            <AlertsPane />
          </div>
        ) : (
          <ScreenPane
            selected={selected}
            on={rows.find((r) => r.screen === selected)?.on ?? false}
            attach={attach}
            displays={displays}
            onClose={onClose}
          />
        )}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-card-edge px-6 py-3 short:py-2 tight:py-1.5">
        <p className="min-w-0 flex-1 text-compact text-text-2">
          <b className="font-semibold text-text">Esc</b> Close{" · "}
          {selected === "alerts" ? (
            "Changes save as you make them"
          ) : (
            <>
              <b className="font-semibold text-text">{"↑↓"}</b> Choose screen
            </>
          )}
        </p>
        {selected === "alerts" && (
          <Button variant="ghost" onClick={() => useAlerts.getState().setLook(HARK_LOOK)}>
            <Undo2Icon />
            Put back Hark&apos;s look
          </Button>
        )}
        <DialogClose asChild>
          <Button>
            <CheckIcon />
            Done
          </Button>
        </DialogClose>
      </footer>
    </>
  )
}

function SetupHeader({ problems, mainSize }: { problems: number; mainSize?: Monitor["size"] }) {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-card-edge px-6 py-3 short:py-2 tight:py-1.5">
      <DialogTitle className="flex-1">Set up screens</DialogTitle>
      <DialogDescription className="sr-only">
        Choose what each screen or stream shows and where.
        {problems > 0 ? " A screen needs attention." : ""}
      </DialogDescription>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="secondary" className="h-9">
            <ScanIcon /> Guides
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label="Main screen guides"
          className="w-[520px] max-w-[90vw]"
        >
          <FitPreview display={mainSize} />
        </PopoverContent>
      </Popover>
      <DialogClose asChild>
        <Button variant="outline" size="icon" className="short:size-9">
          <XIcon />
          <span className="sr-only">Close</span>
        </Button>
      </DialogClose>
    </header>
  )
}

/** The screens down the side, each with its state, and the numbers button. */
function ScreensRail({
  rows,
  selected,
  onChoose,
}: {
  rows: ScreenRow[]
  selected: ScreensTab
  onChoose: (screen: ScreensTab) => void
}) {
  const left = useIdentify((s) => s.left)

  /** Up and down walk the rail. The switch turns the chosen screen on or off. */
  const onRailKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const at = TABS.indexOf(selected)
    const to =
      e.key === "ArrowDown"
        ? Math.min(TABS.length - 1, at + 1)
        : e.key === "ArrowUp"
          ? Math.max(0, at - 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? TABS.length - 1
              : null
    if (to === null) return
    e.preventDefault()
    onChoose(TABS[to]!)
    e.currentTarget.querySelector<HTMLElement>(`#screens-tab-${TABS[to]}`)?.focus()
  }

  return (
    <nav className="flex w-[264px] shrink-0 flex-col gap-3 overflow-y-auto border-r border-card-edge p-4">
      <div
        role="tablist"
        aria-orientation="vertical"
        aria-label="Screens"
        onKeyDown={onRailKeyDown}
        className="flex flex-col gap-2"
      >
        {TABS.map((screen) => {
          const r = rows.find((x) => x.screen === screen)
          const on = selected === screen
          return (
            <button
              key={screen}
              id={`screens-tab-${screen}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls="screens-panel"
              tabIndex={on ? 0 : -1}
              onClick={() => onChoose(screen)}
              className={cn(
                "flex flex-col gap-2 rounded-md border p-3 text-left outline-none focus-visible:shadow-focus",
                on
                  ? "border-sel-edge bg-sel text-sel-text"
                  : "border-card-edge bg-inset text-text hover:bg-raised",
              )}
            >
              {r ? <ScreenEntry row={r} selected={on} /> : <AlertsEntry />}
            </button>
          )
        })}
      </div>
      <Button variant="secondary" size="sm" className="mt-auto" onClick={() => identifyScreens()}>
        <MonitorIcon />
        {left > 0 ? `Showing numbers · ${left}s` : "Identify screens"}
      </Button>
    </nav>
  )
}

function ScreenEntry({ row, selected }: { row: ScreenRow; selected: boolean }) {
  return (
    <>
      <ScreenThumb screen={row.screen} problem={row.problem} />
      <span className="text-sm font-semibold">{SCREEN_NAMES[row.screen]}</span>
      <span className="flex items-center gap-1.5 text-compact">
        <StatusDot dot={row.dot} selected={selected} />
        <span className="truncate">{row.status}</span>
      </span>
    </>
  )
}

function AlertsEntry() {
  const look = useAlerts((s) => s.look)
  return (
    <>
      <AlertThumb look={look} />
      <span className="text-sm font-semibold">Alerts</span>
      <span className="truncate text-compact">{describeLook(look)}</span>
    </>
  )
}

/** The chosen screen: its switch, its picture and its fields. */
function ScreenPane({
  selected,
  on,
  attach,
  displays,
  onClose,
}: {
  selected: ScreenName
  on: boolean
  attach: RefCallback<HTMLElement>
  displays: Displays
  onClose: () => void
}) {
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const main = useMainSwitch()
  const ndi = useNdiOutput("audience")
  const toggle = () => {
    if (selected === "main") main.change(!outputOpen)
    else if (selected === "stage") void outputs.toggle("stage")
    else ndi.toggle(!ndi.cfg.enabled)
  }
  return (
    <div
      ref={attach}
      id="screens-panel"
      role="tabpanel"
      aria-labelledby={`screens-tab-${selected}`}
      className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6"
    >
      <div className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3
            id="screens-pane-title"
            className="-mb-1 truncate pb-1 font-display text-[28px] leading-none"
          >
            {SCREEN_NAMES[selected]}
          </h3>
          <p className="text-compact text-text-2">{BLURB[selected]}</p>
        </div>
        <Switch
          aria-labelledby="screens-pane-title"
          checked={on}
          ref={selected === "main" ? main.switchRef : undefined}
          disabled={selected !== "ndi" && !on && displays.monitors.length === 0}
          onCheckedChange={toggle}
        />
      </div>

      {selected === "main" && <MainOffAsk main={main} />}

      {/* It never shrinks below its fields, so with the ask up the pane scrolls. */}
      <div className="flex flex-1 gap-6">
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <ScreenPicture screen={selected} displays={displays} />
        </div>
        <div className="flex w-[352px] shrink-0 flex-col gap-4">
          {selected === "main" && (
            <>
              <DisplayField screen="main" displays={displays} />
              <TransitionField />
            </>
          )}
          {selected === "stage" && (
            <>
              <DisplayField screen="stage" displays={displays} />
              <p className="text-compact text-text-2">
                Send a message to the stage from the Screens menu in the top bar.
              </p>
            </>
          )}
          {selected === "ndi" && <NdiFields />}
        </div>
      </div>

      <hr className="border-card-edge" />
      <Looks screen={selected} onOpenThemes={onClose} />
    </div>
  )
}

function ScreenPicture({ screen, displays }: { screen: ScreenName; displays: Displays }) {
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const stageOpen = useOutputStore((s) => s.stageOpen)
  const feed = useNdiFeeds((s) => s.audience)
  return screen === "main" ? (
    <MainPreview
      open={outputOpen}
      size={displays.main.at?.size}
      trouble={displays.main.lost && lostStatus(displays.main.lost, displays.main.why)}
    />
  ) : screen === "stage" ? (
    <StagePicture open={stageOpen} size={displays.stage.at?.size} />
  ) : (
    <NdiPreview
      sending={feed.on}
      trouble={
        feed.error && !feed.on
          ? { title: "Couldn't start", line: ndiErrorText(feed.error) }
          : undefined
      }
    />
  )
}
