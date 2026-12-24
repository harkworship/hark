import { useRef, type ReactNode } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

/** The control the keys are on. An item in a menu goes with the menu, so that is the menu's button. */
function controlWithKeys(): HTMLElement | null {
  const on = document.activeElement
  const button = on?.closest('[role="menu"]')?.getAttribute("aria-labelledby")
  return button ? document.getElementById(button) : (on as HTMLElement | null)
}

/**
 * A question over the window. It is modal: focus stays inside, what is
 * behind it is hidden from assistive tech and takes no clicks, and Esc
 * answers no. The button marked `data-autofocus` takes focus when it opens.
 * Once answered, focus goes back to the control that asked, if it's still there.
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
  const asker = useRef<HTMLElement>(null)
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-ink/60" />
        <DialogPrimitive.Content
          role="alertdialog"
          aria-modal="true"
          onOpenAutoFocus={(e) => {
            asker.current = controlWithKeys()
            const first = e.currentTarget as HTMLElement | null
            const pick = first?.querySelector<HTMLElement>("[data-autofocus]")
            if (!pick) return
            e.preventDefault()
            pick.focus()
          }}
          onCloseAutoFocus={(e) => {
            onCloseAutoFocus?.(e)
            if (e.defaultPrevented) return
            e.preventDefault()
            asker.current?.focus()
          }}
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
