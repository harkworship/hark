# Security

## Reporting a problem

Email hijackermills07@gmail.com. Please don't open a public issue. Tell me what you found, how to reproduce it and which version or commit you tested. A proof of concept helps if you have one.

## What Hark exposes

Hark is a desktop app, but a few parts of it reach the network or the disk, and those are where problems are most likely.

Remote control is off until someone turns it on in Settings, and it turns off when Hark closes. When it's on, the phone server (HTTP, TCP, default port 8080) binds to every network interface. Phones and scripts pair by trading a 6-digit code for a session key, then send the key in `X-Hark-Key`. The code lives 5 minutes. Five wrong codes from one address lock that address out for 60 seconds, and twenty wrong codes against one code retire it, so someone guessing on the local network gets at most 20 tries at each code, a 1 in 50,000 chance. Each role has its own code and its own key, 64 hex characters, new each time the server starts and on Disconnect all, which also ends every open phone stream. The phone page, `/health` and `/pair` need no key. One device can hold 32 connections and all of them together 128, and one that carries nothing for 2 minutes is closed. The server sends no CORS headers. Traffic on the local network isn't encrypted, so anyone who can watch it can read the key.

The code a phone pairs with sets its role, and the key it gets back carries that role. A Preacher key is refused anything a preacher can't do, even if the phone claims to be an operator in `X-Hark-Role`. The Operator key is also the key for scripts, and may ask to act as a preacher but never the other way. Roles guard against a pastor blanking the room by accident. They are not a wall against someone on the network who can read an Operator key in transit.

The optional relay (Work on mobile data & guest Wi-Fi, off at every launch) is a Cloudflare Worker in `relay/`. Hark opens one outgoing WebSocket to it and authenticates with a per-run secret token. Hark sends it a hash of the key, not the key, but phones send the key through the relay over HTTPS, and the relay holds the latest status for each role. Whoever runs the Worker can read both while a service runs. When Hark stops the relay it tells the Worker, which deletes that run's token and state.

Codes typed at the relay are matched against every Hark that has a code up, and wrong codes never reach Hark, so Hark's per-code limit doesn't apply there. The relay allows 10 wrong codes per address (per /64 on IPv6) and 100 from everyone every 10 minutes, then refuses all pairing through it until the window ends. That holds a guesser to 100 tries per 10 minutes against all live codes together. The cost is that someone can block relay pairing for everyone by spending the budget. Phones already paired and the local network are unaffected.

The control pad server (OSC, UDP, default port 8000) has no authentication, so while it's on anyone on the same network can change slides or blank the room. Settings warns about this next to its switch. Only turn it on for a network you trust, or block the port at the firewall. See [remote-control.md](../documentation/remote-control.md).

The Rust side makes all outbound calls:

- Deepgram, for speech recognition with the operator's own key
- Hark Cloud, for signing in and sermon summaries
- Anthropic, for Hark Builder, in builds made with a key
- the relay above
- GitHub, for the Bibles and hymnals in [hark-packs](https://github.com/harkworship/hark-packs), and Hugging Face, for the Whisper model

The webview can't reach the internet, because the content security policy limits `connect-src` to the app itself.

API keys are saved in the app's settings file in its data folder. They're not encrypted, so anyone with access to the user account can read them.

## Content security policy

The policy is `app.security.csp` in [tauri.conf.json](../src-tauri/tauri.conf.json). This is why it says what it does.

Scripts only come from the app bundle. There's no inline script and no `eval`.

Inline styles are allowed because Tailwind, React `style` props and the theme renderer all need them.

`asset:` and `http://asset.localhost` let the webview load imported media, the pictures, videos and fonts inside decks, and rendered PowerPoint slides. The second form is what Windows uses. The asset protocol is scoped to `media`, `deck-media`, `fonts` and `pptx` in the app's local data folder, so the webview can't read other files through it.

`ipc:` and `http://ipc.localhost` in `connect-src` are how the webview calls Hark's own commands. The second form is what Windows uses.

`http://127.0.0.1:*` in `media-src` is for video on Linux, where WebKitGTK can't play from the asset protocol. Hark serves the same files from this computer instead, behind a random token and the same folder limits. The policy allows it for media only.

`data:` and `blob:` cover theme backgrounds and canvas output. Remote `https:` images are blocked on purpose. Nothing in Hark takes an image URL from the user, and allowing them would let a crafted slide or theme send data out through an image request.

Frames, plugins, `<base>` rewrites and outside form targets are all blocked, and no other site can embed Hark.

## Rules for changes

- Never add `'unsafe-eval'` or `'unsafe-inline'` to `script-src`. If a tool needs them, fix or replace the tool.
- If the webview ever has to call an outside service, add that one origin to `connect-src`. Never add a whole scheme like `https:`.
- Keep the asset protocol scope as narrow as the feature needs.
- New Tauri commands that touch the file system, spawn processes or open sockets need a note in the pull request about what input they accept.

The CSP doesn't cover traffic from Rust, the Tauri IPC channel, or a compromised npm or cargo package. Review those separately.

## Further reading

- [MDN on Content Security Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP)
- [OWASP CSP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html)
- [Tauri security](https://v2.tauri.app/security/)
