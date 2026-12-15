import { useCallback, useEffect, useRef, useState } from "react"
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  LayoutGridIcon,
  RadioIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  chooseRemoteRole,
  disconnectAllPhones,
  newRemoteCode,
  stopRemoteAgain,
  type Transport,
} from "@/engine/remote"
import { cn } from "@/lib/utils"
import {
  REMOTE_ROLES,
  useRemoteStore,
  type RemoteLogEntry,
  type RemoteRole,
} from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, CardHead, Rule, SectionHead, SwitchRow } from "./parts"

const RELAY_HOST = "remote-hark.jtechinnovations.tech"

/** The relay's name as Hark reported it, so a test relay shows its own. */
const useRelayHost = () => useRemoteStore((s) => s.servers.relayHost) ?? RELAY_HOST

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** The small Glacier dot that says Hark is connected to something. */
function Dot() {
  return <span className="inline-block size-2 shrink-0 rounded-full bg-action" aria-hidden />
}

export function RemoteSection() {
  const on = useSettingsStore((s) => s.remoteControl)
  const setOn = useSettingsStore((s) => s.setRemoteControl)
  const servers = useRemoteStore((s) => s.servers)
  const clients = useRemoteStore((s) => s.clients)
  const phones = clients.preacher + clients.operator

  return (
    <>
      <SectionHead
        title="Remote control"
        intro="Control Hark from a phone or tablet. Phones use the same Preview and Show as you."
      />
      <Card>
        <SwitchRow
          id="remote-control"
          title="Phone & tablet remote"
          detail={
            <p id="remote-status" role="status" className="text-compact font-medium">
              {servers.stopError ? (
                <span className="flex items-start gap-2 text-warning">
                  <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
                  Phones may still see what's on air. Hark ignores their commands, but couldn't stop
                  remote control: {servers.stopError}
                </span>
              ) : servers.error ? (
                <span className="flex items-start gap-2 text-warning">
                  <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
                  Hark couldn't open remote control: {servers.error}
                </span>
              ) : servers.busy ? (
                <span className="text-text-2">{on ? "Turning on…" : "Turning off…"}</span>
              ) : servers.finding ? (
                <span className="text-text-2">Finding the phone address…</span>
              ) : servers.running && servers.phoneUrl ? (
                <span className="flex items-center gap-2 text-text">
                  <Dot />
                  On.{" "}
                  {phones === 0
                    ? "No phones connected yet."
                    : `${plural(phones, "phone")} connected.`}{" "}
                  Turns off when Hark closes.
                </span>
              ) : servers.running ? (
                <span className="text-text-2">On, but phones can't reach this computer yet.</span>
              ) : (
                <span className="text-text-2">Off. Phones and tablets can't control Hark.</span>
              )}
            </p>
          }
        >
          <Switch
            id="remote-control"
            checked={on}
            aria-disabled={servers.stopError !== null}
            className={LOCKED}
            onCheckedChange={(v) => servers.stopError === null && setOn(v)}
          />
        </SwitchRow>
        {servers.stopError && <StopAgain transport="http" switchId="remote-control" />}
        <Rule />
        <RelayRow />
      </Card>
      {servers.running && !servers.finding && <PhoneAddress />}
      <PreacherRules />
      <Pads />
    </>
  )
}

/** Mobile data and guest Wi-Fi reach Hark through the relay, so it has its own switch and status. */
function RelayRow() {
  const on = useSettingsStore((s) => s.remoteRelay)
  const setOn = useSettingsStore((s) => s.setRemoteRelay)
  const running = useRemoteStore((s) => s.servers.running)
  const relay = useRemoteStore((s) => s.relay)
  const host = useRelayHost()
  const locked = !running
  return (
    <SwitchRow
      id="remote-relay"
      title="Work on mobile data & guest Wi-Fi"
      detail={
        <p id="relay-status" role="status" className="text-compact">
          {relay.state === "failed" ? (
            <span className="flex items-start gap-2 font-medium text-warning">
              <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
              {on
                ? `${relay.error ?? `${host} didn't answer.`} Hark keeps trying.`
                : `Couldn't turn this on: ${relay.error ?? "no reply"}`}
            </span>
          ) : on && relay.state === "connecting" ? (
            <span className="text-text-2">Connecting to {host}…</span>
          ) : on && relay.state === "connected" ? (
            <span className="flex items-center gap-2 text-text">
              <Dot />
              Connected. Phones can join from anywhere.
            </span>
          ) : locked ? (
            <span className="text-text-2">Turn on the phone remote first.</span>
          ) : (
            <span className="text-text-2">
              Phones connect over 5G or guest Wi-Fi through {host}.
            </span>
          )}
        </p>
      }
    >
      <Switch
        id="remote-relay"
        checked={on && running}
        aria-disabled={locked}
        className={LOCKED}
        onCheckedChange={(v) => running && setOn(v)}
      />
    </SwitchRow>
  )
}

function NoNetwork() {
  return (
    <p className="flex items-start gap-2 text-sm text-warning">
      <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
      This computer isn't on a network, so devices can't reach it. Connect to the Wi-Fi.
    </p>
  )
}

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
    "Full control: Preview, Show, Blank, the schedule and search. Give this code only to whoever runs the screens.",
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

function PhoneAddress() {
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

/** What a preacher's phone may do beyond Next and Previous. Both start off. */
function PreacherRules() {
  const heard = useSettingsStore((s) => s.preacherCanShowHeard)
  const blank = useSettingsStore((s) => s.preacherCanBlank)
  const setHeard = useSettingsStore((s) => s.setPreacherCanShowHeard)
  const setBlank = useSettingsStore((s) => s.setPreacherCanBlank)
  return (
    <Card className="gap-3">
      <SwitchRow
        id="preacher-heard"
        title="Allow preacher to show heard verses, hymns and songs"
        detail="Their Show works like Show on your heard card. Your Preview stays as it is."
      >
        <Switch id="preacher-heard" checked={heard} onCheckedChange={setHeard} />
      </SwitchRow>
      <Rule />
      <SwitchRow
        id="preacher-blank"
        title="Allow preacher to blank the screen"
        detail="Off: only the booth can blank."
      >
        <Switch id="preacher-blank" checked={blank} onCheckedChange={setBlank} />
      </SwitchRow>
    </Card>
  )
}

/** OSC has no key, so it gets its own switch and says so. */
function ControlPads() {
  const on = useSettingsStore((s) => s.oscControl)
  const setOn = useSettingsStore((s) => s.setOscControl)
  const { ip, oscBusy, oscPort, oscError, oscStopError, oscFinding } = useRemoteStore(
    (s) => s.servers,
  )

  return (
    <div className="flex flex-col gap-4">
      <SwitchRow
        id="osc-control"
        title="Allow control pads (OSC)"
        detail={
          <>
            <p
              id="osc-control-warning"
              className={cn(
                "flex items-start gap-2 font-medium",
                on ? "text-warning" : "text-text-2",
              )}
            >
              <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
              Control pads use no key. While this is on, anything on this network can send Hark
              commands, not only your pad.
            </p>
            <p>For Stream Deck, TouchOSC and similar pads. Turns off when Hark closes.</p>
          </>
        }
      >
        <Switch
          id="osc-control"
          aria-describedby="osc-control-warning"
          checked={on}
          aria-disabled={oscStopError !== null}
          className={LOCKED}
          onCheckedChange={(v) => oscStopError === null && setOn(v)}
        />
      </SwitchRow>
      <p id="osc-status" role="status" className="text-compact font-medium">
        {oscStopError ? (
          <span className="flex items-start gap-2 text-warning">
            <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
            Hark ignores control pads, but couldn't stop listening for them: {oscStopError}
          </span>
        ) : oscError ? (
          <span className="flex items-start gap-2 text-warning">
            <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
            Hark couldn't open control pads: {oscError}
          </span>
        ) : oscBusy ? (
          <span className="text-text-2">{on ? "Turning on…" : "Turning off…"}</span>
        ) : oscPort !== null && !ip && oscFinding ? (
          <span className="text-text-2">Finding the address…</span>
        ) : oscPort !== null && ip ? (
          <span className="text-action">On. Point your pad at the address below.</span>
        ) : oscPort !== null ? (
          <span className="text-text-2">On, but control pads can't reach this computer yet.</span>
        ) : (
          <span className="text-text-2">Off. Control pads can't reach Hark.</span>
        )}
      </p>
      {oscStopError && <StopAgain transport="osc" switchId="osc-control" />}
      {oscPort !== null && (ip || !oscFinding) && (
        <>
          <Rule />
          {ip ? (
            <div className="flex items-center gap-5">
              <LayoutGridIcon className="size-8 shrink-0 text-text-3" aria-hidden />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="text-compact font-medium text-text-2">Control pad (OSC)</p>
                <p className="text-lg font-semibold text-text tabular-nums">
                  {ip} · port {oscPort}
                </p>
              </div>
              <CopyButton
                text={`${ip}:${oscPort}`}
                label="Copy address and port"
                variant="outline"
              />
            </div>
          ) : (
            <NoNetwork />
          )}
        </>
      )}
    </div>
  )
}

/** A switch stays locked, though still focusable, while its server's stop is unconfirmed. */
const LOCKED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-40"

/**
 * Sends a server's failed stop again. It stays in place while the stop runs.
 * Once the stop goes through it goes away, and focus moves to the switch.
 */
function StopAgain({ transport, switchId }: { transport: Transport; switchId: string }) {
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

function CopyButton({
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

const COMMANDS: [string, string][] = [
  ["Next and Previous", "Step through the schedule on the room's screens."],
  ["Show", "Put Preview on the room's screens."],
  ["Clear", "Take the verse off the room's screens."],
  ["Blank", "Blank the screens, or bring them back."],
  ["Cue item", "Put a schedule item in Preview."],
  ["Heard", "Preview or show the card in the island."],
  ["Theme", "Switch the verse theme by name."],
  ["Confidence", "Change how sure Hark must be that it heard a verse or hymn."],
]

const SOURCE_NAME: Record<RemoteLogEntry["source"], string> = {
  preacher: "Preacher",
  operator: "Operator",
  api: "Script",
  pad: "Pad",
}

function commandName(command: string): string {
  const words = command.replace(/_/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** "Preacher · Next · done", or "Pad · Show · refused: Screen is blanked". */
function logLine(e: RemoteLogEntry): string {
  const result = e.outcome === "refused" ? `refused: ${e.reason ?? "not allowed"}` : "done"
  return `${SOURCE_NAME[e.source]} · ${commandName(e.command)} · ${result}`
}

/**
 * Pads and scripts use the same commands as phones. Pads need no key. They sit in a
 * row that says Off or On, and open to their switch, address, what they can do
 * and the last commands any remote sent. A problem opens it and shows amber.
 */
function Pads() {
  const on = useSettingsStore((s) => s.oscControl)
  const { oscError, oscStopError } = useRemoteStore((s) => s.servers)
  const problem = oscError !== null || oscStopError !== null
  // The operator's choice wins. Until they make one, a problem opens the row.
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? problem
  const log = useRemoteStore((s) => s.log)
  return (
    <Card className="gap-0 px-5 py-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
        className="flex h-12 cursor-pointer items-center gap-3 rounded-card text-sm font-semibold text-text outline-none focus-visible:shadow-focus"
      >
        <RadioIcon className="size-4 text-text-2" aria-hidden />
        <span className="flex-1 text-left">Control pads &amp; scripts (OSC / API)</span>
        <span className={cn("text-compact font-normal", problem ? "text-warning" : "text-text-2")}>
          {problem ? "Needs a look" : on ? "On" : "Off"}
        </span>
        <ChevronRightIcon
          className={cn(
            "size-4 transition-transform duration-(--duration-fast)",
            open && "rotate-90",
          )}
          aria-hidden
        />
      </button>
      {open && (
        <div className="flex flex-col gap-4 pb-5">
          <ControlPads />
          <Rule />
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-compact">
            {COMMANDS.map(([name, what]) => (
              <div key={name} className="contents">
                <dt className="font-semibold text-text">{name}</dt>
                <dd className="text-text-2">{what}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-col gap-2">
            <CardHead
              title="Recent commands"
              aside={
                log.length > 0 && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => useRemoteStore.getState().clear()}
                  >
                    Clear
                  </Button>
                )
              }
            />
            {log.length === 0 ? (
              <p className="text-compact text-text-3">No commands yet.</p>
            ) : (
              <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto text-compact">
                {log.map((e) => (
                  <li key={e.id} className="flex gap-3">
                    <span className="text-text-3 tabular-nums">{e.time}</span>
                    <span className="text-text">{logLine(e)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}
