/**
 * Pieces every theme Studio shares: the "Theme for" switch in the top bar and
 * the modal question that sits over a Studio.
 */
import type { ReactNode } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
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

/**
 * A question over the studio. It is modal: focus stays inside, the studio
 * behind it is hidden from assistive tech and takes no clicks, and Esc
 * answers no. The button marked `data-autofocus` takes focus when it opens.
 */
export function StudioConfirm({
  open,
  title,
  body,
  onCancel,
  onCloseAutoFocus,
  children,
}: {
  open: boolean
  title: string
  body: string
  onCancel: () => void
  /** Runs once it has closed, for a caller that knows better where focus goes. */
  onCloseAutoFocus?: (e: Event) => void
  children: ReactNode
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-ink/60" />
        <DialogPrimitive.Content
          role="alertdialog"
          aria-modal="true"
          onOpenAutoFocus={(e) => {
            const first = e.currentTarget as HTMLElement | null
            const pick = first?.querySelector<HTMLElement>("[data-autofocus]")
            if (!pick) return
            e.preventDefault()
            pick.focus()
          }}
          onCloseAutoFocus={onCloseAutoFocus}
          className="fixed top-1/2 left-1/2 z-[60] w-[420px] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-card bg-surface p-6 text-text shadow-lifted outline-none"
        >
          <DialogPrimitive.Title className="font-display text-[22px] font-semibold wrap-anywhere">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="mt-2 text-[14px] text-text-2">
            {body}
          </DialogPrimitive.Description>
          <div className="mt-6 flex justify-end gap-2">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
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
