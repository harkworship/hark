import { useEffect } from "react"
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

export function ThemeDesigner() {
  const isDesignerOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const draftTheme = useBroadcastStore((s) => s.draftTheme)
  const themes = useBroadcastStore((s) => s.themes)
  const designerTab = useBroadcastStore((s) => s.designerTab)

  // Auto-start editing the first theme when opened if nothing is being edited
  useEffect(() => {
    if (isDesignerOpen && !draftTheme && themes.length > 0) {
      useBroadcastStore.getState().startEditing(themes[0].id)
    }
  }, [isDesignerOpen, draftTheme, themes])

  const handleDiscard = () => {
    useBroadcastStore.getState().discardDraft()
  }

  const handleSave = () => {
    useBroadcastStore.getState().saveDraft()
  }

  // Closing the whole modal also discards the presentation theme draft (the
  // Scripture/Song draft lives in the broadcast store and is handled separately).
  const handleOpenChange = (open: boolean) => {
    useBroadcastStore.getState().setDesignerOpen(open)
    if (!open) usePresentationStore.getState().closeThemeDesigner()
  }

  const handleClose = () => {
    handleOpenChange(false)
  }

  return (
    <DialogPrimitive.Root
      open={isDesignerOpen}
      onOpenChange={handleOpenChange}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />

        <DialogPrimitive.Content
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground outline-none"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">
            Theme Designer
          </DialogPrimitive.Title>

          {/* Top bar */}
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4 bg-card">
            <span className="text-xl font-semibold text-foreground">
              Theme Designer
            </span>

            {/* Per-type tabs */}
            <div className="ml-2 flex items-center gap-1 rounded-md border border-border p-0.5">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  onClick={() => useBroadcastStore.getState().setDesignerTab(t.id)}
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

            {/* Editable theme name (Scripture/Song drafts) */}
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

            {/* Scripture/Song use the broadcast draft Save/Discard; Presentation has its own. */}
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

          {/* Body: Scripture/Song share the canvas designer; Presentation has its own. */}
          {designerTab === "presentation" ? (
            <PresentationThemeDesigner />
          ) : (
            <div
              className="min-h-0 flex-1"
              style={{ display: "grid", gridTemplateColumns: "260px 1fr 320px" }}
            >
              {/* Left: Theme Library */}
              <ThemeLibrary />

              {/* Center: Design Canvas */}
              <DesignCanvas />

              {/* Right: Layers + Properties */}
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
