import { useId } from "react"
import type { Arrowhead, ShapeElement, SlideGradient } from "@/types/presentation"
import { DEFAULT_INSET } from "@/types/presentation"
import { arrowShape, arrowSize, dashArray } from "@/lib/shape-path"
import { mediaUrl } from "@/lib/media-ref"
import { TextBlock } from "./text-body"

/** SVG gradient def for a shape fill. Radial gradients with `circle` stay round. */
function SvgGradient({ id, g, w, h }: { id: string; g: SlideGradient; w: number; h: number }) {
  const stops = (g.stops ?? []).map((s, i) => (
    <stop key={i} offset={`${s.position}%`} stopColor={s.color} />
  ))
  if (g.type === "radial") {
    if (g.shape === "circle") {
      const cx = ((g.cx ?? 50) / 100) * w
      const cy = ((g.cy ?? 50) / 100) * h
      const r = Math.max(1, (Math.min(w, h) / 2) * ((g.radius ?? 50) / 50))
      return (
        <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={r}>
          {stops}
        </radialGradient>
      )
    }
    return (
      <radialGradient id={id} cx={`${g.cx ?? 50}%`} cy={`${g.cy ?? 50}%`} r={`${g.radius ?? 50}%`}>
        {stops}
      </radialGradient>
    )
  }
  return (
    <linearGradient id={id} gradientTransform={`rotate(${(g.angle ?? 0) - 90} 0.5 0.5)`}>
      {stops}
    </linearGradient>
  )
}

/** A marker for one end of a line. The tip sits on the line end, so the marker is drawn pointing along +x and oriented by the SVG. */
function ArrowMarker({
  id,
  arrow,
  color,
  width,
  start,
}: {
  id: string
  arrow: Arrowhead
  color: string
  width: number
  start: boolean
}) {
  const size = arrowSize(arrow, width)
  const open = arrow.type === "arrow"
  return (
    <marker
      id={id}
      markerUnits="userSpaceOnUse"
      markerWidth={size.len}
      markerHeight={size.w}
      refX={start ? 0 : size.len}
      refY={size.w / 2}
      orient={start ? "auto-start-reverse" : "auto"}
      viewBox={`0 0 ${size.len} ${size.w}`}
      overflow="visible"
    >
      <path
        d={arrowShape(arrow, size)}
        fill={open ? "none" : color}
        stroke={open ? color : "none"}
        strokeWidth={open ? Math.max(1, width) : 0}
        strokeLinejoin="round"
      />
    </marker>
  )
}

/** SVG shape: a rounded rect, an ellipse or pie sector, a line or a ready-made path. */
export function ShapeView({ el }: { el: ShapeElement }) {
  const uid = useId().replace(/:/g, "")
  const w = el.w
  const h = el.h
  const sw = el.strokeWidth
  const filter = el.shadow
    ? `drop-shadow(${el.shadow.x}px ${el.shadow.y}px ${el.shadow.blur}px ${el.shadow.color})`
    : undefined
  const strokeColor = sw > 0 ? el.stroke : "none"
  const dash = dashArray(el.dash, sw)

  const useGrad = el.fillType === "gradient" && !!el.fillGradient
  const gradId = `pgrad-${el.id}-${uid}`
  const clipId = `pclip-${el.id}-${uid}`
  const headId = `phead-${el.id}-${uid}`
  const tailId = `ptail-${el.id}-${uid}`
  const image = el.imageFill
  const fillValue = useGrad ? `url(#${gradId})` : el.fill

  const svgProps = {
    // A percentage of a box with no width is nothing, which hides an upright line.
    width: w < 1 ? 1 : "100%",
    height: h < 1 ? 1 : "100%",
    viewBox: `0 0 ${Math.max(1, w)} ${Math.max(1, h)}`,
    preserveAspectRatio: "none" as const,
    style: { overflow: "visible" as const, filter, display: "block" as const },
  }

  const markers = (
    <>
      {el.head && <ArrowMarker id={headId} arrow={el.head} color={el.stroke} width={sw} start />}
      {el.tail && (
        <ArrowMarker id={tailId} arrow={el.tail} color={el.stroke} width={sw} start={false} />
      )}
    </>
  )
  const markerProps = {
    markerStart: el.head ? `url(#${headId})` : undefined,
    markerEnd: el.tail ? `url(#${tailId})` : undefined,
  }

  const defs = (
    <defs>
      {useGrad && <SvgGradient id={gradId} g={el.fillGradient!} w={w} h={h} />}
      {markers}
    </defs>
  )

  // The outline as a shape of its own, so a picture fill and the stroke can share it.
  const outline = (props: { fill: string; stroke: string; strokeWidth: number }) => {
    if (el.shape === "path") {
      return (
        <path
          d={el.path ?? ""}
          fill={props.fill}
          stroke={props.stroke}
          strokeWidth={props.strokeWidth}
          strokeDasharray={props.stroke === "none" ? undefined : dash}
          strokeLinecap={el.lineCap}
          strokeLinejoin="round"
          {...(props.stroke === "none" ? null : markerProps)}
        />
      )
    }
    if (el.shape === "rect") {
      return (
        <rect
          x={sw / 2}
          y={sw / 2}
          width={Math.max(0, w - sw)}
          height={Math.max(0, h - sw)}
          rx={el.radius}
          ry={el.radius}
          fill={props.fill}
          stroke={props.stroke}
          strokeWidth={props.strokeWidth}
          strokeDasharray={props.stroke === "none" ? undefined : dash}
        />
      )
    }
    return (
      <ellipse
        cx={w / 2}
        cy={h / 2}
        rx={Math.max(0, (w - sw) / 2)}
        ry={Math.max(0, (h - sw) / 2)}
        fill={props.fill}
        stroke={props.stroke}
        strokeWidth={props.strokeWidth}
        strokeDasharray={props.stroke === "none" ? undefined : dash}
      />
    )
  }

  const box = el.textBox
  const text = el.text && (
    <div
      style={
        box
          ? {
              position: "absolute",
              left: `${box[0] * 100}%`,
              top: `${box[1] * 100}%`,
              width: `${box[2] * 100}%`,
              height: `${box[3] * 100}%`,
            }
          : { position: "absolute", inset: 0 }
      }
    >
      <TextBlock body={el.text} fallbackInset={DEFAULT_INSET} />
    </div>
  )

  let svg: React.ReactNode
  if (el.shape === "line") {
    const t = sw > 0 ? sw : 4
    svg = (
      <svg {...svgProps}>
        {defs}
        <line
          x1={t / 2}
          y1={h / 2}
          x2={w - t / 2}
          y2={h / 2}
          stroke={el.stroke}
          strokeWidth={t}
          strokeDasharray={dashArray(el.dash, t)}
          strokeLinecap={el.lineCap ?? "round"}
          {...markerProps}
        />
      </svg>
    )
  } else if (image && (el.shape === "rect" || el.shape === "ellipse" || el.shape === "path")) {
    svg = (
      <svg {...svgProps}>
        {defs}
        <clipPath id={clipId}>{outline({ fill: "#000", stroke: "none", strokeWidth: 0 })}</clipPath>
        <g clipPath={`url(#${clipId})`}>
          <image
            href={mediaUrl(image.src)}
            x={(image.box?.[0] ?? 0) * w}
            y={(image.box?.[1] ?? 0) * h}
            width={(image.box?.[2] ?? 1) * w}
            height={(image.box?.[3] ?? 1) * h}
            preserveAspectRatio={image.fit === "stretch" ? "none" : "xMidYMid slice"}
            transform={
              image.flipX || image.flipY
                ? `translate(${image.flipX ? w : 0} ${image.flipY ? h : 0}) scale(${image.flipX ? -1 : 1} ${image.flipY ? -1 : 1})`
                : undefined
            }
          />
        </g>
        {sw > 0 && outline({ fill: "none", stroke: strokeColor, strokeWidth: sw })}
      </svg>
    )
  } else if (el.shape === "ellipse" && !isFullEllipse(el)) {
    const start = el.startAngle ?? 0
    const end = el.endAngle ?? 360
    const span = (((end - start) % 360) + 360) % 360
    const cx = w / 2
    const cy = h / 2
    const rx = Math.max(0, (w - sw) / 2)
    const ry = Math.max(0, (h - sw) / 2)
    const a0 = (start * Math.PI) / 180
    const a1 = (end * Math.PI) / 180
    const x0 = cx + rx * Math.cos(a0)
    const y0 = cy + ry * Math.sin(a0)
    const x1 = cx + rx * Math.cos(a1)
    const y1 = cy + ry * Math.sin(a1)
    const large = span > 180 ? 1 : 0
    const d = `M ${cx} ${cy} L ${x0} ${y0} A ${rx} ${ry} 0 ${large} 1 ${x1} ${y1} Z`
    svg = (
      <svg {...svgProps}>
        {defs}
        <path
          d={d}
          fill={fillValue}
          stroke={strokeColor}
          strokeWidth={sw}
          strokeLinejoin="round"
          strokeDasharray={dash}
        />
      </svg>
    )
  } else {
    svg = (
      <svg {...svgProps}>
        {defs}
        {outline({ fill: fillValue, stroke: strokeColor, strokeWidth: sw })}
      </svg>
    )
  }

  if (!text) return svg
  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      {svg}
      {text}
    </div>
  )
}

function isFullEllipse(el: ShapeElement): boolean {
  const start = el.startAngle ?? 0
  const end = el.endAngle ?? 360
  const span = (((end - start) % 360) + 360) % 360
  return end - start === 0 || Math.abs(end - start) >= 360 || span === 0
}
