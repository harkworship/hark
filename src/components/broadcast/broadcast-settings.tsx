import { useState, useCallback, useRef, type ReactNode } from "react"
import { outputs } from "@/engine"
import { island, useIsland } from "@/engine/island"
import { displayKey, matchDisplay, pickScreen } from "@/engine/screen-watch"
import { availableMonitors, type Monitor } from "@tauri-apps/api/window"
import {
  DIALOG_BODY,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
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
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Display, Screen } from "@/lib/screens"
import { cn } from "@/lib/utils"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { useStageStore } from "@/lib/stage-sync"
import { useSettingsStore } from "@/stores/settings-store"
import { TransitionFields } from "@/components/broadcast/transition-fields"
import {
  MonitorIcon,
  EyeIcon,
  EyeOffIcon,
  RefreshCwIcon,
  RadioTowerIcon,
  PaletteIcon,
  SparklesIcon,
} from "lucide-react"
import { NdiSection } from "@/components/settings/ndi-section"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { ScreensTab } from "@/stores/ui-store"

/**
 * Live output settings. Pick themes and a target monitor, then open the
 * fullscreen `live-output` window, which the Rust backend drives.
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
  /** The tab it opens on. The content unmounts while closed, so each open reads it. */
  tab?: ScreensTab
}) {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const defaultTransition = useSettingsStore((s) => s.defaultTransition)

  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [refreshing, setRefreshing] = useState(false)
  // The Program panel shares this, so both agree on the monitor and open state.
  const monitorIndex = useOutputStore((s) => s.monitorIndex)
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const stageMonitorIndex = useOutputStore((s) => s.stageMonitorIndex)
  const monitor = useOutputStore((s) => s.monitor)
  const stageMonitor = useOutputStore((s) => s.stageMonitor)
  // A lost display shows as not found, not as the display that took its
  // place in the list, so picking any display moves the screen there.
  const lost = useIsland((s) => s.screenLost)
  const liveLost = lost?.screens.find((l) => l.screen === "live")?.name ?? null
  const stageLost = lost?.screens.find((l) => l.screen === "stage")?.name ?? null
  const stageOpen = useOutputStore((s) => s.stageOpen)
  const stageMessage = useStageStore((s) => s.message)

  const fetchMonitors = useCallback(async () => {
    setRefreshing(true)
    try {
      setMonitors(await availableMonitors())
    } catch {
      setMonitors([])
    } finally {
      setRefreshing(false)
    }
  }, [])

  // The content only exists while the dialog is open, so each opening reads
  // the displays again. Radix can call the ref again for the same element, so
  // only a new element counts as an opening.
  const openedFor = useRef<HTMLElement | null>(null)
  const onOpened = useCallback(
    (el: HTMLElement | null) => {
      if (!el || el === openedFor.current) return
      openedFor.current = el
      void fetchMonitors()
      outputs.refresh()
    },
    [fetchMonitors],
  )

  /**
   * The picker's value: the chosen display's key in the list, or none while it
   * is lost or not in the list. A display with a name of its own that moved
   * or changed size is still found, as Show finds it. Settings saved before
   * the display was kept have only an index, so that is read against the list.
   */
  const keyAt = (display: Display | null, index: number, lostName: string | null) => {
    const m = monitors[display ? matchDisplay(monitors, display) : index]
    return !lostName && m ? displayKey(m) : ""
  }
  /** The name to show as not found: the island's lost one, or a choice that left. */
  const missing = (display: Display | null, lostName: string | null) =>
    lostName ??
    (display && monitors.length > 0 && matchDisplay(monitors, display) === -1
      ? (display.name ?? "Chosen display")
      : null)
  const liveMissing = missing(monitor, liveLost)
  const stageMissing = missing(stageMonitor, stageLost)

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

  const toggleOutput = () => void outputs.toggle("live")
  const toggleStage = () => void outputs.toggle("stage")

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent
        ref={onOpened}
        className="flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-[440px] has-[[data-tab=ndi][data-state=active]]:sm:max-w-[760px] short:max-h-[calc(100vh-1rem)] short:gap-3 tight:py-4"
        showCloseButton={true}
      >
        <DialogHeader>
          <DialogTitle>Live output</DialogTitle>
          <DialogDescription>Send the live verse to a fullscreen display.</DialogDescription>
        </DialogHeader>

        <Tabs defaultValue={tab} className={DIALOG_BODY}>
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="themes" className="gap-1 text-xs">
              <PaletteIcon className="size-3.5" /> Themes
            </TabsTrigger>
            <TabsTrigger value="motion" className="gap-1 text-xs">
              <SparklesIcon className="size-3.5" /> Motion
            </TabsTrigger>
            <TabsTrigger value="output" className="gap-1 text-xs">
              <MonitorIcon className="size-3.5" /> Output
            </TabsTrigger>
            <TabsTrigger value="ndi" className="gap-1 text-xs">
              <RadioTowerIcon className="size-3.5" /> NDI
            </TabsTrigger>
          </TabsList>

          <TabsContent value="themes" className="mt-4 space-y-4 short:mt-3 short:space-y-3">
            {/* One default theme per content type. The live output picks by what's playing. */}
            <div className="space-y-1.5">
              <label className="text-xs text-text-3">Scripture theme</label>
              <Select
                value={scriptureThemeId}
                onValueChange={(id) =>
                  useBroadcastStore.getState().setDefaultTheme("scripture", id)
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {themes.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-text-3">Song theme</label>
              <Select
                value={songThemeId}
                onValueChange={(id) => useBroadcastStore.getState().setDefaultTheme("song", id)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {themes.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </TabsContent>

          <TabsContent value="motion" className="mt-4 space-y-4 short:mt-3 short:space-y-3">
            <div className="space-y-1.5">
              <label className="text-xs text-text-3">Default transition</label>
              <TransitionFields
                value={defaultTransition}
                onChange={(patch) =>
                  useSettingsStore.getState().setDefaultTransition({
                    ...useSettingsStore.getState().defaultTransition,
                    ...patch,
                  })
                }
              />
              <p className="text-2xs leading-relaxed text-text-3">
                Used for media and presentations without their own. Scripture &amp; song transitions
                live in each theme&apos;s Motion tab.
              </p>
            </div>
          </TabsContent>

          <TabsContent
            value="output"
            className="mt-4 space-y-4 short:mt-3 short:space-y-3"
            ref={followChoice}
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs text-text-3">Target Monitor</label>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={refreshing}
                  onClick={fetchMonitors}
                  className="h-5 gap-1 px-1.5 text-2xs text-text-3"
                >
                  <RefreshCwIcon className={cn("size-3", refreshing && "animate-spin")} />
                  Refresh
                </Button>
              </div>
              <Select
                value={keyAt(monitor, monitorIndex, liveLost)}
                onValueChange={(key) => pick("live", key)}
                disabled={monitors.length === 0}
              >
                <SelectTrigger className="w-full" disabled={monitors.length === 0}>
                  <SelectValue
                    placeholder={
                      monitors.length === 0
                        ? "No monitors detected"
                        : liveMissing
                          ? `${liveMissing} not found`
                          : "Select monitor"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {monitors.map((m, i) => (
                    <SelectItem key={i} value={displayKey(m)}>
                      {m.name ?? `Display ${i + 1}`} ({m.size.width}&times;
                      {m.size.height})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              variant={outputOpen ? "secondary" : "outline"}
              size="sm"
              className="w-full gap-1.5"
              disabled={monitors.length === 0}
              onClick={toggleOutput}
            >
              {outputOpen ? (
                <>
                  <EyeOffIcon className="size-3.5" />
                  Hide output
                </>
              ) : (
                <>
                  <EyeIcon className="size-3.5" />
                  Show output
                </>
              )}
            </Button>

            <p className="text-2xs leading-relaxed text-text-3">
              Opens a fullscreen window on the selected screen. On a single screen it covers this
              one. Press <kbd>Esc</kbd> on it to return.
            </p>

            {/* Stage display, the confidence monitor */}
            <div className="space-y-3 border-t border-hairline pt-4">
              <p className="text-xs font-medium text-text">Stage display</p>
              <div className="space-y-1.5">
                <label className="text-xs text-text-3">Stage monitor</label>
                <Select
                  value={keyAt(stageMonitor, stageMonitorIndex, stageLost)}
                  onValueChange={(key) => pick("stage", key)}
                  disabled={monitors.length === 0}
                >
                  <SelectTrigger className="w-full" disabled={monitors.length === 0}>
                    <SelectValue
                      placeholder={
                        monitors.length === 0
                          ? "No monitors detected"
                          : stageMissing
                            ? `${stageMissing} not found`
                            : "Select monitor"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {monitors.map((m, i) => (
                      <SelectItem key={i} value={displayKey(m)}>
                        {m.name ?? `Display ${i + 1}`} ({m.size.width}&times;
                        {m.size.height})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                variant={stageOpen ? "secondary" : "outline"}
                size="sm"
                className="w-full gap-1.5"
                disabled={monitors.length === 0}
                onClick={toggleStage}
              >
                {stageOpen ? (
                  <>
                    <EyeOffIcon className="size-3.5" />
                    Hide stage display
                  </>
                ) : (
                  <>
                    <EyeIcon className="size-3.5" />
                    Show stage display
                  </>
                )}
              </Button>
              <div className="space-y-1.5">
                <label className="text-xs text-text-3">Stage message</label>
                <div className="flex gap-1.5">
                  <Input
                    value={stageMessage}
                    onChange={(e) => useStageStore.getState().setMessage(e.target.value)}
                    placeholder="e.g. Wrap up in 2 minutes"
                    className="h-8 text-xs"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    disabled={!stageMessage}
                    onClick={() => useStageStore.getState().setMessage("")}
                  >
                    Clear
                  </Button>
                </div>
                <p className="text-2xs text-text-3">
                  Shown prominently on the stage display while set.
                </p>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="ndi" data-tab="ndi" className="mt-4">
            <NdiSection />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
