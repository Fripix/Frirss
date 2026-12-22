# Configuration


Every variable is optional. With `docker run`, add `-e NAME=value` before the image name; with Compose, uncomment or add the line under `environment:`. Then recreate the container (`docker compose up -d`, or `docker rm -f frirss` and run again).

## Basics

Only if you want local times in logs, or your NAS expects a given user (Unraid uses `99` / `100`).

| Variable | Description | Default |
|---|---|---|
| `TZ` | Container time zone, for dates and logs (e.g. `Europe/Paris`) | `UTC` |
| `PUID` | User id the Node process runs as (the data directory is adopted on start) | `1000` |
| `PGID` | Group id for the same process | `1000` |

## Network

When FreshRSS lives on your local network or in Docker, or when FriRSS sits behind a reverse proxy.

| Variable | Description | Default |
|---|---|---|
| `FRIRSS_BASE_URL` | Public base URL — recommended behind a reverse proxy; fixes OIDC redirect URIs. Without it, the redirect URI is built from the `Host` header alone | derived |
| `PROXY_INTERNAL_HOSTS` | Anti-SSRF allowlist: private hosts the proxy may reach directly, comma-separated. Needed when FreshRSS sits on a LAN or Docker address. The OIDC issuer host is trusted automatically | — |
| `PROXY_REWRITES` | public→internal URL rewrites for the backend proxy (`from=to`, comma-separated) | — |
| `CORS_ORIGIN` | Allowed CORS origin(s) — only for split front/back deployments | — |
| `FRIRSS_PORT` | Port FriRSS listens on **inside** the container (1–65535, not 3001). Only needed when the container has no port mapping: `network_mode: host`, or its own IP (macvlan, Unraid `br0`). With `-p`, change the host side instead (`-p 8081:80`) and leave this unset. An invalid value stops the container with a message in `docker logs`. If you mount your own nginx config, make it listen on that port: FriRSS only rewrites a plain `listen <port>;` line and stops with a message when it cannot apply the port. With host networking the backend also uses `127.0.0.1:3001` on the host, inside the container: that port must be free | `80` |

## Cache (Redis)

When you want lists to open instantly and the work shared between devices and users. Needs a Redis server; without one, everything still works.

| Variable | Description | Default |
|---|---|---|
| `REDIS_URL` | Enables the read cache (stale-while-revalidate); empty disables it | — |
| `CACHE_ARTICLES_PER_FEED` | Articles kept per feed in the cache | `50` |
| `CACHE_TTL` | Cache key expiry, in seconds | `86400` |
| `CACHE_SYNC_INTERVAL` | Background pre-fetch interval in minutes (`0` disables; needs `REDIS_URL`) | `0` |
| `CACHE_SYNC_ACTIVE_DAYS` | Only pre-fetch for users seen in the last N days | `7` |
| `CACHE_SYNC_PARALLEL_USERS` | Users pre-fetched in parallel | `3` |

## Limits and storage

Rarely needed: the defaults suit a home instance.

| Variable | Description | Default |
|---|---|---|
| `FRIRSS_REFRESH_MAX_FEEDS` | Number of feeds to refresh per button press (non-integer or < 1 → default) | `1000` |
| `FRIRSS_PROXY_RATE_LIMIT` | Proxied, article-extraction, AI and Instapaper requests allowed per user per minute — one shared budget; feed icons have their own (`0` disables; non-integer or negative → default) | `600` |
| `FRIRSS_DATA_DIR` | SQLite database directory | `/app/data` |

<details>
<summary>How article extraction works</summary>

> Since 1.4.10 the **server** extracts article text: the browser asks
> `GET /api/extract` first, and extracts the page itself only when the server
> could not try — the route is missing (an older backend), or the server cannot
> reach the site. When the server did get the page and turned it down (nothing
> readable, a page too complex to parse, an analysis past its time limit, a
> full queue, a refusal from the site), the browser does not parse it again:
> it would pay the same cost on the phone. Neither side parses more than 2 MB
> of HTML. When a page is larger, the server drops its scripts as it downloads
> it (up to 10 MB) and keeps the page if what is left fits in 2 MB: many news
> sites send pages that are mostly scripts around a short article. An address
> that is not a page (a video, a PDF) is never extracted. With
> `REDIS_URL` set the result is cached by URL rather than by account, so a page
> is extracted once for the whole instance instead of once per device: a
> second device, or another user reading the same feed, gets it instantly.
> Devices asking for the same cold page at the same moment are coalesced onto
> a single extraction, so the origin site sees one request rather than one per
> reader. **Without Redis the route still runs** — it simply keeps nothing, so
> the next device pays for the extraction again. Parsing runs in a worker
> thread, away from the process that serves the instance: each page gets at
> most 10 seconds and 256 MB, a page nested too deeply is refused before it is
> parsed, and at most five extractions run or wait at once — beyond that the
> server answers *busy* and the reader can retry. One account never holds more
> than three of the five places, and the last free place only goes to an
> account that holds none, so one or two users opening many full articles
> cannot lock the others out (a single user therefore runs at most three
> extractions at once). The server identifies itself to the sites it
> reads as `FriRSS`, with no version and no address. Budget for it on a small
> host: the largest pages (2 MB once scripts are dropped, the cap) take up
> to about a second of CPU each.

</details>

Single sign-on is configured at runtime in *Preferences → Administration* (issuer, client ID, client secret).

## Save to Instapaper

Each user can add a **Save to Instapaper** button to the reading pane. It is set
up per account, in the app, with a personal token from Instapaper; there is
nothing for the operator to configure.

1. Signed in to Instapaper, open <https://www.instapaper.com/developers/applications/create>.
2. Give the application a title (for example "FriRSS"), fill in the contact email if asked, tick the API terms and submit. *Application URL* and *Callback URIs* can stay empty: the application stays in "Owner Only" mode, which is all a personal token needs.
3. In *Your Apps*, open the application and click **Generate access token**. The token is shown once.
4. In FriRSS, paste it in *Preferences → Account → Instapaper* and click **Connect**.

The button then appears next to *Share* (desktop toolbar, the "…" sheet on touch screens, and the command palette). It can be hidden in *Preferences → Layout* like the other buttons.

Keyboard: with an article open, press <kbd>i</kbd> to save it (reassignable in *Preferences → Keyboard*). The key, like the button, only exists once a token is connected; before that, `i` is left to the browser and does not appear in the shortcut bar or the `?` help.

Without a token, nothing changes: no button, no shortcut, no command, and the server never contacts Instapaper for that account. There is no instance-wide switch for the operator: each user decides by connecting a token or not. On iPhone and iPad, *Share* opens the system share sheet, where the Instapaper app appears if it is installed, with no token at all.

What leaves the instance: only the FriRSS **server** talks to `www.instapaper.com`, and it sends the address and title of the article you save. Tracking markers in that address (`utm_*`, `fbclid`, `gclid`…) are removed first. Nothing from Instapaper loads in your browser. The token is checked before it is stored, encrypted in the database, and never sent back to the browser.

To stop: **Disconnect** forgets the token in FriRSS. To revoke it on Instapaper's side too, open the application in *Your Apps* and regenerate (or revoke) its token.
