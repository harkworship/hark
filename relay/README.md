# Hark remote relay

A Cloudflare Worker that lets a phone reach Hark from any network. Hark keeps one WebSocket open to it, and phones talk to it over HTTPS with the same API the phone server uses on the LAN. [Remote control](../documentation/remote-control.md) explains how pairing, roles and the relay fit together.

It serves the same phone page Hark serves, imported from `src-tauri/crates/api/src/remote.html`, so a change there reaches both.

## Running it locally

```sh
cd relay
npx wrangler dev --port 8787
```

Point a dev build of Hark at it with `HARK_RELAY_URL=http://127.0.0.1:8787`. Without that, Hark uses `https://remote-hark.jtechinnovations.tech`.

## Testing

With `wrangler dev` running:

```sh
node test/relay-test.mjs
```

Pass the base URL as an argument if `wrangler dev` runs on a port other than 8787.

The test waits out limits that are minutes long in production, so start the relay with them shortened (each `--var` is a number of milliseconds):

```sh
npx wrangler dev --port 8830 --var HARK_SILENT_MS:12000 --var HARK_GONE_MS:8000 \
  --var HARK_DELETE_MS:15000 --var HARK_MISS_WINDOW_MS:30000
```

The last check uses up the whole wrong-code budget, so wait out the miss window before running the suite again.

It plays Hark's side of the socket itself, so it needs no Hark build. It takes about a minute because it waits out the host grace period and the 10 second reply timeout.

## Deploying

```sh
npx wrangler deploy
```

The `routes` entry in `wrangler.toml` puts it on the custom domain `remote-hark.jtechinnovations.tech`, so the token needs Workers Scripts and Workers Custom Domains rights on the account. If you move it to another domain, change it there and in `RELAY_URL` in `src-tauri/crates/api/src/relay.rs`.

`npx tsc --noEmit -p relay` typechecks it. Run `npx wrangler types` first to make `worker-configuration.d.ts`.
