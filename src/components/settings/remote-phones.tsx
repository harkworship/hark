/** How a phone joins: the role, its code and QR, the address, and who is connected. */
import { useEffect, useState } from "react"
import { RotateCcwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { chooseRemoteRole, disconnectAllPhones, newRemoteCode } from "@/engine/remote"
import { REMOTE_ROLES, useRemoteStore, type RemoteRole } from "@/stores/remote-store"
import { Card } from "./parts"
import { CopyButton, Dot, NoNetwork } from "./remote-parts"
import { plural, useRelayHost } from "./remote-words"

/** m:ss left on a code. It ticks each second while this card is on screen, and not otherwise. */
function Countdown({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  return (
    <span className="tabular-nums">
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left
    </span>
  )
}

const ROLE_NAME: Record<RemoteRole, string> = { preacher: "Preacher", operator: "Operator" }

/** What each role's code gives a phone, said beside the control that picks the role. */
const ROLE_ABOUT: Record<RemoteRole, string> = {
  preacher:
    "Sees On screen and what's next, and steps through slides. Can't blank or show heard verses, hymns or songs unless you allow it below.",
  operator:
    "Full control: Preview, Show, Blank, Clear, Logo, the schedule and search. Give this code only to whoever runs the screens.",
}

/**
 * A phone gets the role of the code it types, and keeps it. This picks which
 * role's code and QR the card shows. It starts on Preacher each time Settings opens.
 */
function RolePicker({ role }: { role: RemoteRole }) {
  return (
    <div className="flex items-start gap-4">
      <Tabs value={role} onValueChange={(v) => chooseRemoteRole(v as RemoteRole)}>
        <TabsList aria-label="Role this code gives">
          {REMOTE_ROLES.map((r) => (
            <TabsTrigger key={r} value={r}>
              {ROLE_NAME[r]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <p className="min-w-0 flex-1 pt-1 text-compact text-text-2">{ROLE_ABOUT[role]}</p>
    </div>
  )
}

export function PhoneAddress() {
  const { phoneUrl, qrSvg, preacher, httpPort, ip } = useRemoteStore((s) => s.servers)
  const relay = useRemoteStore((s) => s.relay)
  const role = useRemoteStore((s) => s.role)
  const code = useRemoteStore((s) => s.codes[role])
  const codeHold = useRemoteStore((s) => s.codeHold[role])
  const clients = useRemoteStore((s) => s.clients)
  const host = useRelayHost()
  const relayUp = relay.state === "connected"
  if (!phoneUrl) {
    return (
      <Card>
        <NoNetwork />
      </Card>
    )
  }
  const qr = role === "operator" ? qrSvg : (preacher?.qrSvg ?? null)
  const link = role === "operator" ? phoneUrl : (preacher?.phoneUrl ?? phoneUrl)
  const where = relayUp ? host : `${ip ?? "this computer"}:${httpPort}`
  const phones = clients.preacher + clients.operator
  const roles = [
    clients.preacher > 0 && `${clients.preacher} Preacher`,
    clients.operator > 0 && `${clients.operator} Operator`,
  ].filter(Boolean)
  return (
    <Card>
      <RolePicker role={role} />
      <div className="flex items-center gap-4">
        {qr && (
          <img
            src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`}
            alt={`QR code for ${ROLE_NAME[role]} phones at ${relayUp ? host : link}`}
            className="size-32 shrink-0 rounded-md bg-white p-2"
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-compact text-text-2">
            Scan it, or type this {ROLE_NAME[role]} code at the address below
          </p>
          {code ? (
            <div className="flex items-center gap-2">
              <p
                className="font-display text-[32px] leading-tight font-semibold tracking-wide text-text tabular-nums"
                aria-label={`Code ${code.code.split("").join(" ")}`}
              >
                {code.code.slice(0, 3)} {code.code.slice(3)}
              </p>
              <CopyButton text={code.code} label="Copy code" icon />
            </div>
          ) : codeHold ? (
            <p className="text-sm text-warning">
              {codeHold === "guessing"
                ? "Code stopped after too many wrong tries. Press New code."
                : "Hark couldn't make a code. Press New code to try again."}
            </p>
          ) : (
            <p className="text-sm text-text-2">Making a code…</p>
          )}
          <p className="text-compact text-text-2">
            {where}
            {code && (
              <>
                {" "}
                <span aria-hidden>·</span>{" "}
                <Countdown key={code.expiresAt} expiresAt={code.expiresAt} />
              </>
            )}
          </p>
          <p className="flex items-center gap-2 text-compact text-text">
            {phones > 0 && <Dot />}
            {phones === 0
              ? "No phones connected"
              : `${plural(phones, "phone")} connected · ${roles.join(", ")}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-2">
          <Button variant="outline" onClick={() => void newRemoteCode(role)}>
            <RotateCcwIcon />
            New code
          </Button>
          <Button variant="outline" onClick={() => void disconnectAllPhones()}>
            Disconnect all
          </Button>
        </div>
      </div>
    </Card>
  )
}
