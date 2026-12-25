; Written by render.py
!define SCENE_START 0
!define SCENE_WEBVIEW 1
!define SCENE_VERSE_1 2
!define SCENE_VERSE_2 3
!define SCENE_VERSE_3 4
!define SCENE_VERSE_4 5
!define SCENE_VERSE_5 6
!define SCENE_VERSE_6 7
!define SCENE_VERSE_7 8
!define SCENE_VERSE_8 9
!define SCENE_VERSE_9 10
!define SCENE_VERSE_FOUND 11
!define SCENE_HYMN_1 12
!define SCENE_HYMN_2 13
!define SCENE_HYMN_3 14
!define SCENE_HYMN_4 15
!define SCENE_HYMN_5 16
!define SCENE_HYMN_6 17
!define SCENE_HYMN_7 18
!define SCENE_HYMN_8 19
!define SCENE_HYMN_FOUND 20
!define SCENE_PHONE 21
!define SCENE_READY 22
!define SCENE_READY_PLAIN 23
!define SCENE_UPDATED 24
!define SCENE_NO_INTERNET 25
!define SCENE_IN_USE 26
!define SCENE_NOT_SAVED 27
!define SCENE_NO_ROOM 28
!define SCENE_NO_FOLDER 29
!define SCENE_OPEN 30
!define SCENE_STILL_OPEN 31
!define UNSCENE_REMOVE 0
!define UNSCENE_REMOVED 1
!define UNSCENE_OPEN 2
!define UNSCENE_STILL_OPEN 3
!define SCENE_SLIDES -1
!macro SCENE_WORDS
  StrCpy $R1 ""
  ${If} $R0 = ${SCENE_START}
    StrCpy $R1 "Hark hears the verse. One press shows it. Verses, hymns and slides for your church's screens."
  ${EndIf}
  ${If} $R0 = ${SCENE_WEBVIEW}
    StrCpy $R1 "One part from Microsoft first. Hark Setup downloads it once. Then Hark installs."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_1}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_2}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_3}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_4}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_5}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_6}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_7}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_8}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_9}
    StrCpy $R1 "When the preacher reads a verse. He that hath ears to hear, let him hear."
  ${EndIf}
  ${If} $R0 = ${SCENE_VERSE_FOUND}
    StrCpy $R1 "Hark finds it Mark 4:9. He that hath ears to hear, let him hear. One press puts it on screen."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_1}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_2}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_3}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_4}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_5}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_6}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_7}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_8}
    StrCpy $R1 "When someone calls a hymn. Let us sing hymn one hundred and eight."
  ${EndIf}
  ${If} $R0 = ${SCENE_HYMN_FOUND}
    StrCpy $R1 "Hark finds it Hymn 108, Amazing Grace. Amazing grace! how sweet the sound That saved a wretch like me! One press puts it on screen."
  ${EndIf}
  ${If} $R0 = ${SCENE_PHONE}
    StrCpy $R1 "Run it from your phone. See what Hark heard, then show it. Heard just now Mark 4:9 He that hath ears to hear, let him hear. Preview Show."
  ${EndIf}
  ${If} $R0 = ${SCENE_READY}
    StrCpy $R1 "Hark is ready. It's on your desktop and in the Start menu."
  ${EndIf}
  ${If} $R0 = ${SCENE_READY_PLAIN}
    StrCpy $R1 "Hark is ready."
  ${EndIf}
  ${If} $R0 = ${SCENE_UPDATED}
    StrCpy $R1 "Hark is updated."
  ${EndIf}
  ${If} $R0 = ${SCENE_NO_INTERNET}
    StrCpy $R1 "Hark isn't installed yet. It needs one part from Microsoft, from the internet."
  ${EndIf}
  ${If} $R0 = ${SCENE_IN_USE}
    StrCpy $R1 "Hark isn't finished yet. Something else is using one of its files."
  ${EndIf}
  ${If} $R0 = ${SCENE_NOT_SAVED}
    StrCpy $R1 "Hark isn't finished yet. This computer couldn't save all of its files."
  ${EndIf}
  ${If} $R0 = ${SCENE_NO_ROOM}
    StrCpy $R1 "Not enough room for Hark. This drive is too full."
  ${EndIf}
  ${If} $R0 = ${SCENE_NO_FOLDER}
    StrCpy $R1 "Hark can't save there. Windows won't let it use that folder."
  ${EndIf}
  ${If} $R0 = ${SCENE_OPEN}
    StrCpy $R1 "Hark is open now. Closing it takes everything off your screens."
  ${EndIf}
  ${If} $R0 = ${SCENE_STILL_OPEN}
    StrCpy $R1 "Hark is still open. It didn't close when Setup asked it to."
  ${EndIf}
  ${If} $R0 = ${SCENE_SLIDES}
    StrCpy $R1 "Bring your PowerPoint slides. Jesus the Creator."
  ${EndIf}
!macroend
!macro UNSCENE_WORDS
  StrCpy $R1 ""
  ${If} $R0 = ${UNSCENE_REMOVE}
    StrCpy $R1 "Remove Hark from here? You can install it again any time."
  ${EndIf}
  ${If} $R0 = ${UNSCENE_REMOVED}
    StrCpy $R1 "Hark is removed."
  ${EndIf}
  ${If} $R0 = ${UNSCENE_OPEN}
    StrCpy $R1 "Hark is open now. Closing it takes everything off your screens."
  ${EndIf}
  ${If} $R0 = ${UNSCENE_STILL_OPEN}
    StrCpy $R1 "Hark is still open. It didn't close when Setup asked it to."
  ${EndIf}
!macroend
