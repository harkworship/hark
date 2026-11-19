/** A text role in the Text drawer: its name, font and size. Picking it picks the words. */
import { cn } from "@/lib/utils"
import { themeUi, useThemeUi } from "./studio-ui"
import { familyName } from "./fonts"

export function RoleRow({
  role,
  title,
  style,
  children,
}: {
  role: "verse" | "reference"
  title: string
  style: { fontFamily: string; fontSize: number }
  children?: React.ReactNode
}) {
  const on = useThemeUi((s) => s.sel === role)
  return (
    <div className={cn("rounded-[16px] bg-control p-1", on && "ring-2 ring-chalk")}>
      <button
        type="button"
        aria-pressed={on}
        onClick={() => themeUi.set({ sel: role })}
        className="flex w-full flex-col items-start rounded-[12px] px-3 py-2 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus"
      >
        <span className="text-[14px] font-semibold text-text">{title}</span>
        <span className="text-[13px] text-text-2" style={{ fontFamily: `"${style.fontFamily}"` }}>
          {familyName(style.fontFamily)} · {style.fontSize} pt
        </span>
      </button>
      {children}
    </div>
  )
}
