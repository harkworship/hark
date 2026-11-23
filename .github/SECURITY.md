# Security

## Reporting a problem

Email hijackermills07@gmail.com. Please don't open a public issue. Tell me what you found, how to reproduce it and which version or commit you tested. A proof of concept helps if you have one.

## What Hark exposes

Hark is a desktop app, but a few parts of it reach the network or the disk, and those are where problems are most likely.

Remote control is off until someone turns it on in Settings. When it's on, the OSC listener (UDP, default port 8000) and the HTTP API (TCP, default port 8080) bind to every network interface. OSC has no authentication, so anyone on the same network can change slides or blank the room. The HTTP status and control endpoints need the key from the phone address in an `X-Hark-Key` header (the phone page and `/health` don't). The server sends no CORS headers and makes a new key each time it turns on. Only turn it on for a network you trust, or block the ports at the firewall. See [remote-control.md](../documentation/remote-control.md).

The Rust side makes all outbound calls: Deepgram for speech recognition and OpenRouter for sermon summaries. The webview can't reach the internet, because the content security policy limits `connect-src` to the app itself.

API keys are saved in the app's settings file in its data folder. They're not encrypted, so anyone with access to the user account can read them.

## Content security policy

The policy is in `src-tauri/tauri.conf.json`:

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: asset: http://asset.localhost;
font-src 'self' data:;
connect-src 'self' asset: http://asset.localhost;
media-src 'self' blob: asset: http://asset.localhost;
worker-src 'self';
frame-src 'none';
frame-ancestors 'none';
object-src 'none';
base-uri 'self';
form-action 'self';
manifest-src 'self'
```

Scripts only come from the app bundle. There's no inline script and no `eval`.

Inline styles are allowed because Tailwind, React `style` props and the theme renderer all need them.

`asset:` and `http://asset.localhost` let the webview load imported media and rendered PowerPoint slides. The second form is what Windows uses. The asset protocol is scoped to `$APPLOCALDATA/media` and `$APPLOCALDATA/pptx`, so the webview can't read other files through it.

`data:` and `blob:` cover theme backgrounds and canvas output. Remote `https:` images are blocked on purpose. Nothing in Hark takes an image URL from the user, and allowing them would let a crafted slide or theme send data out through an image request.

Frames, plugins, `<base>` rewrites and outside form targets are all blocked, and no other site can embed Hark.

## Rules for changes

- Never add `'unsafe-eval'` or `'unsafe-inline'` to `script-src`. If a tool needs them, fix or replace the tool.
- If the webview ever has to call an outside service, add that one origin to `connect-src`. Never add a whole scheme like `https:`.
- Keep the asset protocol scope as narrow as the feature needs.
- New Tauri commands that touch the file system, spawn processes or open sockets need a note in the pull request about what input they accept.
- If Windows `invoke()` calls start failing with CSP errors after a Tauri upgrade, add `ipc: http://ipc.localhost` to `connect-src`.

The CSP doesn't cover traffic from Rust, the Tauri IPC channel, or a compromised npm or cargo package. Review those separately.

## Further reading

- [MDN on Content Security Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP)
- [OWASP CSP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html)
- [Tauri security](https://v2.tauri.app/security/)
