/** Setup: how fast this computer turns speech into words, and what does it. */
import { useSpeechModel, speechModel, verdictWords } from "@/lib/speech-model"
import { useEffect } from "react"
import { cn } from "@/lib/utils"
import {
  LoaderCircleIcon,
  TriangleAlertIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useSetup, speechCanContinue, setup } from "@/engine/first-launch"
import { useSettingsStore } from "@/stores/settings-store"
import { useServiceKeys } from "@/lib/service-keys"
import { RadioGroup } from "@/components/ui/radio-group"
import { SpeechModel } from "@/components/settings/speech-model"
import { KeyField } from "@/components/settings/keys-section"
import { invoke } from "@tauri-apps/api/core"
import { CARD, Glow, Layout } from "./layout"
import { Choice } from "./parts"

/** Where the speed check puts this computer, on a three-part scale. */
const SCALE = ["Too slow", "Just enough", "Comfortable"] as const

/** The speed check's verdict, which it starts itself the first time it shows. */
function Verdict() {
  const check = useSpeechModel((s) => s.check)
  const checking = useSpeechModel((s) => s.checking)
  const failed = useSpeechModel((s) => s.check === null && !s.checking && s.error !== null)

  useEffect(() => {
    void speechModel.refresh()
    const s = useSpeechModel.getState()
    if (s.check === null && !s.checking && s.error === null) void speechModel.checkSpeed()
  }, [])

  const v = check?.verdict
  const busy = checking || (!check && !failed)
  const warn = v !== undefined && v !== "good" && v !== "slow"
  const level = v === "good" ? 2 : v === "slow" ? 1 : v === undefined ? -1 : 0
  const title = busy
    ? "Timing a short clip…"
    : failed
      ? "Hark couldn't time this computer"
      : v === "good"
        ? "This computer can keep up"
        : v === "slow"
          ? "This computer just keeps up"
          : v === "too_slow"
            ? "Too slow on this computer"
            : v === "old_processor"
              ? "This processor is too old"
              : "Not enough free memory"
  return (
    <section
      role="status"
      data-slot="setup-verdict"
      data-verdict={busy ? "checking" : failed ? "failed" : v}
      className={cn(CARD, "shrink-0 gap-4 py-6 short:gap-3 short:py-5 tight:py-4")}
    >
      <Glow />
      <div className="flex items-center gap-3">
        {busy ? (
          <LoaderCircleIcon aria-hidden className="size-6 shrink-0 animate-spin text-text-2" />
        ) : warn || failed ? (
          <TriangleAlertIcon aria-hidden className="size-6 shrink-0 text-warning" />
        ) : (
          <CircleCheckIcon aria-hidden className="size-6 shrink-0" />
        )}
        <h3
          className={cn(
            "font-display text-3xl leading-tight font-semibold short:text-2xl",
            (warn || failed) && "text-warning",
          )}
        >
          {title}
        </h3>
        {failed && (
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            onClick={() => void speechModel.checkSpeed()}
          >
            Check again
          </Button>
        )}
      </div>
      {check && !checking && <p className="text-sm text-text-2">{verdictWords(check)}</p>}
      <div aria-hidden className="grid grid-cols-3 gap-1.5">
        {SCALE.map((label, i) => (
          <span key={label} className="flex flex-col gap-2">
            <span
              className={cn(
                "h-1 rounded-full",
                i !== level ? "bg-meter-off" : warn ? "bg-warning" : "bg-chalk",
              )}
            />
            <span
              className={cn(
                "text-compact",
                i !== level ? "text-text-3" : warn ? "font-semibold text-warning" : "font-semibold",
              )}
            >
              {label}
            </span>
          </span>
        ))}
      </div>
    </section>
  )
}

export function HearingStep() {
  const offline = useSetup((s) => s.offline)
  const key = useSettingsStore((s) => s.deepgramApiKey)
  const rejected = useServiceKeys((s) => s.deepgram.status === "rejected")
  const modelReady = useSpeechModel((s) => s.status?.ready ?? false)
  const verdict = useSpeechModel((s) => s.check?.verdict)
  const checkFailed = useSpeechModel((s) => s.check === null && !s.checking && s.error !== null)
  const downloading = useSpeechModel((s) => s.received !== null)
  const ready = speechCanContinue(
    key,
    offline,
    modelReady,
    downloading,
    verdict === "old_processor",
  )
  return (
    <Layout
      n={2}
      title="How should Hark hear the sermon?"
      intro="Hark writes down what the preacher says, then looks for verses in it. It times a short clip on this computer to help you choose."
      back="mic"
      hint={
        offline && downloading && !modelReady
          ? "The model keeps downloading while you carry on."
          : null
      }
      action={
        ready ? (
          <Button
            size="lg"
            className="short:h-10"
            onClick={() => {
              useSettingsStore.getState().setSttProvider(offline ? "whisper" : "deepgram")
              setup.goto("library")
            }}
          >
            Continue
          </Button>
        ) : (
          // Disabled, so the label says what is missing.
          <Button size="lg" className="short:h-10" disabled>
            {offline
              ? verdict === "old_processor"
                ? "Choose Deepgram to continue"
                : verdict === "low_memory"
                  ? "Free some memory, or choose Deepgram"
                  : checkFailed
                    ? "Check again, or choose Deepgram"
                    : "Download the speech model to continue"
              : rejected
                ? "Paste a working key to continue"
                : "Paste a key to continue"}
          </Button>
        )
      }
      card={
        <>
          <Verdict />
          <RadioGroup
            aria-labelledby="setup-title"
            value={offline ? "whisper" : "deepgram"}
            onValueChange={(v) => (v === "whisper" ? setup.useOffline() : setup.useKey())}
            className="grid min-h-0 grid-cols-2 items-start gap-4 overflow-y-auto p-0.5 short:gap-3"
          >
            <Choice
              value="whisper"
              chosen={offline}
              title="On this computer"
              detail="Uses Whisper. Nothing leaves this computer, and it keeps working if the internet drops."
              points={["Works offline", "No key needed"]}
            >
              {/* A download keeps its progress and Cancel in view after a switch to Deepgram. */}
              {(offline || downloading) && (
                <SpeechModel autoCheck verdict={false} onUseDeepgram={setup.useKey} />
              )}
            </Choice>
            <Choice
              value="deepgram"
              chosen={!offline}
              title="Online with Deepgram"
              detail="The most accurate option. Needs an internet connection and a free Deepgram key."
              points={["Most accurate", "Needs a key"]}
            >
              {!offline && (
                <>
                  <KeyField service="deepgram" />
                  {!key && (
                    <div className="flex flex-col items-start gap-2 text-compact text-text-2">
                      <span>
                        No key yet? Sign up free at console.deepgram.com, then copy one from API
                        Keys.
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void invoke("open_key_page", { service: "deepgram" })}
                      >
                        <ExternalLinkIcon />
                        Open Deepgram
                      </Button>
                    </div>
                  )}
                </>
              )}
            </Choice>
          </RadioGroup>
        </>
      }
    />
  )
}
