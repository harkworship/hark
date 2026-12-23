/** The buttons and menus the bars share. */
import { EllipsisIcon } from "lucide-react"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { StudioMenu, StudioPopover, ToolButton, type MenuSpec } from "../../shell"
import { ColourPicker, type ColourStep } from "../../colour-picker"
import { draft, setLayer, themeColours } from "../actions"
import { menuOpen } from "../drawers/menu"
import { shown } from "./folds"

export function ColourButton({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (hex: string, final: ColourStep) => void
}) {
  return (
    <StudioPopover
      label={label}
      className="w-80"
      onOpenChange={menuOpen}
      trigger={
        <ToolButton label={label}>
          <span
            aria-hidden
            className="size-5 rounded-full border border-control-line"
            style={{ background: value }}
          />
        </ToolButton>
      }
    >
      <ColourPicker value={value} onChange={onChange} documentColours={themeColours(draft())} />
    </StudioPopover>
  )
}

/*
 * The bars fit the stage at three widths. Measured in Chromium, the stage is
 * 564px at 1024 x 600 with the drawer or any side panel open (894px with both
 * shut), 820px at 1280 x 800 (1150px shut) and 1460px at 1920 x 1080.
 *
 * - 1200px and wider: every tool shows with its words. The text bar is 855px.
 *   The Scripture row also holds the screen name and the 144px edge guide,
 *   so it needs 1199px with its padding and gaps.
 * - Under 1200px: Position and Effects move into More, buttons with words
 *   show only their icon and keep their name, and the font picker narrows.
 *   The text bar is then 557px. With the 44px edge guide, the row needs 645px.
 * - Under 648px: Align moves into More too and the font picker shows only an
 *   icon. The text bar is then 443px.
 *
 * The Song bar has the stage less 64px, so these points fit it too.
 */

/** Words on a bar button. Under 1200px the button shows only its icon. */
export function Words({ children }: { children: ReactNode }) {
  return <span className="hidden @min-[1200px]/stage:inline">{children}</span>
}

/** Tools that sit in the bar on a wide stage and move into More when it narrows. */
export function Folds({ at, children }: { at: "wide" | "mid"; children: ReactNode }) {
  return (
    <span
      ref={(node) => {
        shown[at] = node
      }}
      data-folds={at}
      className={cn(
        "hidden items-center gap-0.5",
        at === "wide" ? "@min-[1200px]/stage:flex" : "@min-[648px]/stage:flex",
      )}
    >
      {children}
    </span>
  )
}

export function LayerMenu({
  layer,
  extra = [],
  folds,
}: {
  layer: string
  extra?: MenuSpec
  /** The tools folded out of the bar, read when the menu opens. */
  folds?: () => MenuSpec
}) {
  return (
    <StudioMenu
      onOpenChange={menuOpen}
      align="end"
      trigger={<ToolButton label="More options" icon={EllipsisIcon} />}
      spec={() => {
        const locked = !!draft()?.layers?.[layer]?.locked
        const folded = folds?.() ?? []
        return [
          ...folded,
          ...(folded.length ? (["separator"] as MenuSpec) : []),
          ...extra,
          ...(extra.length ? (["separator"] as MenuSpec) : []),
          { label: "Hide", onSelect: () => setLayer(layer, { hidden: true }) },
          {
            label: locked ? "Unlock" : "Lock",
            onSelect: () => setLayer(layer, { locked: !locked }),
          },
        ]
      }}
    />
  )
}
