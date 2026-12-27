import { useLayoutEffect, useRef } from "react"
import { fitFontSize } from "@/lib/song-style"
import { nextLine, type StageCurrent, type StageData } from "@/lib/stage-text"

/** The surrounding box owns its size. Only remeasure when it or its text changes. */
function StageText({ text, className }: { text: string; className: string }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = box.current
    const words = node?.firstElementChild
    if (!node || !(words instanceof HTMLElement)) return
    if (!text) {
      words.style.fontSize = ""
      return
    }
    const measure = () => {
      if (!node.clientHeight || !node.clientWidth) return
      const max = parseFloat(getComputedStyle(node).fontSize)
      if (!Number.isFinite(max) || max <= 0) return
      const fit = fitFontSize(max, 1, (size) => {
        words.style.fontSize = `${size}px`
        return words.scrollHeight <= node.clientHeight && words.scrollWidth <= node.clientWidth
      })
      words.style.fontSize = `${fit.size}px`
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text])

  return (
    <div ref={box} className={className}>
      <p className="w-full shrink-0 leading-tight [overflow-wrap:anywhere] whitespace-pre-wrap">
        {text}
      </p>
    </div>
  )
}

/** Both the stage window and its monitor supply a size container. */
export function StageLayout({
  current,
  clock,
  coming,
  message,
}: {
  current: StageCurrent
  clock: string
  coming: Pick<StageData, "next" | "planOver"> | null
  message: string
}) {
  const next = coming?.next
  const line = nextLine(coming)
  return (
    <div className="absolute inset-0 flex flex-col gap-[2cqmin] overflow-hidden p-[4cqmin] font-sans text-white">
      <div className="flex shrink-0 items-center justify-between gap-[3cqmin]">
        <div className="min-w-0 text-[3cqmin] leading-tight font-semibold tracking-widest uppercase">
          {current.room && (
            <div className="flex items-center gap-[1cqmin]">
              <span className="size-[1.6cqmin] shrink-0 rounded-full bg-live" />
              <span className="truncate">{current.room}</span>
            </div>
          )}
          <div className="truncate text-white/50">{current.label}</div>
        </div>
        <div className="shrink-0 text-[7cqmin] leading-none font-bold tabular-nums">{clock}</div>
      </div>
      {message && (
        <div className="shrink-0 rounded-[1cqmin] bg-warning px-[3cqmin] py-[1cqmin] text-black">
          <StageText
            text={message}
            className="flex h-[10cqmin] items-center overflow-hidden text-[4.5cqmin] font-bold"
          />
        </div>
      )}
      <StageText
        text={current.text}
        className="flex min-h-0 flex-1 items-center overflow-hidden text-[7cqmin] font-semibold"
      />
      {line && (
        <div className="shrink-0 border-t border-white/20 pt-[2cqmin]">
          <div className="truncate text-[2.5cqmin] font-semibold tracking-widest text-white/40 uppercase">
            {line}
          </div>
          {next?.text && (
            <StageText
              text={next.text}
              className="mt-[1cqmin] h-[14cqmin] overflow-hidden text-[4cqmin] text-white/70"
            />
          )}
        </div>
      )}
    </div>
  )
}
