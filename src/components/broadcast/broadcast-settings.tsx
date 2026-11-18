import { useState, useEffect, useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { availableMonitors, type Monitor } from "@tauri-apps/api/window"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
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

/**
 * Broadcast / live-output configuration.
 *
 * Single clean output path: pick a theme + target monitor and open the
 * fullscreen live-output window (the `live-output` config window driven by the
 * Rust source of truth). NDI / alternate outputs were removed here — they were
 * built on the old `broadcast-output.html` window that this flow replaced, and
 * will return wired to the new architecture.
 */
export function BroadcastSettings({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const defaultTransition = useSettingsStore((s) => s.defaultTransition)

  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [refreshing, setRefreshing] = useState(false)
  // Shared with the Program panel so the chosen monitor + open state stay in sync.
  const monitorIndex = useOutputStore((s) => s.monitorIndex)
  const setMonitorIndex = useOutputStore((s) => s.setMonitorIndex)
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const setOutputOpen = useOutputStore((s) => s.setOutputOpen)
  const stageMonitorIndex = useOutputStore((s) => s.stageMonitorIndex)
  const setStageMonitorIndex = useOutputStore((s) => s.setStageMonitorIndex)
  const stageOpen = useOutputStore((s) => s.stageOpen)
  const setStageOpen = useOutputStore((s) => s.setStageOpen)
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

  useEffect(() => {
    if (!open) return
    fetchMonitors()
    void invoke<boolean>("live_output_is_open")
      .then(setOutputOpen)
      .catch(() => {})
    void invoke<boolean>("stage_display_is_open")
      .then(setStageOpen)
      .catch(() => {})
  }, [open, fetchMonitors, setOutputOpen, setStageOpen])

  const toggleOutput = useCallback(async () => {
    try {
      if (outputOpen) {
        await invoke("hide_live_output")
        setOutputOpen(false)
      } else {
        await invoke("show_live_output", { monitorIndex })
        // The output pulls current state on load, but push once more so it's
        // guaranteed in sync the instant it appears.
        useBroadcastStore.getState().syncProgramToOutput()
        setOutputOpen(true)
      }
    } catch {
      // command unavailable
    }
  }, [outputOpen, monitorIndex, setOutputOpen])

  const toggleStage = useCallback(async () => {
    try {
      if (stageOpen) {
        await invoke("hide_stage_display")
        setStageOpen(false)
      } else {
        await invoke("show_stage_display", { monitorIndex: stageMonitorIndex })
        setStageOpen(true)
      }
    } catch {
      // command unavailable
    }
  }, [stageOpen, stageMonitorIndex, setStageOpen])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px] gap-4 max-h-[85vh] overflow-y-auto" showCloseButton={true}>
        <DialogHeader>
          <DialogTitle>Live output</DialogTitle>
          <DialogDescription>
            Send the live verse to a fullscreen display.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="themes" className="w-full">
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

          <TabsContent value="themes" className="mt-4 space-y-4">
          {/* Default themes per content type (live output picks by what's playing) */}
          <div className="space-y-1.5">
            <label className="text-xs text-muted-foreground">Scripture theme</label>
            <Select
              value={scriptureThemeId}
              onValueChange={(id) => useBroadcastStore.getState().setDefaultTheme("scripture", id)}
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
            <label className="text-xs text-muted-foreground">Song theme</label>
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

          <TabsContent value="motion" className="mt-4 space-y-4">
          {/* Default transition for content without its own (media, presentations) */}
          <div className="space-y-1.5">
            <label className="text-xs text-muted-foreground">Default transition</label>
            <TransitionFields
              value={defaultTransition}
              onChange={(patch) =>
                useSettingsStore
                  .getState()
                  .setDefaultTransition({ ...useSettingsStore.getState().defaultTransition, ...patch })
              }
            />
            <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
              Used for media and presentations without their own. Scripture &amp; song transitions
              live in each theme&apos;s Motion tab.
            </p>
          </div>
          </TabsContent>

          <TabsContent value="output" className="mt-4 space-y-4">
          {/* Target monitor */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs text-muted-foreground">
                Target Monitor
              </label>
              <Button
                variant="ghost"
                size="xs"
                disabled={refreshing}
                onClick={fetchMonitors}
                className="h-5 gap-1 px-1.5 text-[0.625rem] text-muted-foreground"
              >
                <RefreshCwIcon
                  className={cn("size-3", refreshing && "animate-spin")}
                />
                Refresh
              </Button>
            </div>
            <Select
              value={String(monitorIndex)}
              onValueChange={(v) => setMonitorIndex(Number(v))}
              disabled={monitors.length === 0}
            >
              <SelectTrigger className="w-full" disabled={monitors.length === 0}>
                <SelectValue
                  placeholder={
                    monitors.length === 0
                      ? "No monitors detected"
                      : "Select monitor"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {monitors.map((m, i) => (
                  <SelectItem key={i} value={String(i)}>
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

          <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
            Opens a fullscreen window on the selected screen. On a single screen
            it covers this one — press <kbd>Esc</kbd> on it to return.
          </p>

          {/* Stage display (confidence monitor) */}
          <div className="space-y-3 border-t border-border pt-4">
            <p className="text-xs font-medium text-foreground">Stage display</p>
            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground">Stage monitor</label>
              <Select
                value={String(stageMonitorIndex)}
                onValueChange={(v) => setStageMonitorIndex(Number(v))}
                disabled={monitors.length === 0}
              >
                <SelectTrigger className="w-full" disabled={monitors.length === 0}>
                  <SelectValue
                    placeholder={
                      monitors.length === 0 ? "No monitors detected" : "Select monitor"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {monitors.map((m, i) => (
                    <SelectItem key={i} value={String(i)}>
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
              <label className="text-xs text-muted-foreground">Stage message</label>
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
              <p className="text-[0.625rem] text-muted-foreground">
                Shown prominently on the stage display while set.
              </p>
            </div>
          </div>
          </TabsContent>

          <TabsContent value="ndi" className="mt-4">
            <NdiSection />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
