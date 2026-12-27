# Remote control

Hark can be run from a phone, a tablet, a Stream Deck, TouchOSC, a lighting desk or a script. Phones use the page Hark serves and pair with a 6-digit code. Pads send OSC over UDP. Scripts use the HTTP API. Every command takes the same path as the operator's own keys and buttons, and nothing gets past Blank.

## Phones and tablets

Open Settings, then Remote control, and turn on Phone & tablet remote. Above the QR code, choose who the code is for:

- **Preacher.** For the pulpit. Next and Previous, what's on screen, what's up next and any message from the booth. The screen stays awake while the page is open over HTTPS (through the relay, below). The preacher can't blank the room or show a heard verse, hymn or song unless the booth allows it with the two switches under the code.
- **Operator.** For a second operator or someone walking the room. Preview, On screen, Show, Blank, Clear, Logo, the heard card and the whole schedule, and a small live picture of the main screen.

Hark shows the QR code and the 6-digit code for that role only. On the phone, either scan the QR with the camera or open the address shown under the code and type the code. The code sets the view: a phone that pairs with a Preacher code is a Preacher phone, and one that pairs with an Operator code is an Operator phone. The phone has no way to switch. Its menu shows which view it has, a line saying how to get the other one, and Disconnect. To change a phone's view, press Disconnect on it and pair again with the other code.

Preacher is chosen each time the section opens, so the code on screen is the safer one unless the booth picks Operator. Each role has its own code, its own New code button and its own phones count. A phone stays paired across reloads until Hark closes, the phone server is turned off, or someone presses Disconnect all.

Each code lives 5 minutes, and many phones can use one code while it lives. New code makes another for the role shown and the old one stops working. Disconnect all drops every phone at once, retires both codes and changes both QR codes. Hark says "A Preacher phone connected." or "An Operator phone connected." when a phone pairs.

### Same Wi-Fi or anywhere

With only the phone server on, phones must be on the same network as the Hark computer. Guest Wi-Fi often stops devices from seeing each other, and 5G never can.

Turn on Work on mobile data & guest Wi-Fi to fix that. Hark then opens one outgoing connection to a relay at `remote-hark.jtechinnovations.tech`, and phones reach Hark through it over HTTPS from any network. The QR switches to the relay link and the address under the code becomes `remote-hark.jtechinnovations.tech`. If the relay can't be reached, the switch says so and phones on the same Wi-Fi keep working. The switch turns itself off each time Hark starts.

The relay passes status and commands between the phones and Hark. Hark gives it only a hash of the session key, but phones send the key through it over HTTPS, so whoever runs the relay could read the key and the status while the service runs.

The relay knows which role a phone has from its key: Hark gives it a hash of the Preacher key and a hash of the Operator key. Deploy the relay before the Hark that uses two roles. A new Hark refuses a code from a relay that doesn't say which role it is for, so an old relay can't hand out a Preacher code by mistake.

A code typed at the relay is looked up among every Hark that has a code up at that moment, and wrong codes never reach Hark, so the relay keeps its own limits. Each address gets 10 wrong codes every 10 minutes (IPv6 counts per /64 network), and everyone together gets 100. Past the second limit nobody can pair through the relay until the 10 minutes are up, even with the right code. Phones already connected, and phones on the same Wi-Fi, carry on as normal.

### The picture of the main screen

While an operator phone is connected, Hark takes a picture of the main screen about once a second and sends it to the phone. It is a small JPEG (about 720 pixels wide, roughly 10 to 25 KB), sent only when the screen has changed. The picture has a red outline while the screen is on air. The button at its bottom right opens it full screen, in landscape with Previous and Next at the sides. When the screen is blanked the phone shows the words of what Blank holds instead of a picture, because the room is seeing black and a picture can't prove which slide it caught. Hark takes no pictures behind Blank. Every picture carries the screen it was taken of, and the phone shows it only while that is still the screen. After Show, Blank or unblank the phone shows the words until Hark's picture of the new screen arrives, about a second later. A phone that joins or reconnects does the same, so it never shows a picture Hark kept from an earlier screen. If the main screen window is closed, or Hark can't take the picture, the phone says so and shows the words of the slide instead. If pictures stop arriving, or the phone loses touch with Hark, the picture loses its red outline and is marked with the time it was taken.

Nothing is captured when no operator phone is connected, and the preacher view never asks for a picture. Pictures are made on Windows and Linux. On macOS the phone shows the words instead until a capture method is added there.

## Pads and scripts

Open the Control pads & scripts row at the bottom of Settings > Remote control.

| Server | Default port | Protocol | Key |
|---|---|---|---|
| OSC | 8000 | UDP | none |
| HTTP | 8080 | TCP | `X-Hark-Key` |

If a port is taken, Hark uses a free one and shows it. Both servers listen on every network interface. OSC has no key, so while it's on anything on the network can send it commands. HTTP isn't encrypted on the local network. Turn these on only on a network you trust. [SECURITY.md](../.github/SECURITY.md) has more.

To reach Hark from another device, use the Hark computer's local IP address, such as `192.168.1.40`. Settings shows it, or run `ipconfig` on Windows or `ipconfig getifaddr en0` on a Mac. If the connection fails, allow the port through the firewall on the Hark computer.

The same row lists the last 50 commands from phones, pads and scripts, and says which were refused and why. It's the quickest way to check a controller is set up right.

## Commands

Every OSC address starts with `/hark/`. Over HTTP, send the body to `POST /api/v1/control`.

| Command | OSC | HTTP body | What it does |
|---|---|---|---|
| next | `/hark/next` | `{"command":"next"}` | Moves the room to the next part of the item on screen. It stops at the last part. |
| prev | `/hark/prev` | `{"command":"prev"}` | Moves the room back one part. It stops at the first. |
| show | `/hark/show` | `{"command":"show"}` | Puts what's in Preview on screen, like pressing Enter. The phone page adds `"value"`, the `preview_rev` from the status it last drew, and Hark refuses with "Preview changed. Check it and press Show again." when Preview has moved on. A phone's `show` without it, and a phone's `on_air` with `true`, are refused the same way. OSC and scripts have no screen to look at, so they need none. |
| hide | `/hark/hide` | `{"command":"hide"}` | Clears the room screen. |
| blank | `/hark/blank` or `/hark/blank 1` | `{"command":"blank"}` or `{"command":"blank","value":true}` | With no value, toggles Blank. `true` blanks and `false` brings the same item back. |
| clear | `/hark/clear` or `/hark/clear 1` | `{"command":"clear"}` or `{"command":"clear","value":true}` | With no value, toggles Clear. `true` takes the words off and keeps the background, and `false` brings the same words back. Operators, pads and scripts only. |
| logo | `/hark/logo` or `/hark/logo 1` | `{"command":"logo"}` or `{"command":"logo","value":true}` | With no value, toggles the logo. `true` puts your logo up and `false` brings back what was there before. Operators, pads and scripts only. |
| on_air | `/hark/on_air true` | `{"command":"on_air","value":true}` | `true` works like show and `false` works like hide. |
| theme | `/hark/theme "Classic Dark"` | `{"command":"theme","value":"Classic Dark"}` | Sets the scripture theme by name. Case doesn't matter. An unknown name changes nothing, and the remote log says so. |
| confidence | `/hark/confidence 0.8` | `{"command":"confidence","value":0.8}` | Sets how sure Hark must be before it offers a heard verse. Hark keeps it between 0.8 and 1. |
| cue_item | | `{"command":"cue_item","value":"<id>"}` | Puts a schedule item in Preview. The ids are in the status `schedule`. |
| preview_heard | | `{"command":"preview_heard","value":"<id>"}` | Puts the heard card in Preview. |
| show_heard | | `{"command":"show_heard","value":"<id>"}` | Puts the heard card on screen, like Show on the heard card. Preview stays as it is. |
| cue_song | | `{"command":"cue_song","value":"<id>"}` | Puts a song or hymn from Search in Preview, never on screen. The ids come from `GET /api/v1/search`. Operators and scripts only. |
| cue_verse | | `{"command":"cue_verse","value":"<id>"}` | Puts a verse or a run of verses from Search in Preview, never on screen. Operators and scripts only. |
| sermon_start | | `{"command":"sermon_start"}` | Turns Sermon on, or carries the sermon on inside the ten minutes after End. Does nothing while it is on. Operators only, HTTP only. |
| sermon_end | | `{"command":"sermon_end"}` | Ends the sermon as the island's button does. Does nothing while it is off. Operators only, HTTP only. |
| sermon_resume | | `{"command":"sermon_resume"}` | Carries the sermon that just ended on. Refused once the ten minutes are over. Operators only, HTTP only. |

Command names are lower case. Commands that need a value fail without one. `cue_item`, `preview_heard` and `show_heard` take ids from the status, and `cue_song` and `cue_verse` take ids from Search, so they're HTTP only. The `sermon_*` commands have no OSC address.

Hark refuses a command rather than guessing, and logs why. `next`, `prev`, `show`, `cue_item`, `cue_song`, `cue_verse` and the heard commands do nothing while the screen is blanked. `next` and `prev` also do nothing while the words are cleared or your logo is up. `clear` is refused when there are no words to clear, such as on a picture, and `logo` when no logo has been chosen on the computer or Hark can't show it. `show` does nothing with an empty Preview. A heard id that isn't the current card, a schedule id that isn't in the schedule, or a song or verse id Hark can't find, is ignored.

### OSC arguments

Controllers disagree about types, so Hark is lenient.

- `on_air`, `blank`, `clear` and `logo` take a bool, the ints 0 or 1, a float (0.5 and above means true), or the strings `true`, `false`, `on`, `off`, `1` and `0`.
- `confidence` takes a float from 0 to 1. An int above 1 is read as a percentage, so `80` means 0.8. Hark keeps the setting between 0.8 and 1, so anything lower sets 0.8.
- `theme` takes a string. Ints and floats are turned into strings.

## HTTP API

All paths start with `/api/v1`. Responses are JSON in snake_case. There are no CORS headers.

### Getting a key

Every call except health and pair needs the session key in `X-Hark-Key`. A script gets it the way a phone does, by trading the current code:

```bash
curl -X POST http://192.168.1.40:8080/api/v1/pair \
  -H "Content-Type: application/json" -d '{"code":"482917"}'
```

```json
{ "key": "9f2c…", "role": "operator" }
```

The reply says which role the code gave. Scripts want an Operator code, which is the one they have always used: the Operator key is the key scripts, Stream Deck and the Control pads & scripts row work with, and it needs no role header.

The key lasts until the phone server is turned off, Hark closes, or someone presses Disconnect all. After that every call gets `401 {"error":"wrong_key"}` and the script needs a new code.

A wrong or expired code gets `401 {"error":"wrong_code"}`. Five wrong codes from one address lock it out for 60 seconds with `429 {"error":"too_many","retry_after":60}`. The count covers both codes, so trying the Preacher code and the Operator code doesn't give an address more tries. Twenty wrong codes retire the codes, and Settings shows no code until someone presses New code.

### Roles

Hark has two keys, one for each role, and the key sets the role. Phones send `X-Hark-Role: preacher` or `X-Hark-Role: operator`, but that header can only say what the key already allows:

- A Preacher key with `X-Hark-Role: operator` gets `403 {"error":"wrong_role"}`. The phone page forgets its key and asks for a new code.
- An Operator key with `X-Hark-Role: operator` is an Operator phone.
- An Operator key with `X-Hark-Role: preacher` is allowed and gets the Preacher view, since it only gives up rights.
- An Operator key with no role header is a script. It can do everything an operator can and shows as "API" in the log.
- Any other role value gets `400 {"error":"wrong_role"}`.

On the relay, a Preacher key is always a Preacher phone whatever the header says, and the relay doesn't return a 403.

A preacher can always send `next` and `prev`. It can send `show_heard` only when the booth has turned on Allow preacher to show heard verses, hymns and songs, and `blank` only when Allow preacher to blank the screen is on. Anything else gets `403 {"success":false,"error":"not_allowed"}`.

The Preacher key keeps a pastor from blanking the room, because a phone that paired with the Preacher code can't ask for more. Anyone who has the Operator key can still do everything, so don't give out the Operator code freely.

A preacher can't search. `GET /api/v1/search` and the two cue commands are for operators and scripts, and a preacher gets the same `403 not_allowed`.

### GET /api/v1/health

No key. Tells you the server is up.

```json
{ "status": "ok", "service": "hark", "version": "0.1.0" }
```

### GET /api/v1/status

What Hark is doing right now, cut down for the caller's role.

```json
{
  "service": null,
  "blanked": false,
  "cleared": false,
  "logo": false,
  "on_air": true,
  "screen_closed": false,
  "live": { "kind": "verse", "title": "John 3:16", "text": "For God so loved the world…", "slide_index": null, "slide_count": null },
  "next": { "kind": "verse", "title": "John 3:17", "text": "…", "slide_index": null, "slide_count": null },
  "preview": null,
  "can_show": false,
  "preview_rev": 4,
  "screen_rev": 11,
  "heard": { "id": "h-12", "kind": "verse", "title": "Romans 8:28", "text": "…" },
  "stage_message": "Two minutes",
  "schedule": {
    "items": [{ "id": "a1", "kind": "song", "title": "Opening hymn", "state": "on_screen" }],
    "index": 0
  },
  "policy": { "preacher_heard": false, "preacher_blank": false },
  "active_theme": "Classic Dark",
  "live_verse": "John 3:16",
  "queue_length": 12,
  "confidence_threshold": 0.8,
  "role": "operator"
}
```

- `live` is what the room sees. While blanked it still holds the item Blank will bring back. While the words are cleared, `cleared` is true and `text` is "Words cleared". While your logo is up, `logo` is true, `live` is the logo and `next` is `null`. Only one of `blanked`, `cleared` and `logo` is true at a time, and `on_air` stays true for the last two.
- `screen_closed` is true while Hark's main screen window is closed. The room sees nothing then, whatever `on_air` says.
- `preview_rev` goes up each time Preview holds something else. It is the same for every role, since a counter shows nothing.
- `screen_rev` goes up each time the screen changes, Blank, Clear and Logo included. A phone sends it with `blank`, `clear` and `logo`. While one of them is on, Hark refuses a press that carries an older one, so a phone can't bring back something it never saw.
- `sermon` holds the timer and banner for the phone page. Only an operator gets it, and it isn't in the example above.
- `next` is what `next` would put on screen. `slide_index` is 0-based.
- `kind` is one of `verse`, `song`, `hymn`, `slide`, `media`, `countdown` or `other`. Treat any other value as `other`.
- `state` on a schedule row is `on_screen`, `preview` or `null`. A hymn's row also has its `number`, when it has one.
- `live` has `video` while a video is on screen: `pos` and `dur` in seconds, and `playing`. It is sent again only when the time jumps, so count on from `pos` while it plays.
- `preview` has `song_id` while a hymn or song is in Preview, as `<hymnal>:<song>`, the same id Search gives it.
- Text fields are cut to 280 characters.
- A preacher gets `schedule` and `preview` as `null`, and `heard` as `null` unless the booth lets the preacher show heard verses, hymns and songs.
- `active_theme`, `live_verse`, `queue_length` and `confidence_threshold` are kept from the first version of the API.

### GET /api/v1/events

The same snapshot as a server-sent event stream. Hark sends `event: status` with the snapshot at once and again on every change, and `: ping` every 15 seconds. The stream ends when the phone server stops or the key it used changes. Read it with `fetch` and a stream reader, since `EventSource` can't send the key header. While a stream with a role header is open it counts as a connected phone in Settings and the top bar.

```bash
curl -N http://192.168.1.40:8080/api/v1/events -H "X-Hark-Key: YOUR_KEY"
```

### GET /api/v1/picture

The latest picture of the main screen as `image/jpeg`, with `Cache-Control: no-store`, the picture's number in `X-Hark-Picture` and the `screen_rev` it was taken at in `X-Hark-Picture-Rev`. Operator keys and keys with no role (scripts) can read it. A preacher key gets 403. It returns 204 when there is no picture: the main screen is closed, nothing has been captured yet, or no operator phone is connected so Hark isn't capturing.

The event stream tells you when there is a new one. For operator streams Hark sends `event: picture` with `{"seq":12,"state":"ok","rev":40}` whenever the picture changes. `state` is `ok`, `closed` (the main screen window isn't open) or `failed` (Hark couldn't take it). `rev` is the `screen_rev` the picture was taken at. Fetch `/api/v1/picture` only when you see a new `seq`, and show it only while the status's `screen_rev` matches its rev and the screen isn't blanked. Otherwise it is a picture of something the room no longer sees. Preacher streams never get this event.

```bash
curl http://192.168.1.40:8080/api/v1/picture -H "X-Hark-Key: YOUR_KEY" -o screen.jpg
```

### POST /api/v1/control

Runs one command. Send the key and a JSON body with `Content-Type: application/json`.

```bash
curl -X POST http://192.168.1.40:8080/api/v1/control \
  -H "X-Hark-Key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":"next"}'
```

A command Hark took returns `200 {"success":true}`. Taking it means Hark received it. If the app then refuses it, for example because the screen is blanked, the log says so. To hear the result, add `"req"` to the body, 1 to 24 letters and digits of your choice. The next status then lists it under `outcomes` as `{"req":"…","why":null}` when it worked, or with the reason in `why` when it was refused. Status keeps the last four. The phone page uses this to say "in Preview" only once it is. A body that isn't valid JSON, names an unknown command, or has a value of the wrong type gets a 4xx. A number Hark can't use, such as a confidence of 1e39, gets 400 with an `error`. If remote control was turned off while the request was arriving, it returns 503 with "Remote is off".

### GET /api/v1/search

Finds songs, hymns and Bible verses for the phone's Search sheet. Operators and scripts only. `kind` is `songs` or `bible`, and `q` is what was typed. Hark trims `q` and reads at most 80 characters of it.

```bash
curl "http://192.168.1.40:8080/api/v1/search?kind=songs&q=100" -H "X-Hark-Key: YOUR_KEY"
```

```json
{
  "kind": "songs",
  "query": "100",
  "results": [
    { "id": "sda:100", "kind": "hymn", "title": "Great Is Thy Faithfulness", "detail": "SDA Hymnal 100 · Great is Thy faithfulness, O God my Father" }
  ],
  "next": []
}
```

- `songs` matches the title, the hymn number and the first line, and sends at most 20 results. A hymn number finds the hymn, and `detail` says which book it is in.
- `bible` takes a reference such as `john 3:16`, `jn 3.16` or `john 3:16-18`, and finds it in the Bible the operator has chosen. `results` holds the passage, with its `text`, and `next` holds the three verses after it. `version` says which Bible answered. Words that aren't a reference find nothing.
- `kind` on a result is `song`, `hymn` or `verse`.
- An empty `q` returns empty lists. A search that finds nothing is `200` with empty lists. A search that failed is `500 {"error":"search_failed"}`, so a phone can tell the two apart.
- Errors: `400 bad_kind`, `401 wrong_key`, `403 not_allowed` for a preacher, `429 busy` when four searches are already running, and `503` when remote control is off or Hark can't search yet.

The ids work with the cue commands. A song id is `<hymnal>:<song>`, for example `sda:100`. A verse id is `<bible>:<book>:<chapter>:<verse>`, or `...:<first>-<last>` for a run, for example `1:43:3:16`.

The phone's Search sheet shows Recent while the field is empty. It's the songs and verses this phone has put in Preview during the visit, then today's songs and verses from the schedule. Hark keeps no list, and a phone that reloads starts it again.

## Setting up a controller

### Stream Deck with Bitfocus Companion

1. In [Companion](https://bitfocus.io/companion), add a connection using the Generic OSC module.
2. Set the target host to the Hark computer's IP address, or `127.0.0.1` if Companion runs on the same machine, and the port to 8000.
3. On each button, add an OSC "Send message without arguments" action with a path such as `/hark/next`, `/hark/prev`, `/hark/show`, `/hark/blank`, `/hark/clear` or `/hark/logo`.
4. For on air, use a boolean or integer action with `/hark/on_air` and the value `1` or `0`.

### TouchOSC

1. Under Connections, add an OSC connection with the Hark computer's IP address as the host and 8000 as the send port.
2. Give each button an OSC message with an address from the table above. A button sends 1 when you press it and 0 when you let go. For next, prev, show and hide, Hark acts on the press and ignores the 0.
3. For blank, clear, logo and on air, use a toggle button. An ordinary button would bring the screen back as soon as you let go.
4. For confidence, use a fader that sends a float from 0 to 1 to `/hark/confidence`. Hark keeps the setting between 0.8 and 1, so the lower part of the fader all sets 0.8.

### Scripts

From Node with the `osc` package:

```js
import osc from "osc"

const port = new osc.UDPPort({ remoteAddress: "192.168.1.40", remotePort: 8000 })
port.open()
port.on("ready", () => {
  port.send({ address: "/hark/next" })
  port.send({ address: "/hark/theme", args: [{ type: "s", value: "Classic Dark" }] })
})
```

From Python with `python-osc`:

```python
from pythonosc.udp_client import SimpleUDPClient

hark = SimpleUDPClient("192.168.1.40", 8000)
hark.send_message("/hark/next", [])
hark.send_message("/hark/blank", True)
```

Or over HTTP, after getting a key with the code:

```bash
curl -X POST http://192.168.1.40:8080/api/v1/control \
  -H "X-Hark-Key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":"theme","value":"Modern Light"}'
```

## When it doesn't work

- If a phone says "That code didn't match", check the code in Settings and that the Preacher or Operator choice above the QR is the one you meant. Each role has its own code, and they change every 5 minutes and after New code.
- If a phone needs the other view, it has to pair again with the other role's code. Its menu says so.
- If a phone says "This phone was disconnected from Hark", someone pressed Disconnect all, or Hark or the phone server restarted. Enter the new code.
- If a phone can't reach Hark on the same Wi-Fi, the network may keep devices apart. Turn on Work on mobile data & guest Wi-Fi and scan the new QR.
- Check Settings says the server is running, and on which port. If the port was taken, Hark uses a free one and shows that one. To get yours back, close whatever is using it (`lsof -i :8000` on a Mac or Linux, `netstat -ano | findstr :8000` on Windows) and turn the server off and on.
- Try from the Hark computer first, with `curl http://127.0.0.1:8080/api/v1/health`. If that works and another device can't connect, the firewall or the network is the problem.
- If commands show in the log but nothing changes, the log says why. Usually the screen is blanked, Preview is empty, or nothing is on screen for `next` and `prev`.

## How it's built

The servers and the relay client live in the `hark-api` crate (`src-tauri/crates/api`). HTTP uses axum, keeps at most 32 connections open from one device and 128 in all, and closes any more at once. One that carries nothing for two minutes is closed too, since a phone that leaves the Wi-Fi doesn't say so. OSC uses `rosc` on a blocking UDP socket on its own thread. Both parse into the same `RemoteCommand`, and each command reaches the app as a Tauri event (`remote:next`, `remote:blank` and so on) carrying where it came from. The app applies it through the same take path as its own keys and pushes a new status snapshot with `update_remote_status` whenever it changes. Rust filters the snapshot per role and wakes every event stream and the relay.

Search goes through a `SearchProvider` that the app gives `hark-api`, so the crate has no database code. The app's provider asks the same song and Bible database the app's own Search uses, in the Bible the operator has chosen. The lookup runs on a blocking thread, four at a time, and a phone's replies for older text are dropped on the phone. Through the relay, Search is passed on to Hark like `control`.

The relay is a Cloudflare Worker in `relay/`. Hark keeps one outgoing WebSocket to it and sends it each status and a hash of each key. The relay makes the pairing codes: Hark asks with `new_code` for one role at a time and the relay answers with six random digits and the time they have left, so Hark never picks a code and can't use the relay to find out which codes are taken. The Worker answers status and event streams itself, checks keys against the hash, and passes pair and control requests to Hark, which decides as it would for a phone on the Wi-Fi. A phone that leaves the relay is noticed at the next ping, so the phone count in Settings can lag by up to 30 seconds. It keeps at most 128 event streams open for one Hark. One more ends the oldest, and a phone that was still using that one connects again by itself.

The picture of the main screen is taken by `src-tauri/src/commands/picture.rs`. A loop runs only while the phone server is on and an operator is connected (LAN and relay together). It asks the main screen's webview for a snapshot, scales it to 720 pixels wide, encodes a JPEG at quality 60, and gives it to the hub only if its hash differs from the last one. A capture that hasn't finished in 5 seconds counts as failed, and the loop stops within a second of the last operator leaving. The hub keeps only the newest picture. Through the relay, Hark sends it as one binary WebSocket message (8 bytes of picture number, 8 bytes of the `screen_rev` it was taken at, then the JPEG) and only when a relay operator is connected. `closed` and `failed` go as small text messages. The Durable Object holds the newest picture in memory, never on disk, and serves `GET /api/v1/picture` and `event: picture` itself. A picture over 768 KiB is dropped, to stay under the 1 MiB WebSocket message limit.

Hark pings the relay every 10 seconds. If either side hears nothing for about half a minute, it drops the link. Hark then tries again, and the relay ends its phone streams 5 seconds later so no phone sits on a status that will never change. When Hark stops the relay on purpose (the switch, the phone server or Hark closing), it tells the relay, which deletes that run's token and asks its phones for a new code. After a drop without that, phones say they can't reach Hark, and after 30 minutes they ask for a new code too. The relay sends each code with the time it has left, so a laptop clock that's wrong doesn't matter. Every time the relay starts, Hark uses a new host id and token, because the relay closes an id for good once Hark says bye. It does the same when Hark has been away for 24 hours, so a laptop that comes back later than that takes a new id by itself. The link and the QR code change with it, and phones pair again.
