/** One of the two sample slides a transition is shown between. */
export function SampleSlide({ variant }: { variant: number }) {
  const a = variant === 0
  return (
    <div
      className="absolute inset-0 flex items-center justify-center"
      style={{
        background: a
          ? "linear-gradient(135deg,#1e3a8a,#0f172a)"
          : "linear-gradient(135deg,#6d28d9,#0f172a)",
      }}
    >
      <span className="text-2xl font-semibold tracking-tight text-white/90">
        {a ? "Slide A" : "Slide B"}
      </span>
    </div>
  )
}
