import { type CSSProperties, type ReactNode } from "react"
import type { TargetAndTransition } from "motion/react"
import type { ElementAnimation, TextBody, TextInset, TextParagraph } from "@/types/presentation"
import { MotionDiv } from "@/components/ui/motion-div"
import { hasRichText, runStyle } from "@/lib/rich-text"
import { autoNumbers, formatAutoNumber } from "@/lib/bullets"
import { fontStack } from "@/lib/font-stack"
import { mediaUrl } from "@/lib/media-ref"
import { easingToCubic, wipeClips } from "@/lib/transition"
import { textEffectStyle } from "@/lib/element-look"

const NEWLINE = String.fromCharCode(10)
const BULLET = "•  "

/** Per-paragraph build threaded from an animated text element (`byParagraph`). */
export interface ParagraphBuild {
  animation: ElementAnimation
  /** Seconds before the first paragraph starts. */
  delaySeconds: number
  /** Paragraphs below this count are shown. Undefined plays the mount cascade instead. */
  revealedCount?: number
  /** Snap into place instead of animating, for reduced motion. */
  instant?: boolean
}

const PARAGRAPH_STAGGER = 0.12

function paragraphTargets(a: ElementAnimation): {
  initial: TargetAndTransition
  animate: TargetAndTransition
} {
  switch (a.type) {
    case "fly": {
      const off =
        a.direction === "down"
          ? { y: "-0.9em" }
          : a.direction === "left"
            ? { x: "0.9em" }
            : a.direction === "right"
              ? { x: "-0.9em" }
              : { y: "0.9em" }
      return { initial: { opacity: 0, ...off }, animate: { opacity: 1, x: 0, y: 0 } }
    }
    case "zoom":
    case "pop":
      return { initial: { opacity: 0, scale: 0.85 }, animate: { opacity: 1, scale: 1 } }
    case "wipe": {
      const clips = wipeClips(a.direction ?? "right")
      return { initial: { clipPath: clips.from }, animate: { clipPath: clips.to } }
    }
    default:
      return { initial: { opacity: 0 }, animate: { opacity: 1 } }
  }
}

/** A paragraph or line that animates in when `build` is set and renders plain otherwise. */
function Para({
  index,
  build,
  style,
  children,
}: {
  index: number
  build?: ParagraphBuild
  style?: CSSProperties
  children: ReactNode
}) {
  if (!build) return <div style={style}>{children}</div>
  const a = build.animation
  const t = paragraphTargets(a)
  // In a click-driven build, each paragraph toggles with the build cursor.
  // On a slide that comes up already built, it is simply there.
  if (build.revealedCount !== undefined) {
    const revealed = index < build.revealedCount
    return (
      <MotionDiv
        initial={revealed ? t.animate : t.initial}
        animate={revealed ? t.animate : t.initial}
        transition={
          !revealed
            ? { duration: build.instant ? 0 : 0.15 }
            : build.instant
              ? { duration: 0 }
              : a.type === "pop"
                ? {
                    type: "spring",
                    bounce: 0.4,
                    duration: a.durationMs / 1000,
                    delay: build.delaySeconds,
                  }
                : {
                    duration: a.durationMs / 1000,
                    ease: easingToCubic("ease-out"),
                    delay: build.delaySeconds,
                  }
        }
        style={style}
      >
        {children}
      </MotionDiv>
    )
  }
  const delay = build.delaySeconds + index * PARAGRAPH_STAGGER
  return (
    <MotionDiv
      initial={t.initial}
      animate={t.animate}
      transition={
        a.type === "pop"
          ? { type: "spring", bounce: 0.4, duration: a.durationMs / 1000, delay }
          : { duration: a.durationMs / 1000, ease: easingToCubic("ease-out"), delay }
      }
      style={style}
    >
      {children}
    </MotionDiv>
  )
}

function cssLineHeight(v: TextParagraph["lineHeight"]): CSSProperties["lineHeight"] {
  if (v === undefined) return undefined
  return typeof v === "number" ? v : `${v.px}px`
}

/** What a paragraph shows in the bullet column, or null when it has no bullet. */
function BulletMark({
  p,
  body,
  number,
}: {
  p: TextParagraph
  body: TextBody
  number: number | null
}) {
  const bullet = p.bullet
  if (!bullet) return null
  const first = p.runs[0]
  const size = (first?.fontSize ?? body.fontSize) * (bullet.size ?? 1)
  const hang = Math.min(0, p.hanging ?? 0)
  const common: CSSProperties = {
    display: "inline-block",
    minWidth: hang < 0 ? -hang : undefined,
    marginRight: hang < 0 ? undefined : "0.3em",
    textIndent: 0,
    textDecoration: "none",
    fontStyle: "normal",
    letterSpacing: 0,
    fontSize: size,
    color: bullet.color ?? first?.color ?? body.color,
    ...(bullet.font ? { fontFamily: fontStack(bullet.font) } : null),
  }
  if (bullet.image) {
    return (
      <span data-bullet="" style={common}>
        <img
          src={mediaUrl(bullet.image)}
          alt=""
          draggable={false}
          style={{ height: "0.9em", width: "auto", verticalAlign: "-0.1em" }}
        />
      </span>
    )
  }
  const label = bullet.auto && number !== null ? formatAutoNumber(bullet.auto, number) : bullet.char
  if (!label) return null
  return (
    <span data-bullet="" style={common}>
      {label}
    </span>
  )
}

/**
 * Renders rich paragraphs and runs when present, which keeps per-run styling,
 * alignment, spacing and bullets from a PowerPoint import. Falls back to plain
 * `text`. The parent applies box-level font, size and color, and runs only
 * override them. With `build`, each paragraph animates in sequence.
 */
export function TextContent({ el, build }: { el: TextBody; build?: ParagraphBuild }) {
  if (hasRichText(el)) {
    const paras = el.paragraphs!
    const numbers = autoNumbers(paras)
    const legacyNumberAt = (i: number) =>
      paras.slice(0, i + 1).filter((q) => !q.bullet && (q.list ?? el.list) === "number").length
    return (
      <>
        {paras.map((p, pi) => {
          const list = p.list ?? el.list ?? "none"
          const align = p.align ?? el.align
          const empty = p.runs.every((r) => r.text.length === 0)
          const spans = empty
            ? " "
            : p.runs.map((r, ri) => (
                <span key={ri} style={runStyle(r, el)}>
                  {r.text}
                </span>
              ))
          const spacing: CSSProperties = {
            // Only the converter sets this, for a paragraph smaller than its box.
            fontSize: p.fontSize,
            textAlign: align,
            lineHeight: cssLineHeight(p.lineHeight),
            // Padding, not margin: PowerPoint adds the space after one paragraph
            // to the space before the next.
            paddingTop: pi > 0 ? p.spaceBefore : undefined,
            paddingBottom: p.spaceAfter,
          }
          if (p.bullet) {
            const hang = Math.min(0, p.hanging ?? 0)
            const indent = Math.max(p.indent ?? 0, -hang)
            return (
              <Para
                key={pi}
                index={pi}
                build={build}
                style={{
                  ...spacing,
                  paddingLeft: indent || undefined,
                  textIndent: hang || undefined,
                }}
              >
                {!empty && <BulletMark p={p} body={el} number={numbers[pi] ?? null} />}
                {spans}
              </Para>
            )
          }
          const indentStyle: CSSProperties =
            p.indent || p.hanging
              ? { paddingLeft: p.indent, textIndent: p.hanging }
              : list !== "none"
                ? { paddingLeft: "1.3em", textIndent: "-1.3em" }
                : {}
          if (list !== "none") {
            const marker = list === "number" ? `${legacyNumberAt(pi)}. ` : BULLET
            return (
              <Para key={pi} index={pi} build={build} style={{ ...spacing, ...indentStyle }}>
                <span style={{ textDecoration: el.underline ? "underline" : "none" }}>
                  {marker}
                </span>
                {spans}
              </Para>
            )
          }
          return (
            <Para key={pi} index={pi} build={build} style={{ ...spacing, ...indentStyle }}>
              {spans}
            </Para>
          )
        })}
      </>
    )
  }

  const list = el.list ?? "none"
  if (list !== "none") {
    return (
      <>
        {el.text.split(NEWLINE).map((line, i) => (
          <Para
            key={i}
            index={i}
            build={build}
            style={{ paddingLeft: "1.3em", textIndent: "-1.3em" }}
          >
            {list === "number" ? `${i + 1}. ` : BULLET}
            {line || " "}
          </Para>
        ))}
      </>
    )
  }
  if (build) {
    return (
      <>
        {el.text.split(NEWLINE).map((line, i) => (
          <Para key={i} index={i} build={build}>
            {line || " "}
          </Para>
        ))}
      </>
    )
  }
  return <>{el.text}</>
}

/**
 * A box of text filling its parent: the inset padding, the vertical anchor and
 * the text itself. Text elements, shape text and table cells all draw with it.
 * The node marked `data-text-flow` holds the paragraphs and grows with them, so
 * its scroll size is the text's natural size at this width.
 * `fallbackInset` is what an unset inset means: nothing for a text element,
 * which older decks rely on, and PowerPoint's default for shapes and cells.
 */
export function TextBlock({
  body,
  build,
  fallbackInset,
  fill = true,
}: {
  body: TextBody
  build?: ParagraphBuild
  fallbackInset?: TextInset
  fill?: boolean
}) {
  const justify =
    body.vAlign === "top" ? "flex-start" : body.vAlign === "bottom" ? "flex-end" : "center"
  const inset = body.inset ?? fallbackInset
  const vertical = body.vertical && body.vertical !== "horz" ? body.vertical : undefined
  const rich = hasRichText(body)
  return (
    <div
      style={{
        width: "100%",
        height: fill ? "100%" : undefined,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: justify,
        // Text that outgrows its box runs past it, as in PowerPoint, so a tall
        // title is never cut off on the screen. A table cell grows its row instead.
        overflow: "visible",
        flexGrow: fill ? undefined : 1,
        padding: inset ? `${inset.t}px ${inset.r}px ${inset.b}px ${inset.l}px` : undefined,
        writingMode: vertical ? "vertical-rl" : undefined,
        transform: vertical === "vert270" ? "rotate(180deg)" : undefined,
      }}
    >
      <div
        data-text-flow=""
        style={{
          width: vertical ? undefined : "100%",
          inlineSize: vertical ? "100%" : undefined,
          columnCount: body.columns && body.columns.count > 1 ? body.columns.count : undefined,
          columnGap: body.columns && body.columns.count > 1 ? body.columns.gap : undefined,
          fontFamily: fontStack(body.fontFamily),
          fontSize: body.fontSize,
          fontWeight: body.fontWeight,
          color: body.color,
          fontStyle: body.italic ? "italic" : "normal",
          // Rich text draws underline on each run, so a run can have it off.
          textDecoration: body.underline && !rich ? "underline" : "none",
          textAlign: body.align,
          // Early converted decks put exact spacing here; it belongs on paragraphs.
          lineHeight: cssLineHeight(body.lineHeight as TextParagraph["lineHeight"]),
          letterSpacing: body.letterSpacing,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          textShadow: body.shadow
            ? `${body.shadow.x}px ${body.shadow.y}px ${body.shadow.blur}px ${body.shadow.color}`
            : undefined,
          WebkitTextStroke: body.outline
            ? `${body.outline.width}px ${body.outline.color}`
            : undefined,
          // Paint the fill over the stroke so the outline sits behind the glyphs.
          paintOrder: body.outline ? "stroke fill" : undefined,
          // A Studio effect replaces the plain shadow and outline above.
          ...textEffectStyle(body.effect, body.color, body.fontSize),
        }}
      >
        <TextContent el={body} build={build} />
      </div>
    </div>
  )
}
