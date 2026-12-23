/** What the phone remote and the control pads share. */
import { useCallback, useRef, useState } from "react"
import { CheckIcon, CopyIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { stopRemoteAgain, type Transport } from "@/engine/remote"
import { useRemoteStore } from "@/stores/remote-store"

/** The small Glacier dot that says Hark is connected to something. */
export function Dot() {
  return <span className="inline-block size-2 shrink-0 rounded-full bg-action" aria-hidden />
}

export function NoNetwork() {
  return (
    <p className="flex items-start gap-2 text-sm text-warning">
      <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
      This computer isn't on a network, so devices can't reach it. Connect to the Wi-Fi.
    </p>
  )
}

/** A switch stays locked, though still focusable, while its server's stop is unconfirmed. */
export const LOCKED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-40"

/**
 * Sends a server's failed stop again. It stays in place while the stop runs.
 * Once the stop goes through it goes away, and focus moves to the switch.
 */
export function StopAgain({ transport, switchId }: { transport: Transport; switchId: string }) {
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    if (retrying) return
    setRetrying(true)
    void stopRemoteAgain(transport).then(() => {
      setRetrying(false)
      const { stopError, oscStopError } = useRemoteStore.getState().servers
      if ((transport === "http" ? stopError : oscStopError) === null) {
        document.getElementById(switchId)?.focus()
      }
    })
  }
  return (
    <Button
      variant="outline"
      aria-disabled={retrying}
      className="self-start aria-disabled:opacity-40"
      onClick={retry}
    >
      Try stopping again
    </Button>
  )
}

export function CopyButton({
  text,
  label,
  variant = "default",
  icon = false,
}: {
  text: string
  label: string
  variant?: "default" | "outline"
  /** A round icon button, with the label for screen readers and the tooltip. */
  icon?: boolean
}) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null)
  const timer = useRef<number>(undefined)
  const show = (result: "yes" | "failed") => {
    setCopied(result)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(null), 1500)
  }
  // Stable, so its cleanup runs on unmount only and no timer outlives the button.
  const clearOnUnmount = useCallback(() => () => window.clearTimeout(timer.current), [])
  const said = copied === "yes" ? "Copied" : copied === "failed" ? "Couldn't copy" : label
  return (
    <Button
      ref={clearOnUnmount}
      variant={icon ? "secondary" : variant}
      size={icon ? "icon" : "default"}
      aria-label={icon ? said : undefined}
      title={icon ? said : undefined}
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => show("yes"),
          () => show("failed"),
        )
      }}
    >
      {copied === "yes" ? (
        <CheckIcon />
      ) : copied === "failed" ? (
        <TriangleAlertIcon />
      ) : (
        <CopyIcon />
      )}
      {!icon && said}
    </Button>
  )
}
