import { useState, useCallback, useRef, type KeyboardEvent, type ReactNode } from "react"
import { outputs } from "@/engine"
import { island, useIsland } from "@/engine/island"
import { displayKey, matchDisplay, pickScreen } from "@/engine/screen-watch"
import { availableMonitors, type Monitor } from "@tauri-apps/api/window"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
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
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { isHardwareId, type Display, type Screen } from "@/lib/screens"
import { screenFitNote } from "@/lib/screen-geometry"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { useStageStore } from "@/lib/stage-sync"
import { useSettingsStore } from "@/stores/settings-store"
import { TransitionFields } from "@/components/broadcast/transition-fields"
import { TYPE_OPTIONS, transitionLabel } from "@/lib/transition"
import {
  DisplayPicker,
  FitPreview,
  MainPreview,
  NdiPreview,
  ScreenColumn,
  StagePicture,
} from "@/components/broadcast/screens-parts"
import {
  NdiNameField,
  NdiPictureFields,
  NdiStatus,
  NdiStatusLine,
  NdiTrouble,
} from "@/components/settings/ndi-section"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { NdiCredit } from "@/components/broadcast/ndi-credit"
import { useFitScale } from "@/lib/use-fit-scale"
import { FieldLabel, Field } from "@/components/settings/parts"
import { ScanIcon, CheckIcon, InfoIcon, PaletteIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { useNdiFeeds } from "@/stores/ndi-store"
import type { TransitionType } from "@/types/transition"
import type { ScreensTab } from "@/stores/ui-store"

/** The columns, left to right. */
const MAIN = 0
const STAGE = 1
const NDI = 2

/**
 * The Screens window: Main screen, Stage screen and NDI stream side by side.
 * Each column has its preview, a switch, the display it is on and its
 * settings. The fullscreen windows are driven by the Rust backend.
 * `children` is the button that opens it. Focus goes back to it on close.
 */
export function BroadcastSettings({
  open,
  onOpenChange,
  children,
  tab = "themes",
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The button that opens it. Focus goes back to it on close. */
  children?: ReactNode
  /** The column it opens on. The content unmounts while closed, so each open reads it. */
  tab?: ScreensTab
}) {
  const [monitors, setMonitors] = useState<Monitor[]>([])
  // The Program panel shares this, so both agree on the monitor and open state.
  const monitorIndex = useOutputStore((s) => s.monitorIndex)
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const stageMonitorIndex = useOutputStore((s) => s.stageMonitorIndex)
  const monitor = useOutputStore((s) => s.monitor)
  const stageMonitor = useOutputStore((s) => s.stageMonitor)
  const stageOpen = useOutputStore((s) => s.stageOpen)
  // A lost display shows as not found, not as the display that took its
  // place in the list, so picking any display moves the screen there.
  const lost = useIsland((s) => s.screenLost)
  const liveLost = lost?.screens.find((l) => l.screen === "live")?.name ?? null
  const stageLost = lost?.screens.find((l) => l.screen === "stage")?.name ?? null

  // The column with the white edge. It starts on the one the caller asked
  // for, or on a lost screen, and the arrow keys and focus move it.
  const [selected, setSelected] = useState(() =>
    tab === "ndi" ? NDI : stageLost && !liveLost ? STAGE : MAIN,
  )
  const body = useRef<HTMLDivElement>(null)
  const ndiOn = useNdiOutput("audience").cfg.enabled
  const ndiSending = useNdiFeeds((s) => s.audience.on)

  const scan = useRef(0)
  const fetchMonitors = useCallback(async () => {
    const request = ++scan.current
    try {
      const list = await availableMonitors()
      if (request === scan.current) setMonitors(list)
    } catch {
      if (request === scan.current) setMonitors([])
    }
  }, [])
  const lookAgain = useCallback(() => {
    void fetchMonitors()
    outputs.refresh()
  }, [fetchMonitors])

  // The content only exists while the dialog is open, so each opening reads
  // the displays again. Radix can call the ref again for the same element, so
  // only a new element counts as an opening.
  // A smaller window shows the whole window shrunk, with room around it,
  // instead of stretching it edge to edge.
  const fitScale = useFitScale()
  const openedFor = useRef<HTMLElement | null>(null)
  const onOpened = useCallback(
    (el: HTMLElement | null) => {
      const unfit = fitScale(el)
      if (el && el !== openedFor.current) {
        openedFor.current = el
        lookAgain()
      }
      return unfit
    },
    [lookAgain, fitScale],
  )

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
      ? display.name && !isHardwareId(display.name)
        ? display.name
        : "Chosen display"
      : null)

  // The watch keeps a moved display's new place, and the list it was found in
  // is newer than this one. A lost display that comes back is in the watch's
  // list but not in this one. Read the list again so both agree.
  const followChoice = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return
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
    },
    [fetchMonitors],
  )

  // The pick is by display, not by place in the list, which can change while
  // the menu is open. The list is fetched again after every pick, so the
  // chosen index is read against the list it came from.
  const pick = (screen: Screen, key: string) =>
    void pickScreen(screen, key).finally(() => void fetchMonitors())

  /** Left and right move between the screens, unless they belong to a field or a list. */
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const inField = (e.target as HTMLElement).closest(
      'input, textarea, [role="listbox"], [role="menu"], [role="slider"], [data-slot="popover-content"]',
    )
    if (inField) return
    e.preventDefault()
    const to = Math.min(NDI, Math.max(MAIN, selected + (e.key === "ArrowRight" ? 1 : -1)))
    setSelected(to)
    body.current?.querySelector<HTMLElement>(`[data-screen="${to}"] [role="switch"]`)?.focus()
  }

  const single = monitors.length === 1
  const main = displayAt(monitor, monitorIndex, liveLost)
  const stage = displayAt(stageMonitor, stageMonitorIndex, stageLost)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent
        ref={onOpened}
        onKeyDown={onKeyDown}
        showCloseButton={false}
        className="flex max-h-[calc(100vh-1rem)] w-[min(1040px,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl bg-surface p-0 sm:max-w-none"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-card-edge px-6 py-3 short:py-2 tight:py-1.5">
          <DialogTitle className="flex-1 text-[22px]">Screens</DialogTitle>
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
              <FitPreview display={main?.size} />
            </PopoverContent>
          </Popover>
          <DialogClose asChild>
            <Button variant="outline" size="icon" className="short:size-9">
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogClose>
        </header>

        <div
          ref={body}
          className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-5 short:gap-3 short:py-3.5 tight:gap-2.5 tight:py-3"
        >
          <DialogDescription className="text-sm text-text-2">
            {screenFitNote(main?.size) ??
              "Choose a display for each screen and check the picture before the service."}
          </DialogDescription>

          <div ref={followChoice} className="flex items-stretch gap-3">
            <ScreenColumn
              index={MAIN}
              selected={selected === MAIN}
              onSelect={() => setSelected(MAIN)}
              titleId="screens-main"
              number={1}
              name="Main screen"
              preview={<MainPreview open={outputOpen} size={main?.size} />}
              toggle={
                <Switch
                  aria-labelledby="screens-main"
                  checked={outputOpen}
                  disabled={!outputOpen && monitors.length === 0}
                  onCheckedChange={() => void outputs.toggle("live")}
                />
              }
              sub={
                <DisplayPicker
                  screen="Main screen"
                  monitors={monitors}
                  value={main ? displayKey(main) : ""}
                  missing={missing(monitor, liveLost)}
                  onPick={(key) => pick("live", key)}
                  onLookAgain={lookAgain}
                />
              }
            >
              <MainSettings />
            </ScreenColumn>

            <ScreenColumn
              index={STAGE}
              selected={selected === STAGE}
              onSelect={() => setSelected(STAGE)}
              titleId="screens-stage"
              number={2}
              name="Stage screen"
              preview={<StagePicture open={stageOpen} size={stage?.size} />}
              toggle={
                <Switch
                  aria-labelledby="screens-stage"
                  checked={stageOpen}
                  disabled={!stageOpen && monitors.length === 0}
                  onCheckedChange={() => void outputs.toggle("stage")}
                />
              }
              sub={
                <DisplayPicker
                  screen="Stage screen"
                  monitors={monitors}
                  value={stage ? displayKey(stage) : ""}
                  missing={missing(stageMonitor, stageLost)}
                  onPick={(key) => pick("stage", key)}
                  onLookAgain={lookAgain}
                />
              }
            >
              <StageSettings />
            </ScreenColumn>

            <ScreenColumn
              index={NDI}
              selected={selected === NDI}
              onSelect={() => setSelected(NDI)}
              titleId="screens-ndi"
              name="NDI stream"
              preview={<NdiPreview sending={ndiSending} />}
              toggle={<NdiSwitch id="audience" labelledBy="screens-ndi" />}
              sub={<NdiStatusLine id="audience" compact />}
            >
              <NdiSettings on={ndiOn} />
            </ScreenColumn>
          </div>

          {single ? (
            <div className="flex items-center gap-3 rounded-md bg-inset px-4 py-3 short:py-2">
              <InfoIcon className="size-6 shrink-0 text-text-2" aria-hidden />
              <p className="flex-1 text-compact leading-5 text-text-2">
                Only this computer&apos;s screen is connected. Plug in a projector or TV, then
                choose Look again. You can still turn Main on here: it covers Hark until you press
                Esc.
              </p>
              <Button variant="secondary" size="sm" className="h-10" onClick={lookAgain}>
                Look again
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <InfoIcon className="size-6 shrink-0 text-text-2" aria-hidden />
              <p className="text-compact leading-5 text-text-2">
                Screen missing? Check the cable, then open the list under the screen name and choose
                Look for screens again.
              </p>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-card-edge px-6 py-3 short:py-2 tight:py-1.5">
          <div className="flex min-w-0 flex-1 flex-col gap-1 short:gap-0.5">
            <p className="text-sm text-text-2">Changes apply straight away.</p>
            <p className="text-compact text-text-2">
              <b className="font-semibold text-text">Esc</b> Close{" · "}
              <b className="font-semibold text-text">{"←→"}</b> Choose screen
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              onOpenChange(false)
              useBroadcastStore.getState().setDesignerOpen(true)
            }}
          >
            <PaletteIcon />
            Themes
          </Button>
          <DialogClose asChild>
            <Button>
              <CheckIcon />
              Done
            </Button>
          </DialogClose>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

/** The on and off switch of an NDI output, as the old NDI tab had it. */
function NdiSwitch({
  id,
  labelledBy,
  label,
}: {
  id: "audience" | "stage"
  labelledBy?: string
  label?: string
}) {
  const { cfg, toggle } = useNdiOutput(id)
  return (
    <Switch
      aria-labelledby={labelledBy}
      aria-label={label}
      checked={cfg.enabled}
      onCheckedChange={toggle}
    />
  )
}

/** Main: the default theme for each kind, and the transition for media and slides. */
function MainSettings() {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const defaultTransition = useSettingsStore((s) => s.defaultTransition)
  const setTransition = (patch: Partial<typeof defaultTransition>) =>
    useSettingsStore.getState().setDefaultTransition({
      ...useSettingsStore.getState().defaultTransition,
      ...patch,
    })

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
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field id="screens-scripture-theme" label="Scripture theme">
          {themePicker("screens-scripture-theme", scriptureThemeId, "scripture")}
        </Field>
        <Field id="screens-song-theme" label="Song theme">
          {themePicker("screens-song-theme", songThemeId, "song")}
        </Field>
      </div>
      <div className="flex min-w-0 flex-col gap-2 short:gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor="screens-transition">Transition for media and slides</FieldLabel>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="xs" className="-my-1">
                More
                <span className="sr-only"> transition settings</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80">
              <TransitionFields hideType value={defaultTransition} onChange={setTransition} />
              <p className="text-2xs leading-relaxed text-text-3">
                Used for media and presentations without their own. Scripture &amp; song transitions
                live in each theme&apos;s Motion tab.
              </p>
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
      </div>
    </>
  )
}

/** Stage: the message the stage display shows large while it is set. */
function StageSettings() {
  const message = useStageStore((s) => s.message)
  return (
    <div className="flex flex-col gap-2 short:gap-1.5">
      <FieldLabel htmlFor="screens-stage-message">Message to the stage</FieldLabel>
      <div className="flex gap-2">
        <Input
          id="screens-stage-message"
          value={message}
          onChange={(e) => useStageStore.getState().setMessage(e.target.value)}
          placeholder="Type a message, like Wrap up in 2 min"
        />
        {message && (
          <Button
            variant="secondary"
            className="h-10"
            onClick={() => useStageStore.getState().setMessage("")}
          >
            Clear
          </Button>
        )}
      </div>
      <p className="text-2xs text-text-3">Shown prominently on the stage display while set.</p>
    </div>
  )
}

/**
 * NDI: the main picture's source name, and the stage display as a second
 * source. The picture size, frame rate and background of both are in More.
 */
function NdiSettings({ on }: { on: boolean }) {
  const stageFeed = useNdiFeeds((s) => s.stage)
  const stageTrouble = !!stageFeed.error || stageFeed.unknown
  const stageOn = useNdiOutput("stage").cfg.enabled
  // The stage feed is a second source most churches never turn on, so it
  // lives in More with the picture settings. More says when it is on or in
  // trouble, so it is never on unseen.
  const more = (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" className="-my-1 shrink-0">
          {stageTrouble && <TriangleAlertIcon className="text-warning" aria-hidden />}
          {stageOn && !stageTrouble && (
            <span aria-hidden className="size-1.5 rounded-full bg-action" />
          )}
          More
          <span className="sr-only"> NDI settings{stageOn ? ", stage display on" : ""}</span>
        </Button>
      </PopoverTrigger>
      {/* Beside the column, not under it, so it can slide up or down to fit a
          short window instead of running off the top. */}
      <PopoverContent
        side="left"
        align="start"
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-[420px] max-w-[90vw] overflow-y-auto"
      >
        <p className="text-sm font-semibold text-text">Main screen picture</p>
        <div className="grid grid-cols-2 gap-3">
          <NdiPictureFields id="audience" />
        </div>
        <p className="text-2xs text-text-3">Choose See-through to key it over camera video.</p>
        <hr className="border-card-edge" />
        <div className="flex items-center justify-between gap-3">
          <span id="screens-ndi-stage" className="text-sm font-semibold text-text">
            Also send the stage display
          </span>
          <NdiSwitch id="stage" labelledBy="screens-ndi-stage" />
        </div>
        <NdiStatus id="stage" compact className="gap-1.5" />
        <div className="grid grid-cols-2 gap-3">
          <NdiNameField id="stage" />
          <NdiPictureFields id="stage" />
        </div>
        <NdiCredit className="text-2xs text-text-3" />
      </PopoverContent>
    </Popover>
  )
  return (
    <>
      <NdiTrouble id="audience" className="gap-1.5 short:gap-1" />
      <NdiNameField id="audience" label="Name on the network" action={more} />
      <p className="text-compact text-text-2">
        {on ? "Sending verses and lyrics" : "Turn on to send verses and lyrics"} to OBS or vMix.
        Slides and video are not sent.
      </p>
    </>
  )
}
