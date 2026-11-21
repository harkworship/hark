import { Dialog as DialogPrimitive } from "radix-ui"
import { useBroadcastStore } from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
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
 * The Presentation theme designer. The theme designer loads it on demand, so
 * the Studio opens without it. Scripture and Song themes use the Studio.
 */
export function ClassicThemeDesigner({
  onCloseAutoFocus,
}: {
  onCloseAutoFocus?: (e: Event) => void
}) {
  const isDesignerOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const designerTab = useBroadcastStore((s) => s.designerTab)

  // Closing the modal also discards the presentation theme draft.
  const handleOpenChange = (open: boolean) => {
    useBroadcastStore.getState().setDesignerOpen(open)
    if (!open) usePresentationStore.getState().closeThemeDesigner()
  }

  return (
    <DialogPrimitive.Root open={isDesignerOpen} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />

        <DialogPrimitive.Content
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground outline-none"
          aria-describedby={undefined}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogPrimitive.Title className="sr-only">Theme Designer</DialogPrimitive.Title>
          <DialogNotices className={FLOATING_NOTICES} />

          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
            <span className="text-xl font-semibold text-foreground">Theme Designer</span>

            <div className="ml-2 flex items-center gap-1 rounded-md border border-border p-0.5">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  aria-pressed={designerTab === t.id}
                  onClick={() => openTab(t.id)}
                  className={cn(
                    "rounded px-3 py-1 text-sm font-medium transition-colors",
                    designerTab === t.id
                      ? "bg-sel text-sel-text"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1" />

            <Button variant="ghost" onClick={() => handleOpenChange(false)}>
              <XIcon strokeWidth={2} />
              Close
            </Button>
          </div>

          <PresentationThemeDesigner />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
