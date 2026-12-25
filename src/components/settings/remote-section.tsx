import { TriangleAlertIcon } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, Rule, SectionHead, SwitchRow } from "./parts"
import { Pads } from "./remote-pads"
import { Dot, LOCKED, StopAgain } from "./remote-parts"
import { PhoneAddress } from "./remote-phones"
import { plural, useRelayHost } from "./remote-words"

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
        detail="With this off, only the booth can blank."
      >
        <Switch id="preacher-blank" checked={blank} onCheckedChange={setBlank} />
      </SwitchRow>
    </Card>
  )
}
