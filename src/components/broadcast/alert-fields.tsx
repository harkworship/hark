import { RadioGroup as RadioGroupPrimitive } from "radix-ui"

/** One choice of a few, as a row of segments. */
export function Segments<T extends string | number>({
  label,
  value,
  options,
  onPick,
}: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onPick: (value: T) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 short:gap-1.5">
      <span className="text-compact font-medium text-text-2">{label}</span>
      <RadioGroupPrimitive.Root
        aria-label={label}
        value={String(value)}
        onValueChange={(v) => {
          const picked = options.find(([o]) => String(o) === v)
          if (picked) onPick(picked[0])
        }}
        className="flex w-full items-center gap-0.5 rounded-full border border-hairline bg-control p-1"
      >
        {options.map(([option, name]) => (
          <RadioGroupPrimitive.Item
            key={option}
            data-slot="segment"
            value={String(option)}
            className="relative h-8 min-w-9 flex-auto cursor-pointer rounded-full border-[1.5px] border-transparent px-2.5 text-sm font-semibold tracking-[-0.005em] whitespace-nowrap text-text-dim outline-none after:absolute after:inset-x-0 after:-inset-y-1 hover:text-text focus-visible:shadow-focus data-checked:border-sel-edge data-checked:bg-sel data-checked:text-sel-text"
          >
            {name}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </div>
  )
}
