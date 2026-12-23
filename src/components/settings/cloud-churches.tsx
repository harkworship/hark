/** The cards for invites to a church, and for which church this computer uses. */
import type { ReactNode } from "react"
import { LoaderCircleIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { acceptInvite, declineInvite, switchChurch } from "@/engine/cloud"
import { shortDate } from "@/lib/cloud-plan"
import { useCloudStore, type CloudAccount } from "@/stores/cloud-store"
import { roleWord, UNNAMED } from "./cloud-words"
import { Card } from "./parts"

/** Invites and the church picker. A failed press says why in the card it came from. */
export function Actions({ account }: { account: CloudAccount }) {
  const busy = useCloudStore((s) => s.busy)
  const failed = useCloudStore((s) => s.actionError)
  return (
    <>
      <ActionCard
        open={account.invites.length > 0}
        error={failed && failed.key !== "switch" ? failed.message : null}
      >
        <Invites account={account} busy={busy} />
      </ActionCard>
      <ActionCard
        open={account.churches.length > 1}
        error={failed?.key === "switch" ? failed.message : null}
      >
        <Picker account={account} busy={busy} />
      </ActionCard>
    </>
  )
}

/**
 * A card with the reason its last press failed at the foot. When the card has
 * gone, such as when the only invite ran out, the reason stays in its place.
 */
function ActionCard({
  open,
  error,
  children,
}: {
  open: boolean
  error: string | null
  children: ReactNode
}) {
  const alert = error ? (
    <div role="alert" className="flex items-start gap-2 text-compact text-warning">
      <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
      <span>{error}</span>
    </div>
  ) : null
  if (!open) return alert
  return (
    <Card>
      {children}
      {alert}
    </Card>
  )
}

function Invites({ account, busy }: { account: CloudAccount; busy: string | null }) {
  return (
    <ul className="flex flex-col gap-2">
      {account.invites.map((invite, i) => {
        const until = shortDate(invite.expires_at)
        const accepting = busy === `accept:${invite.id}`
        const declining = busy === `decline:${invite.id}`
        return (
          <li
            key={invite.id}
            className="flex items-center justify-between gap-4 rounded-2xl bg-inset px-4 py-3 short:py-2.5"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-semibold text-text">
                {invite.church_name} invited you
                {roleWord(invite.role) ? ` as ${invite.role}` : ""}
              </span>
              <span className="text-compact text-text-2">
                {invite.invited_by ? `From ${invite.invited_by}` : "Sent by the church"}
                {until ? `, until ${until}` : ""}
              </span>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void declineInvite(invite.id)}
              >
                {declining && <LoaderCircleIcon className="animate-spin" aria-hidden />}
                Decline
              </Button>
              <Button
                size="sm"
                variant={i === 0 ? "default" : "secondary"}
                disabled={busy !== null}
                onClick={() => void acceptInvite(invite.id)}
              >
                {accepting && <LoaderCircleIcon className="animate-spin" aria-hidden />}
                Accept
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Picker({ account, busy }: { account: CloudAccount; busy: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      <span id="cloud-church-label" className="text-compact font-medium text-text-2">
        Church this computer uses
        {busy === "switch" && (
          <LoaderCircleIcon className="ml-2 inline size-3.5 animate-spin" aria-hidden />
        )}
      </span>
      <RadioGroup
        aria-labelledby="cloud-church-label"
        value={account.church?.id ?? ""}
        disabled={busy !== null}
        onValueChange={(id) => void switchChurch(id)}
        className="max-h-32 gap-2 overflow-y-auto"
      >
        {account.churches.map((church) => (
          <label
            key={church.id}
            htmlFor={`church-${church.id}`}
            className="flex cursor-pointer items-center gap-3 text-compact text-text"
          >
            <RadioGroupItem id={`church-${church.id}`} value={church.id} />
            <span className="min-w-0 truncate">{church.name ?? UNNAMED}</span>
            <span className="text-text-2">{roleWord(church.role)}</span>
          </label>
        ))}
      </RadioGroup>
    </div>
  )
}
