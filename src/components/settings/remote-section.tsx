import { useCallback, useRef, useState } from "react"
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  LayoutGridIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { stopRemoteAgain, type Transport } from "@/engine/remote"
import { cn } from "@/lib/utils"
import { useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, CardHead, Rule, SectionHead, SwitchRow } from "./parts"

export function RemoteSection() {
  const on = useSettingsStore((s) => s.remoteControl)
  const setOn = useSettingsStore((s) => s.setRemoteControl)
  const servers = useRemoteStore((s) => s.servers)

  return (
    <>
      <SectionHead
        title="Remote control"
        intro="Control Hark from a phone, tablet or control pad on this Wi-Fi."
      />
      <Card>
        <SwitchRow
          id="remote-control"
          title="Allow phones and tablets"
          detail={
            <>
              <p>Phones and tablets that scan the code can run Hark while this is on.</p>
              <p>They can change verses, themes and what's on the room's screens.</p>
              <p>Turns off when Hark closes.</p>
            </>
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
        <p role="status" className="text-compact font-medium">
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
            <span className="text-action">On. Scan the code below to connect a phone.</span>
          ) : servers.running ? (
            <span className="text-text-2">On, but phones can't reach this computer yet.</span>
          ) : (
            <span className="text-text-2">Off. Phones and tablets can't control Hark.</span>
          )}
        </p>
        {servers.stopError && <StopAgain transport="http" switchId="remote-control" />}
      </Card>
      {servers.running && !servers.finding && <PhoneAddress />}
      <ControlPads />
      <Commands />
    </>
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

function PhoneAddress() {
  const { phoneUrl, qrSvg, httpPort } = useRemoteStore((s) => s.servers)
  if (!phoneUrl) {
    return (
      <Card>
        <NoNetwork />
      </Card>
    )
  }
  return (
    <Card>
      <div className="flex items-center gap-5">
        {qrSvg && (
          <img
            src={`data:image/svg+xml;utf8,${encodeURIComponent(qrSvg)}`}
            alt={`QR code for ${phoneUrl}`}
            className="size-28 shrink-0 rounded-md bg-white p-2"
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-compact font-medium text-text-2">
            Phone or tablet <span aria-hidden>·</span> port {httpPort}
          </p>
          <p className="truncate text-lg font-semibold text-text tabular-nums">{phoneUrl}</p>
          <p className="text-compact text-text-2">
            Scan with the phone's camera. The address carries a key, so only phones that scan the
            code or use this whole address can control the screens. The key changes each time this
            turns on. The connection is not encrypted, so use it only on a network you trust.
          </p>
        </div>
        <CopyButton text={phoneUrl} label="Copy address" />
      </div>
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
    <Card>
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
      <p role="status" className="text-compact font-medium">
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
    </Card>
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
}: {
  text: string
  label: string
  variant?: "default" | "outline"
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
  return (
    <Button
      ref={clearOnUnmount}
      variant={variant}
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
      {copied === "yes" ? "Copied" : copied === "failed" ? "Couldn't copy" : label}
    </Button>
  )
}

const COMMANDS: [string, string][] = [
  ["Next and Previous", "Step through the schedule on the room's screens."],
  ["Show", "Put Preview on the room's screens."],
  ["Clear", "Take the verse off the room's screens."],
  ["Theme", "Switch the verse theme by name."],
  ["Confidence", "Change how sure Hark must be that it heard a verse or hymn."],
]

/** What remote devices can do, and the last commands they sent. */
function Commands() {
  const [open, setOpen] = useState(false)
  const log = useRemoteStore((s) => s.log)
  return (
    <Card className="gap-0 px-4 py-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-10 cursor-pointer items-center justify-between rounded-card text-sm font-medium text-text outline-none focus-visible:shadow-focus"
      >
        What can remote devices control?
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
                    <span className="font-mono text-text">{e.command}</span>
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
