import { Dialog as DialogPrimitive } from "radix-ui"
import { useBroadcastStore } from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import { Button } from "@/components/ui/button"
import { SaveIcon, TrashIcon, XIcon } from "lucide-react"
import { Input } from "@/components/ui/input"
import { ThemeLibrary } from "@/components/broadcast/theme-library"
import { DesignCanvas } from "@/components/broadcast/design-canvas"
import { PropertiesPanel } from "@/components/broadcast/properties-panel"
import { LayersPanel } from "@/components/broadcast/layers-panel"
import { PresentationThemeDesigner } from "@/components/presentation/presentation-theme-designer"
import { cn } from "@/lib/utils"

const TABS = [
  { id: "scripture", label: "Scripture" },
  { id: "song", label: "Song" },
  { id: "presentation", label: "Presentation" },
] as const

/**
 * Leave Presentation for another tab. Scripture and Song open their default
 * theme in the Studio, so the Studio never shows the other kind's draft.
 */
function openTab(tab: (typeof TABS)[number]["id"]) {
  const s = useBroadcastStore.getState()
  if (tab !== "presentation") {
    const id = tab === "song" ? s.songThemeId : s.scriptureThemeId
    const theme = s.themes.find((t) => t.id === id) ?? s.themes[0]
    if (theme) s.startEditing(theme.id)
  }
  s.setDesignerTab(tab)
}

/**
 * The Presentation theme designer, and the older canvas designer behind it.
 * The theme designer loads it on demand, so the Studio opens without fabric
 * and moveable.
 */
export function ClassicThemeDesigner() {
  const isDesignerOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const draftTheme = useBroadcastStore((s) => s.draftTheme)
  const designerTab = useBroadcastStore((s) => s.designerTab)

  const handleDiscard = () => {
    useBroadcastStore.getState().discardDraft()
  }

  const handleSave = () => {
    useBroadcastStore.getState().saveDraft()
  }

  // Closing the modal also discards the presentation theme draft. The broadcast
  // store handles the Scripture and Song draft on its own.
  const handleOpenChange = (open: boolean) => {
    useBroadcastStore.getState().setDesignerOpen(open)
    if (!open) usePresentationStore.getState().closeThemeDesigner()
  }

  const handleClose = () => {
    handleOpenChange(false)
  }

  return (
    <DialogPrimitive.Root open={isDesignerOpen} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />

        <DialogPrimitive.Content
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground outline-none"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">Theme Designer</DialogPrimitive.Title>

          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
            <span className="text-xl font-semibold text-foreground">Theme Designer</span>

            <div className="ml-2 flex items-center gap-1 rounded-md border border-border p-0.5">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  onClick={() => openTab(t.id)}
                  className={cn(
                    "rounded px-3 py-1 text-sm font-medium transition-colors",
                    designerTab === t.id
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {designerTab !== "presentation" && draftTheme && (
              <div className="ml-3 flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Name</span>
                <Input
                  value={draftTheme.name}
                  onChange={(e) =>
                    useBroadcastStore.getState().updateDraft({ name: e.target.value })
                  }
                  placeholder="Theme name"
                  className="h-8 w-56 text-sm"
                />
              </div>
            )}

            <div className="flex-1" />

            {/* Scripture and Song save through the broadcast draft. Presentation has its own buttons. */}
            {designerTab !== "presentation" && (
              <>
                <Button variant="outline" onClick={handleDiscard}>
                  <TrashIcon className="size-4" />
                  Discard
                </Button>
                <Button
                  className="bg-primary text-primary-foreground hover:bg-primary/80"
                  onClick={handleSave}
                >
                  <SaveIcon className="size-4" />
                  Save Theme
                </Button>
              </>
            )}
            <Button variant="ghost" onClick={handleClose}>
              <XIcon strokeWidth={2} />
              Close
            </Button>
          </div>

          {designerTab === "presentation" ? (
            <PresentationThemeDesigner />
          ) : (
            <div
              className="min-h-0 flex-1"
              style={{ display: "grid", gridTemplateColumns: "260px 1fr 320px" }}
            >
              <ThemeLibrary />

              <DesignCanvas />

              <div className="flex min-h-0 flex-col border-l border-border">
                <LayersPanel />
                <div className="min-h-0 flex-1">
                  <PropertiesPanel />
                </div>
              </div>
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
