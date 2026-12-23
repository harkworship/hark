/**
 * Pieces every theme Studio shares: the "Theme for" switch in the top bar and
 * the questions about leaving and deleting a theme.
 */
import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StudioConfirm } from "@/components/ui/confirm"
import { StudioMenu } from "./shell"

/** The theme kinds the designer has a Studio for. */
export type DesignerTab = "scripture" | "song" | "presentation" | "summary"

const KIND_NAMES: Record<DesignerTab, string> = {
  scripture: "Scripture",
  song: "Song",
  presentation: "Presentation",
  summary: "Sermon summary",
}

export function KindSwitch({
  kind,
  onSwitch,
  onMenuOpen,
}: {
  kind: DesignerTab
  onSwitch: (to: DesignerTab) => void
  /** Tells the Studio a menu is open, so its hint row shows only Esc. */
  onMenuOpen: (open: boolean) => void
}) {
  return (
    <StudioMenu
      title="Theme for"
      onOpenChange={onMenuOpen}
      trigger={
        <Button variant="secondary" size="sm" className="border-transparent">
          {KIND_NAMES[kind]}
          <ChevronDownIcon />
        </Button>
      }
      spec={(["scripture", "song", "presentation", "summary"] as const).map((k) => ({
        label: KIND_NAMES[k],
        checked: k === kind,
        onSelect: () => k !== kind && onSwitch(k),
      }))}
    />
  )
}

/** The leave question a theme Studio asks over unsaved changes. */
export function LeaveConfirm({
  open,
  body,
  onKeep,
  onAnswer,
}: {
  open: boolean
  /** What leaving without saving does. */
  body: string
  onKeep: () => void
  onAnswer: (saveFirst: boolean) => void
}) {
  return (
    <StudioConfirm open={open} title="Save changes to this theme?" body={body} onCancel={onKeep}>
      <Button variant="ghost" onClick={onKeep}>
        Keep editing
      </Button>
      <Button variant="outline" onClick={() => onAnswer(false)}>
        Don&apos;t save
      </Button>
      {/* The studio's only way out with changes, so it takes focus. */}
      <Button data-autofocus onClick={() => onAnswer(true)}>
        Save and leave
      </Button>
    </StudioConfirm>
  )
}

/** The question before a saved theme is deleted. `name` is null while none is asked about. */
export function DeleteConfirm({
  name,
  body,
  onKeep,
  onDelete,
}: {
  name: string | null
  body: string
  onKeep: () => void
  onDelete: () => void
}) {
  return (
    <StudioConfirm
      open={name !== null}
      title={`Delete ${name ?? "this theme"}?`}
      body={body}
      onCancel={onKeep}
    >
      <Button variant="ghost" data-autofocus onClick={onKeep}>
        Keep it
      </Button>
      <Button onClick={onDelete}>Delete theme</Button>
    </StudioConfirm>
  )
}
