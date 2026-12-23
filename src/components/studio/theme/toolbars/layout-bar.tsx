import { useId } from "react"
import { Switch } from "@/components/ui/switch"
import { layoutName } from "@/lib/song-style"
import { setIncludeChoruses } from "../actions"
import { useThemeUi } from "../studio-ui"
import { useSong } from "../words"

/** "Editing: verses in all hymns", or with choruses when they follow the verses. */
function scopeLine(withChoruses: boolean): string {
  return withChoruses ? "Editing: verses and choruses in all hymns" : "Editing: verses in all hymns"
}

/** What the layout bar calls a theme that keeps its own text area. */
const OWN_AREA = "Theme's own text area"

/** Over the slide on the Layouts tab: the layout, what an edit changes, and Include choruses. */
export function LayoutBar() {
  const show = useThemeUi((s) => s.mode === "song" && s.tab === "layouts")
  const layout = useSong("layout")
  const chorusLayout = useSong("chorusLayout")
  const ownArea = useSong("ownArea")
  const id = useId()
  if (!show || !layout) return null
  const withChoruses = chorusLayout === null
  return (
    <div
      role="group"
      aria-label="Layout"
      data-studio-keep-text
      className="pointer-events-auto flex h-14 min-w-0 items-center gap-4 rounded-full border border-hairline bg-control py-1.5 pr-4 pl-5 text-text shadow-lifted"
    >
      <span className="flex min-w-0 flex-col leading-5">
        <span className="truncate text-[14px] font-semibold">
          {ownArea ? OWN_AREA : layoutName(layout)}
        </span>
        <span className="truncate text-compact text-text-2" data-testid="layout-scope">
          {scopeLine(withChoruses)}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <Switch id={id} checked={withChoruses} onCheckedChange={setIncludeChoruses} />
        <label htmlFor={id} className="text-[14px]">
          Include choruses
        </label>
      </span>
    </div>
  )
}
