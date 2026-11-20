import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { MOD } from "@/lib/keys"
import { altKey } from "@/desks/model"
import { useUiStore } from "@/stores"

const SHORTCUTS: [string, string][] = [
  ["Space / Enter", "Take Preview to Live"],
  ["Shift+Enter", "Show the verse or song Hark just heard"],
  ["Double-click", "Send anything straight to Live"],
  ["↑ / ↓", "Step the live item's slides (stanzas)"],
  ["← / →", "Previous / next schedule item (cues Preview)"],
  ["Home / End", "First / last slide of the live item"],
  ["PageUp / PageDown", "Step the live slides"],
  ["B", "Black the live screen (toggle)"],
  [`${altKey("1")} to ${altKey("9")}`, "Go to a desk"],
  [altKey("E"), "Edit the desk, or save the edit"],
  ["Esc", "While editing a desk, drop the changes"],
  [`${MOD}K`, "Find a song, a verse, media or slides"],
  ["?", "Show this help"],
]

export function ShortcutsOverlay() {
  const open = useUiStore((s) => s.helpOpen)
  const setOpen = useUiStore((s) => s.setHelpOpen)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Operator controls for running the live output.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k} className="flex items-center justify-between gap-4">
              <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[0.6875rem] font-medium">
                {k}
              </kbd>
              <span className="flex-1 text-right text-xs text-muted-foreground">{d}</span>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
