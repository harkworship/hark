# How Hark works

This is the plan for Hark's interface: what's on the screen, where it sits, and what each part does during a service. It describes the design in Figma.

The designs live in the Hark Figma file (`5hM5XkdqSH3rQ6102zkF7C`). Screens are on the Screens page, and the parts they're built from are on the Components page. Every operator screen has a Light and a Booth version.

This file is a starting point. It isn't a contract. While we build, we'll find things that work better in the real app than they did in Figma, and it's fine to move away from what's written here. When that happens, change this file in the same pull request so it keeps matching what Hark actually does. The same goes for the Figma file: if code and design part ways for a good reason, update the design or leave a note on the frame.

## The idea

One person runs the screens at church, often a volunteer. Hark listens to the preacher and spots Bible verses, hymn numbers and song titles as they're spoken. The operator can then put them on the room's screens with one press. Slides, media and sermon summaries go through the same path.

Four rules shape the whole layout:

1. Nothing reaches the room by accident. Everything goes through Preview first, then Show, unless the operator turns on automatic showing in Settings.
2. Red only ever means "the room can see this". If something is red, it's on air.
3. Hark talks through one place, the island at the top centre. Heard verses, mic problems and edit mode all show up there.
4. The screen is made of pieces the operator can move, resize, add and remove, and save as desks.

## The main screen

The reference frame is 1440 x 900. Pieces sit on a light grey canvas with 16 px margins and 10 px gaps between them. The default desk ("Main") has three columns:

| Column | Width | Pieces, top to bottom |
|---|---|---|
| Left | 294 | Schedule, Transcript |
| Middle | 800 | Live captions, Preview and On screen side by side, Search, Slides |
| Right | 294 | Heard today, full height |

The top bar runs across the top. Pieces start at y 90 and end at y 884.

That's only the starting layout. Desks let the operator build any layout they like, so code should never assume a piece lives in a particular spot. See [desks.md](desks.md).

### The top bar

From left to right:

- **Hark mark.** The rays logo. In Light mode the rays are shaded darker so they read on the grey canvas. In Booth they're unchanged.
- **Name and date.** "Hark" over today's date. A window under 1280 px wide leaves them out.
- **Desk button.** Shows the active desk, like "Main". It opens the desk menu with thumbnails, Alt+1 to Alt+9 shortcuts, Edit layout (Alt+E), New desk and Manage desks.
- **The island**, centred. See the next section.
- **More, Remote, Blank, Clear and Logo, Screens and the Settings gear**, on the right. More holds the countdown, the theme designer and the Light or Booth switch. Remote shows while the phone server runs, with how many phones are connected. Blank, Clear and Logo are one group, and the white one is in use. In a window under 1440 pixels wide they are icons, and under 1280 Settings moves into More.

In edit mode the right side becomes Blank, Clear and Logo, Add piece and Done. The three stay there in every mode so the operator can cover the room in a hurry.

### The island

The island is a black pill at the top centre. It's Hark's only way of getting the operator's attention, so there are no toasts or pop-up banners anywhere else.

At rest it has three parts:

- On the left, the mic level and what Hark is doing ("Listening"). Pressing it stops or starts listening. Beside it is the Sermon button, with its timer while a sermon runs.
- In the middle, the on-air pill, red with what the room is showing ("On air · John 3:16").
- On the right, the service clock.

The island is as wide as what it holds, and sits centred in the top bar. In a narrow window it gives up its words first. The Sermon button and what's on air go last.

| State | What it shows |
|---|---|
| Off | The mic is off. The room status still shows. |
| Listening | The normal resting state. |
| On air | Something is in the room. While its words are cleared, the title reads "Words cleared", and while your logo is up it reads "Logo". |
| Blank | The room screens are blanked. |
| Heard | Hark heard a verse, a hymn number or a song title. The island opens into a card under the status row: reference, a pager when there are several, a countdown, a quote of up to three lines, and Not now, Preview and Show (Shift+Enter). For a hymn, the reference reads "Hymn 250" and the quote holds the title and first line. See [Hymns and songs](#hymns-and-songs). |
| Shown | Brief confirmation after Show. |
| Problem | Amber, never red. For example "Not hearing", with "Nothing heard since 10:44", a Glacier "Fix mic" button and a Hide pill. |
| Problem collapsed | After Hide, the status row names the problem in amber, with a Details button, until it's fixed. |
| Notice | A short message that doesn't need action. |
| Editing | "Editing Main" with Undo. Listening and the clock stay visible. |

When the island opens (Heard or Problem), it drops down over the pieces below it and dims the rest of the window. The pieces don't move.

## Pieces

Every part of the main screen is a piece: a black rounded card with a title in Barlow Condensed and a ··· menu in the top right corner. Every piece can be moved, resized and removed, Preview and On screen included. Removing those two asks first, and removing On screen doesn't stop what the room sees.

The standard pieces:

- **Schedule.** The running order of the service: slides, scripture, hymns, notes, videos. The selected item is solid white.
- **Transcript.** What the preacher has said, with verse references in Glacier. Its ··· menu starts and stops listening and Sermon mode, like the buttons in the island.
- **Live captions.** One line of what Hark is hearing right now.
- **Preview.** What's queued up next. Its Show button (Enter) is the main Glacier action on the screen. Nothing goes to the room without passing through here, apart from Show on a heard verse.
- **On screen.** What the room sees right now, with a red outline and an "On air" chip. The footer has Remove. While the words are cleared, the chip reads "On air · words cleared" and the footer says which key brings them back. Use the On screen list in Slides or the Up and Down keys to step what the room sees.
- **Search.** One field that opens the finder. A taller piece shows the library's Slides, Songs and Media under it. See [Finding things](#finding-things).
- **Slides.** Two lists side by side. In Preview (white dot) lists the parts of the cued item, with the held part outlined in white. On screen (red dot) lists the parts of the live item, with the part the room sees outlined in red. A part is a slide, a stanza, a page of a passage, or a verse: a single verse opens into its chapter, so the operator can read on. A click on the left cues that part and a double-click shows it. A click on the right puts that part on screen at once. When only one side has anything, its list fills the piece.
- **Heard today.** Every verse and song Hark has heard, newest first, with the words, the time and the translation or hymnal. A guess goes under anything Hark heard for sure in the 20 seconds before it, so Alt+Enter shows the sure one. A row says "Maybe" when Hark isn't sure of it, as its card does. A sentence that fits several verses lists only the best one. Rows show "On air" or a Show button, with "Shown" beside the button once they have been on screen.

Extra pieces from the Add piece tray: Sermon timer and Sermon summary.

A piece can be in one of these modes:

- Default.
- Edit, with content dimmed to 40%, a bin icon and corner resize handles.
- Resizing.

Each piece also has Regular and Compact sizes. A narrow piece drops secondary details first and keeps the main content.

## Getting something on screen

The normal path is the same for everything:

1. Pick it from Schedule, Search, Heard today or Slides. It lands in Preview.
2. Check it in Preview.
3. Press Show or Enter. It moves to On screen, and the island's on-air pill updates. Preview moves on to the next schedule item, or empties when what was shown is not in the schedule.

Heard verses have a shortcut. When the Heard island opens, Show (Shift+Enter) puts the verse straight in the room, Preview queues it, and Not now dismisses it. Enter still shows what's in Preview while the card is open.

If automatic showing is on (Settings, Verse detection), a sure verse or hymn can go straight to the room. Hark waits at least 2.5 seconds between automatic changes. During the wait, the next verse in a reading can queue up. Other matches wait on the heard card. It's off by default, and the settings page warns in amber when it's on.

A passage said aloud ("Romans 8, 1 to 11") comes up as one card titled with the passage, quoting its first verse. Preview and Show take the whole passage, and the schedule gets it as one item. Verses of one chapter said close together ("Matthew 5:3, 5 and 9") make one passage too. A range said past the end of the chapter stops at its last verse. A chapter said without a verse ("Psalm 23") comes up titled with the chapter, and Preview and Show work on its verse 1. It never goes on screen by itself, even with automatic showing on, and a verse heard next refines its schedule item instead of adding another. While a passage is on screen, a verse read from inside it opens no card, since the operator can page to it; with automatic showing on, the passage moves to the page holding that verse.

Blank (B by default) hides the room screen without losing what was on air. Blank also pauses automatic showing, even if the screen was already empty. Hark still offers heard items on the card. While it's hidden, the On screen list in Slides says what B brings back ("Screen is blank. B brings John 3:16 back."). Press B again to resume and bring back that item. A video goes on from where it was. Showing something else, from Preview, a Heard card or Heard today, replaces it.

Clear (C by default) takes the words off the room screen and keeps the background, which goes on moving. Press C again and the words come back as they were. It works on a verse, a song, a slide, a sermon summary and a countdown, whose count runs on underneath. A picture, a video or a slide that is one whole picture has no separate words, so the room stays as it is and Hark offers Blank or Logo. Blank, Clear and Logo are never on together, and pressing another one switches straight to it. Clear pauses automatic showing as Blank does. Up and Down wait until the words are back, and Hark says so. Show puts new words up as usual, and Remove takes everything off. The stage display keeps the words, under "Room: words cleared". The NDI feed sends the background alone, or nothing when the feed is see-through.

Logo (L by default) puts your logo up in the room in place of what was there. Press L again and that item comes back as it was, or the logo comes down if nothing was there. The logo can be a picture, a video or a presentation from your Library. Choose it in Set up screens, or with Use as logo on a picture, video or presentation in the Library. A video loops with its sound off unless you turn it on. A presentation starts at its first slide and goes round, 10 seconds a slide unless you change it. Choosing, changing or removing the logo never changes the room: while the old one is up it stays up until you press Show new logo. Logo pauses automatic showing, and Up and Down wait until it is down. The stage display keeps its words, under "Room: logo", and the NDI feed sends nothing while the logo is up.

These are the keys as Hark ships them (Cmd in place of Ctrl on a Mac). Settings, Shortcuts changes most of them. Space and Enter, Alt+1 to Alt+9 and Escape are fixed.

| Action | Keys |
|---|---|
| Show Preview on screen | Space or Enter |
| Step through what is in Preview | Left / Right |
| Step through what is on screen | Up / Down |
| Previous or next schedule item, into Preview | PgUp / PgDn |
| First or last part on screen | Home or End |
| Blank screen | B |
| Clear the words | C |
| Show your logo | L |
| Show a heard verse | Shift+Enter |
| Show the top of Heard today | Alt+Enter (Option on a Mac) |
| Start or end the sermon | Alt+S |
| Find a hymn or song | Ctrl+K |
| Open the Bible | Ctrl+J |
| Open the library | Ctrl+L |
| Switch desk | Alt+1 to Alt+9 (Option on a Mac) |
| Edit the desk, or save the edit | Alt+E |
| Drop desk changes while editing | Escape |
| Show all shortcuts | ? |

## Hymns and songs

Hark listens for hymns as well as verses. There are two ways it catches one.

**Hymn numbers.** Someone says "hymn 250", "hymn number two hundred and fifty" or "our opening hymn is 86". The hymn word has to be there, because a bare number is never a hymn ("point number two" is just a sermon point). If the speaker pauses after "turn to hymn", Hark waits a few seconds for the number. Speech to text often writes "him" or "hem" for "hymn", so those count too, but only right after "open", "turn" or "sing" ("open to him 51" counts, "I said to him 50 times" doesn't).

A number only means something in one hymnal, so Hark looks numbers up in the church's chosen hymnal, which is the SDA Hymnal. A hymnal named with the number wins: "Twi hymn 41" or "MHB 432". When the title is said with the number ("hymn 14, Amazing Grace") and the chosen hymnal has another hymn there, Hark takes the one from the hymnal that has both. If none has both, it suggests the two and adds neither.

Every hymnal has an on/off switch in Manage hymnals (Library > Songs). A hymnal that's off is left out of song lists, searches, the phone's Search and what Hark hears, but songs already in the schedule, Preview or on screen keep working. If the chosen hymnal is off, numbers go to another edition of it that's still on (SDA Hymnal (Twi) for the SDA Hymnal), or else the first hymnal still on. The island says so, and that hymnal's row reads "Hymn numbers go here". When a hymn is called that Hark can't show, the island says why, once: its hymnal is off and where to turn it on, Hark doesn't have that hymnal, or Hark's copy has no such number. If the song library can't be read at all, Hark warns once and keeps listening for verses. It does the same when it can't search the Bible for a quoted verse, and spoken references still come up.

**Song titles.** Someone says "let's sing How Great Thou Art", "our next hymn is Amazing Grace", or "The choir will sing." and then the title as a sentence of its own. Hark checks what it heard against song titles and first lines across every hymnal that's turned on, and forgives a small slip in a long title ("Give to our God a mortal praise"). A first line, a title heard through a slip, and a title without a call to sing, a hymn announced or a singer named just before it come up as suggestions, because hymn titles are sentences preachers say ("Jesus paid it all."). A title said on its own doesn't set off a quoted-verse search either.

How sure Hark is decides what it's allowed to do:

| Match | How sure | What Hark may do |
|---|---|---|
| A hymn number found in the chosen hymnal | 95% | Add it to the schedule. Show it if automatic showing is on. |
| A title after a cue, word for word | 92% | Same as a hymn number. |
| A title after a cue, mostly right | 72% | Suggest it only. |
| A title or first line without a cue | 60–70% | Suggest it only. |

A suggestion never reaches the room by itself, even if the operator lowers the confidence slider. If a heard hymn is already in the schedule, Hark highlights that item instead of adding it again. The same song won't come up again for 30 seconds, so a preacher repeating "hymn 250" doesn't flood the island.

On screen it uses the same Heard pattern as verses:

- **The island.** The reference reads "Hymn 250" with the hymnal's short name beside it. The quote holds the title on the first line and the hymn's first line under it. A title match that's only a suggestion says "Maybe" instead of "Heard". Show puts verse 1 in the room, and Preview queues it.
- **Heard today.** Hymns and verses share one list, newest first, with a guess under what was heard for sure just before it. A hymn row shows the number, the title, the time and the hymnal.

Once a hymn is up, the operator steps through its verses with Up and Down or the On screen side of Slides. Stepping stops at the last part, and Slides says what Enter shows next. Hark doesn't follow along with the singing.

## Finding things

Three windows open over the live screen. Each ends with something going to Preview or the schedule, and the buttons name what they send ("Send Verse 1 to Preview").

- **The finder** (Ctrl+K). Works like Spotlight on a Mac, with one field and chips for All, Songs, Bible, Media and Slides. Ctrl+K opens it on Songs, and pressing it again moves between Songs and All. The Search piece opens it on All. Bible also finds a verse by what it says ("the one about the lost sheep"), and All looks for the words as typed. Enter sends the row to Preview and Ctrl+Enter adds it to the schedule. Tab opens a song to tick the verses to send.
- **The Bible picker** (Ctrl+J). Type a reference, or pick the book, then the chapter, then the verse. All 66 books show at once in a 7-column grid under Old Testament and New Testament. Shift picks a range of verses. The translation is chosen here too.
- **The library** (Ctrl+L). Slides has the presentations, with Start blank, Import a deck (.pptx or .harkpres) and Export, and opens one in the slide designer. Songs has a hymnal at a time, Manage hymnals, and each song's verses. Media has images and videos in a grid or list. Files dropped on Slides or Media are imported.

A video is trimmed, looped and fitted once it's in Preview, with the controls in Slides.

## Sermon summaries

The Sermon button in the island (Alt+S) turns on listening, the summary and the timer. Summaries are written by Hark Cloud, so they need a free Hark Cloud account. Without one, the island offers Sign in, or the timer on its own. Sign-in happens in the browser, and the sign-in and the summaries both live in Rust, so the webview never holds a token. If the account is signed out later, the island says so and the summary keeps its last version. Without a church, the free hour is 60 minutes of speech a month. A church's owner can invite an email, and the invite waits in Settings under Hark Cloud until it is accepted. The plan belongs to the church, so its owners and operators share one allowance, and a computer in several churches picks which one it uses. Settings reads the account when it opens and shows what is left; if Hark Cloud can't be reached it keeps the last account and says Offline, and if Hark Cloud answers with a problem it keeps the account and says what the problem was. When the time runs out, the island says when it comes back.

While the preacher speaks, the Sermon summary piece rewrites the points about once a minute. Each point can be edited or dropped, and Bring back dropped points undoes the drops. A point the operator edits keeps their wording ("Your wording") through later rewrites.

Cue in Preview sends the points to Preview as slides, then they go to the room with Show like anything else. Add to schedule keeps them for later. A point that's rewritten while it's in Preview changes there and is marked "New wording". Once a summary is on air, Hark doesn't change the room on its own. If a point the room can see is rewritten, the On screen piece says "Older wording" and the room keeps the old words until the operator shows the summary again.

If a rewrite fails, an amber line says "Couldn't rewrite just now. Your points are unchanged." with a Try again button.

The room sees one point per slide, in the summary theme picked in Settings under Hark Cloud. A long point runs over more than one slide.

When listening stops with points in hand, usually at the end of the service, the island offers "Sermon summary is ready" with a Save button. Listening again within 10 minutes carries on the same summary, as after a dropped connection. Listening again after that starts a new summary, and the island offers again to save the old points, since the piece no longer shows them. Save summary in the piece does the same at any time. The file is Markdown or plain text, picked in the save dialog, and holds the date, the words heard, the points and the title Hark Cloud gave the sermon. If the write fails, the island says so for 20 seconds, with Save to try again.

Words heard while Sermon is off, such as the worship or the announcements, are left out of the summary. When Sermon goes on with the mic already listening, the summary starts from the words heard after that, unless a rewrite already has the earlier ones.

A newer notice in the island never loses one with a button, such as Save or Undo. The older one comes back after it with the time it had left. The save offer and the timer's Undo also wait behind an error rather than replace it.

## Sermon timer

The Sermon timer piece counts up from when the sermon starts. It starts when Sermon is on and Hark can hear the service: connected, with the mic working. A provider error after the session has connected does not stop it, since words keep coming. An error before the session ever connected, such as a Deepgram key that fails, is not hearing. Turning Sermon off, or stopping listening by hand, pauses the count at once, during a drop too, and turning it on or listening again within 10 minutes carries it on. Test mic in Settings is not the service, so it starts and stops nothing here. If the connection or the mic drops, or the speech provider ends listening, while Sermon is on, the count keeps going, since the preacher does. When Hark hears the service again within 10 minutes, the gap is counted. If not, the count stops at the moment hearing dropped. Listening again more than 10 minutes after it stopped is a new sermon: the timer starts a new count, and Undo in the island adds the old time back.

Start, Pause and Reset work it by hand. Reset can be undone from the island. When Hark was counting, Undo puts back the count as it would stand now, with any pause or drop since the Reset. A clock the operator starts, pauses or resets is theirs: Hark leaves it as they left it until the next sermon, and one left running keeps running when listening stops. The operator sets a target in whole minutes, kept between services. The timer turns amber 5 minutes before the target, or for the last fifth of a shorter sermon, and stays amber once it passes, with "2:05 over" under the bar. It never turns red, since red means on air.

## Screens and themes

The Screens button in the top bar opens the Screens menu. It lists the three outputs, each with a small picture, a status line and a switch:

- **Main screen**, the room's projector or TV.
- **Stage screen**, the confidence monitor facing the preacher.
- **NDI stream**, the video feed for streaming or recording.

A red dot means on air, white means on, grey means off and amber means something is wrong. An amber dot on the Screens button says a screen needs attention, and the menu explains it in a line with one button to fix it. Turning Main off asks first, since the projector goes back to the desktop, and offers Blank instead while something is on air. The menu also sends a message to the stage on Enter, and has Identify screens and Set up screens.

Set up screens is a window with Main, Stage and NDI down the left and the chosen one beside it: its switch, its picture, its display, and for Main the transition for video, pictures and slides and the default scripture and song themes. Scripture and songs come in with their own theme's transition. Identify screens puts a number on the stage display and on Main, but leaves Main alone while the room can see it.

The default scripture and song themes can also be set from the theme designer, with "Use for Scripture" and "Use for all hymns" in a theme's menu.

What the room sees:

- **Main output.** The verse in Source Serif 4 Medium, with lines broken where the meaning breaks, and the reference underneath.
- **Stage display.** A red dot with "On screen now", the verse, the time left and a dimmer wall clock.
- **Countdown.** Large tabular digits on the chosen theme.

## Settings

Settings opens over the live screen with a list of pages down the left. The selected page is solid white.

- **Microphone.** Mic choice, a live meter with a target zone ("Speech should land here"), mic boost and Test mic. Fix mic on the island lands on a step-by-step version of this page.
- **Speech to text.** Deepgram (online, needs a key) or Whisper (offline, no key, a one-time 874 MB download, and only quick enough on a fast computer; Hark checks the speed before offering it). Whether transcripts are kept is set here too.
- **Bible version.** Installed Bibles, the one in use, and more to download.
- **Verse detection.** Automatic showing, the confidence slider (80% is the recommended default), the 2.5 second delay, and whether heard verses and hymns are added to the schedule. Automatic showing covers sure hymn matches too.
- **Words on screen.** Keep words large moves long text to the next slide instead of shrinking it, and a slider sets the word size from the theme's own to twice as big.
- **Remote control.** The phone server switch, the relay switch for mobile data and guest Wi-Fi, a QR and 6-digit code with New code and Disconnect all, how many phones are connected by role, and what the preacher may do. Control pads and scripts sit in a row below with their own switch and the recent commands. See [remote-control.md](remote-control.md).
- **Video feed.** NDI picture size, frame rate and background.
- **Hark Cloud.** The Hark Cloud mark and name, then the sign-in, the plan, the church's summary time left this month, invites and which church this computer uses. The summary's own settings are here: on or off, its theme, and a folder to save summaries to.
- **Service keys.** The Deepgram key. A rejected new key never knocks out the working one.
- **Shortcuts.** Change or reset a key. A key that's already taken offers a swap.
- **Help.** The tour, the version and the licences.

Smaller dialogs follow the same style: Manage hymnals, Countdown, the Deepgram key prompt, the six-stop tour and the shortcuts overlay.

## First run, empty and error states

- **First launch.** A welcome, then five steps: choose a microphone, choose how Hark hears (on this computer or with a Deepgram key), see the Bibles and hymnals it has, practise the keys on a practice screen, and say a verse to try it. Nothing in setup reaches a real output. Opening Hark goes straight into a six-stop tour, or offers it if something else is open. It's also in Help.
- **Empty service.** Each piece says what to do next. "Add item" is the only Glacier button among them.
- **Empty library and no results.** Import hymnal or Clear search, depending on the case.
- **Something went wrong.** A calm card with an amber icon, Reload Hark and Copy details. It tells the operator to press Start listening again after reloading.
- **Screen lost.** When a screen is unplugged mid-service, the island turns amber and a card offers Choose screen. It shows the last slide sent.

## Studio: slides, themes and songs

The slide designer, Scripture theme designer and Song designer share one shell called Studio. It has:

- a left icon rail
- a library drawer for templates, photos and elements
- the canvas with a page strip
- a floating toolbar that changes with the selection
- an optional panel on the right

The aim is Canva-level editing: snap guides, multi-select, align, group, effects, transitions and animation.

The theme designer checks readability on every screen ("Easy to read", "Hard to read", "Darken photo"). The Song designer styles verses and choruses separately and auto-fits text, never going below 24 pt.

Studio has its own rows on the Screens page (y 8700 to 11800).

## Look and feel

The look is called Mono: black rounded cards on a light grey canvas, with the restraint of Apple's pro apps.

Colour has strict jobs:

| Colour | Means | Used for |
|---|---|---|
| Red (#FF3B30) | On air | The on-air pill, the On screen outline and chip, the "On air" tag, the red rays on the on-air card. Nothing else. |
| Glacier (#38D6FF) | Act, or Hark is hearing | Primary buttons, toggles, sliders, the mic level, verse references in the transcript. One Glacier primary per view. |
| White | Selected | Selected schedule rows, nav items and segments. |
| Amber | Something's wrong | Errors and warnings, told apart by icon (circle or triangle) and wording. |
| Greys | Everything else | Delete is a plain button with a bin icon, never red. |

Type is Barlow Condensed for piece titles and big numbers, Inter for the interface, and Source Serif 4 for scripture in the room. Body text on operator screens is 14 px, small labels are 13 px, and the smallest details are 11 px. Hit targets are at least 36 px. Everything that opens can be closed with Escape and used from the keyboard with visible focus.

There are two themes:

- **Light.** Grey canvas, black cards.
- **Booth.** Dark canvas, for dim rooms and sound booths.

Both use the same tokens from the "Mono · Color" variable collection, so code should map those tokens rather than hard-code colours.

Wording is British English, plain and specific. Buttons say what they do ("Send Verse 1 to Preview", not "Send").
