import { useState } from "react"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import {
  WORD_SIZE_MAX,
  WORD_SIZE_MIN,
  WORD_SIZE_STEP,
  useSettingsStore,
} from "@/stores/settings-store"
import { Card, Rule, SectionHead, SwitchRow } from "./parts"

export function WordsSection() {
  const large = useSettingsStore((s) => s.keepWordsLarge)
  const setLarge = useSettingsStore((s) => s.setKeepWordsLarge)

  return (
    <>
      <SectionHead
        title="Words on screen"
        intro="How Hark fits long verses, hymns and songs on the room's screens, whatever their shape."
      />
      <Card>
        <SwitchRow
          id="keep-words-large"
          title="Keep words large"
          detail={
            large
              ? "Words stay at their theme's size. What doesn't fit goes on to the next slide, a whole line at a time."
              : "Words shrink to fit, down to three quarters of their size. What still doesn't fit goes on to the next slide, a whole line at a time."
          }
        >
          <Switch id="keep-words-large" checked={large} onCheckedChange={setLarge} />
        </SwitchRow>
        <Rule />
        <WordSize />
      </Card>
    </>
  )
}

function WordSize() {
  const wordSize = useSettingsStore((s) => s.wordSize)
  const setWordSize = useSettingsStore((s) => s.setWordSize)
  // While the thumb moves only the number changes. Slides split again once,
  // when it's let go, so a drag doesn't redo every slide at each step.
  const [moving, setMoving] = useState<number | null>(null)
  const shown = moving ?? wordSize

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id="word-size-label" className="text-sm font-semibold text-text">
            Word size
          </span>
          {/* One text at every size, so the slider never moves under the pointer. */}
          <p className="text-compact text-text-2">
            Makes verses, hymns and songs bigger than their theme sets them. Bigger words split into
            more slides. References and titles keep their size.
          </p>
        </div>
        <span className="text-sm font-medium text-text tabular-nums">{shown}%</span>
      </div>
      <Slider
        aria-labelledby="word-size-label"
        min={WORD_SIZE_MIN}
        max={WORD_SIZE_MAX}
        step={WORD_SIZE_STEP}
        value={[shown]}
        onValueChange={([v]) => setMoving(v === wordSize ? null : v!)}
        onValueCommit={([v]) => {
          setWordSize(v!)
          setMoving(null)
        }}
      />
      <div className="flex justify-between text-compact text-text-2">
        <span>Theme size</span>
        <span>Twice as big</span>
      </div>
    </div>
  )
}
