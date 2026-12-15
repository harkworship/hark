import { island, type NoticeAction, type NoticeTone } from "./island"

/**
 * Every operator-facing message goes through here and shows in the island.
 * Components and engine code call `notify`, never the island directly, so
 * call sites stay the same if the island changes.
 */
export interface NotifyOptions {
  /** Second line of the message. */
  detail?: string
  /** Messages with the same id replace each other. */
  id?: string
  /** Optional action button. */
  action?: NoticeAction
  /** A second button beside the action, such as Timer only beside Sign in. */
  alt?: NoticeAction
  /** Runs when the operator presses its ×. */
  onDismiss?: () => void
  /** How long it stays up, when not the usual time for its tone. 0 keeps it up. */
  ms?: number
  /** Wait behind a message that has a button instead of replacing it. */
  wait?: boolean
  /** False if the button is only good right now, so it does not come back once replaced. */
  requeue?: boolean
}

function post(tone: NoticeTone, title: string, o?: NotifyOptions) {
  island.notify({ tone, title, ...o })
}

export const notify = {
  info: (title: string, o?: NotifyOptions) => post("info", title, o),
  success: (title: string, o?: NotifyOptions) => post("success", title, o),
  warn: (title: string, o?: NotifyOptions) => post("warn", title, o),
  error: (title: string, o?: NotifyOptions) => post("error", title, o),
  /** Take down the message with this id, if it is still up. */
  clear: (id: string) => island.clearNotice(id),
  /** A message that stays up until `done` is called. */
  busy(title: string, o?: { detail?: string; id?: string }): { done: () => void } {
    const id = island.notify({ tone: "busy", title, ...o })
    return { done: () => island.clearNotice(id) }
  },
}
