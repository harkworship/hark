import { useEffect, useRef, type RefObject } from "react"
import { SparklesIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { cn } from "@/lib/utils"
import { EDITING, type PointEditing, type Sermon } from "../summary-editing"
import { useTranscriptStore } from "@/stores/transcript-store"
import { isSignedOut, type DeckMarks } from "./shared"
import { PointRow } from "./point-row"

/** The points, or what to do to get the first ones. */
export function SummaryPoints({
  heading,
  sermon,
  edit,
  marks,
  lone,
}: {
  heading: RefObject<HTMLHeadingElement | null>
  sermon: Sermon
  edit: PointEditing
  marks: DeckMarks
  lone: boolean
}) {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const count = sermon.paragraphs.length
  const { at, gone, keys } = edit
  const list = useRef<HTMLDivElement>(null)
  // Keep the on-air point in view, so the operator sees where the sermon is.
  useEffect(() => {
    if (marks.onAir < 0) return
    list.current
      ?.querySelector<HTMLElement>("[data-on-air]")
      ?.scrollIntoView?.({ block: "nearest" })
  }, [marks.onAir])

  function turnOn() {
    const held = focusHoldsKeys()
    sermon.toggle()
    // The button goes once Sermon is on.
    if (heading.current) keepFocus(heading.current, held)
  }

  return (
    <div
      ref={list}
      data-part="points"
      className={cn(
        "min-h-0 flex-1 overflow-y-auto px-4 py-3 piece-tiny:py-1! [@container(height<320px)]:flex-none [@container(height<320px)]:overflow-visible [@container(height<320px)]:py-2",
        lone && "[@container(height<104px)]:py-0! [@container(height<104px)]:pl-0",
      )}
    >
      {!sermon.enabled && count === 0 && !gone ? (
        <TurnOnSermon turnOn={turnOn} />
      ) : count === 0 && !gone ? (
        <FirstPoints
          updating={sermon.status === "updating"}
          listening={listening}
          signedOut={isSignedOut(sermon)}
        />
      ) : (
        <ol aria-label="Points" className="flex flex-col gap-2">
          {/* Keyed by point, so focus on a row's Edit or Drop follows its
            point when a rewrite adds one above. A row whose point is
            reworded or gone goes, and focus moves to the heading. The
            editor's row keeps one key, wherever its point went, so a
            rewrite under it keeps what was typed. */}
          {sermon.paragraphs
            .map((text, i) => (
              <PointRow
                key={i === at ? EDITING : keys[i]}
                index={i}
                text={text}
                mine={!!sermon.mine[i]}
                edit={edit}
                marks={marks}
              />
            ))
            .concat(
              // The same row, so an editor whose point goes keeps its field and focus.
              gone ? (
                <PointRow key={EDITING} index={count} text={null} edit={edit} marks={marks} />
              ) : (
                []
              ),
            )}
        </ol>
      )}
    </div>
  )
}

function TurnOnSermon({ turnOn }: { turnOn: () => void }) {
  return (
    <div className="flex h-full flex-col items-start justify-center gap-3">
      {/* A strip, or a box under 256px both ways, keeps the button in
          view; the header already says Sermon is off. */}
      <p className="max-w-prose text-sm text-text-2 piece-strip:hidden [@container(height<256px)_and_(width<256px)]:hidden">
        Turn on Sermon to listen and write the main points as the preacher speaks.
      </p>
      {/* A narrow column wraps the label rather than cut it. A small
          square has room for a circle under the header and no more. */}
      <Button
        size="sm"
        title="Turn on Sermon"
        onClick={turnOn}
        className="piece-narrow:h-auto piece-narrow:max-w-full piece-narrow:py-1.5 piece-narrow:text-left piece-narrow:whitespace-normal piece-tiny:size-8 piece-tiny:p-0! [@container(height<104px)_and_(width<352px)]:size-8 [@container(height<104px)_and_(width<352px)]:p-0!"
      >
        <SparklesIcon />
        <span className="piece-tiny:sr-only [@container(height<104px)_and_(width<352px)]:sr-only">
          Turn on Sermon
        </span>
      </Button>
    </div>
  )
}

function FirstPoints({
  updating,
  listening,
  signedOut,
}: {
  updating: boolean
  listening: boolean
  signedOut: boolean
}) {
  if (updating) {
    return (
      <div aria-hidden className="flex flex-col gap-2">
        {[0, 1].map((i) => (
          <div key={i} className="flex items-center gap-3 rounded-md bg-inset px-3 py-3">
            <span className="size-6 shrink-0 animate-pulse rounded-full bg-control" />
            <span className="h-3 flex-1 animate-pulse rounded-full bg-control" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <p className="max-w-prose text-sm text-text-2">
      {!listening
        ? "Start listening and the points show here as the preacher speaks."
        : signedOut
          ? "Sign in and the points show here as the preacher speaks."
          : "The first points come after about 150 words."}
    </p>
  )
}
