import { ALT } from "@/lib/keys"
import { usePresentationStore } from "@/stores/presentation-store"
import { KEY } from "../keys"
import { HintRow } from "../shell"
import { useFirstSelectedType } from "./hooks"
import { useStudioUi, type SidePanel } from "./studio-ui"

type Hint = [string, string]

const PANEL_HINTS: Partial<Record<SidePanel, Hint[]>> = {
  animate: [
    ["Click", "Choose a preset"],
    ["Esc", "Close"],
  ],
  transition: [
    ["Click", "Choose a transition"],
    ["Esc", "Close"],
  ],
  filters: [
    ["Click", "Apply this look"],
    ["Esc", "Close"],
  ],
  position: [
    ["Shift", "Free resize"],
    [ALT.trim(), "From centre"],
    ["Arrow keys", "Nudge 1 px"],
  ],
}

/** The hint row under the slide: what the keys and mouse do right now. */
function useHints(): Hint[] {
  const crop = useStudioUi((s) => !!s.crop)
  const preview = useStudioUi((s) => !!s.templatePreview)
  const editing = useStudioUi((s) => !!s.editingTextId)
  const menuOpen = useStudioUi((s) => s.menuOpen)
  const panel = useStudioUi((s) => s.panel)
  const picked = usePresentationStore((s) => s.selectedIds.length)
  const firstType = useFirstSelectedType()
  const slideNo = usePresentationStore(
    (s) => (s.draft?.slides.findIndex((x) => x.id === s.activeSlideId) ?? -1) + 1,
  )
  if (menuOpen) return [["Esc", "Close"]]
  if (crop)
    return [
      ["Enter", "Apply crop"],
      ["Esc", "Cancel crop"],
      ["Drag", "Resize from corners"],
    ]
  if (preview)
    return [
      ["Click", `Use on slide ${slideNo}`],
      ["Shift-click", "Add as new slide"],
      ["Esc", "Go back"],
    ]
  if (editing)
    return [
      [KEY.bold, "Bold"],
      [KEY.italic, "Italic"],
      ["Esc", "Stop typing"],
    ]
  if (panel && PANEL_HINTS[panel]) return PANEL_HINTS[panel]
  if (picked > 1)
    return [
      ["Shift-click", "Add to selection"],
      [KEY.group, "Group"],
      ["Esc", "Clear selection"],
    ]
  if (picked === 1)
    return [
      firstType === "text"
        ? ["Double-click", "Edit text"]
        : firstType === "image"
          ? ["Double-click", "Crop photo"]
          : [KEY.duplicate, "Duplicate"],
      ["Arrow keys", "Nudge 1 px"],
      ["Right-click", "More options"],
    ]
  return [
    ["Shift-click", "Add to selection"],
    ["Drag", "Select several"],
    ["Right-click", "More options"],
  ]
}

/** Its own component so a change of hint doesn't re-render the stage. */
export function StageHints() {
  return <HintRow hints={useHints()} />
}
