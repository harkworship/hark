/**
 * What the summary theme Studio adds under the canvas: the samples to try the
 * theme on, whether each reads well, and how a long point splits. The part
 * count is for the operator only. The room never sees it.
 */
import { useEffect, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { mediaUrl } from "@/lib/media-ref"
import type { PixelImage, Readability } from "@/lib/readability"
import { SAMPLE_CHIPS, sampleFill, type SampleId } from "@/lib/summary-samples"
import { darkenSummary, hasPhoto, judgeSummary, READ_SAMPLES } from "@/lib/summary-readability"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideMaster } from "@/types"
import { Chip } from "../shell"
import { useLiveSample } from "./use-live-sample"
import { studioUi, useStudioUi } from "../slides/studio-ui"

const PHOTO_W = 192
const PHOTO_H = 108

/** A small copy of the background picture, to read its pixels. Null until it loads, or when it can't be read. */
function usePhoto(master: SlideMaster | null): PixelImage | null {
  const src = master && hasPhoto(master) ? (master.background.image?.src ?? null) : null
  const [photo, setPhoto] = useState<{ src: string; image: PixelImage } | null>(null)
  useEffect(() => {
    if (!src) return
    let stale = false
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas")
        canvas.width = PHOTO_W
        canvas.height = PHOTO_H
        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(img, 0, 0, PHOTO_W, PHOTO_H)
        const data = ctx.getImageData(0, 0, PHOTO_W, PHOTO_H)
        if (!stale) setPhoto({ src, image: { data: data.data, width: PHOTO_W, height: PHOTO_H } })
      } catch {
        // A picture the browser won't let us read is left unchecked.
      }
    }
    img.src = mediaUrl(src)
    return () => {
      stale = true
    }
  }, [src])
  return photo && photo.src === src ? photo.image : null
}

/** The verdict on each of the three samples, for the theme as it stands in the draft. */
function useReadings(): (Readability | null)[] {
  const master = usePresentationStore((s) => s.draft?.master ?? null)
  const live = useLiveSample()
  const photo = usePhoto(master)
  return useMemo(
    () =>
      master
        ? READ_SAMPLES.map((id) => judgeSummary(master, sampleFill(master, id, live).fill, photo))
        : [],
    [master, live, photo],
  )
}

/** Amber in the top bar when a sample is hard to read. Nothing when all are fine. */
export function HardToReadChip() {
  const bad = useReadings().filter((r) => r && !r.ok).length
  if (bad === 0) return null
  return (
    <span
      role="status"
      className="flex h-8 items-center gap-2 rounded-full border border-warning/60 bg-warning/10 px-3 text-compact text-text"
    >
      <span aria-hidden className="size-2 rounded-full bg-warning" />
      {bad === 1 ? "1 sample hard to read" : `${bad} samples hard to read`}
    </span>
  )
}

export function SummaryBar() {
  const sample = useStudioUi((s) => s.sample)
  const master = usePresentationStore((s) => s.draft?.master ?? null)
  const live = useLiveSample()
  const readings = useReadings()
  const chips = SAMPLE_CHIPS.filter((c) => c.id !== "live" || live)
  const at = READ_SAMPLES.indexOf(sample as (typeof READ_SAMPLES)[number])
  const photo = usePhoto(master)
  const now = master ? sampleFill(master, sample, live) : null
  const result =
    at >= 0 ? (readings[at] ?? null) : master && now ? judgeSummary(master, now.fill, photo) : null
  const bad = !!result && !result.ok
  const picture = !!master && hasPhoto(master)
  const label = SAMPLE_CHIPS.find((c) => c.id === sample)?.label ?? ""
  const hard = (id: SampleId) => {
    // Today's summary is judged only while it's picked, so its dot agrees with the line below.
    if (id === sample) return bad
    const i = READ_SAMPLES.indexOf(id as (typeof READ_SAMPLES)[number])
    return i >= 0 && !!readings[i] && !readings[i]!.ok
  }
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-hairline px-6 py-2">
      <div
        className="flex min-w-0 items-center gap-2 overflow-x-auto"
        role="group"
        aria-label="Try it with"
      >
        <span aria-hidden className="shrink-0 text-compact text-text-2">
          Try it with
        </span>
        {chips.map((c) => (
          <Chip
            key={c.id}
            on={sample === c.id}
            className="h-8"
            aria-label={hard(c.id) ? `${c.label}, hard to read` : c.label}
            onClick={() => studioUi.set({ sample: c.id })}
          >
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              {hard(c.id) && <span aria-hidden className="size-2 rounded-full bg-warning" />}
              {c.label}
            </span>
          </Chip>
        ))}
        {now && now.parts > 1 && (
          <span className="ml-auto shrink-0 text-compact text-text-2" data-testid="part-note">
            Part 1 of {now.parts}
          </span>
        )}
      </div>
      <div className={cn("min-h-8 text-compact")}>
        {bad ? (
          <div
            role="status"
            className="flex min-w-0 items-center gap-3 rounded-full border border-warning/60 bg-warning/10 py-1 pr-1 pl-3"
          >
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
            <span className="truncate text-text">
              <span className="font-semibold">Hard to read · {label}</span>
              <span className="text-text-2">
                {" "}
                · {picture ? "Darken the photo" : "Change the text or background colour"}
              </span>
            </span>
            {picture && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => usePresentationStore.getState().replaceMaster(darkenSummary)}
              >
                Darken photo
              </Button>
            )}
          </div>
        ) : result ? (
          <p className="flex h-8 items-center gap-2 text-text-2" role="status">
            <span aria-hidden className="size-2 rounded-full bg-text-2" />
            Easy to read · {label}
          </p>
        ) : (
          <p className="flex h-8 items-center text-text-2" role="status">
            {master?.background.type === "video"
              ? "Not checked · The readability check does not cover video"
              : "Checking how easy this is to read"}
          </p>
        )}
      </div>
    </div>
  )
}
