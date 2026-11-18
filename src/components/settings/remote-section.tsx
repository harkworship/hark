import { useState } from "react"
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  LayoutGridIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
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
          title="Allow remote control"
          detail={
            <>
              <p>
                Phones and tablets that scan the code, and control pads on this Wi-Fi, can run Hark
                while this is on.
              </p>
              <p>They can change verses, themes and what's on the room's screens.</p>
              <p>Turns off when Hark closes.</p>
            </>
          }
        >
          <Switch id="remote-control" checked={on} onCheckedChange={setOn} />
        </SwitchRow>
        <p role="status" className="text-[13px] font-medium">
          {servers.error ? (
            <span className="flex items-start gap-2 text-warning">
              <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
              Hark couldn't open remote control: {servers.error}
            </span>
          ) : servers.busy ? (
            <span className="text-text-2">{on ? "Turning on…" : "Turning off…"}</span>
          ) : servers.running ? (
            <span className="text-action">On. Scan the code below to connect a phone.</span>
          ) : (
            <span className="text-text-2">Off. No device can control Hark.</span>
          )}
        </p>
      </Card>
      {servers.running && <Addresses />}
      <Commands />
    </>
  )
}

function Addresses() {
  const { ip, phoneUrl, qrSvg, httpPort, oscPort } = useRemoteStore((s) => s.servers)
  if (!ip || !phoneUrl) {
    return (
      <Card>
        <p className="flex items-start gap-2 text-sm text-warning">
          <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
          This computer isn't on a network, so devices can't reach it. Connect to the Wi-Fi.
        </p>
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
          <p className="text-[13px] font-medium text-text-2">
            Phone or tablet <span aria-hidden>·</span> port {httpPort}
          </p>
          <p className="truncate text-lg font-semibold text-text tabular-nums">{phoneUrl}</p>
          <p className="text-[13px] text-text-2">
            Scan with the phone's camera. The address carries a key, so only phones that scan the
            code or use this whole address can control the screens. The key changes each time remote
            control turns on.
          </p>
        </div>
        <CopyButton text={phoneUrl} label="Copy address" />
      </div>
      <Rule />
      <div className="flex items-center gap-5">
        {qrSvg && (
          <div className="flex w-28 shrink-0" aria-hidden>
            <LayoutGridIcon className="size-8 text-text-3" />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-[13px] font-medium text-text-2">Control pad (OSC)</p>
          <p className="text-lg font-semibold text-text tabular-nums">
            {ip} · port {oscPort}
          </p>
          <p className="text-[13px] text-text-2">For Stream Deck, TouchOSC and similar pads.</p>
        </div>
        <CopyButton text={`${ip}:${oscPort}`} label="Copy address and port" variant="outline" />
      </div>
    </Card>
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
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant={variant}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {copied ? "Copied" : label}
    </Button>
  )
}

const COMMANDS: [string, string][] = [
  ["Next and Previous", "Step through the schedule on the room's screens."],
  ["Show", "Put Preview on the room's screens."],
  ["Clear", "Take the verse off the room's screens."],
  ["Theme", "Switch the verse theme by name."],
  ["Confidence", "Change how sure Hark must be that it heard a verse."],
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
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-[13px]">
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
              <p className="text-[13px] text-text-3">No commands yet.</p>
            ) : (
              <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto text-[13px]">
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
