import { useCallback, useRef, useState, type KeyboardEvent } from "react"
import { outputs } from "@/engine"
import { island, useIsland } from "@/engine/island"
import { identifyScreens, useIdentify } from "@/engine/identify"
import { mainSwitch, useMainSwitch } from "@/engine/main-switch"
import { SCREEN_NAMES, screenSummary, useScreenRows, type ScreenRow } from "@/engine/screen-status"
import { displayKey, matchDisplay, pickScreen } from "@/engine/screen-watch"
import { availableMonitors, type Monitor } from "@tauri-apps/api/window"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { Display, Screen } from "@/lib/screens"
import { screenFitNote } from "@/lib/screen-geometry"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { TransitionFields } from "@/components/broadcast/transition-fields"
import { TYPE_OPTIONS, transitionLabel } from "@/lib/transition"
import { MainOffAsk } from "@/components/broadcast/main-off-ask"
import {
  DisplayPicker,
  FitPreview,
  MainPreview,
  NdiPreview,
  ScreenThumb,
  StagePicture,
  StatusDot,
} from "@/components/broadcast/screens-parts"
import {
  NdiNameField,
  NdiPictureFields,
  NdiStatus,
  NdiTrouble,
} from "@/components/settings/ndi-section"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { ndiErrorText } from "@/lib/ndi-status"
import { NdiCredit } from "@/components/broadcast/ndi-credit"
import { useFitScale } from "@/lib/use-fit-scale"
import { FieldLabel, Field } from "@/components/settings/parts"
import {
  CheckIcon,
  InfoIcon,
  MonitorIcon,
  PaletteIcon,
  ScanIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import { useNdiFeeds } from "@/stores/ndi-store"
import { cn } from "@/lib/utils"
import { displayLabel, loadDisplayLabels } from "@/lib/display-labels"
import type { TransitionType } from "@/types/transition"
import { useUiStore, type ScreensTab } from "@/stores/ui-store"

const TABS: ScreensTab[] = ["main", "stage", "ndi"]

const BLURB: Record<ScreensTab, string> = {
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
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(e) => {
          // Esc closes the ask first, and the window on the next press.
          if (mainSwitch.isAsking()) {
            e.preventDefault()
            mainSwitch.keepOn()
          }
        }}
        className="flex h-[700px] max-h-[calc(100vh-1rem)] w-[1160px] max-w-none flex-col gap-0 overflow-hidden rounded-2xl bg-surface p-0 sm:max-w-none"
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
  const [monitors, setMonitors] = useState<Monitor[]>([])
  // The Program panel shares this, so both agree on the monitor and open state.
  const monitorIndex = useOutputStore((s) => s.monitorIndex)
  const stageMonitorIndex = useOutputStore((s) => s.stageMonitorIndex)
  const monitor = useOutputStore((s) => s.monitor)
  const stageMonitor = useOutputStore((s) => s.stageMonitor)
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const stageOpen = useOutputStore((s) => s.stageOpen)
  // A lost display shows as not found, not as the display that took its
  // place in the list, so picking any display moves the screen there.
  const lost = useIsland((s) => s.screenLost)
  const liveLost = lost?.screens.find((l) => l.screen === "live")?.name ?? null
  const stageLost = lost?.screens.find((l) => l.screen === "stage")?.name ?? null

  const rows = useScreenRows()
  const main = useMainSwitch()
  const ndi = useNdiOutput("audience")
  const feed = useNdiFeeds((s) => s.audience)
  const left = useIdentify((s) => s.left)

  const scan = useRef(0)
  const fetchMonitors = useCallback(async () => {
    const request = ++scan.current
    try {
      const [list] = await Promise.all([availableMonitors(), loadDisplayLabels()])
      if (request === scan.current) setMonitors(list)
    } catch {
      if (request === scan.current) setMonitors([])
    }
  }, [])
  const lookAgain = useCallback(() => {
    void fetchMonitors()
    outputs.refresh()
  }, [fetchMonitors])

  /**
   * Match the saved display as Show does. Older settings only have an index.
   * Never let a new display take the place of a lost one.
   */
  const displayAt = (display: Display | null, index: number, lostName: string | null) => {
    const m = monitors[display ? matchDisplay(monitors, display) : index]
    return lostName ? undefined : m
  }
  /** The name to show as not found: the island's lost one, or a choice that left. */
  const missing = (display: Display | null, lostName: string | null) =>
    lostName ??
    (display && monitors.length > 0 && matchDisplay(monitors, display) === -1
      ? displayLabel(display.name, "Chosen display")
      : null)

  // The watch keeps a moved display's new place, and the list it was found in
  // is newer than this one. A lost display that comes back is in the watch's
  // list but not in this one. Read the list again so both agree.
  const followChoice = useCallback(() => {
    const offChoice = useOutputStore.subscribe((s, prev) => {
      if (
        s.monitorIndex !== prev.monitorIndex ||
        s.monitor !== prev.monitor ||
        s.stageMonitorIndex !== prev.stageMonitorIndex ||
        s.stageMonitor !== prev.stageMonitor
      ) {
        void fetchMonitors()
      }
    })
    let lostBefore = island.get().screenLost?.screens
    const offLost = island.subscribe(() => {
      const now = island.get().screenLost?.screens
      if (now === lostBefore) return
      lostBefore = now
      void fetchMonitors()
    })
    return () => {
      offChoice()
      offLost()
    }
  }, [fetchMonitors])

  // The pick is by display, not by place in the list, which can change while
  // the menu is open. The list is fetched again after every pick, so the
  // chosen index is read against the list it came from.
  const pick = (screen: Screen, key: string) =>
    void pickScreen(screen, key).finally(() => void fetchMonitors())

  // The window opens on a fresh list, and keeps it in step after.
  const attach = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return
      lookAgain()
      return followChoice()
    },
    [lookAgain, followChoice],
  )

  const row = (screen: ScreensTab) => rows.find((r) => r.screen === screen) as ScreenRow
  const toggle = (screen: ScreensTab) => {
    if (screen === "main") main.change(!outputOpen)
    else if (screen === "stage") void outputs.toggle("stage")
    else ndi.toggle(!ndi.cfg.enabled)
  }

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
    choose(TABS[to])
    e.currentTarget.querySelector<HTMLElement>(`#screens-tab-${TABS[to]}`)?.focus()
  }

  const single = monitors.length === 1
  const { problems } = screenSummary(rows)
  const current = row(selected)
  const mainDisplay = displayAt(monitor, monitorIndex, liveLost)
  const stageDisplay = displayAt(stageMonitor, stageMonitorIndex, stageLost)

  const display = (screen: "main" | "stage") => {
    const isMain = screen === "main"
    const lostName = isMain ? liveLost : stageLost
    const chosen = isMain ? monitor : stageMonitor
    const at = isMain ? mainDisplay : stageDisplay
    const fit = isMain ? screenFitNote(at?.size) : null
    return (
      <div className="flex flex-col gap-2">
        <FieldLabel htmlFor={`screens-display-${screen}`}>Display</FieldLabel>
        <DisplayPicker
          screen={isMain ? "Main screen" : "Stage screen"}
          monitors={monitors}
          value={at ? displayKey(at) : ""}
          missing={missing(chosen, lostName)}
          onPick={(key) => pick(isMain ? "live" : "stage", key)}
          onLookAgain={lookAgain}
        />
        {missing(chosen, lostName) && (
          <p className="text-compact text-warning">
            Not found. Plug it back in, or pick another display here. Hark puts the picture back
            when it returns.
          </p>
        )}
        {fit && <p className="text-compact text-text-2">{fit}</p>}
        {single && (
          <div className="flex items-start gap-2 rounded-md bg-inset p-3">
            <InfoIcon className="mt-0.5 size-4 shrink-0 text-text-2" aria-hidden />
            <p className="flex-1 text-compact text-text-2">
              Only this computer&apos;s screen is connected. Plug in a projector or TV, then choose
              Look again.
            </p>
            <Button variant="secondary" size="sm" onClick={lookAgain}>
              Look again
            </Button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <header className="flex shrink-0 items-center gap-3 border-b border-card-edge px-6 py-3 short:py-2 tight:py-1.5">
        <DialogTitle className="flex-1 font-display text-[22px]">Set up screens</DialogTitle>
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
            <FitPreview display={mainDisplay?.size} />
          </PopoverContent>
        </Popover>
        <DialogClose asChild>
          <Button variant="outline" size="icon" className="short:size-9">
            <XIcon />
            <span className="sr-only">Close</span>
          </Button>
        </DialogClose>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="flex w-[264px] shrink-0 flex-col gap-3 overflow-y-auto border-r border-card-edge p-4">
          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label="Screens"
            onKeyDown={onRailKeyDown}
            className="flex flex-col gap-2"
          >
            {TABS.map((screen) => {
              const r = row(screen)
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
                  onClick={() => choose(screen)}
                  className={cn(
                    "flex flex-col gap-2 rounded-md border p-3 text-left outline-none focus-visible:shadow-focus",
                    on
                      ? "border-sel-edge bg-sel text-sel-text"
                      : "border-card-edge bg-inset text-text hover:bg-raised",
                  )}
                >
                  <ScreenThumb screen={screen} problem={r.problem} />
                  <span className="text-sm font-semibold">{SCREEN_NAMES[screen]}</span>
                  <span className="flex items-center gap-1.5 text-compact">
                    <StatusDot dot={r.dot} selected={on} />
                    <span className="truncate">{r.status}</span>
                  </span>
                </button>
              )
            })}
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="mt-auto"
            onClick={() => identifyScreens()}
          >
            <MonitorIcon />
            {left > 0 ? `Showing numbers · ${left}s` : "Identify screens"}
          </Button>
        </nav>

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
                className="truncate font-display text-[28px] leading-none"
              >
                {SCREEN_NAMES[selected]}
              </h3>
              <p className="text-compact text-text-2">{BLURB[selected]}</p>
            </div>
            <Switch
              aria-labelledby="screens-pane-title"
              checked={current.on}
              ref={selected === "main" ? main.switchRef : undefined}
              disabled={selected !== "ndi" && !current.on && monitors.length === 0}
              onCheckedChange={() => toggle(selected)}
            />
          </div>

          {selected === "main" && <MainOffAsk main={main} />}

          <div className="flex min-h-0 flex-1 gap-6">
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              {selected === "main" ? (
                <MainPreview open={outputOpen} size={mainDisplay?.size} waitingFor={liveLost} />
              ) : selected === "stage" ? (
                <StagePicture open={stageOpen} size={stageDisplay?.size} />
              ) : (
                <NdiPreview
                  sending={feed.on}
                  trouble={
                    feed.error && !feed.on
                      ? { title: "Couldn't start", line: ndiErrorText(feed.error) }
                      : undefined
                  }
                />
              )}
            </div>
            <div className="flex w-[352px] shrink-0 flex-col gap-4">
              {selected === "main" && (
                <>
                  {display("main")}
                  <TransitionField />
                </>
              )}
              {selected === "stage" && (
                <>
                  {display("stage")}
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
      </div>

      <footer className="flex shrink-0 items-center gap-2 border-t border-card-edge px-6 py-3 short:py-2 tight:py-1.5">
        <p className="min-w-0 flex-1 text-compact text-text-2">
          <b className="font-semibold text-text">Esc</b> Close{" · "}
          <b className="font-semibold text-text">{"↑↓"}</b> Choose screen
        </p>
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

/** The theme each kind uses on Main, or what the other screens do with looks. */
function Looks({ screen, onOpenThemes }: { screen: ScreensTab; onOpenThemes: () => void }) {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)

  const themePicker = (id: string, value: string, kind: "scripture" | "song") => (
    <Select
      value={value}
      onValueChange={(v) => useBroadcastStore.getState().setDefaultTheme(kind, v)}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {themes.map((t) => (
          <SelectItem key={t.id} value={t.id}>
            {t.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  return (
    <section className="flex flex-col gap-3" aria-label="Looks">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 className="text-sm font-semibold">Looks</h4>
          <p className="text-compact text-text-2">
            {screen === "main"
              ? "The theme each kind uses on the main screen."
              : screen === "stage"
                ? "The stage has one layout made for reading from the platform. It shows the same words as the main screen."
                : "NDI uses the main screen's looks. Slides and video are not sent. Choose See-through to key the words over the camera."}
          </p>
        </div>
        {screen === "main" && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onOpenThemes()
              useBroadcastStore.getState().setDesignerOpen(true)
            }}
          >
            <PaletteIcon />
            Open Themes
          </Button>
        )}
      </div>
      {screen === "main" && (
        <div className="grid grid-cols-2 gap-3">
          <Field id="screens-scripture-theme" label="Scripture">
            {themePicker("screens-scripture-theme", scriptureThemeId, "scripture")}
          </Field>
          <Field id="screens-song-theme" label="Songs">
            {themePicker("screens-song-theme", songThemeId, "song")}
          </Field>
        </div>
      )}
    </section>
  )
}

/** How video, pictures and slides come onto Main. Scripture and songs use their theme's. */
function TransitionField() {
  const defaultTransition = useSettingsStore((s) => s.defaultTransition)
  const setTransition = (patch: Partial<typeof defaultTransition>) =>
    useSettingsStore.getState().setDefaultTransition({
      ...useSettingsStore.getState().defaultTransition,
      ...patch,
    })
  return (
    <div className="flex min-w-0 flex-col gap-2 short:gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor="screens-transition">
          Video, pictures and slides come in with
        </FieldLabel>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="xs" className="-my-1 shrink-0">
              More
              <span className="sr-only"> transition settings</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <TransitionFields hideType value={defaultTransition} onChange={setTransition} />
          </PopoverContent>
        </Popover>
      </div>
      <Select
        value={defaultTransition.type}
        onValueChange={(v) => setTransition({ type: v as TransitionType })}
      >
        <SelectTrigger id="screens-transition" className="w-full">
          <SelectValue>{transitionLabel(defaultTransition)}</SelectValue>
        </SelectTrigger>
        <SelectContent position="popper">
          {TYPE_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-compact text-text-3">
        Slides with their own transition keep it. Scripture and songs use their theme&apos;s.
      </p>
    </div>
  )
}

/** The on and off switch of the stage NDI feed. */
function StageFeedSwitch() {
  const { cfg, toggle } = useNdiOutput("stage")
  return (
    <Switch aria-labelledby="screens-ndi-stage" checked={cfg.enabled} onCheckedChange={toggle} />
  )
}

/**
 * NDI: the main picture's source name and size, and the stage display as a
 * second source most churches never turn on. That one says when it is on or
 * in trouble, so it is never on unseen.
 */
function NdiFields() {
  const stageFeed = useNdiFeeds((s) => s.stage)
  const stageTrouble = !!stageFeed.error || stageFeed.unknown
  const stageOn = useNdiOutput("stage").cfg.enabled
  return (
    <>
      <NdiTrouble id="audience" className="gap-1.5 short:gap-1" />
      <NdiNameField id="audience" label="Name on the network" />
      <div className="grid grid-cols-2 gap-3">
        <NdiPictureFields id="audience" />
      </div>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="self-start">
            {stageTrouble && <TriangleAlertIcon className="text-warning" aria-hidden />}
            {stageOn && !stageTrouble && (
              <span aria-hidden className="size-1.5 rounded-full bg-action" />
            )}
            Stage display feed
            <span className="sr-only">{stageOn ? ", on" : ""}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          className="max-h-(--radix-popover-content-available-height) w-[420px] max-w-[90vw] overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-3">
            <span id="screens-ndi-stage" className="text-sm font-semibold text-text">
              Also send the stage display
            </span>
            <StageFeedSwitch />
          </div>
          <NdiStatus id="stage" compact className="gap-1.5" />
          <div className="grid grid-cols-2 gap-3">
            <NdiNameField id="stage" />
            <NdiPictureFields id="stage" />
          </div>
        </PopoverContent>
      </Popover>
      <NdiCredit className="text-2xs text-text-3" />
    </>
  )
}
