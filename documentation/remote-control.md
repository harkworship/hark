# Remote control

Hark can take commands from other devices on the network: a Stream Deck through Bitfocus Companion, TouchOSC on a tablet, a lighting desk, or a script. It listens for OSC over UDP and has a small HTTP API. Both accept the same seven commands.

## Turning it on

Open Settings, then Remote Control. Each server has its own switch. The ports are fixed, and if one is taken Hark uses a free one and shows it there.

| Server | Default port | Protocol |
|---|---|---|
| OSC | 8000 | UDP |
| HTTP | 8080 | TCP |

Both listen on every network interface, so other machines on the network can reach them. HTTP status and control need a key, sent in the `X-Hark-Key` header. The key is the part after `#key=` in the phone address on the Remote Control page, and it changes each time the server turns on. OSC has no key: while it's on, anything on the network can send it commands. HTTP isn't encrypted either. Turn them on only for a network you trust, and block the ports at the firewall if the network is shared. [SECURITY.md](../.github/SECURITY.md) has more on this.

To reach Hark from another device, use the Hark computer's local IP address, such as `192.168.1.40`. You'll find it with `ipconfig` on Windows, or `ipconfig getifaddr en0` on a Mac. If the connection fails, allow the port through the firewall on the Hark computer.

The Remote Control page logs the last 50 commands it received, which is the quickest way to check a controller is set up right.

## Commands

Every OSC address starts with `/hark/`.

| Command | OSC | HTTP body | What it does |
|---|---|---|---|
| next | `/hark/next` | `{"command":"next"}` | Moves the room to the next part of the item on screen. It stops at the last part. |
| prev | `/hark/prev` | `{"command":"prev"}` | Moves the room back one part. It stops at the first. |
| show | `/hark/show` | `{"command":"show"}` | Puts what's in Preview on screen, like pressing Enter. |
| hide | `/hark/hide` | `{"command":"hide"}` | Clears the room screen. |
| on_air | `/hark/on_air true` | `{"command":"on_air","value":true}` | `true` works like show and `false` works like hide. |
| theme | `/hark/theme "Classic Dark"` | `{"command":"theme","value":"Classic Dark"}` | Sets the scripture theme by name. Case doesn't matter. Unknown names are ignored. |
| confidence | `/hark/confidence 0.8` | `{"command":"confidence","value":0.8}` | Sets how sure Hark must be before it offers a heard verse. Hark keeps it between 0.8 and 1. |

Command names are lower case. Commands that need an argument fail without one.

### OSC arguments

Controllers disagree about types, so Hark is lenient.

- `on_air` takes a bool, the ints 0 or 1, a float (0.5 and above means true), or the strings `true`, `false`, `on`, `off`, `1` and `0`.
- `confidence` takes a float from 0 to 1. An int above 1 is read as a percentage, so `80` means 0.8. Hark keeps the setting between 0.8 and 1, so anything lower sets 0.8.
- `theme` takes a string. Ints and floats are turned into strings.

## HTTP API

All paths start with `/api/v1`. Responses are JSON.

### GET /api/v1/health

Tells you the server is up.

```json
{ "status": "ok", "service": "hark", "version": "0.1.0" }
```

### GET /api/v1/status

What Hark is doing right now. The app sends a new snapshot whenever it changes. Needs the key.

```json
{
  "on_air": true,
  "active_theme": "Classic Dark",
  "live_verse": "John 3:16",
  "queue_length": 12,
  "confidence_threshold": 0.8
}
```

`live_verse` is the reference of what's on screen, or `null`. `queue_length` is the number of items in the schedule.

### POST /api/v1/control

Runs one command. Send the key in `X-Hark-Key` and a JSON body with `Content-Type: application/json`. A missing or wrong key gets 401.

```bash
curl -X POST http://192.168.1.40:8080/api/v1/control \
  -H "X-Hark-Key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":"next"}'
```

A command that went through returns 200:

```json
{ "success": true }
```

If Hark couldn't pass the command on, it returns 500 with `"success": false` and an `error` message. A body that isn't valid JSON, names an unknown command, or has a value of the wrong type is rejected with a 4xx status before it reaches Hark. A number Hark can't use, such as a confidence of 1e39, gets 400 with an `error` message. If remote control was turned off while the request was arriving, it returns 503 with the error "Remote is off".

## Setting up a controller

### Stream Deck with Bitfocus Companion

1. In [Companion](https://bitfocus.io/companion), add a connection using the Generic OSC module.
2. Set the target host to the Hark computer's IP address, or `127.0.0.1` if Companion runs on the same machine, and the port to 8000.
3. On each button, add an OSC "Send message without arguments" action with a path such as `/hark/next`, `/hark/prev`, `/hark/show` or `/hark/hide`.
4. For on air, use a boolean or integer action with `/hark/on_air` and the value `1` or `0`.

### TouchOSC

1. Under Connections, add an OSC connection with the Hark computer's IP address as the host and 8000 as the send port.
2. Give each button an OSC message with an address from the table above.
3. For confidence, use a fader that sends a float from 0 to 1 to `/hark/confidence`. Hark keeps the setting between 0.8 and 1, so the lower part of the fader all sets 0.8.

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
hark.send_message("/hark/on_air", True)
```

Or over HTTP from anything that can make a request:

```bash
curl -X POST http://192.168.1.40:8080/api/v1/control \
  -H "X-Hark-Key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":"theme","value":"Modern Light"}'
```

## When it doesn't work

- Check the Remote Control page says the server is running, and on which port. If the port was taken, Hark uses a free one instead and shows that port there. To get your own port back, close whatever is using it (`lsof -i :8000` on a Mac or Linux, `netstat -ano | findstr :8000` on Windows) and turn the server off and on.
- Try from the Hark computer first, with `curl http://127.0.0.1:8080/api/v1/health`. If that works and another device can't connect, the firewall or the network is the problem.
- Both devices must be on the same network. Guest Wi-Fi often blocks devices from seeing each other.
- If commands show in the Remote Control page's list but nothing changes, check there's something in Preview for `show`, or something on screen for `next` and `prev`.

## How it's built

The servers live in the `hark-api` crate (`src-tauri/crates/api`). OSC uses `rosc` on a blocking std UDP socket on its own thread, and HTTP uses axum. Turning OSC off sends the socket an empty loopback packet to wake it at once, and a 1 second read timeout covers a wake that never arrives. Both parse into the same `RemoteCommand` type, and each one reaches the app as a Tauri event (`remote:next`, `remote:theme` and so on). The app applies the command and pushes the status snapshot back to the HTTP server through the `update_remote_status` command whenever it changes.
