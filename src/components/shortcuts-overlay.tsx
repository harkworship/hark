import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { useShortcuts } from "@/lib/hotkeys-live"
import { useUiStore } from "@/stores"

export function ShortcutsOverlay() {
  const open = useUiStore((s) => s.helpOpen)
  const setOpen = useUiStore((s) => s.setHelpOpen)
  const shortcuts = useShortcuts()

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Double-click any Preview item to show it on screen.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {shortcuts.map(({ label, keys, also }) => (
            <div key={label} className="flex items-center justify-between gap-4">
              <span className="text-xs text-text-2">{label}</span>
              <kbd className="shrink-0 rounded border border-hairline bg-control px-1.5 py-0.5 text-2xs font-medium">
                {also ? `${keys} or ${also}` : keys}
              </kbd>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
