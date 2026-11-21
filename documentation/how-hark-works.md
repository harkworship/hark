# How Hark works

This is the plan for Hark's interface: what's on the screen, where it sits, and what each part does during a service. It describes the design in Figma, which is ahead of the app. Most of it isn't built yet. The last section lists what exists in code today.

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

| Column | Width | Pieces, top to bottom                                             |
| ------ | ----- | ----------------------------------------------------------------- |
| Left   | 294   | Schedule, Transcript                                              |
| Middle | 800   | Live captions, Preview and On screen side by side, Search, Slides |
| Right  | 294   | Heard today, full height                                          |

The top bar runs across the top. Pieces start at y 90 and end at y 884.

That's only the starting layout. Desks let the operator build any layout they like, so code should never assume a piece lives in a particular spot. See [desks.md](desks.md).

### The top bar

From left to right:

- **Hark mark.** The rays logo. In Light mode the rays are shaded darker so they read on the grey canvas. In Booth they're unchanged.
- **Service name and place.** "Church Service" over "Main Hall · Nov 15".
- **Desk button.** Shows the active desk, like "Main". It opens the desk menu with thumbnails, Alt+1 to Alt+9 shortcuts, Edit layout (Alt+E), New desk and Manage desks.
- **The island**, centred. See the next section.
- **Blank screen, Screens and the Settings gear**, on the right.

In edit mode the right side becomes Blank screen, Add piece and Done. Blank screen stays there in every mode so the operator can clear the room in a hurry.

### The island

The island is a black pill at the top centre. It's Hark's only way of getting the operator's attention, so there are no toasts or pop-up banners anywhere else.

At rest it has three parts:

- On the left, the mic level and what Hark is doing ("Listening").
- In the middle, the on-air pill, red with what the room is showing ("On air · John 3:16").
- On the right, the service clock.

The on-air pill stays in exactly the same place in every state, so the operator's eye always knows where to look. The left and right groups have equal widths to keep it centred.

| State             | What it shows                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Off               | The mic is off. The room status still shows.                                                                                                                                                                                                                                                                                                                   |
| Listening         | The normal resting state.                                                                                                                                                                                                                                                                                                                                      |
| On air            | Something is in the room.                                                                                                                                                                                                                                                                                                                                      |
| Blank             | The room screens are blanked.                                                                                                                                                                                                                                                                                                                                  |
| Heard             | Hark heard a verse, a hymn number or a song title. The island opens into a card under the status row: reference, a pager when there are several, a countdown, a two-line quote, and Not now, Preview and Show (Shift+Enter). For a hymn, the reference reads "Hymn 250" and the quote holds the title and first line. See [Hymns and songs](#hymns-and-songs). |
| Shown             | Brief confirmation after Show.                                                                                                                                                                                                                                                                                                                                 |
| Problem           | Amber, never red. For example "Not hearing", with "Nothing heard since 10:44", a Glacier "Fix mic" button and a Hide pill.                                                                                                                                                                                                                                     |
| Problem collapsed | After Hide, a thin amber strip with Details and Fix mic stays until the problem is fixed.                                                                                                                                                                                                                                                                      |
| Notice            | A short message that doesn't need action.                                                                                                                                                                                                                                                                                                                      |
| Editing           | "Editing Main" with Undo. Listening and the clock stay visible.                                                                                                                                                                                                                                                                                                |

When the island opens (Heard or Problem), it covers the Live captions strip and nothing else. The other pieces don't move.

## Pieces

Every part of the main screen is a piece: a black rounded card with a title in Barlow Condensed and a ··· menu in the top right corner. Every piece can be moved, resized and removed, Preview and On screen included. Removing those two asks first, and removing On screen doesn't stop what the room sees.

The standard pieces:

- **Schedule.** The running order of the service: slides, scripture, hymns, notes, videos. The selected item is solid white.
- **Transcript.** What the preacher has said, with verse references in Glacier. The Sermon toggle lives here.
- **Live captions.** One line of what Hark is hearing right now.
- **Preview.** What's queued up next. Its Show button (Enter) is the main Glacier action on the screen. Nothing goes to the room without passing through here, apart from Show on a heard verse.
- **On screen.** What the room sees right now, with a red outline and an "On air" chip. The footer reads "Slide 1 of 2" with arrows, plus Clear slide. These arrows change the room straight away, unlike Preview's.
- **Search.** One field (Ctrl K, or Cmd K on a Mac) with tabs for Book, Context, Songs, Media and Presentations. See [Finding things](#finding-things).
- **Slides.** The slides of the current item as a strip, with the one in Preview marked.
- **Heard today.** Every verse Hark has heard, newest first, with the verse text, the time and the translation. Rows show "On air", "Shown", or a Show button.

Extra pieces from the Add piece tray: Notes, Sermon timer, Song library, Media, Bible, Stage display and Sermon summary.

A piece can be in one of these modes:

- Default.
- Edit, with content dimmed to 40%, a bin icon and corner resize handles.
- Resizing.
- Held, while the room is blanked. Items show "Held" and "Show instead".

Each piece also has Regular and Compact sizes. A narrow piece drops secondary details first and keeps the main content. Text never goes below 13 px.

## Getting something on screen

The normal path is the same for everything:

1. Pick it from Schedule, Search, Heard today or Slides. It lands in Preview.
2. Check it in Preview.
3. Press Show or Enter. It moves to On screen, and the island's on-air pill updates.

Heard verses have a shortcut. When the Heard island opens, Show (Shift+Enter) puts the verse straight in the room, Preview queues it, and Not now dismisses it. While the Heard card is open, Preview's own Show reads "Show Next ↵" so the two never get mixed up.

If automatic showing is on (Settings, Verse detection), heard verses go to the room without approval after 2.5 seconds. It's off by default, and the settings page warns in amber when it's on.

Blank screen (B) blanks the room without losing what was on air. Show instead puts the held item back.

Keyboard, from the Help page:

| Action                        | Keys                             |
| ----------------------------- | -------------------------------- |
| Show Preview on screen        | Space or Enter                   |
| Step through slides on screen | Up / Down, or PgUp / PgDn        |
| First or last slide on screen | Home or End                      |
| Step through the schedule     | Left / Right                     |
| Blank screen                  | B                                |
| Show a heard verse            | Shift+Enter                      |
| Switch desk                   | Alt+1 to Alt+9 (Option on a Mac) |
| Edit layout                   | Alt+E                            |
| Show all shortcuts            | ?                                |

## Hymns and songs

Hark listens for hymns as well as verses. There are two ways it catches one.

**Hymn numbers.** Someone says "hymn 250", "hymn number two hundred and fifty" or "our opening hymn is 86". The hymn word has to be there, because a bare number is never a hymn ("point number two" is just a sermon point). If the speaker pauses after "turn to hymn", Hark waits a few seconds for the number. Speech to text often writes "him" or "hem" for "hymn", so those count too, but only right after "open", "turn" or "sing" ("open to him 51" counts, "I said to him 50 times" doesn't).

A number only means something in one hymnal, so Hark looks numbers up in the church's chosen hymnal. That's the SDA Hymnal unless the operator picks another one in Settings.

**Song titles.** Someone says "let's sing How Great Thou Art". Hark only looks for a title right after a singing cue like that, and checks it against song titles and first lines across every hymnal in the library. Title-like words on their own are never treated as a song.

How sure Hark is decides what it's allowed to do:

| Match                                    | How sure | What Hark may do                                            |
| ---------------------------------------- | -------- | ----------------------------------------------------------- |
| A hymn number found in the chosen hymnal | 95%      | Add it to the schedule. Show it if automatic showing is on. |
| A title after a cue, word for word       | 92%      | Same as a hymn number.                                      |
| A title after a cue, mostly right        | 72%      | Suggest it only.                                            |
| A title or first line without a cue      | 60–70%   | Suggest it only.                                            |

A suggestion never reaches the room by itself, even if the operator lowers the confidence slider. If a heard hymn is already in the schedule, Hark highlights that item instead of adding it again. The same song won't come up again for 30 seconds, so a preacher repeating "hymn 250" doesn't flood the island.

On screen it uses the same Heard pattern as verses:

- **The island.** The reference reads "Hymn 250" with the hymnal's short name beside it. The quote holds the title on the first line and the hymn's first line under it. A title match that's only a suggestion says "Maybe" instead of "Heard". Show puts verse 1 in the room, and Preview queues it.
- **Heard today.** Hymns and verses share one list, newest first. A hymn row shows the number, the title, the time and the hymnal.
- **Transcript.** The spoken words that matched ("hymn 250") are in Glacier, like verse references.

Once a hymn is up, the operator steps through its verses with the On screen arrows or the Slides strip. Hark doesn't follow along with the singing.

## Finding things

Search opens a modal over the live screen. Each tab ends with something going to Preview or the schedule.

- **Book.** A step-by-step Bible picker in a fixed 1040 x 760 window. All 66 books show at once in a 7-column grid under Old and New headings. Next come chapter tiles, then verse tiles with a preview. Shift-click picks a range, which shows as a chip like "Verses 16–18".
- **Context.** Find a verse by what it says ("the one about the lost sheep"). Results are ranked.
- **Songs.** Works like Spotlight on a Mac. Results show the first line, scope chips narrow the search, and buttons name exactly what they send ("Send Verse 1 to Preview").
- **Media.** Images and videos in a grid or list. A selected video gets a playhead, trim handles and Add to schedule. Dropping files on the window imports them.
- **Presentations.** A list of decks. Opening one shows its slides and "Add all 6 slides to schedule". A quiet Edit deck action opens the slide designer.

## Sermon summaries

The Sermon toggle in the Transcript piece turns on listening and summarising. It needs an OpenRouter key. Without one, a dialog explains that and offers Open Service keys.

While the preacher speaks, the Sermon summary piece rewrites the points about once a minute. Each point can be edited or dropped, and dropped points can be brought back with Undo. A point the operator edits keeps their wording ("Your wording") through later rewrites.

The points go to Preview as slides ("Send 2 points to Preview"), then to the room with Show like anything else. Once a summary is on air, Hark doesn't change the room on its own. If it rewrites a point that's already on screen, the point gets a "New wording" chip. The operator then chooses "Use new wording for point 3" or "Discard new wording", and the room stays on its current slide either way.

If a rewrite fails, an amber line says "Couldn't rewrite just now. Your points are unchanged." with a Try again button.

The room sees one point per slide: a full paragraph, left-aligned, about 64 px.

When listening stops with points in hand, usually at the end of the service, the island offers "Sermon summary is ready" with a Save button. Listening again within 10 minutes carries on the same summary, as after a dropped connection. Listening again after that starts a new summary, and the island offers again to save the old points, since the piece no longer shows them. Save summary in the piece does the same at any time. The file is Markdown or plain text, picked in the save dialog, and holds the date, the words heard and the points. If the write fails, the island says so for 20 seconds, with Save to try again.

Words heard while Sermon is off, such as the worship or the announcements, are left out of the summary. When Sermon goes on with the mic already listening, the summary starts from the words heard after that, unless a rewrite already has the earlier ones.

A newer notice in the island never loses one with a button, such as Save or Undo. The older one comes back after it with the time it had left. The save offer and the timer's Undo also wait behind an error rather than replace it.

## Sermon timer

The Sermon timer piece counts up from when the sermon starts. It starts when Sermon is on and Hark can hear the service: connected, with the mic working. A provider error after the session has connected does not stop it, since words keep coming. An error before the session ever connected, such as a Deepgram key that fails, is not hearing. Turning Sermon off, or stopping listening by hand, pauses the count at once, during a drop too, and turning it on or listening again within 10 minutes carries it on. Test mic in Settings is not the service, so it starts and stops nothing here. If the connection or the mic drops, or the speech provider ends listening, while Sermon is on, the count keeps going, since the preacher does. When Hark hears the service again within 10 minutes, the gap is counted. If not, the count stops at the moment hearing dropped. Listening again more than 10 minutes after it stopped is a new sermon: the timer starts a new count, and Undo in the island adds the old time back.

Start, Pause and Reset work it by hand. Reset can be undone from the island. When Hark was counting, Undo puts back the count as it would stand now, with any pause or drop since the Reset. A clock the operator starts, pauses or resets is theirs: Hark leaves it as they left it until the next sermon, and one left running keeps running when listening stops. The operator sets a target in whole minutes, kept between services. The timer turns amber 5 minutes before the target, or for the last fifth of a shorter sermon, and stays amber once it passes, with "2:05 over" under the bar. It never turns red, since red means on air.

## Screens and themes

The Screens button in the top bar opens the Screens window. It has one card per output:

- **Main**, the room's projector or TV.
- **Stage**, the confidence monitor facing the preacher.
- **NDI stream**, the video feed for streaming or recording.

Each card shows its status ("Connected · HDMI 1"), its scripture and song themes, and whether it's showing. Stage and NDI changes apply straight away. Main asks before changing while it's on air. Identify screens puts a number on each connected screen.

The Theme library uses a split button such as "Use on Main for scripture". Its menu names what each choice replaces.

What the room sees:

- **Main output.** The verse in Source Serif 4 Medium, with lines broken where the meaning breaks, and the reference underneath.
- **Stage display.** A red dot with "On screen now", the verse, the time left and a dimmer wall clock.
- **Countdown.** Large tabular digits on the chosen theme.

## Settings

Settings opens over the live screen with a list of pages down the left. The selected page is solid white.

- **Microphone.** Mic choice, a live meter with a target zone ("Speech should land here"), mic boost and Test mic. Fix mic on the island lands on a step-by-step version of this page.
- **Speech to text.** Deepgram (online, needs a key) or Whisper (offline, no key, can be slower).
- **Service keys.** Deepgram and OpenRouter keys, plus the summary model. A rejected new key never knocks out the working one.
- **Verse detection.** Automatic showing, the confidence slider (80% is the recommended default) and the 2.5 second delay. Automatic showing covers sure hymn matches too.
- **Hymns and songs.** Turn hymn listening on or off, choose which hymnal numbers come from, and choose whether sure matches are added to the schedule.
- **Bible version.** Installed Bibles and the one in use.
- **Remote control.** On or off, address and port, Copy address, and what a remote device is allowed to do. See [remote-control.md](remote-control.md).
- **Video feed.** NDI picture size, frame rate and background.
- **Help.** Keyboard shortcuts and About.

Smaller dialogs follow the same style: Manage hymnals, Countdown, the Deepgram key prompt, the six-step tour and the shortcuts overlay.

## First run, empty and error states

- **First launch.** The live screen with a three-step path: choose a microphone, connect speech recognition, then start. Step 3 stays locked until 1 and 2 are done.
- **Empty service.** Each piece says what to do next ("Add item" is the one Glacier action).
- **Empty library and no results.** Import hymnal, Add song and Clear search, depending on the case.
- **Something went wrong.** A calm amber screen with Reload Hark and Copy details. It tells the operator to press Start listening again after reloading.
- **Screen lost.** When a screen is unplugged mid-service, the island turns amber and an alert offers Choose screen. The last slide sent shows dimmed with "may not be showing".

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

| Colour            | Means                   | Used for                                                                                                            |
| ----------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Red (#FF3B30)     | On air                  | The on-air pill, the On screen outline and chip, the "On air" tag, the red rays on the on-air card. Nothing else.   |
| Glacier (#38D6FF) | Act, or Hark is hearing | Primary buttons, toggles, sliders, the mic level, verse references in the transcript. One Glacier primary per view. |
| White             | Selected                | Selected schedule rows, nav items and segments.                                                                     |
| Amber             | Something's wrong       | Errors and warnings, told apart by icon (circle or triangle) and wording.                                           |
| Greys             | Everything else         | Delete is a plain button with a bin icon, never red.                                                                |

Type is Barlow Condensed for piece titles and big numbers, Inter for the interface, and Source Serif 4 for scripture in the room. Text is 13 px at the smallest, and body text on operator screens is 14 px. Hit targets are at least 36 px. Everything that opens can be closed with Escape and used from the keyboard with visible focus.

There are two themes:

- **Light.** Grey canvas, black cards.
- **Booth.** Dark canvas, for dim rooms and sound booths.

Both use the same tokens from the "Mono · Color" variable collection, so code should map those tokens rather than hard-code colours.

Wording is British English, plain and specific. Buttons say what they do ("Send Verse 1 to Preview", not "Send").

## What's built so far

The app is Tauri with React and Tailwind 4. Today it still uses the old look and a fixed layout. Verse detection, hymn number and song title detection, transcription, the schedule, Preview, On screen, themes, NDI, remote control and a first version of sermon summaries (the Sermon button, plus summary paragraphs with Refresh and Present) all work.

Not built yet:

- the Mono tokens and components
- the island
- pieces and desks
- the new Search modal and step-by-step Bible picker
- editing and dropping summary points
- the new Settings pages
- the empty and error states
- Studio

The plan is to build the shared parts first (tokens, top bar, island, buttons, piece frame), then the screen groups one at a time.
