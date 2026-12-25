; Hark's Windows installer and uninstaller.
;
; Tauri fills in the parts in double braces and runs this instead of its stock wizard.
; The sections follow Tauri 2.10's installer.nsi, so compare the two when the
; Tauri CLI moves. The command line is the same: /S silent, /P progress only,
; /R open Hark afterwards, /ARGS for Hark, /NS no shortcuts, /UPDATE.
;
; Two processes do the work. The one with the window starts this same file again
; with /S /UI=<handle>, and that silent one installs. NSIS shares its string
; buffers between its own copying thread and script timers, so a window that
; copied and moved at once could copy to the wrong place.
;
; The pictures come from art/scenes.html, by way of art/render.py.

Unicode true
ManifestDPIAware true
XPStyle on

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Not /SOLID: that unpacks everything to a temporary file before it writes
  ; any of it, and the percentage is read from the files as they grow.
  SetCompressor "{{compression}}"
!endif

!include LogicLib.nsh
!include WinMessages.nsh
!include nsDialogs.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "{{installer_hooks}}"
!include "${ART}\scenes.nsh"

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define ARCH "{{arch}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define /math SIZEMB ${ESTIMATEDSIZE} / 1024

; What this template leaves out, so a config change fails the build instead of
; quietly doing nothing.
!if "${INSTALLMODE}" != "currentUser"
  !error "windows/installer.nsi only installs for the current user"
!endif
!if "{{allow_downgrades}}" != "true"
  !error "windows/installer.nsi always lets people install an older version"
!endif
!if "{{install_webview2_mode}}" != "downloadBootstrapper"
  !error "windows/installer.nsi only downloads WebView2"
!endif

Name "${PRODUCTNAME}"
Caption "${PRODUCTNAME} Setup"
UninstallCaption "Remove ${PRODUCTNAME}"
BrandingText " "
OutFile "{{out_file}}"
Icon "{{installer_icon}}"
UninstallIcon "{{installer_icon}}"
RequestExecutionLevel user
ShowInstDetails nevershow
ShowUninstDetails nevershow
SetFont "Segoe UI" 9

; Only there so /D= can be told apart from no choice at all.
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "{{version_with_build}}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME} Setup"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

!addplugindir "{{additional_plugins_path}}"

!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var InstalledVersion ; "" when Hark isn't on this computer yet
Var Problem          ; what the last page has to say, or "" when all is well
Var CloseOpenHark    ; 1 once the operator has said Hark may be closed

; How the silent one ends. The one with the window turns these into words.
!define EXIT_NO_INTERNET 10
!define EXIT_IN_USE 11
!define EXIT_STILL_OPEN 13
!define STILL_OPEN "Nothing was changed. Hark is still open and wouldn't close. Close it, then run Hark Setup again."

Page custom StartPage StartLeave
Page custom WorkPage WorkLeave
Page custom EndPage EndLeave
; Never reached: only a silent run does the sections, and that has no pages.
Page instfiles

UninstPage custom un.StartPage un.StartLeave
UninstPage custom un.EndPage un.EndLeave
UninstPage instfiles

LoadLanguageFile "${NSISDIR}\Contrib\Language files\English.nlf"

; ---------------------------------------------------------------- The window

; Sizes are in pixels at 100% and scaled once, for the screen Hark Setup
; opens on. The black half is a picture, the light half below it is a page.
; Colours are the Mono tokens from src/index.css.
!define WINDOW_W 680
!define WINDOW_H 400
!define SCREEN_H 272
!define PAGE_H 128
!define MARGIN 32
!define PILL_Y 312
!define PILL_H 48
!define RING 4 ; room round a button for its keyboard ring

!define CANVAS e7e7e7
!define INK 0b0b0b
!define MUTED 5a5a5a
!define GLACIER 38d6ff
; Windows wants these as BGR, and GDI+ as ARGB.
!define CANVAS_BGR 0xe7e7e7
!define INK_BGR 0x0b0b0b
!define GLACIER_BGR 0xffd638
!define TRACK_BGR 0x454545
!define CANVAS_ARGB 0xffe7e7e7
!define INK_ARGB 0xff0b0b0b
!define GLACIER_ARGB 0xff38d6ff

Var Dpi
Var FontTitle
Var FontPercent
Var FontBody
Var FontSmall
Var FontLink
Var FontButton
Var X
Var Y
Var W
Var H
Var Gdip
Var Sheet       ; the scenes, as a GDI+ picture
Var SheetScale  ; how big they were drawn
Var Picture     ; the control that shows one
Var Scene       ; the one it shows
Var Names      ; what screen readers say for a picture goes through this
Var Bar
Var Runner      ; the piece that runs along it while there's no percentage
Var PageW       ; how wide the page can be before it runs into a button
Var Primary     ; the Glacier button: NSIS's Next, so Enter presses it
Var PrimaryPlain
Var PrimaryRing
Var PrimaryRinged
Var Secondary   ; the outlined one: NSIS's Cancel, so Esc presses it
Var SecondaryPlain
Var SecondaryRing
Var SecondaryRinged

!macro PX OUT N
  IntOp ${OUT} ${N} * $Dpi
  IntOp ${OUT} ${OUT} / 96
!macroend
!define PX "!insertmacro PX"

!macro RECT _X _Y _W _H
  ${PX} $X ${_X}
  ${PX} $Y ${_Y}
  ${PX} $W ${_W}
  ${PX} $H ${_H}
!macroend
!define RECT "!insertmacro RECT"

!macro MOVE HWND
  System::Call 'user32::SetWindowPos(p${HWND}, p0, i$X, i$Y, i$W, i$H, i0x114)'
!macroend
!define MOVE "!insertmacro MOVE"

; Pixels rather than points, so text and layout scale together. The heavier
; faces are families of their own, so none of them asks for a weight.
!macro FONT OUT FACE SIZE UNDERLINE
  ${PX} $0 ${SIZE}
  System::Call 'gdi32::CreateFont(i-$0, i0, i0, i0, i400, i0, i${UNDERLINE}, i0, i1, i0, i0, i5, i0, w"${FACE}") p.s'
  Pop ${OUT}
!macroend
!define FONT "!insertmacro FONT"

; A line of text on a page, placed by the RECT before it. Leaves it in $0.
!macro LABEL WORDS FONT COLOUR
  ${NSD_CreateLabel} $X $Y $W $H "${WORDS}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} ${FONT} 0
  SetCtlColors $0 ${COLOUR} ${CANVAS}
!macroend
!define LABEL "!insertmacro LABEL"

; The words sit at the top, so a link is taller than its line to be easy to press.
!macro LINK WORDS ONCLICK
  ${NSD_CreateLink} $X $Y $W $H "${WORDS}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $FontLink 0
  SetCtlColors $0 ${INK} ${CANVAS}
  ${NSD_OnClick} $0 ${ONCLICK}
!macroend
!define LINK "!insertmacro LINK"

; How wide some words are, in real pixels.
!macro WIDTH OUT WORDS FONT
  System::Call 'user32::GetDC(p0) p.r0'
  System::Call 'gdi32::SelectObject(pr0, p${FONT}) p.r1'
  System::Call '*(i0, i0) p.r2'
  StrLen $3 "${WORDS}"
  System::Call 'gdi32::GetTextExtentPoint32(pr0, w"${WORDS}", ir3, pr2)'
  System::Call '*$2(i.s)'
  System::Free $2
  System::Call 'gdi32::SelectObject(pr0, pr1)'
  System::Call 'user32::ReleaseDC(p0, pr0)'
  Pop ${OUT}
!macroend
!define WIDTH "!insertmacro WIDTH"

!macro GDIP CALL
  System::Call 'gdiplus::${CALL}'
!macroend
!define GDIP "!insertmacro GDIP"

; NSIS keeps the uninstaller's functions apart, so both get their own copy.
!macro WINDOW UN SHEET WORDS
  Function ${UN}OpenWindow
    System::Call 'user32::GetDC(p0) p.r0'
    System::Call 'gdi32::GetDeviceCaps(pr0, i88) i.s'
    Pop $Dpi
    System::Call 'user32::ReleaseDC(p0, pr0)'

    InitPluginsDir
    File "/oname=$PLUGINSDIR\hark.ttf" "${ART}\hark.ttf"
    System::Call 'gdi32::AddFontResourceEx(w"$PLUGINSDIR\hark.ttf", i0x10, p0)'
    ${FONT} $FontTitle "Barlow Condensed SemiBold" 30 0
    ${FONT} $FontPercent "Barlow Condensed SemiBold" 56 0
    ${FONT} $FontBody "Segoe UI" 14 0
    ${FONT} $FontSmall "Segoe UI" 13 0
    ${FONT} $FontLink "Segoe UI" 13 1
    ${FONT} $FontButton "Segoe UI Semibold" 14 0

    ; A dark title bar: 20 from Windows 10 2004, 35 (its exact colour) from 11.
    System::Call 'dwmapi::DwmSetWindowAttribute(p$HWNDPARENT, i20, *i1, i4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(p$HWNDPARENT, i35, *i${INK_BGR}, i4)'
    SetCtlColors $HWNDPARENT ${INK} ${CANVAS}

    ; Size the window for its contents and centre it above the taskbar.
    ${PX} $W ${WINDOW_W}
    ${PX} $H ${WINDOW_H}
    System::Call 'user32::GetWindowLong(p$HWNDPARENT, i-16) i.r0'
    System::Call 'user32::GetWindowLong(p$HWNDPARENT, i-20) i.r1'
    System::Call '*(i0, i0, i$W, i$H) p.r2'
    System::Call 'user32::AdjustWindowRectEx(pr2, ir0, i0, ir1)'
    System::Call '*$2(i.r3, i.r4, i.r5, i.r6)'
    IntOp $W $5 - $3
    IntOp $H $6 - $4
    System::Call 'user32::SystemParametersInfo(i48, i0, pr2, i0)'
    System::Call '*$2(i.r3, i.r4, i.r5, i.r6)'
    System::Free $2
    IntOp $X $3 + $5
    IntOp $X $X - $W
    IntOp $X $X / 2
    IntOp $Y $4 + $6
    IntOp $Y $Y - $H
    IntOp $Y $Y / 2
    ${MOVE} $HWNDPARENT

    ; Put NSIS's own buttons and lines away.
    StrCpy $X 0
    StrCpy $Y 0
    StrCpy $W 0
    StrCpy $H 0
    System::Call 'user32::GetWindow(p$HWNDPARENT, i5) p.r0'
    ${DoWhile} $0 P<> 0
      ShowWindow $0 ${SW_HIDE}
      ${MOVE} $0
      System::Call 'user32::GetWindow(pr0, i2) p.r0'
    ${Loop}
    GetDlgItem $Primary $HWNDPARENT 1
    GetDlgItem $Secondary $HWNDPARENT 2

    ; Above 200% the largest pictures are stretched.
    ${If} $Dpi <= 96
      !insertmacro SHEET ${SHEET} 100
    ${ElseIf} $Dpi <= 120
      !insertmacro SHEET ${SHEET} 125
    ${ElseIf} $Dpi <= 144
      !insertmacro SHEET ${SHEET} 150
    ${ElseIf} $Dpi <= 168
      !insertmacro SHEET ${SHEET} 175
    ${Else}
      !insertmacro SHEET ${SHEET} 200
    ${EndIf}
    System::Call '*(i1, p0, i0, i0) p.r0'
    ${GDIP} 'GdiplusStartup(*p.r1, pr0, p0)'
    StrCpy $Gdip $1
    System::Free $0
    ${GDIP} 'GdipLoadImageFromFile(w"$PLUGINSDIR\scenes.png", *p.r0)'
    StrCpy $Sheet $0

    System::Call 'user32::CreateWindowEx(i0, w"STATIC", w"", i0x44000000, i0, i0, i0, i0, p$HWNDPARENT, p0, p0, p0) p.r0'
    StrCpy $Runner $0
    SetCtlColors $Runner "" ${GLACIER}
    System::Call 'user32::CreateWindowEx(i0, w"msctls_progress32", w"", i0x44000001, i0, i0, i0, i0, p$HWNDPARENT, p0, p0, p0) p.r0'
    StrCpy $Bar $0
    System::Call 'uxtheme::SetWindowTheme(p$Bar, w" ", w" ")'
    System::Call 'user32::SetWindowLong(p$Bar, i-20, i0)' ; no border
    SendMessage $Bar ${PBM_SETBARCOLOR} 0 ${GLACIER_BGR}
    SendMessage $Bar ${PBM_SETBKCOLOR} 0 ${TRACK_BGR}
    ${RECT} 0 268 ${WINDOW_W} 4
    ${MOVE} $Bar

    ${RECT} 0 0 ${WINDOW_W} ${SCREEN_H}
    System::Call 'user32::CreateWindowEx(i0, w"STATIC", w"", i0x5400000E, i$X, i$Y, i$W, i$H, p$HWNDPARENT, p0, p0, p0) p.r0'
    StrCpy $Picture $0
    SetCtlColors $Picture "" ${INK}
    StrCpy $Scene none
    ; IAccPropServices, which gives the pictures names
    System::Call 'ole32::CoCreateInstance(g"{B5F8350B-0548-48B1-A6EE-88BD00B4A5E7}", p0, i1, g"{6E26E776-04F0-495D-80E4-3330352E3169}", *p.r0) i.r1'
    StrCpy $Names 0
    ${IfThen} $1 = 0 ${|} StrCpy $Names $0 ${|}
  FunctionEnd

  Function ${UN}CloseWindow
    ${GDIP} 'GdipDisposeImage(p$Sheet)'
    ${GDIP} 'GdiplusShutdown(p$Gdip)'
    System::Call 'gdi32::RemoveFontResourceEx(w"$PLUGINSDIR\hark.ttf", i0x10, p0)'
  FunctionEnd

  ; Shows one scene: push its number, call.
  Function ${UN}ShowScene
    System::Store "S"
    Pop $R0
    ${If} $R0 == $Scene
      System::Store "L"
      Return
    ${EndIf}
    StrCpy $Scene $R0
    ${RECT} 0 0 ${WINDOW_W} ${SCREEN_H}
    IntOp $R1 ${WINDOW_W} * $SheetScale
    IntOp $R1 $R1 / 100
    IntOp $R2 ${SCREEN_H} * $SheetScale
    IntOp $R2 $R2 / 100
    ${If} $R0 = ${SCENE_SLIDES}
      ${GDIP} 'GdipLoadImageFromFile(w"$PLUGINSDIR\slides.jpg", *p.r1)'
      StrCpy $R3 0
    ${Else}
      StrCpy $1 $Sheet
      IntOp $R3 $R0 * $R2
    ${EndIf}
    ${GDIP} 'GdipCreateBitmapFromScan0(i$W, i$H, i0, i0x21808, p0, *p.r2)'
    ${GDIP} 'GdipGetImageGraphicsContext(pr2, *p.r3)'
    ${GDIP} 'GdipSetPixelOffsetMode(pr3, i4)'
    ${If} $W = $R1
      ${GDIP} 'GdipSetInterpolationMode(pr3, i5)' ; pixel for pixel
    ${Else}
      ${GDIP} 'GdipSetInterpolationMode(pr3, i7)'
    ${EndIf}
    ${GDIP} 'GdipDrawImageRectRectI(pr3, pr1, i0, i0, i$W, i$H, i0, iR3, iR1, iR2, i2, p0, p0, p0)'
    ${GDIP} 'GdipDeleteGraphics(pr3)'
    ${GDIP} 'GdipCreateHBITMAPFromBitmap(pr2, *p.r4, i${INK_ARGB})'
    ${GDIP} 'GdipDisposeImage(pr2)'
    ${If} $R0 = ${SCENE_SLIDES}
      ${GDIP} 'GdipDisposeImage(pr1)'
    ${EndIf}

    ; Drawn straight over the last one. Left to itself, the control wipes to
    ; white first, and that shows as a flash.
    System::Call 'user32::GetDC(p$Picture) p.r0'
    System::Call 'gdi32::CreateCompatibleDC(pr0) p.r1'
    System::Call 'gdi32::SelectObject(pr1, pr4) p.r2'
    System::Call 'gdi32::BitBlt(pr0, i0, i0, i$W, i$H, pr1, i0, i0, i0xCC0020)'
    System::Call 'gdi32::SelectObject(pr1, pr2)'
    System::Call 'gdi32::DeleteDC(pr1)'
    System::Call 'user32::ReleaseDC(p$Picture, pr0)'
    SendMessage $Picture ${WM_SETREDRAW} 0 0
    SendMessage $Picture ${STM_SETIMAGE} 0 $4 $5
    ; What a screen reader says for it: SetHwndPropStr with PROPID_ACC_NAME,
    ; because a picture has no text of its own.
    ${If} $Names P<> 0
      !insertmacro ${WORDS}
      System::Call '$Names->7(p$Picture, i-4, i0, i0x608D3DF8, i0x4AA78128, i0x5EF528A4, i0x91722649, wR1)'
    ${EndIf}
    SendMessage $Picture ${WM_SETREDRAW} 1 0
    System::Call 'user32::ValidateRect(p$Picture, p0)'
    ${If} $5 P<> 0
      System::Call 'gdi32::DeleteObject(pr5)'
    ${EndIf}
    ; Windows may keep a copy instead of the picture it was given.
    SendMessage $Picture ${STM_GETIMAGE} 0 0 $5
    ${If} $5 P<> $4
      System::Call 'gdi32::DeleteObject(pr4)'
    ${EndIf}
    System::Store "L"
  FunctionEnd

  ; Fills a pill $R5 pixels in from the edge of the graphics in $3, $R6 is the
  ; colour.
  Function ${UN}FillPill
    IntOp $7 $R5 * 2
    IntOp $7 $H - $7
    IntOp $8 $W - $R5
    IntOp $8 $8 - $7
    ${GDIP} 'GdipCreatePath(i0, *p.r5)'
    ; The last two are 90, 180 and 270 as floats, which System can't pass.
    ${GDIP} 'GdipAddPathArcI(pr5, iR5, iR5, ir7, ir7, i0x42b40000, i0x43340000)'
    ${GDIP} 'GdipAddPathArcI(pr5, ir8, iR5, ir7, ir7, i0x43870000, i0x43340000)'
    ${GDIP} 'GdipClosePathFigure(pr5)'
    ${GDIP} 'GdipCreateSolidFill(iR6, *p.r6)'
    ${GDIP} 'GdipFillPath(pr3, pr6, pr5)'
    ${GDIP} 'GdipDeleteBrush(pr6)'
    ${GDIP} 'GdipDeletePath(pr5)'
  FunctionEnd

  ; Draws a button into a bitmap: $R1 is its words, $R2 is 1 for the Glacier
  ; one, $R3 is 1 to put the keyboard ring round it. Returns the bitmap in $4.
  ; That has 24 bits, because Windows blends a button's 32-bit picture and GDI
  ; leaves its words see-through.
  Function ${UN}DrawPill
    System::Call 'gdi32::CreateCompatibleDC(p0) p.r1'
    System::Call '*(i40, i$W, i$H, &i2 1, &i2 24, i0, i0, i0, i0, i0, i0) p.r0'
    System::Call 'gdi32::CreateDIBSection(p0, pr0, i0, *p.r2, p0, i0) p.r4'
    System::Free $0
    System::Call 'gdi32::SelectObject(pr1, pr4) p.r2'
    ${GDIP} 'GdipCreateFromHDC(pr1, *p.r3)'
    ${GDIP} 'GdipSetSmoothingMode(pr3, i4)'
    ${GDIP} 'GdipSetPixelOffsetMode(pr3, i4)'
    ${GDIP} 'GdipGraphicsClear(pr3, i${CANVAS_ARGB})'
    ${If} $R3 = 1
      StrCpy $R5 0
      StrCpy $R6 ${INK_ARGB}
      Call ${UN}FillPill
      ${PX} $R5 2
      StrCpy $R6 ${CANVAS_ARGB}
      Call ${UN}FillPill
    ${EndIf}
    ${PX} $R5 ${RING}
    ${If} $R2 = 1
      StrCpy $R6 ${GLACIER_ARGB}
      Call ${UN}FillPill
    ${Else}
      StrCpy $R6 ${INK_ARGB}
      Call ${UN}FillPill
      IntOp $0 $Dpi * 3
      IntOp $0 $0 + 96
      IntOp $0 $0 / 192 ; 1.5 px
      IntOp $R5 $R5 + $0
      StrCpy $R6 ${CANVAS_ARGB}
      Call ${UN}FillPill
    ${EndIf}
    ${GDIP} 'GdipDeleteGraphics(pr3)'

    System::Call 'gdi32::SelectObject(pr1, p$FontButton) p.r5'
    System::Call 'gdi32::SetBkMode(pr1, i1)'
    System::Call 'gdi32::SetTextColor(pr1, i${INK_BGR})'
    System::Call '*(i0, i0, i$W, i$H) p.r6'
    System::Call 'user32::DrawText(pr1, wR1, i-1, pr6, i0x25)'
    System::Free $6
    System::Call 'gdi32::SelectObject(pr1, pr5)'
    System::Call 'gdi32::SelectObject(pr1, pr2)'
    System::Call 'gdi32::DeleteDC(pr1)'
  FunctionEnd

  ; Turns the stock button in $R0 into a pill that says $R1 and ends at $R4. It
  ; stays a real button, so Enter, Tab and screen readers work. Returns its
  ; two pictures in $R7 (plain) and $R8 (with the ring), and its left edge in
  ; $R4.
  Function ${UN}PlacePill
    SendMessage $R0 ${WM_SETTEXT} 0 "STR:$R1"
    ${WIDTH} $R9 "$R1" $FontButton
    ${RECT} 0 ${PILL_Y} 52 ${PILL_H}
    IntOp $W $W + $R9
    IntOp $R9 $R4 - $W
    ${PX} $0 ${RING}
    IntOp $X $R9 - $0
    IntOp $Y $Y - $0
    IntOp $0 $0 * 2
    IntOp $W $W + $0
    IntOp $H $H + $0
    StrCpy $R3 0
    Call ${UN}DrawPill
    StrCpy $R7 $4
    StrCpy $R3 1
    Call ${UN}DrawPill
    StrCpy $R8 $4
    StrCpy $R4 $R9

    ; Without its theme the button only adds a 3 px bevel round the picture, so
    ; make it that much bigger and cut the bevel off. Buttons normally paint
    ; through their parent, which ignores the cut, so turn that off (0x80).
    System::Call 'uxtheme::SetWindowTheme(pR0, w" ", w" ")'
    System::Call 'user32::GetWindowLong(pR0, i-16) i.r0'
    IntOp $0 $0 | 0x80
    System::Call 'user32::SetWindowLong(pR0, i-16, ir0)'
    SendMessage $R0 ${BM_SETIMAGE} 0 $R7
    IntOp $3 $W + 3
    IntOp $4 $H + 3
    IntOp $X $X - 3
    IntOp $Y $Y - 3
    IntOp $W $W + 6
    IntOp $H $H + 6
    ${MOVE} $R0
    System::Call 'user32::GetClassLong(pR0, i-26) i.r0'
    IntOp $0 $0 & 0xFFFFFF7F
    System::Call 'user32::SetClassLong(pR0, i-26, ir0)'
    System::Call 'gdi32::CreateRectRgn(i3, i3, ir3, ir4) p.r0'
    System::Call 'user32::SetWindowRgn(pR0, pr0, i1)'
    EnableWindow $R0 1
    ShowWindow $R0 ${SW_SHOW}
  FunctionEnd

  ; Puts up a page's buttons and opens the page beside them: push the words for
  ; the Glacier button, push the outlined one's ("" for none), call. No words
  ; at all means no buttons.
  Function ${UN}OpenPage
    System::Store "S"
    Pop $R6
    Pop $R1
    ShowWindow $Primary ${SW_HIDE}
    ShowWindow $Secondary ${SW_HIDE}
    EnableWindow $Secondary 0
    ; NSIS shows Back on every page after the first. Tab and Alt+B would find it
    ; even with no size.
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 ${SW_HIDE}
    EnableWindow $0 0
    System::Call 'gdi32::DeleteObject(p$PrimaryPlain)'
    System::Call 'gdi32::DeleteObject(p$PrimaryRing)'
    System::Call 'gdi32::DeleteObject(p$SecondaryPlain)'
    System::Call 'gdi32::DeleteObject(p$SecondaryRing)'
    StrCpy $PrimaryPlain 0
    StrCpy $PrimaryRing 0
    StrCpy $SecondaryPlain 0
    StrCpy $SecondaryRing 0
    StrCpy $PrimaryRinged 0
    StrCpy $SecondaryRinged 0

    ${PX} $R4 ${WINDOW_W}
    ${If} $R1 != ""
      ${PX} $0 ${MARGIN}
      IntOp $R4 $R4 - $0
      StrCpy $R0 $Primary
      StrCpy $R2 1
      Push $R6
      Call ${UN}PlacePill
      Pop $R6
      StrCpy $PrimaryPlain $R7
      StrCpy $PrimaryRing $R8
      ${If} $R6 != ""
        ${PX} $0 10
        IntOp $R4 $R4 - $0
        StrCpy $R0 $Secondary
        StrCpy $R1 $R6
        StrCpy $R2 0
        Call ${UN}PlacePill
        StrCpy $SecondaryPlain $R7
        StrCpy $SecondaryRing $R8
      ${EndIf}
      ${PX} $0 12
      IntOp $R4 $R4 - $0
    ${EndIf}

    ; The title bar's close button does what Cancel does, so it goes grey while
    ; there's nothing to cancel.
    System::Call 'user32::GetSystemMenu(p$HWNDPARENT, i0) p.r0'
    ${If} $PrimaryPlain = 0
      System::Call 'user32::EnableMenuItem(pr0, i0xF060, i1)'
    ${Else}
      EnableWindow $Secondary 1
      System::Call 'user32::EnableMenuItem(pr0, i0xF060, i0)'
    ${EndIf}

    StrCpy $PageW $R4
    ${RECT} 0 ${SCREEN_H} 0 ${PAGE_H}
    StrCpy $W $R4
    GetDlgItem $0 $HWNDPARENT 1018
    ${MOVE} $0
    nsDialogs::Create 1018
    Pop $0
    SetCtlColors $0 ${INK} ${CANVAS}
    System::Store "L"
  FunctionEnd

  ; Shows the page OpenPage opened, with $Primary ready for Enter. Closing Hark
  ; could empty the room's screens, so that one waits on "Not now". Plain
  ; SetFocus would move the ring and leave Enter pressing the other button.
  Function ${UN}ShowPage
    ${If} $Problem == open
      SendMessage $HWNDPARENT ${WM_NEXTDLGCTL} $Secondary 1
    ${ElseIf} $PrimaryPlain <> 0
      SendMessage $HWNDPARENT ${WM_NEXTDLGCTL} $Primary 1
    ${EndIf}
    ${NSD_CreateTimer} ${UN}Tick 130
    nsDialogs::Show
    ${NSD_KillTimer} ${UN}Tick
    ; NSIS writes "Next >" on the first button before the next page is drawn.
    ShowWindow $Primary ${SW_HIDE}
    ShowWindow $Secondary ${SW_HIDE}
  FunctionEnd

  ; A heading and a line under it, for the pages that say how things went.
  Function ${UN}Say
    System::Store "S"
    Pop $R1 ; the line
    Pop $R0 ; the heading
    ${RECT} ${MARGIN} 22 0 38
    ${PX} $0 ${MARGIN}
    IntOp $W $PageW - $0
    ${LABEL} "$R0" $FontTitle ${INK}
    ${RECT} ${MARGIN} 60 0 60
    ${PX} $0 ${MARGIN}
    IntOp $W $PageW - $0
    ${LABEL} "$R1" $FontBody ${MUTED}
    System::Store "L"
  FunctionEnd

  ; Windows marks a button by inverting it, which turns Glacier red. This keeps
  ; that mark off and swaps in the picture with our own ring, but only once
  ; the operator is using the keyboard. $R0 is the button, $R1 and $R2 its two
  ; pictures, $R3 whether it has the ring now, and what it has after.
  Function ${UN}UpdateRing
    StrCpy $0 0
    SendMessage $HWNDPARENT 0x129 0 0 $1
    IntOp $1 $1 & 1
    ${If} $1 = 0
      SendMessage $R0 0x129 0 0 $1
      IntOp $1 $1 & 1
      ${If} $1 = 0
        SendMessage $R0 0x128 0x10001 0
      ${EndIf}
      System::Call 'user32::GetFocus() p.r2'
      ${IfThen} $2 P= $R0 ${|} StrCpy $0 1 ${|}
    ${EndIf}
    ${If} $0 <> $R3
      StrCpy $R3 $0
      ${If} $0 = 1
        SendMessage $R0 ${BM_SETIMAGE} 0 $R2
      ${Else}
        SendMessage $R0 ${BM_SETIMAGE} 0 $R1
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Function ${UN}Tick
    System::Store "S"
    ${If} $PrimaryPlain <> 0
      StrCpy $R0 $Primary
      StrCpy $R1 $PrimaryPlain
      StrCpy $R2 $PrimaryRing
      StrCpy $R3 $PrimaryRinged
      Call ${UN}UpdateRing
      StrCpy $PrimaryRinged $R3
    ${EndIf}
    ${If} $SecondaryPlain <> 0
      StrCpy $R0 $Secondary
      StrCpy $R1 $SecondaryPlain
      StrCpy $R2 $SecondaryRing
      StrCpy $R3 $SecondaryRinged
      Call ${UN}UpdateRing
      StrCpy $SecondaryRinged $R3
    ${EndIf}
    !if "${UN}" == ""
      ${If} $Worker <> 0
        Call WatchWorker
      ${EndIf}
    !endif
    System::Store "L"
  FunctionEnd

  ; Ends a silent run: push the words for a console, push the exit code, call.
  Function ${UN}Fail
    Pop $R1
    Pop $R0
    System::Call 'kernel32::AttachConsole(i-1) i.r0'
    ${If} $0 <> 0
      System::Call 'kernel32::GetStdHandle(i-11) p.r0'
      FileWrite $0 "$R0$\r$\n"
    ${EndIf}
    SetErrorLevel $R1
    Abort
  FunctionEnd

  ; 0 when Hark is open.
  Function ${UN}IsHarkOpen
    nsis_tauri_utils::FindProcessCurrentUser "${MAINBINARYNAME}.exe"
  FunctionEnd

  ; Closes Hark and sets $Problem if it won't go.
  Function ${UN}CloseHark
    StrCpy $1 0
    ${Do}
      Call ${UN}IsHarkOpen
      Pop $0
      ${IfThen} $0 <> 0 ${|} Return ${|}
      ${If} $1 = 10
        StrCpy $Problem still-open
        Return
      ${EndIf}
      nsis_tauri_utils::KillProcessCurrentUser "${MAINBINARYNAME}.exe"
      Pop $0
      Sleep 500
      IntOp $1 $1 + 1
    ${Loop}
  FunctionEnd

  Function ${UN}ReadFlags
    ${GetOptions} $CMDLINE "/P" $PassiveMode
    ${IfNot} ${Errors}
      StrCpy $PassiveMode 1
    ${EndIf}
    ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
    ${IfNot} ${Errors}
      StrCpy $UpdateMode 1
    ${EndIf}
  FunctionEnd
!macroend

!macro SHEET NAME SCALE
  File "/oname=$PLUGINSDIR\scenes.png" "${ART}\${NAME}-${SCALE}.png"
  !if "${NAME}" == "install"
    File "/oname=$PLUGINSDIR\slides.jpg" "${ART}\slides-${SCALE}.jpg"
  !endif
  StrCpy $SheetScale ${SCALE}
!macroend

Var Worker     ; the silent one's process, while it runs

!insertmacro WINDOW "" install SCENE_WORDS
!insertmacro WINDOW "un." remove UNSCENE_WORDS

!macro SCENE N
  Push ${N}
  Call ShowScene
!macroend
!define SCENE "!insertmacro SCENE"

!macro UNSCENE N
  Push ${N}
  Call un.ShowScene
!macroend
!define UNSCENE "!insertmacro UNSCENE"

; ---------------------------------------------------------------- Installing

Var Window ; in the silent one, the label it reports to. "" for a real /S

Function .onInit
  Call ReadFlags
  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}
  ${GetOptions} $CMDLINE "/UI=" $Window
  ${If} ${Errors}
    StrCpy $Window ""
  ${EndIf}

  !insertmacro SetContext

  ReadRegStr $InstalledVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ReadRegStr $INSTDIR SHCTX "${MANUPRODUCTKEY}" ""
    ${If} $INSTDIR == ""
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function .onGUIInit
  Call OpenWindow
FunctionEnd

Function .onGUIEnd
  Call CloseWindow
FunctionEnd

Var FolderLabel
Var FolderLink

Function StartPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}

  StrCpy $R3 "Install"
  StrCpy $R1 "Install Hark"
  ${If} $InstalledVersion != ""
    nsis_tauri_utils::SemverCompare "${VERSION}" $InstalledVersion
    Pop $R0
    ${If} $R0 = 0
      StrCpy $R1 "Reinstall Hark"
      StrCpy $R2 "This puts a fresh copy of Hark in place."
      StrCpy $R3 "Reinstall"
    ${ElseIf} $R0 = -1
      StrCpy $R1 "Go back a version"
      StrCpy $R2 "This computer has $InstalledVersion, which is newer."
    ${Else}
      StrCpy $R1 "Update Hark"
      StrCpy $R2 "This replaces version $InstalledVersion."
      StrCpy $R3 "Update"
    ${EndIf}
  ${EndIf}
  ${SCENE} ${SCENE_START}
  Push "$R3"
  Push ""
  Call OpenPage

  ${RECT} ${MARGIN} 14 0 38
  ${WIDTH} $W "$R1" $FontTitle
  ${PX} $0 4
  IntOp $W $W + $0
  IntOp $R4 $X + $W
  ${LABEL} "$R1" $FontTitle ${INK}
  ${RECT} 8 23 200 18
  IntOp $X $X + $R4
  ${LABEL} "Version ${VERSION} · ${SIZEMB} MB" $FontSmall ${MUTED}

  ${If} $InstalledVersion == ""
    ${RECT} ${MARGIN} 57 0 18
    StrCpy $FolderLabel ""
    Call LayFolder
    ${LABEL} "$INSTDIR" $FontSmall ${INK}
    StrCpy $FolderLabel $0
    ${NSD_AddStyle} $FolderLabel 0xC000 ; long paths lose their middle
    ${RECT} 0 57 100 36
    ${LINK} "Change folder" ChangeFolder
    StrCpy $FolderLink $0
    Call LayFolder
  ${Else}
    ${RECT} ${MARGIN} 57 0 18
    ${PX} $0 ${MARGIN}
    IntOp $W $PageW - $0
    ${LABEL} "$R2 Your songs, slides and settings are kept." $FontSmall ${INK}
  ${EndIf}

  ${RECT} ${MARGIN} 93 0 18
  ${WIDTH} $W "Installing means you accept the" $FontSmall
  ${PX} $0 2
  IntOp $W $W + $0
  IntOp $R4 $X + $W
  ${LABEL} "Installing means you accept the" $FontSmall ${MUTED}
  ${WIDTH} $R3 "NDI terms" $FontLink
  ${RECT} 0 93 4 35
  StrCpy $X $R4
  IntOp $W $W + $R3
  ${LINK} "NDI terms" ReadTerms

  Call ShowPage
FunctionEnd

; Keeps "Change folder" next to the folder, however long that is.
Function LayFolder
  ${WIDTH} $R3 "Change folder" $FontLink
  ${PX} $0 12
  IntOp $R3 $R3 + $0
  ${WIDTH} $R5 "$INSTDIR" $FontSmall
  ${RECT} ${MARGIN} 57 4 18
  IntOp $W $W + $R5
  IntOp $R6 $PageW - $X
  IntOp $R6 $R6 - $R3
  ${IfThen} $W > $R6 ${|} StrCpy $W $R6 ${|}
  ${If} $FolderLabel != ""
    ${MOVE} $FolderLabel
    IntOp $R6 $X + $W
    ${RECT} 0 57 0 36
    StrCpy $X $R6
    StrCpy $W $R3
    ${MOVE} $FolderLink
  ${EndIf}
FunctionEnd

Function ReadTerms
  Pop $0
  File "/oname=$PLUGINSDIR\Hark and NDI terms.txt" "{{license}}"
  ExecShell "open" "$PLUGINSDIR\Hark and NDI terms.txt"
FunctionEnd

Function PickFolder
  nsDialogs::SelectFolderDialog "Choose where to put Hark" "$INSTDIR"
  Pop $0
  ${If} $0 != error
    ; Always in a folder of its own, so Hark's files don't mix with others.
    ${GetFileName} "$0" $1
    ${If} $1 != "${PRODUCTNAME}"
      ${If} $0 != ""
        StrCpy $1 $0 1 -1
        ${If} $1 == "\"
          StrCpy $0 $0 -1
        ${EndIf}
      ${EndIf}
      StrCpy $0 "$0\${PRODUCTNAME}"
    ${EndIf}
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Function ChangeFolder
  Pop $0
  Call PickFolder
  ${NSD_SetText} $FolderLabel "$INSTDIR"
  Call LayFolder
FunctionEnd

; Sets $Problem when Hark can't go in $INSTDIR, and $R9 to the megabytes missing.
Function CheckFolder
  StrCpy $Problem ""
  ${If} $InstalledVersion == ""
    ${GetRoot} "$INSTDIR" $0
    ${DriveSpace} "$0\" "/D=F /S=M" $1
    ${If} $1 != "" ; a network folder has no answer
    ${AndIf} $1 < ${SIZEMB}
      IntOp $R9 ${SIZEMB} - $1
      StrCpy $Problem no-room
      Return
    ${EndIf}
  ${EndIf}

  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $0 "$INSTDIR\hark-setup.tmp" w
  ${If} ${Errors}
    StrCpy $Problem no-folder
  ${Else}
    FileClose $0
    Delete "$INSTDIR\hark-setup.tmp"
    RMDir "$INSTDIR"
  ${EndIf}
FunctionEnd

Function StartLeave
  Call CheckFolder
  ${If} $Problem == ""
  ${AndIf} $CloseOpenHark <> 1
    Call IsHarkOpen
    Pop $0
    ${If} $0 = 0
      StrCpy $Problem open
    ${EndIf}
  ${EndIf}
FunctionEnd

; ------------------------------------------------------------- While it works

Var Report     ; a hidden label the silent one writes to
Var WorkTitle
Var WorkDetail
Var WorkPercent
Var Percent
Var Beat       ; which 130 ms of the round of scenes this is
Var Moving     ; 0 when Windows is set to show no animation
Var RunnerX

Function WorkPage
  ${IfThen} $Problem != "" ${|} Abort ${|}

  System::Call 'user32::SystemParametersInfo(i0x1042, i0, *i.r0, i0)'
  StrCpy $Moving $0
  StrCpy $Beat 0
  StrCpy $Percent -1
  Call ShowBeat
  Push ""
  Push ""
  Call OpenPage

  ${RECT} ${MARGIN} 32 420 38
  ${LABEL} "Installing Hark" $FontTitle ${INK}
  StrCpy $WorkTitle $0
  ${RECT} ${MARGIN} 70 420 20
  ${LABEL} "Checking this computer" $FontBody ${MUTED}
  StrCpy $WorkDetail $0
  ${RECT} 508 26 140 70
  ${LABEL} "0%" $FontPercent ${INK}
  StrCpy $WorkPercent $0
  ${NSD_AddStyle} $WorkPercent ${SS_RIGHT}
  ${NSD_CreateLabel} 0 0 0 0 ""
  Pop $Report
  ShowWindow $Report ${SW_HIDE}

  SendMessage $Bar ${PBM_SETPOS} 0 0
  ShowWindow $Bar ${SW_SHOW}

  StrCpy $R1 '"$EXEPATH" /S /NCRC /UI=$Report'
  ${IfThen} $NoShortcutMode = 1 ${|} StrCpy $R1 "$R1 /NS" ${|}
  ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|}
  StrCpy $R1 "$R1 /D=$INSTDIR"
  System::Call '*(i68, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0, i0) p.r2'
  System::Call '*(p0, p0, i0, i0) p.r3'
  System::Call 'kernel32::CreateProcess(p0, wR1, p0, p0, i0, i0, p0, p0, pr2, pr3) i.r4'
  System::Call '*$3(p.r5, p.r6)'
  System::Free $2
  System::Free $3
  ${If} $4 = 0
    StrCpy $Problem not-saved
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(pr6)'
  StrCpy $Worker $5

  Call ShowPage
  ${NSD_KillTimer} MoveRunner
  ShowWindow $Runner ${SW_HIDE}
  ShowWindow $Bar ${SW_HIDE}
FunctionEnd

; Nothing leaves this page while files are still being copied, or the next one
; would say Hark is ready when it isn't.
Function WorkLeave
  ${IfThen} $Worker <> 0 ${|} Abort ${|}
FunctionEnd

Function MoveRunner
  System::Store "S"
  IntOp $RunnerX $RunnerX + 6
  ${IfThen} $RunnerX > ${WINDOW_W} ${|} StrCpy $RunnerX -160 ${|}
  ${RECT} $RunnerX 268 160 4
  ${MOVE} $Runner
  System::Store "L"
FunctionEnd

; Verse, hymn, slides, phone, and round again. A word takes two beats.
!macro WORDS UNTIL NAME
  ${If} $Beat < ${UNTIL}
    ${If} $Moving = 0
      ${SCENE} ${SCENE_${NAME}_FOUND}
    ${Else}
      IntOp $0 $Beat - $1
      IntOp $0 $0 / 2
      IntOp $0 $0 + ${SCENE_${NAME}_1}
      ${SCENE} $0
    ${EndIf}
    Return
  ${EndIf}
!macroend
!macro HOLD UNTIL N
  ${If} $Beat < ${UNTIL}
    ${SCENE} ${N}
    Return
  ${EndIf}
!macroend
Function ShowBeat
  ${IfThen} $Beat >= 110 ${|} StrCpy $Beat 0 ${|}
  StrCpy $1 0
  !insertmacro WORDS 18 VERSE
  !insertmacro HOLD 35 ${SCENE_VERSE_FOUND}
  StrCpy $1 35
  !insertmacro WORDS 51 HYMN
  !insertmacro HOLD 68 ${SCENE_HYMN_FOUND}
  !insertmacro HOLD 88 ${SCENE_SLIDES}
  !insertmacro HOLD 110 ${SCENE_PHONE}
FunctionEnd

; Drawn off screen and copied over. Left to itself, a label wipes its old words
; before it draws the new ones, and the number blinks.
Function ShowPercent
  System::Store "S"
  SendMessage $WorkPercent ${WM_SETREDRAW} 0 0
  ${NSD_SetText} $WorkPercent "$Percent%"
  SendMessage $WorkPercent ${WM_SETREDRAW} 1 0
  System::Call 'user32::ValidateRect(p$WorkPercent, p0)'
  System::Call '*(i0, i0, i0, i0) p.r5'
  System::Call 'user32::GetClientRect(p$WorkPercent, pr5)'
  System::Call '*$5(i, i, i.r6, i.r7)'
  System::Call 'user32::GetDC(p$WorkPercent) p.r0'
  System::Call 'gdi32::CreateCompatibleDC(pr0) p.r1'
  System::Call 'gdi32::CreateCompatibleBitmap(pr0, ir6, ir7) p.r2'
  System::Call 'gdi32::SelectObject(pr1, pr2) p.r3'
  System::Call 'gdi32::SelectObject(pr1, p$FontPercent) p.r4'
  System::Call 'gdi32::SetTextColor(pr1, i${INK_BGR})'
  System::Call 'gdi32::SetBkColor(pr1, i${CANVAS_BGR})'
  System::Call 'gdi32::ExtTextOut(pr1, i0, i0, i2, pr5, p0, i0, p0)' ; fills it
  System::Call 'user32::DrawText(pr1, w"$Percent%", i-1, pr5, i2)' ; to the right
  System::Call 'gdi32::BitBlt(pr0, i0, i0, ir6, ir7, pr1, i0, i0, i0xCC0020)'
  System::Call 'gdi32::SelectObject(pr1, pr4)'
  System::Call 'gdi32::SelectObject(pr1, pr3)'
  System::Call 'gdi32::DeleteObject(pr2)'
  System::Call 'gdi32::DeleteDC(pr1)'
  System::Call 'user32::ReleaseDC(p$WorkPercent, pr0)'
  System::Free $5
  System::Store "L"
FunctionEnd

; Reads what the silent one last said: "webview", or the kilobytes done as
; "1" and seven digits and then the file it's on, or "done". Something stopped from
; outside can still exit with 0, so only "done" counts as installed.
Function WatchWorker
  System::Call 'kernel32::WaitForSingleObject(p$Worker, i0) i.r0'
  ${If} $0 = 0
    System::Call 'kernel32::GetExitCodeProcess(p$Worker, *i.r1)'
    System::Call 'kernel32::CloseHandle(p$Worker)'
    StrCpy $Worker 0
    ${NSD_GetText} $Report $R1
    ${If} $R1 == "done"
      StrCpy $Problem ""
    ${ElseIf} $1 = ${EXIT_NO_INTERNET}
      StrCpy $Problem no-internet
    ${ElseIf} $1 = ${EXIT_IN_USE}
      StrCpy $Problem in-use
    ${ElseIf} $1 = ${EXIT_STILL_OPEN}
      StrCpy $Problem still-open
    ${Else}
      StrCpy $Problem not-saved
    ${EndIf}
    SendMessage $HWNDPARENT 0x408 1 0
    Return
  ${EndIf}

  ${NSD_GetText} $Report $R1
  ${If} $R1 == "webview"
    ${If} $Scene <> ${SCENE_WEBVIEW}
      ${SCENE} ${SCENE_WEBVIEW}
      ShowWindow $WorkPercent ${SW_HIDE}
      ${NSD_SetText} $WorkTitle "Getting Microsoft WebView2"
      ${NSD_SetText} $WorkDetail "Up to 300 MB. Keep this computer online. Slow internet can take a long time."
      ${RECT} ${MARGIN} 70 616 20
      ${MOVE} $WorkDetail
      StrCpy $RunnerX 0
      Call MoveRunner
      ShowWindow $Runner ${SW_SHOW}
      ${If} $Moving <> 0
        ${NSD_CreateTimer} MoveRunner 30
      ${EndIf}
    ${EndIf}
    Return
  ${EndIf}

  ${If} $Scene = ${SCENE_WEBVIEW}
    ${NSD_KillTimer} MoveRunner
    ShowWindow $Runner ${SW_HIDE}
    ${NSD_SetText} $WorkTitle "Installing Hark"
    ${RECT} ${MARGIN} 70 420 20
    ${MOVE} $WorkDetail
    ShowWindow $WorkPercent ${SW_SHOW}
    StrCpy $Beat -1
  ${EndIf}
  IntOp $Beat $Beat + 1
  Call ShowBeat
  ${If} $R1 == ""
  ${OrIf} $R1 == "done"
    Return
  ${EndIf}

  ; The file it's on counts as it grows, because one of them is over half of
  ; Hark. A folder listing would only show its size once it was finished.
  StrCpy $R2 $R1 8
  IntOp $R2 $R2 - 10000000
  StrCpy $R3 $R1 "" 8
  ${If} $R3 != ""
    System::Call 'kernel32::CreateFile(w"$INSTDIR\$R3", i0, i7, p0, i3, i0, p0) p.r0'
    ${If} $0 P<> -1
      System::Call 'kernel32::GetFileSizeEx(pr0, *l.r1)'
      System::Call 'kernel32::CloseHandle(pr0)'
      System::Int64Op $1 / 1024
      Pop $1
      IntOp $R2 $R2 + $1
    ${EndIf}
  ${EndIf}
  IntOp $R2 $R2 * 100
  IntOp $R2 $R2 / ${ESTIMATEDSIZE}
  ${IfThen} $R2 > 99 ${|} StrCpy $R2 99 ${|}
  ${If} $R2 > $Percent
    StrCpy $Percent $R2
    Call ShowPercent
    SendMessage $Bar ${PBM_SETPOS} $R2 0
  ${EndIf}

  StrCpy $R4 "Copying Hark"
  StrCpy $0 $R3 6
  ${If} $0 == "models"
  ${OrIf} $0 == "embedd"
    StrCpy $R4 "Copying the part that finds verses"
  ${ElseIf} $R3 == "hark.db"
    StrCpy $R4 "Copying the Bibles and hymnals"
  ${ElseIf} $R3 == ""
    StrCpy $R4 "Finishing"
  ${EndIf}
  ${NSD_GetText} $WorkDetail $0
  ${If} $0 != $R4
    ${NSD_SetText} $WorkDetail "$R4"
  ${EndIf}
FunctionEnd

; ------------------------------------------------------- The silent one's work

Var DoneKB

; Tells the window how far this is: push the file about to be copied, call. The
; "1" in front is there because NSIS reads a number that starts with 0 as octal.
Function Tell
  Exch $0
  ${If} $Window != ""
    IntOp $1 $DoneKB + 10000000
    SendMessage $Window ${WM_SETTEXT} 0 "STR:$1$0"
  ${EndIf}
  Pop $0
FunctionEnd

; Copies one file. Something like a virus scanner may have hold of it for a
; moment, so it gets a few tries.
!macro PUT NAME SOURCE
  Push "${NAME}"
  Call Tell
  StrCpy $R0 0
  ${Do}
    ClearErrors
    File /a "/oname=${NAME}" "${SOURCE}"
    ${IfNotThen} ${Errors} ${|} ${ExitDo} ${|}
    Push "${NAME}"
    Call FileInUse
  ${Loop}
  Push "${NAME}"
  Call CountFile
!macroend

Function CountFile
  Exch $0
  FileOpen $1 "$INSTDIR\$0" r
  FileSeek $1 0 END $2
  FileClose $1
  IntOp $2 $2 / 1024
  IntOp $DoneKB $DoneKB + $2
  Pop $0
FunctionEnd

Function FileInUse
  Exch $0
  IntOp $R0 $R0 + 1
  ${If} $R0 > 10
    ; A Hark run as administrator can't be seen until its file won't budge.
    ${If} $0 == "${MAINBINARYNAME}.exe"
      nsis_tauri_utils::FindProcess "${MAINBINARYNAME}.exe"
      Pop $1
      ${If} $1 = 0
        Push "${STILL_OPEN}"
        Push ${EXIT_STILL_OPEN}
        Call Fail
      ${EndIf}
    ${EndIf}
    Push "Hark isn't finished. Something else is using $0. Close other programs, then run Hark Setup again."
    Push ${EXIT_IN_USE}
    Call Fail
  ${EndIf}
  Sleep 500
  Pop $0
FunctionEnd

Section WebView2
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
  ${AndIf} $UpdateMode <> 1
    ${If} $Window != ""
      SendMessage $Window ${WM_SETTEXT} 0 "STR:webview"
    ${EndIf}
    StrCpy $1 1
    InitPluginsDir
    NSISdl::download_quiet "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe"
    Pop $0
    ${If} $0 == "success"
      ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" {{webview2_installer_args}} /install' $1
    ${EndIf}
    ${If} $1 <> 0
      Push "Hark isn't installed. It needs Microsoft WebView2 from the internet. Connect this computer, then run Hark Setup again."
      Push ${EXIT_NO_INTERNET}
      Call Fail
    ${EndIf}
  ${EndIf}

  !if "${MINIMUMWEBVIEW2VERSION}" != ""
    !error "windows/installer.nsi doesn't update an old WebView2"
  !endif
SectionEnd

Section Install
  Call CloseHark
  ${If} $Problem != ""
    Push "${STILL_OPEN}"
    Push ${EXIT_STILL_OPEN}
    Call Fail
  ${EndIf}
  SetOutPath $INSTDIR
  SetOverwrite try

  !insertmacro PUT "${MAINBINARYNAME}.exe" "{{main_binary_path}}"
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    !insertmacro PUT "{{this.[1]}}" "{{no-escape @key}}"
  {{/each}}
  {{#each binaries}}
    !insertmacro PUT "{{this}}" "{{no-escape @key}}"
  {{/each}}

  Push ""
  Call Tell

  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  ReadRegStr $0 SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $0 != ""
  ${AndIf} $0 != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$0"
  ${EndIf}
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; What Windows Settings lists under Installed apps
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"
  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"
  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; The first install makes both shortcuts. After that, one the operator
  ; deleted stays deleted.
  ${If} $NoShortcutMode <> 1
    ${If} $InstalledVersion == ""
    ${OrIf} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    ${If} $InstalledVersion == ""
    ${OrIf} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ${If} $Window != ""
    SendMessage $Window ${WM_SETTEXT} 0 "STR:done"
  ${EndIf}
SectionEnd

Function OpenHark
  ${GetOptions} $CMDLINE "/ARGS" $R0
  ${IfThen} ${Errors} ${|} StrCpy $R0 "" ${|}
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
FunctionEnd

Function OpenHarkIfAsked
  ${GetOptions} $CMDLINE "/R" $R0
  ${IfNot} ${Errors}
    Call OpenHark
  ${EndIf}
FunctionEnd

; Only a real /S gets here with the sections run in this process.
Function .onInstSuccess
  ${If} ${Silent}
  ${AndIf} $Window == ""
    Call OpenHarkIfAsked
  ${EndIf}
FunctionEnd

; ---------------------------------------------------------------- How it went

!macro PROBLEM NAME PICTURE HEADING LINE BUTTON
  ${ElseIf} $Problem == "${NAME}"
    ${SCENE} ${PICTURE}
    StrCpy $R1 "${HEADING}"
    StrCpy $R2 "${LINE}"
    StrCpy $R3 "${BUTTON}"
!macroend

Function EndPage
  ${If} $Problem == ""
    SetErrorLevel 0
    ${If} $PassiveMode = 1
      Call OpenHarkIfAsked
      Quit
    ${EndIf}
    StrCpy $R3 "Open Hark"
    ${If} $InstalledVersion == ""
      StrCpy $R1 "Next, set up Hark"
      StrCpy $R2 "Choose a microphone and how Hark hears, practise the keys, then try a verse."
      ${If} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      ${AndIf} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
        ${SCENE} ${SCENE_READY}
      ${Else}
        ${SCENE} ${SCENE_READY_PLAIN}
      ${EndIf}
    ${Else}
      StrCpy $R1 "Version ${VERSION}"
      StrCpy $R2 "Your songs, schedules, slides and settings are kept."
      nsis_tauri_utils::SemverCompare "${VERSION}" $InstalledVersion
      Pop $0
      ${If} $0 = 1
        ${SCENE} ${SCENE_UPDATED}
      ${Else}
        ${SCENE} ${SCENE_READY_PLAIN}
      ${EndIf}
    ${EndIf}
  !insertmacro PROBLEM no-internet ${SCENE_NO_INTERNET} "Connect to the internet" "Then try again." "Try again"
  !insertmacro PROBLEM in-use ${SCENE_IN_USE} "Close other programs" "Then try again. If that doesn't help, restart this computer." "Try again"
  !insertmacro PROBLEM no-room ${SCENE_NO_ROOM} "Free up $R9 MB" "Or put Hark on another drive." "Choose folder"
  !insertmacro PROBLEM no-folder ${SCENE_NO_FOLDER} "Choose another folder" "One inside your own user folder works." "Choose folder"
  !insertmacro PROBLEM open ${SCENE_OPEN} "Close Hark first?" "If a service is on, wait until it's over." "Close Hark"
  !insertmacro PROBLEM still-open ${SCENE_STILL_OPEN} "Close Hark yourself" "Then try again." "Try again"
  ${Else}
    ${SCENE} ${SCENE_NOT_SAVED}
    StrCpy $R1 "Try once more"
    StrCpy $R2 "If it stops again, check there's free space, then download Hark Setup again."
    StrCpy $R3 "Try again"
  ${EndIf}
  ${If} $Problem != ""
    SetErrorLevel 2
  ${EndIf}

  Push $R1
  Push $R2
  Push $R3
  ${If} $Problem == open
    Push "Not now"
  ${Else}
    Push "Close"
  ${EndIf}
  Call OpenPage
  Call Say
  Call ShowPage
FunctionEnd

Function EndLeave
  ${If} $Problem == ""
    Call OpenHark
    Quit
  ${EndIf}
  ${If} $Problem == no-room
  ${OrIf} $Problem == no-folder
    Call PickFolder
    ${IfThen} $0 == error ${|} Abort ${|}
    Call StartLeave
  ${Else}
    ${IfThen} $Problem == open ${|} StrCpy $CloseOpenHark 1 ${|}
    StrCpy $Problem ""
  ${EndIf}
  ${If} $Problem == ""
    SendMessage $HWNDPARENT 0x408 -1 0 ; back to WorkPage
  ${Else}
    SendMessage $HWNDPARENT 0x408 0 0 ; this page again
  ${EndIf}
  Abort
FunctionEnd

; ------------------------------------------------------------------ Removing

Var DeleteDataBox
Var KeepTitle
Var KeepLine
Var DeleteData
Var DataLeft

Function un.onInit
  !insertmacro SetContext
  Call un.ReadFlags
FunctionEnd

Function un.onGUIInit
  Call un.OpenWindow
FunctionEnd

Function un.onGUIEnd
  Call un.CloseWindow
FunctionEnd

Function un.StartPage
  ${UNSCENE} ${UNSCENE_REMOVE}
  ${If} $PassiveMode = 1
    Call un.Remove
    Quit
  ${EndIf}

  Push "Remove Hark"
  Push "Cancel"
  Call un.OpenPage
  ${PX} $R0 ${MARGIN}
  IntOp $R0 $PageW - $R0
  ${RECT} ${MARGIN} 14 0 38
  StrCpy $W $R0
  ${LABEL} "" $FontTitle ${INK}
  StrCpy $KeepTitle $0
  ${RECT} ${MARGIN} 53 0 20
  StrCpy $W $R0
  ${LABEL} "" $FontBody ${MUTED}
  StrCpy $KeepLine $0
  ${RECT} ${MARGIN} 80 0 36
  StrCpy $W $R0
  ${NSD_CreateCheckBox} $X $Y $W $H "Delete them too. This can't be undone."
  Pop $DeleteDataBox
  SendMessage $DeleteDataBox ${WM_SETFONT} $FontSmall 0
  SetCtlColors $DeleteDataBox ${INK} ${CANVAS}
  ${If} $DeleteData = ${BST_CHECKED}
    ${NSD_Check} $DeleteDataBox
  ${EndIf}
  ${NSD_OnClick} $DeleteDataBox un.SayWhatStays
  Push $DeleteDataBox
  Call un.SayWhatStays
  Call un.ShowPage
FunctionEnd

Function un.SayWhatStays
  Pop $0
  ${NSD_GetState} $DeleteDataBox $0
  ${If} $0 = ${BST_CHECKED}
    ${NSD_SetText} $KeepTitle "Your files go too"
    ${NSD_SetText} $KeepLine "Songs, schedules, slides and settings will be deleted."
  ${Else}
    ${NSD_SetText} $KeepTitle "Your files stay here"
    ${NSD_SetText} $KeepLine "Songs, schedules, slides and settings are kept."
  ${EndIf}
FunctionEnd

Function un.StartLeave
  ${NSD_GetState} $DeleteDataBox $DeleteData
  StrCpy $Problem ""
  Call un.IsHarkOpen
  Pop $0
  ${If} $0 = 0
    StrCpy $Problem open
  ${Else}
    Call un.Remove
  ${EndIf}
FunctionEnd

Section Uninstall
  Call un.Remove
  ${If} $Problem != ""
    Push "Nothing was removed. Hark is still open and wouldn't close. Close it, then try again."
    Push ${EXIT_STILL_OPEN}
    Call un.Fail
  ${EndIf}
SectionEnd

Function un.Remove
  Call un.CloseHark
  ${IfThen} $Problem != "" ${|} Return ${|}
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}

  Delete "$INSTDIR\uninstall.exe"
  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  DeleteRegKey HKCU "${UNINSTKEY}"

  ${If} $DeleteData = ${BST_CHECKED}
  ${AndIf} $UpdateMode <> 1
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
    RMDir /r "$APPDATA\${BUNDLEID}"
    RMDir /r "$LOCALAPPDATA\${BUNDLEID}"
    ${If} ${FileExists} "$APPDATA\${BUNDLEID}"
      StrCpy $DataLeft "$APPDATA\${BUNDLEID}"
    ${EndIf}
    ${If} ${FileExists} "$LOCALAPPDATA\${BUNDLEID}"
      StrCpy $DataLeft "$LOCALAPPDATA\${BUNDLEID}"
    ${EndIf}
  ${EndIf}

FunctionEnd

Function un.EndPage
  ${If} $Problem == open
    ${UNSCENE} ${UNSCENE_OPEN}
    StrCpy $R1 "Close Hark first?"
    StrCpy $R2 "If a service is on, wait until it's over."
    StrCpy $R3 "Close Hark"
    StrCpy $R4 "Not now"
  ${ElseIf} $Problem != ""
    ${UNSCENE} ${UNSCENE_STILL_OPEN}
    StrCpy $R1 "Close Hark yourself"
    StrCpy $R2 "Then try again."
    StrCpy $R3 "Try again"
    StrCpy $R4 "Close"
  ${Else}
    ${UNSCENE} ${UNSCENE_REMOVED}
    StrCpy $R3 "Close"
    StrCpy $R4 ""
    ${If} $DataLeft != ""
      StrCpy $R1 "Some of your files are left"
      StrCpy $R2 "Something was using them. They're in $DataLeft"
    ${ElseIf} $DeleteData = ${BST_CHECKED}
      StrCpy $R1 "Your files are gone too"
      StrCpy $R2 "Songs, schedules, slides and settings were deleted."
    ${Else}
      StrCpy $R1 "Your files are still here"
      StrCpy $R2 "Songs, schedules, slides and settings are kept in case you install Hark again."
    ${EndIf}
  ${EndIf}

  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Call un.OpenPage
  Call un.Say
  Call un.ShowPage
FunctionEnd

Function un.EndLeave
  ${If} $Problem != ""
    StrCpy $Problem ""
    Call un.Remove
    SendMessage $HWNDPARENT 0x408 0 0 ; this page again, to say how that went
    Abort
  ${EndIf}
  Quit
FunctionEnd
