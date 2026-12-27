/** Control pads and scripts: their switch, address, commands, and the last ones sent. */
import { useState } from "react"
import { ChevronRightIcon, LayoutGridIcon, RadioIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { useRemoteStore, type RemoteLogEntry } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, CardHead, Rule, SwitchRow } from "./parts"
import { CopyButton, LOCKED, NoNetwork, StopAgain } from "./remote-parts"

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

const COMMANDS: [string, string][] = [
  ["Next and Previous", "Step through the schedule on the room's screens."],
  ["Show", "Put Preview on the room's screens."],
  ["Remove", "Take what is showing off the room's screens."],
  ["Blank", "Blank the screens, or bring them back."],
  ["Clear", "Take the words off and keep the background, or bring them back."],
  ["Logo", "Show your logo, or take it down."],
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

/** The app calls `hide` Remove, as its button does. */
function commandName(command: string): string {
  if (command === "hide") return "Remove"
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
export function Pads() {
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
