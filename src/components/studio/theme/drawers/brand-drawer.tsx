/** Brand: the church's colours, fonts and logo. */
import { StudioMenu, Section, Helper, Tip, StudioPopover } from "../../shell"
import { draft, placeLogo, themeColours, undo, applyBrandKit } from "../actions"
import { useBrandStore, isKitEmpty } from "@/stores/brand-store"
import { BUNDLED_FONTS } from "../fonts"
import { focusAdded, keysToSlideWhenGone } from "../focus"
import { useThemeUi, themeUi } from "../studio-ui"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { isRepeat } from "@/lib/double-click"
import { pickThemeBackgroundImage } from "@/lib/theme-designer-files"
import { Trash2Icon, XIcon, PlusIcon, UndoIcon, WandSparklesIcon } from "lucide-react"
import { ColourPicker } from "../../colour-picker"
import { menuOpen } from "./menu"

// Brand

function BrandFontMenu({ role, value }: { role: "verse" | "reference"; value: string | null }) {
  const label = role === "verse" ? "Verse font" : "Reference font"
  return (
    <StudioMenu
      onOpenChange={menuOpen}
      title={label}
      trigger={
        <button
          type="button"
          aria-label={`${label}: ${value ?? "Not set"}`}
          className="flex h-11 w-full items-center justify-between rounded-sm bg-control px-3 text-left text-[14px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
        >
          <span className="text-text-2">{label}</span>
          <span style={value ? { fontFamily: `"${value}"` } : undefined}>{value ?? "Not set"}</span>
        </button>
      }
      spec={() => {
        const t = draft()
        const fonts = useBrandStore.getState().fonts
        const set = (f: string | null) => useBrandStore.getState().setFonts({ ...fonts, [role]: f })
        const themeFont = role === "verse" ? t?.verseText.fontFamily : t?.reference.fontFamily
        return [
          ...BUNDLED_FONTS.map((f) => ({
            label: f.family,
            checked: f.family === value,
            onSelect: () => set(f.family),
          })),
          ...(themeFont && !BUNDLED_FONTS.some((f) => f.family === themeFont)
            ? [{ label: `${themeFont} (this theme)`, onSelect: () => set(themeFont) }]
            : []),
          "separator" as const,
          { label: "Not set", checked: value === null, onSelect: () => set(null) },
        ]
      }}
    />
  )
}

export function BrandDrawer() {
  const logo = useBrandStore((s) => s.logo)
  const colours = useBrandStore((s) => s.colours)
  const fonts = useBrandStore((s) => s.fonts)
  const applied = useThemeUi((s) => s.brandApplied)
  const empty = isKitEmpty({ logo, colours, fonts })
  const [adding, setAdding] = useState("#d9b38c")
  return (
    <>
      <Section
        title="Logo"
        action={
          <Button
            variant="link"
            size="sm"
            onClick={async () => {
              const src = await pickThemeBackgroundImage()
              if (src) useBrandStore.getState().setLogo(src)
            }}
          >
            Upload
          </Button>
        }
      >
        {logo ? (
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Put the logo on this theme"
              onClick={() => {
                placeLogo(logo)
                themeUi.set({ sel: "logo" })
                focusAdded()
              }}
              className="flex size-20 items-center justify-center rounded-sm bg-control p-2 outline-none hover:ring-1 hover:ring-text-3 focus-visible:shadow-focus"
            >
              <img src={logo} alt="" className="max-h-full max-w-full object-contain" />
            </button>
            <div className="flex flex-col items-start gap-1">
              <span className="text-compact text-text-2">Click to put it on this theme.</span>
              <Button
                ref={keysToSlideWhenGone}
                variant="ghost"
                size="sm"
                onClick={() => useBrandStore.getState().setLogo(null)}
              >
                <Trash2Icon />
                Remove from kit
              </Button>
            </div>
          </div>
        ) : (
          <Helper>Upload the church logo once and use it on any theme.</Helper>
        )}
      </Section>
      <Section title="Church colours">
        <div className="flex flex-wrap gap-2">
          {colours.map((c) => (
            <span key={c} ref={keysToSlideWhenGone} className="group relative">
              <span
                className="block size-9 rounded-full border border-control-line"
                style={{ background: c }}
                aria-hidden
              />
              <Tip label={`Remove ${c}`}>
                <button
                  type="button"
                  aria-label={`Remove ${c}`}
                  onClick={(e) => isRepeat(e) || useBrandStore.getState().removeColour(c)}
                  className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full bg-chalk text-ink outline-none after:absolute after:-inset-y-2 after:-right-1 after:-left-3 focus-visible:shadow-focus"
                >
                  <XIcon className="size-3" />
                </button>
              </Tip>
            </span>
          ))}
          <StudioPopover
            label="Add a church colour"
            className="w-80"
            onOpenChange={menuOpen}
            trigger={
              <Button
                type="button"
                aria-label="Add a church colour"
                variant="outline"
                size="icon"
                className="size-9 border-field-edge"
              >
                <PlusIcon className="size-4" />
              </Button>
            }
          >
            <ColourPicker
              value={adding}
              onChange={(hex) => setAdding(hex)}
              documentColours={themeColours(draft())}
            />
            <Button
              className="mt-3 w-full"
              onClick={() => useBrandStore.getState().addColour(adding)}
            >
              Add {adding}
            </Button>
          </StudioPopover>
        </div>
      </Section>
      <Section title="Fonts">
        <div className="flex flex-col gap-2">
          <BrandFontMenu role="verse" value={fonts.verse} />
          <BrandFontMenu role="reference" value={fonts.reference} />
        </div>
      </Section>
      <div className="mt-6">
        {applied ? (
          <div
            ref={keysToSlideWhenGone}
            className="flex items-center justify-between gap-2 rounded-md bg-control px-3 py-2"
          >
            <span className="text-[14px] text-text">Brand kit applied.</span>
            <Button variant="secondary" size="sm" onClick={undo}>
              <UndoIcon />
              Undo
            </Button>
          </div>
        ) : (
          <Button
            ref={keysToSlideWhenGone}
            variant="outline"
            className="w-full"
            disabled={empty}
            onClick={() => applyBrandKit()}
          >
            <WandSparklesIcon />
            Apply brand kit to this theme
          </Button>
        )}
        <Helper>
          {empty
            ? "Add a logo, a colour or a font first."
            : "Sets the fonts, the reference colour and the logo in one go. Undo puts it back."}
        </Helper>
      </div>
    </>
  )
}
