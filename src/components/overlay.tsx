import type { ReactNode } from "react"
import { ErrorBoundary } from "@/components/error-boundary"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog"

interface Props {
  /** What the operator knows it by, so it can't be read as something in the room. */
  name: string
  /** Whether it is showing. One that breaks while it is closed says nothing. */
  useOpen: () => boolean
  /** Put it away. */
  close: () => void | Promise<void>
  /** What Close loses, when it loses something. */
  note?: string
  onCloseAutoFocus?: (e: Event) => void
}

/**
 * Something that opens over the control window: the Studio, the finder, a
 * dialog. If it stops working a small card takes its place, and the live
 * controls under it stay as they are.
 */
export function Overlay({ children, ...props }: Props & { children: ReactNode }) {
  return (
    <ErrorBoundary fallback={(_, __, retry) => <OverlayCrash {...props} retry={retry} />}>
      {children}
    </ErrorBoundary>
  )
}

function OverlayCrash({
  name,
  useOpen,
  close,
  note,
  onCloseAutoFocus,
  retry,
}: Props & { retry: () => void }) {
  const open = useOpen()
  // Closed, it mounts afresh, so the next open isn't met by an old crash.
  const leave = async () => {
    await close()
    retry()
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && void leave()}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={onCloseAutoFocus}>
        <div className="flex flex-col gap-2">
          <DialogTitle className="text-base font-semibold text-warning">
            {name} stopped working.
          </DialogTitle>
          <DialogDescription>
            The rest of Hark still works. If trying again doesn't help, close Hark and open it again
            when you can.{note && ` ${note}`}
          </DialogDescription>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => void leave()}>
            Close
          </Button>
          <Button onClick={retry}>Try again</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
