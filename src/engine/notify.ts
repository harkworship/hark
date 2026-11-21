import { toast } from "sonner"

/**
 * Every operator-facing message goes through here. Components and engine code
 * never import a toast library directly, so the island can replace sonner
 * without touching call sites.
 */
export interface NotifyOptions {
  /** Second line of the message. */
  detail?: string
  /** Messages with the same id replace each other. */
  id?: string
  /** Optional action button. */
  action?: { label: string; run: () => void }
}

function opts(o?: NotifyOptions) {
  if (!o) return undefined
  return {
    description: o.detail,
    id: o.id,
    action: o.action ? { label: o.action.label, onClick: o.action.run } : undefined,
  }
}

export const notify = {
  info: (title: string, o?: NotifyOptions) => void toast.info(title, opts(o)),
  success: (title: string, o?: NotifyOptions) => void toast.success(title, opts(o)),
  warn: (title: string, o?: NotifyOptions) => void toast.warning(title, opts(o)),
  error: (title: string, o?: NotifyOptions) => void toast.error(title, opts(o)),
  /** A message that stays up until `done` is called. */
  busy(title: string): { done: () => void } {
    const id = toast.loading(title)
    return { done: () => void toast.dismiss(id) }
  },
}
