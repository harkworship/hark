import { CheckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { openSettings } from "@/lib/settings-dialog"
import { SPEED_CHOICES } from "@/lib/speed-choices"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useSpeechModel } from "@/lib/speech-model"
import { cn, TALL_HIT } from "@/lib/utils"
import { Card, SectionHead, SwitchRow } from "./parts"
import { SpeechModel } from "./speech-model"

/** Settings marks a choice in white, as it marks the section in use. */
const CHOSEN = "data-checked:bg-chalk data-checked:hover:bg-chalk"

export function SpeechSection() {
  const provider = useSettingsStore((s) => s.sttProvider)
  const setProvider = useSettingsStore((s) => s.setSttProvider)
  const hasKey = useSettingsStore((s) => s.deepgramApiKey !== null)
  const downloading = useSpeechModel((s) => s.received !== null)
  const keep = useSettingsStore((s) => s.saveTranscripts)
  const setKeep = useSettingsStore((s) => s.setSaveTranscripts)
  // Hark reads both choices when it starts listening, so a change waits for the next start.
  const listening = useTranscriptStore(
    (s) => s.isTranscribing || s.connectionStatus === "connecting",
  )

  return (
    <>
      <SectionHead
        title="Speech to text"
        intro="Hark turns the sermon into words, then looks for verses in them. Choose where that happens."
      />
      <div className="relative">
        <RadioGroup
          aria-label="Where speech turns into words"
          value={provider}
          onValueChange={(v) => setProvider(v as typeof provider)}
          className="gap-3"
        >
          <Choice
            value="deepgram"
            title="Online with Deepgram"
            detail="Most accurate. Needs an internet connection and a Deepgram key."
            aside={
              hasKey ? (
                <span className="flex items-center gap-1.5">
                  <CheckIcon className="size-4" aria-hidden />
                  Key saved
                </span>
              ) : (
                <span className="block w-20" />
              )
            }
          />
          <Choice
            value="whisper"
            title="On this computer with Whisper"
            detail="Works offline after a one-time download. Needs a fast computer."
            aside="No key needed"
          />
        </RadioGroup>
        {/* Drawn in the corner of the first choice but kept out of the group:
            Shift+Tab can't get past another control inside one. */}
        {!hasKey && (
          <Button
            variant="link"
            size="xs"
            className={cn(TALL_HIT, "absolute top-4 right-5")}
            onClick={() => openSettings("api-keys")}
          >
            Add a key
          </Button>
        )}
      </div>
      {listening && <NextTime />}
      {/* A download keeps its progress and Cancel in view after a switch to Deepgram. */}
      {(provider === "whisper" || downloading) && (
        <Card>
          <SpeechModel autoCheck={false} onUseDeepgram={() => setProvider("deepgram")} />
          {provider === "whisper" && <SpeedOptions />}
        </Card>
      )}
      <Card>
        <SwitchRow
          id="keep-transcripts"
          title="Keep transcripts"
          detail="Saves the words Hark hears to help tune verse detection. They stay on this computer."
        >
          <Switch id="keep-transcripts" checked={keep} onCheckedChange={setKeep} />
        </SwitchRow>
        {listening && <NextTime />}
      </Card>
    </>
  )
}

function NextTime() {
  return (
    <p className="-mt-2 text-compact text-text-2">Applies the next time Hark starts listening.</p>
  )
}

function Choice({
  value,
  title,
  detail,
  aside,
}: {
  value: string
  title: string
  detail: string
  aside: React.ReactNode
}) {
  const id = `speech-${value}`
  return (
    <div className="flex items-start gap-3 rounded-card bg-control px-5 py-4 ring-1 ring-hairline has-[>button[data-state=checked]]:ring-2 has-[>button[data-state=checked]]:ring-sel-edge">
      <RadioGroupItem id={id} value={value} className={cn(CHOSEN, "mt-0.5")} />
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
        <span className="text-sm font-semibold text-text">{title}</span>
        <span className="text-compact text-text-2">{detail}</span>
      </label>
      <span className="shrink-0 text-compact text-text-2">{aside}</span>
    </div>
  )
}

/** Where Whisper runs. Only matters for speech on this computer. */
function SpeedOptions() {
  const mode = useSettingsStore((s) => s.aiAcceleration)
  const setMode = useSettingsStore((s) => s.setAiAcceleration)
  return (
    <div className="flex flex-col gap-3">
      <p id="speed-label" className="text-compact font-medium text-text-2">
        Speed
      </p>
      <RadioGroup
        aria-labelledby="speed-label"
        value={mode}
        onValueChange={(v) => setMode(v as typeof mode)}
        className="flex flex-wrap gap-x-6 gap-y-2"
      >
        {SPEED_CHOICES.map(([value, label]) => (
          <div key={value} className="flex items-center gap-2">
            <RadioGroupItem id={`speed-${value}`} value={value} className={CHOSEN} />
            <label htmlFor={`speed-${value}`} className="cursor-pointer text-compact text-text">
              {label}
            </label>
          </div>
        ))}
      </RadioGroup>
      <p className="text-compact text-text-2">
        Choose Processor only if the screens stutter. Speech uses it the next time Hark starts
        listening, and verse matching after Hark restarts.
      </p>
    </div>
  )
}
