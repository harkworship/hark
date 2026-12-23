/** The buttons and menus the toolbars share. */
import type { SidePanel } from "../studio-ui"
import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"
import { useStudioUi, studioUi } from "../studio-ui"
import { ToolButton, StudioMenu, BarDivider } from "../../shell"
import type { MenuSpec } from "../../shell"
import { elementMenu } from "../menus"
import { EllipsisIcon } from "lucide-react"
import type { FoldPanel } from "./panels-behind"
import { POSITION, ANIMATE } from "./panels-behind"

// Shared pieces

export function PanelButton({
  panel,
  label,
  icon,
  className,
  children,
}: {
  panel: SidePanel
  label: string
  icon?: LucideIcon
  className?: string
  children?: ReactNode
}) {
  const open = useStudioUi((s) => s.panel === panel)
  return (
    <ToolButton
      label={label}
      icon={icon}
      pressed={open}
      aria-expanded={open}
      className={className}
      onClick={() => studioUi.openPanel(panel)}
    >
      {children}
    </ToolButton>
  )
}

/*
 * The bars fit the stage at three widths. The stage is the space between the
 * rail and the side panel: 564px at the smallest window (1024px) with a panel
 * open, 820px at 1280px, and 1460px at 1920px.
 *
 * - 1200px and wider: every tool shows with its words. The text bar is the
 *   widest at about 930px, and the slide label beside it can take 190px.
 * - Under 1200px: the panels at the end of a bar (Effects, Position, Animate)
 *   move into More, buttons with words show only their icon and keep their
 *   name, and the font picker narrows. The text bar is then about 510px.
 * - Under 640px: the font picker shows only an icon, and the text bar is
 *   about 440px.
 */

/** Words on a bar button. Under 1200px the button shows only its icon. */
export function Words({ children }: { children: ReactNode }) {
  return <span className="hidden @min-[1200px]/stage:inline">{children}</span>
}
/** Makes a button with Words round once its words hide. */
export const ICON_WHEN_NARROW = "@max-[1200px]/stage:w-10 @max-[1200px]/stage:px-0"

/** The folded tools showing in the bar right now, or null under 1200px. */
let shownFolds: HTMLElement | null = null
const folded = () => !shownFolds || shownFolds.getClientRects().length === 0

/** Tools that sit in the bar on a wide stage and move into More under 1200px. */
export function Folds({ children }: { children: ReactNode }) {
  return (
    <span
      ref={(node) => {
        shownFolds = node
      }}
      data-folds
      className="hidden items-center gap-0.5 @min-[1200px]/stage:flex"
    >
      {children}
    </span>
  )
}

export function MoreButton({ fold = [] }: { fold?: FoldPanel[] }) {
  const spec = (): MenuSpec => {
    if (fold.length === 0 || !folded()) return elementMenu()
    const open = studioUi.get().panel
    return [
      ...fold.map((f) => ({
        label: f.label,
        icon: f.icon,
        checked: open === f.panel,
        onSelect: () => studioUi.openPanel(f.panel),
      })),
      "separator" as const,
      ...elementMenu(),
    ]
  }
  return (
    <StudioMenu
      align="end"
      spec={spec}
      onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
      trigger={<ToolButton label="More" icon={EllipsisIcon} />}
    />
  )
}

/**
 * The panels at the end of a bar, Position and Animate, then More. Under
 * 1200px the panels move into More.
 */
export function Tail({ panels = [] }: { panels?: FoldPanel[] }) {
  const fold = [...panels, POSITION, ANIMATE]
  return (
    <>
      <Folds>
        {panels.length > 0 && <BarDivider />}
        {panels.map((p) => (
          <PanelButton key={p.panel} {...p}>
            {p.label}
          </PanelButton>
        ))}
        <BarDivider />
        <PanelButton {...POSITION}>Position</PanelButton>
        <PanelButton {...ANIMATE}>Animate</PanelButton>
      </Folds>
      <MoreButton fold={fold} />
    </>
  )
}

export function ColourButton({
  label,
  colour,
  background,
  onClick,
  icon: Icon,
}: {
  label: string
  colour: string
  /** A CSS background for the bar, such as a gradient. It wins over `colour`. */
  background?: string
  onClick: () => void
  icon: LucideIcon
}) {
  return (
    <ToolButton label={label} onClick={onClick} className="w-10 flex-col gap-0 px-0">
      <Icon className="size-[16px]" aria-hidden />
      <span
        aria-hidden
        className="h-[4px] w-5 rounded-full border border-control-line"
        style={{ background: background ?? colour }}
      />
    </ToolButton>
  )
}

/** A button whose glyph is the border or line itself, in its own colour. */
export function StrokeButton({
  label,
  colour,
  line,
  onClick,
}: {
  label: string
  colour: string
  line: boolean
  onClick: () => void
}) {
  return (
    <ToolButton label={label} onClick={onClick} className="w-10 px-0">
      {line ? (
        <span
          aria-hidden
          className="h-[3px] w-5 -rotate-45 rounded-full outline outline-1 outline-control-line"
          style={{ background: colour }}
        />
      ) : (
        <span
          aria-hidden
          className="size-[18px] border-[3px] outline outline-1 outline-control-line"
          style={{ borderColor: colour, borderRadius: 4 }}
        />
      )}
    </ToolButton>
  )
}
