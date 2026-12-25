/** Setup: pick the microphone Hark listens to. */
import type { DeviceInfo } from "@/types"
import { useMicChoices, DEFAULT } from "@/lib/mic-choices"
import { useAudioStore } from "@/stores/audio-store"
import { useMicCheck } from "@/engine/mic"
import { useSetup, setup } from "@/engine/first-launch"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { MicWave } from "@/components/settings/microphone-section"
import { default as soundUrl } from "@/assets/brand/object-sound.svg"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { TriangleAlertIcon, RotateCcwIcon } from "lucide-react"
import { Layout, CARD, Glow } from "./layout"

/** What a mic is, said short: its channels and sample rate, as the backend reports them. */
function kindOf(d: DeviceInfo): string {
  const channels =
    d.channels === 1 ? "Mono" : d.channels === 2 ? "Stereo" : `${d.channels} channels`
  return `${channels} · ${Math.round(d.sample_rate / 100) / 10} kHz`
}

export function MicStep() {
  const { devices, fallback, missing, value, choose } = useMicChoices()
  const listed = useAudioStore((s) => s.listed)
  const checkFailed = useMicCheck((s) => s.failed)
  const failed = useSetup((s) => s.micListFailed)
  const cards = [
    { id: DEFAULT, name: "System default", kind: fallback ?? "This computer's default mic" },
    ...devices.map((d) => ({ id: d.id, name: d.name, kind: kindOf(d) })),
  ]
  const lost = missing !== null && value === missing
  const noMics = listed && devices.length === 0 && failed === null && value === DEFAULT
  const chosen = cards.find((c) => c.id === value) ?? cards[0]!
  return (
    <Layout
      n={1}
      title="Which mic should Hark listen to?"
      intro="Pick the mic nearest the pulpit, or the feed from the sound desk. Talk for a moment and watch the line move."
      action={
        <Button
          size="lg"
          className="short:h-10"
          disabled={lost || noMics || checkFailed}
          onClick={() => setup.goto("speech")}
        >
          Use this mic
        </Button>
      }
      card={
        <section data-slot="first-launch-card" className={cn(CARD, "gap-6 short:gap-4")}>
          <Glow />
          <MicWave
            quiet="Talk for a moment"
            head={
              <div className="flex min-w-0 items-center gap-5">
                <img src={soundUrl} alt="" draggable={false} className="size-12 shrink-0" />
                <div className="flex min-w-0 flex-col">
                  <p className="truncate font-display text-3xl leading-tight font-semibold short:text-2xl">
                    {lost ? missing : chosen.name}
                  </p>
                  <p
                    className={cn(
                      "truncate text-sm",
                      lost || noMics ? "text-warning" : "text-text-2",
                    )}
                  >
                    {lost
                      ? "Not found. Pick another, or plug it back in."
                      : noMics
                        ? "No microphone found. Plug one in, then look again."
                        : chosen.kind}
                  </p>
                </div>
              </div>
            }
          />
          {/* More mics than fit scroll here, never the page. The padding keeps
              the chosen ring from being cut. */}
          <RadioGroup
            aria-labelledby="setup-title"
            value={value}
            onValueChange={choose}
            className="-m-1 min-h-0 gap-1 overflow-y-auto p-1"
          >
            {cards.map((c) => (
              <MicRow key={c.id} id={c.id} name={c.name} kind={c.kind} chosen={value === c.id} />
            ))}
            {missing !== null && (
              <MicRow id={missing} name={missing} kind="Not found" chosen={false} missing />
            )}
          </RadioGroup>
          <div role="status" className="empty:hidden">
            {failed && (
              <p className="flex items-start gap-2 text-sm text-warning">
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  Hark couldn't list the mics, so this list may be out of date. Press Look again in
                  a moment. Error: {failed}
                </span>
              </p>
            )}
          </div>
        </section>
      }
      below={
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-2">
          <span className="text-sm text-on-canvas-muted">
            Mic not listed? Check it is plugged in and turned on.
          </span>
          <Button variant="secondary" onClick={() => void setup.lookAgain()}>
            <RotateCcwIcon />
            Look again
          </Button>
        </div>
      }
    />
  )
}

function MicRow({
  id,
  name,
  kind,
  chosen,
  missing = false,
}: {
  id: string
  name: string
  kind: string
  chosen: boolean
  missing?: boolean
}) {
  return (
    <label
      htmlFor={`mic-${id}`}
      data-chosen={chosen}
      className={cn(
        "flex shrink-0 items-center gap-4 rounded-full px-4 py-3 short:py-2",
        chosen ? "bg-raised ring-[1.5px] ring-sel-edge" : "cursor-pointer hover:bg-raised",
        missing && "cursor-default opacity-70 hover:bg-transparent",
      )}
    >
      <RadioGroupItem id={`mic-${id}`} value={id} disabled={missing} />
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</span>
      <span className={cn("truncate text-compact", missing ? "text-warning" : "text-text-2")}>
        {kind}
      </span>
    </label>
  )
}
