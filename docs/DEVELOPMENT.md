# ProxyScout — Development

Building, testing, releasing and store setup. For what the extension does, see the [README](../README.md).
**Before changing code, read [SECURITY.md](SECURITY.md):** the rules the routing code, the tests, the
list parser, sync and the release workflow must keep, the tests that guard each rule and the findings
of the code audit behind them.

- [Running from source](#running-from-source)
- [Tests](#tests)
- [Building the store packages](#building-the-store-packages)
- [How the tests work](#how-the-tests-work)
- [Sync internals](#sync-internals)
- [Configuring Google sign-in](#configuring-google-sign-in)
- [Release and automatic deployment](#release-and-automatic-deployment)
- [One-time store setup](#one-time-store-setup)
- [Project layout](#project-layout)

## Running from source

No build step for Chromium browsers: open `chrome://extensions` (Edge: `edge://extensions`), turn on
**Developer mode**, **Load unpacked** → the `extension` folder, then reload it after each change.

**Firefox (temporary):** run `npm run build`, open `about:debugging#/runtime/this-firefox` →
**Load Temporary Add-on…** → `dist/firefox/manifest.json`. Temporary add-ons are removed when Firefox
closes.

**Firefox for Android (142+):** the Firefox package also targets Android (`gecko_android` in the
generated manifest). Sync is not available there (`storage.sync` does not sync on Android and there is
no `identity` API), so Settings → Sync shows a note instead; the manager and popup switch to a
narrow-screen layout. To test on a phone:

1. Phone: **Settings → About phone** → tap **Build number** 7 times → **Developer options** →
   **USB debugging** on. In Firefox: **Settings → Remote debugging via USB** on.
2. Computer: install adb (`winget install Google.PlatformTools`), connect the phone by USB, run
   `adb devices` and accept the prompt on the phone.
3. `npm run build`, then
   `npx web-ext run -t firefox-android --android-device <device id> --firefox-apk org.mozilla.firefox -s dist/firefox`.
   The add-on is installed temporarily and Firefox opens on the phone.
4. Console and errors: desktop Firefox → `about:debugging` → **Setup** → enable USB devices → the phone →
   ProxyScout → **Inspect**. `npx web-ext lint -s dist/firefox` lists Android-incompatible APIs.

## Tests

```
npm test                 # unit tests (node --test)
npm run mutants          # mutation check: undoes each audited fix in a copy; its test must fail
node tests/e2e.mjs <puppeteer folder> [screenshot folder]
node tests/e2e-firefox.mjs <selenium-webdriver folder> [screenshot folder] [firefox.exe]
node tests/sync-e2e.mjs <puppeteer folder> [screenshot folder]
node tests/bench.mjs <puppeteer folder> [proxies per group]
```

`npm run mutants` (`tests/mutants.mjs`) copies the code, the tests and the docs to a temporary folder,
applies one small change at a time that undoes a fix, and runs the test that guards it: `KILLED` means
the test failed as it should, `SURVIVED` that the test no longer guards the rule, `STALE` that the line
it changes has moved and the entry must be updated. `node tests/mutants.mjs K14 K81` runs the entries
whose name contains `K14` or `K81`. A fix gets an entry there together with its test (see SECURITY.md).

`npm test` notices a broken guard without running the mutants: `tests/security.test.mjs` checks that
every entry of `tests/mutants.mjs` still finds its line exactly once and that the test it names
exists, that every guard test SECURITY.md names exists, that every `K` test has a row in its findings
table, that the `test` script of `package.json` lists every `tests/*.test.mjs` file, and that
`background.js` writes its state only through `save()`.

`tests/sync-world.test.mjs` plays random sequences on three devices that share one account
(`tests/helpers/world.mjs`: each device is the real `background.js` in its own mock browser, woken only by
its events; one virtual clock, one browser-sync store, one Google Drive), with outages and workers that
are killed half-way. At the end every device must show the last value of everything that was changed,
and nothing may be written any more. The other tests of the file play fixed scenes: devices with
password sync off, clocks that are apart (`shift` of `w.device`), browsers that are closed most of the
time (`w.session`), and a device that uses browser sync and Google Drive (`targets` of `simulate`). Two
devices with right clocks hide most sync mistakes. `npm test` plays a few fixed seeds; after a change to
sync run
`node tests/sync-world.test.mjs 1-20` (two to three minutes). The seed in a failure message replays it:
`node tests/sync-world.test.mjs 14`.

### The mock browser

`tests/helpers/chrome-mock.mjs` runs the **real** `extension/background.js` in Node, with a fake
`chrome.*` API and a fake network on a virtual clock. There is no real network and no real waiting:
timers, API answers, network delays and alarms hang on one virtual clock, so a test runs in the same
order every time (random numbers are seeded). `tests/background.test.mjs` uses it.

```js
import { mockBrowser, px } from './helpers/chrome-mock.mjs';
test('…', async (t) => {
  const b = await mockBrowser(t, { local: { proxies: [px({ host: '31.0.0.1' })] } }); // the worker starts, init ends
  b.net.proxies['31.0.0.1:8080'] = {}; // a proxy that answers in the fake network
  const r = await b.cmd('connect', { id: 'http://31.0.0.1:8080' });
  await b.advance(60000); // virtual time
}); // b.close() runs when the test ends
```

Options of `mockBrowser(t, options)`:

| Option | Meaning |
| --- | --- |
| `local`, `sync`, `session` | first content of the stores (`chrome.storage.*`) |
| `firefox` | like the Firefox package: `browser.*`, `browserAction`, `proxy.onRequest` / `onError`, no PAC |
| `browserSync: false` | no `chrome.storage.sync` (Opera) |
| `onChange: false` | no `chrome.proxy.settings.onChange` |
| `boot: false` | the worker is not started (the test wakes it with an event) |
| `idleKill` | like Manifest V3: the worker is killed after 30 s without an event or API call and started again by the next event |
| `tabs`, `incognito`, `uiLang`, `dataCollection`, `ipcMs`, `seed`, `settle`, `background` | open tabs, private-window permission, interface language, Firefox data permissions, message delay, random seed, settling time, another background file |
| `privacy: true` | the optional "privacy" permission is given (`chrome.privacy` exists); `b.privacy = true` with `b.emit('permAdded', { permissions: ['privacy'] })` gives it later |
| `start`, `alarms`, `sharedLibs` | to go on where another mock browser stopped (`world.mjs`): the time, the alarms left behind; `sharedLibs` loads only `background.js` anew (faster) |

The returned `b`:

- **Worker:** `b.boot()`, `b.kill()`, `b.restart()` (stores, alarms and the proxy setting stay;
  `background.js` and the lib files it imports are loaded as a fresh module instance at every start,
  from one shared copy of the source text: Node never frees a loaded module),
  `b.alive`, `b.gen`, `b.boots`, `b.kills`. `b.update(version)` is a new version arriving in Firefox:
  with a `runtime.onUpdateAvailable` listener it waits for `runtime.reload()`, without one the add-on
  restarts at once (`b.reloads`, `b.version`). While it restarts there is no background page for
  `reloadMs` (20 ms) and `b.ffRequest` answers "direct", as Firefox does.
- **Commands and events** (they wake a sleeping worker):
  - `b.cmd(name, fields)`: `runtime.sendMessage`; moves the clock until the answer arrives and returns
    its `data` (throws on an error answer). `b.call(name, fields)` returns the raw `{ ok, data | error }`.
    `b.send(message)` only sends (the clock does not move) and returns a promise of the answer.
  - `b.state()`, `b.logs()`: the state; the log lines as `"key {params}"`.
  - `b.fireAlarm(name)`: `chrome.alarms.onAlarm` without waiting for its time.
  - `b.emit(event, …)`: `installed`, `startup`, `connect`, `message`, `alarm`, `proxyError`,
    `proxyChange`, `authRequired`, `storageChanged`, `command`, `permAdded`, `permRemoved`.
  - `b.auth({ host, port })`: `webRequest.onAuthRequired`, returns a promise of the answer;
    `b.authAnswer(…)` moves the clock until it is answered. `b.headers(details)`:
    `webRequest.onHeadersReceived` (Firefox); returns what the listeners returned, promises included.
    While the event runs, `webRequest.getSecurityInfo` knows the request, as in Firefox.
    `b.ffSignIn({ host, port, pass })` plays the whole sign-in of one request as Firefox does it, with a
    password from its cache that is repeated without asking, and returns how often the proxy was asked.
  - `b.otherExtension(fn)`: another extension takes the proxy setting (`fn`: URL → directive; `null`
    gives it back). `b.policy(fn)`: a company policy does.
  - `b.openPort()`: `runtime.connect('ui')` → `{ messages, postMessage, disconnect }`.
  - `b.ffRequest(url, tabId)`: the answer of the Firefox `proxy.onRequest` listener (tab -1: the
    extension's own request; a request object instead of the URL: a request without a tab from another
    extension or a service worker). Right after a (re)start the listener answers only once the state
    is loaded: keep the promise, move the clock, then await it (awaiting it first hangs the test).
  - `b.pageFetch(url, { tabId, originUrl })`: a request that is not the extension's, through the same
    fake network and routing.
- **Clock:** `b.advance(ms)`, `b.until(condition, maxMs)`, `b.now`. `b.clockShift = ms` moves the system
  clock (`Date.now()`) but not `performance.now()`, as a corrected clock does.
- **Reading what was written:**
  - `b.local`, `b.sync`, `b.session`: the stores as they are now (live objects; a test may change them).
  - `b.syncSnapshot()`: the snapshot the extension wrote to `chrome.storage.sync`, unpacked.
  - `b.requests`: every network request,
    `{ t, url, method, headers, body, via, directive, done, status, gen, tabId }`.
  - `b.proxy.value`, `b.pac()`, `b.route(url)`, `b.proxyLog`: the proxy setting that was written, the
    PAC configuration, the route of a URL.
  - `b.alarms`, `b.alarmLog`, `b.apiLog`, `b.storageLog`, `b.badge`, `b.createdTabs`, `b.authFlows`.
  - `b.webrtc`: the WebRTC setting in force; `b.rtcShows('page' | 'frame' | 'early')`: whether a page, an
    empty frame in it or a tab opened before the connection can read the real address with it, as
    measured in the real browsers.
  - `b.rules`: the dynamic `declarativeNetRequest` rules (kept when the worker or the browser ends; option
    `chromium: 122` for the version: 116 to 121 refuse a header condition, 122 to 127 ignore it).
    `b.pageFetch(url, { unseen: true })`: a request no rule sees (another extension, the browser itself).
  - `b.signedIn`: the proxies the browser sent a Windows sign-in to; `b.knownAuth`: the proxy passwords
    the browser remembers.
  - `b.errors`: errors the background code threw in an event listener or a timer (`close()` fails the
    test with them).
- **Fake network (`b.net`):**
  - `up`, `realIp`, `latency`.
  - `proxies['host:port'] = { exit, anon, dead, hang, https, delay, failNext, type, signIn, auth }`:
    `anon` is `'elite'`, `'anonymous'` or `'transparent'`, `https: false` a proxy without HTTPS,
    `signIn: 'NTLM'` one that asks for a Windows sign-in (or a function of the URL; `refuses: true`: it
    refuses the one it gets and asks again), `auth: 'user:password'` one that wants this
    password: a refused request ends as in the browser (Chrome gives the extension an answer with status
    407, over HTTPS one whose body cannot be read; Firefox, and a page: a network error). A website can ask
    for a sign-in as well:
    `b.net.on('site.example', { status: 407, headers: { 'Proxy-Authenticate': 'NTLM' } })`.
  - `on(match, answer)`: `match` is a host name (subdomains included), a URL prefix, a RegExp or a
    function; `answer` is text, a `Response`,
    `{ status, headers, body | json | chunks, hang, delay, error, redirect: target }` or a function
    `(req) → …` that returns one of them (`null`: go on to the next match or the built-in servers).
    The one added last is tried first.
  - Built-in servers: httpbin.org (the test server), ip-api.com, api.ipify.org, icanhazip.com,
    ifconfig.me, `*.cloudflareaccess.com` (`/cdn-cgi/trace`), www.wikipedia.org; every other address
    answers 200 "ok".
  - In the Chrome model an address that answered 500, 503 or 509 three times gets no requests for a
    while, as in Chromium: the extension's `fetch` fails at once and the request is in `b.unsent`, not
    in `b.requests`. For a site that simply does not open, use another status (403).
- **API failures and delays:** `b.apiFail['alarms.create'] = 'message'` (matches by prefix; delete it
  to heal), `b.apiDelay['storage.local.get'] = 200`. A function instead of a message decides per
  call: `b.apiFail['storage.local.set'] = (keys) => keys === 'active' && 'IO error'` fails only the
  write of that key (a storage write passes its keys, joined with commas). `b.messageLimit` is the size
  from which a message to a page is refused, `b.packMs` the time compressing a snapshot takes, `b.fileMs`
  the time reading a file of the package (the country database) takes.
- **Another background file** (for example a copy with a fix undone): the `PROXYSCOUT_BG` environment
  variable or the `background` option gives its path; the `./lib/…` imports of the copy are resolved
  from the real `extension/` folder.

Limits of the model: `chrome.*` is imitated only as far as `background.js` uses it. The PAC script is
run in a bare context, as Chrome does (for https and wss it sees only `scheme://host/`), and
`b.pac()` reads the configuration from the text `buildPac` produced. Compression streams are replaced
by their synchronous versions: the real ones run on a thread pool and cannot be ordered by the
virtual clock.

## Building the store packages

These instructions are also for add-on reviewers.

- **Requirements:** any OS (Windows, macOS or Linux) with **Node.js 26 or newer**.
  No npm packages are needed: the build has no dependencies and no network access.
- **Command:** `node tools/build-zip.mjs` (same as `npm run build`).
- **Output:**

  | File | Store |
  | --- | --- |
  | `dist/proxyscout-<version>.zip` | Chrome Web Store, Edge Add-ons |
  | `dist/proxyscout-firefox-<version>.zip` | Firefox Add-ons (`dist/firefox/` is the same package unpacked) |
  | `dist/proxyscout-opera-<version>.zip` | Opera add-ons |

  File dates in the zips are fixed, so the same source always produces byte-identical packages.
- **What the build does:** copies `extension/` unchanged, except that:
  - the `key` field is removed from the manifest (the stores assign their own IDs);
  - **Chrome/Edge and Opera:** `lib/firefox-shim.js` is left out;
  - **Firefox:** a Manifest V2 `manifest.json` is generated (`firefoxManifest()` in
    `tools/build-zip.mjs`; the content security policy of the extension pages is carried over as a
    plain string), `background.html` is added and `<script src="lib/firefox-shim.js">` is inserted into
    `manager.html` and `popup.html`. The background page is persistent, so the `proxy.onRequest`
    listener is always there to route a request (a suspended event page would let requests through
    unrouted). For the same reason an update is not installed while a proxy is connected
    (`applyUpdate` in `background.js`; the log says when one is waiting);
  - **Opera:** `short_name` is plain text and `data/ipv4-country.bin` is stored as base64 in
    `data/ipv4-country.json` (Opera's validator rejects `__MSG_…__` short names and `.bin` files).

  No code is transpiled, minified or bundled.
- **Page security policy:** the extension pages (and the background script) of all three packages run
  under the policy in `manifest.json`:
  `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; img-src 'self' data:; font-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'`.
  Scripts, style sheets, fonts and images come from the package only (images also from `data:`
  addresses); inline `style="…"` attributes are allowed, `<style>` elements, inline scripts and event
  attributes are not. `default-src` and `connect-src` are left out on purpose: they would stop the
  background script from fetching the list sites and test addresses. `tests/manifest.test.mjs` checks
  the policy and that the pages comply with it.

## How the tests work

Browser extensions cannot open raw TCP connections, so the tests use the browser's own network stack:
the extension installs a single **PAC script**. A test request names its proxy in a marker, and the PAC
script routes only that request through that proxy:

| Marker | Where | The request goes |
| --- | --- | --- |
| `__pxc=<expiry>~<TYPE>~<host>~<port>~<mac>` | URL of an HTTP request (HTTP test) | through the named proxy; valid only for the host it was made for |
| `pxs<expiry>-<type>-<a>-<b>-<c>-<d>-<port>-<nonce>-<mac>.cloudflareaccess.com` | host name of an HTTPS request (HTTPS test) | through the named proxy |
| `__pxd=<expiry>~<mac>` | URL (real-IP and country lookups, reachability check of the test server) | direct; valid only for the host it was made for |
| `pxa<expiry>-<nonce>-<mac>.cloudflareaccess.com` | host name (verifying and watching the connection) | through the connected proxy, also when only chosen sites use it |

`<TYPE>` is `PROXY`, `SOCKS` or `SOCKS5`, `<type>` is `h`, `4` or `5`, and `<a>`–`<d>` are the four
parts of the proxy's IPv4 address. Markers are signed so that web pages cannot make their own. The key
(16 random bytes, `markKey` in local storage, never synced) is created at install time and never
leaves the device; the key of 1.2.7, which had been sent inside URLs, is deleted at the upgrade. A
marker carries only its expiry time (`<expiry>`: seconds in base 36, 60 seconds after it was made) and
the first 16 (URL markers) or 12 (host names) hex digits of SHA-256(key + "\n" + content) as `<mac>`;
the content of both URL markers includes the host of the request. A marker seen by a test server or a
tested proxy is useless for any other host and, a minute later, altogether. A missing, expired or
forged marker, or one in the format of 1.2.7 and earlier (which carried the key itself), is ignored:
the request is routed like any other.

The routing decision exists once, in the `px…` functions of `lib/pac.js`: `buildPac()` puts their source
text into the PAC script and `findProxy()` calls the same functions for Firefox's `proxy.onRequest`, so
the two browsers cannot decide differently. Those functions must therefore stay plain ES5, ASCII-only
and self-contained (no module scope, no PAC built-ins such as `shExpMatch`; list entries are matched
by the module's own wildcard matcher, never by a regular expression built from user text). The order
of the decision: test markers, direct marker, hosts to request directly (`direct`: the hosts of "My
proxies" lists while a download job runs), site-test map (`hostMap`), no proxy connected → direct,
connection-check name, bypass list, "only these sites" list, connected proxy.

As many proxies are tested at once as Settings → Concurrent tests says (100 by default). Every proxy that
answers leaves a connection that stays open for minutes, a working one leaves four, and neither the
browser nor the computer has room for more than some thousand. After 6,000 of them the test therefore
pauses until the first ones are gone (`OpenConnections` in `lib/throttle.js`: five minutes after the
answer, two when the answer closes the connection) and says so in the log. A test in which fewer than
about 1,500 proxies work within five minutes never gets there.

1. **HTTP test** – `http://httpbin.org/get` (the test address in Settings; it must be `http://`) is
   requested through the proxy. The returned IP and headers give whether it works, its anonymity
   level and its latency. Proxies that modify content are rejected. What is really requested is
   `/anything/<random>` on the same server, which answers like `/get`: Chromium stops sending an
   extension's requests to an address that answered 500, 503 or 509 three times (`lib/throttle.js`
   has the details), and many proxies give such answers themselves. For another test address that
   ends in `/get`, the direct request at the start of a test finds out whether its server does the
   same. For any other address the checks wait until the browser sends again, at most a minute; the
   results of the proxies that could not be asked are not written. A failed result is written only
   while the test server is known to answer: something must have shown, after the request was sent,
   that the network and the server work. That is a proxy that answered, the test address requested
   directly, or one of up to three other proxies (the last ones that answered, then others at
   random, and those that stayed silent at the end). The direct request comes first; the other
   proxies are asked when it fails or takes longer than 1.5 seconds. This is asked at most once a
   second, a "no" needs at least 2 seconds (a proxy answering in that time counts) and is kept for
   10 seconds unless a proxy answers. For a proxy that was working, the evidence must come after its
   failure. A 5xx answer is not held against a proxy for a minute after the server gave one to the
   direct request itself. Without evidence the proxy keeps its state (the number is logged), and
   after 400 such results in a row the test stops and the remaining proxies keep theirs. If the
   direct request fails when a test starts, the test still runs, because only the direct path may be
   blocked; this is logged. The HTTPS and site steps follow the same rule: an HTTPS failure or a run
   in which every site failed is not stored without evidence. A proxy that was working and now fails
   with a connection error, a timeout or an HTTP 5xx answer is tried a second time, once the
   evidence is there, and marked dead only if that fails too. If its HTTPS had worked, that is tried
   again as well: a proxy that still carries HTTPS is working, whatever became of the plain-HTTP
   test (the evidence may come from a proxy that writes the answer itself). Every other failure
   (another HTTP error, a redirect, a login request, changed content) needs no second try, nor does
   a failure of a proxy that was not working before, with one exception: when more than three of them
   got a 5xx in the same test, the server refuses a part of the requests, and the next ones are tried a
   second time too. The anonymity level compares what the server
   saw with your own address, which is read directly at the start of every test and again with every
   direct request to the test server. If it cannot be read, a level can get worse but not better,
   and a foreign address the proxy passes on counts as yours. A proxy whose password was left out on
   another device (see [Sync internals](#sync-internals)) keeps its state when it refuses the
   request; the log says how many there were.
2. **HTTPS test** – every proxy that passed (SOCKS included) opens **two separate** HTTPS
   connections to Cloudflare; both must answer, and not with your real IP. Then it must carry a page
   load: the first 256 KB of a large cached file on the same host must arrive within the HTTPS
   timeout (otherwise "too slow"; the step is skipped if the file cannot be found). All these
   downloads share your own line: only as many run at a time as the line has been seen to carry
   (`lineGate`; about ten until it is known), and each one's time starts when it does. The exit
   address comes from this step, not from the plain-HTTP answer, which a proxy can write itself. The
   test host carries the proxy, the expiry time and the signature in its name (the `pxs…` marker
   above), so all proxies are tested at once without changing the PAC script. That name has room for
   an IPv4 address only: a proxy given by host name is not HTTPS-tested and stays "HTTPS not
   tested". With the HTTPS test turned off in Settings, SOCKS proxies are counted as HTTPS-capable
   without a test and HTTP proxies stay "HTTPS not tested". On connect, the proxy is verified again:
   the exit IP is read (ipify / icanhazip, an IPv6 address only when there is no IPv4 one) **and** a
   real site (Wikipedia) must answer; some proxies only allow a few addresses. An error of the site
   itself (5xx) counts as an answer. An address that does not go through the connected proxy,
   because of the bypass list, "only these sites" or a running site test (`viaProxy`), proves
   nothing: the exit IP is then read through the `pxa…` name instead. If the browser rejects the
   proxy setting, or another extension or a policy controls it (`levelOfControl` is
   `controlled_by_other_extensions` or `not_controllable`), connecting fails with `apply` /
   `control` instead of reporting success, and a test does not start;
   `chrome.proxy.settings.onChange` keeps that state current while connected: when control is lost
   the connection is shown as failed and a running test stops without writing further results, and
   when control returns the route is verified again before it is shown as working. (Firefox has no
   such setting to lose: the decision is made per request in `proxy.onRequest`.) **Auto switch**
   connects to a candidate through the same verification. If none of the candidates passes, the
   proxy the user chose stays selected and is shown as failed. A failure found by this verification
   is cleared only by the same verification, not by the plain HTTP check. **The connected proxy is
   checked** every two minutes, also while a test runs: the plain-HTTP test and an HTTPS request
   through the `pxa…` name. If HTTPS works, the proxy works; if it does not, the verification above
   decides. Before the proxy is marked dead or replaced, the direct address and other proxies must
   show that the network works, as in a test; with the test server down for everybody, the HTTPS
   answer of another proxy shows it. They are asked twice, before the verification leaves and after it
   failed: one that ran into a silent outage proves nothing, although the network is back when it ends.
   An outage is logged once. Measured on 2026-10-29 (Firefox and
   Chrome, Wikipedia + GitHub opened in the browser): of the proxies ProxyScout reported as
   connected, 71% opened both sites (39% before the load test and the site check). HTTP-only proxies
   (no HTTPS) opened none.
3. **Site test** (optional, on by default) – the 30 best usable proxies open each site in Settings →
   Site test (`settings.sites`, built-ins in `lib/sites.js`). Chrome's PAC script sees only the host of
   an HTTPS request, so the site hosts are routed through one proxy at a time with `hostMap`, all sites
   in parallel (10 s timeout). The map is keyed by host name without the port. On Chrome, Edge and Opera
   it applies to the whole browser, so a site whose host is open in a tab (`tabs.query`) is left out of
   the run: this is logged, the site's earlier results stay, and if every site is open the step is
   skipped. A visit started during the run, or a request another page makes to a listed host, can still
   be rerouted. Firefox applies the map only to the extension's own requests: `tabId` is -1 **and**
   `originUrl` / `documentUrl` is the extension's own URL. `tabId` -1 alone is not enough (measured in
   Firefox 160: the background page of another extension and the requests of a site's service worker
   have it too). Every other request gets a configuration without the map, without the `direct` list
   and without the signing key, so test markers do not apply to it either. Free proxies switch between working and
   failing within minutes, so a site that did not open is tried again at once and once more after all
   proxies are done (15 s each); in a 30-proxy measurement half of the failures opened later.
   The time to the response headers is stored as `p.sites[url] = { ok, ms }`.
   A redirect or any status below 400 counts as open. A request that Chromium did not send, because the
   site had answered 500/503 to other proxies, gives no result: the earlier one stays and the log says
   how many are missing. After connecting, the sites are measured again
   through the active proxy (not while a job runs or while only chosen sites go through the proxy).
4. **Location** – country from the bundled DB-IP Lite database (`lib/geoip.js`, refreshed with
   `node tools/build-geo.mjs`); city and ISP of working proxies from ip-api.com (15 batch requests per
   minute on the free tier). Windows cannot draw flag emojis, so a small flag font is bundled.

While connected, the entries of the bypass list in Settings go direct: by default names without a dot
(`<local>`), `localhost`, `127.0.0.1`, the private IPv4 ranges and `*.local`. `<local>` does not match
IP addresses, so IPv6 literals (`[::1]` and IPv4-mapped addresses included) go through the proxy unless
they are listed. Nothing falls back to a direct connection: the PAC script is installed as mandatory
while a proxy is connected (if the script fails, requests fail), a proxy directive the browser could not
parse is replaced by the black hole `PROXY 0.0.0.0:9`, and on Firefox a proxied decision is returned as
`[proxyInfo, null]`, without a fallback entry; if the Firefox listener itself fails while a proxy is
enabled, it answers with the black hole. On Chrome, Edge and Opera the PAC script is the browser's proxy
setting for as long as a test runs (it is installed when the test phase starts, not for a download
alone): with no proxy connected, all other traffic goes direct during the test, even if the system has
its own proxy configured.

**Proxy sign-in.** A proxy that asks for a user name and password (407) gets the stored ones once per
request through `webRequest.onAuthRequired`; a second question for the same request cancels it. Firefox
also needs `onHeadersReceived` (`authLoop`), for two things it does without asking the add-on: it
repeats a password from its cache as long as the proxy refuses it (cancelled after four refusals in a
row), and it answers a proxy that wants a Windows sign-in (NTLM, Negotiate) with the user's Windows
account (the request is cancelled and the proxy counts as "login required"). A website can send the same
answer through a proxy that works. The proxy is blamed only when it certainly spoke itself: for HTTPS
when there was no secure connection yet (`webRequest.getSecurityInfo` says `insecure`; `secure` for a
website), for plain HTTP only in our own request to the test server.

Chrome, Edge and Opera do not let an extension cancel an answer. There a dynamic
`declarativeNetRequest` rule (`lib/signin.js`) blocks every answer that asks for a Windows sign-in, from
Chromium 128 on, and only while our PAC script is in force. Requests the rule cannot see (other
extensions, Edge's own) are kept away from a proxy that is known to ask: the PAC sends everything but our
checks to the black hole (`hold`). To see the rule in a running browser, in the console of the service worker:
`await chrome.declarativeNetRequest.getDynamicRules()`. Details and limits: I9 in
[SECURITY.md](SECURITY.md).

**WebRTC protection** (off by default, optional "privacy" permission) sets
`privacy.network.webRTCIPHandlingPolicy` while a proxy is connected: `disable_non_proxied_udp` in Chrome,
Edge and Opera, `proxy_only` in Firefox (`RTC_SHUT` in `lib/platform.js`). With the first value Firefox
still sends UDP past the proxy from an empty frame inside a page and from tabs that were opened before
the connection. With `proxy_only` WebRTC works only where the browser can send it through the proxy, also
on sites that the bypass list excludes.

**Downloads.** A list is fetched without cookies and read up to 16 MB (a longer one is cut at its
last complete line); the whole list holds at most 200,000 proxies, whether they come from a
download, an import or sync. Both limits are logged when they are hit. From public lists only public
IPv4 addresses are accepted: no private, loopback, link-local or reserved ranges and no octets
written with leading zeros. A list adds at most 50 ports of one address (`PORTS_MAX`), so that it
cannot aim the test at a single server. Records with such addresses that an older version took from
a list are removed at start-up (logged); the user's own proxies, favorites and the connected proxy
stay. A "My proxies" list is read like Import (host names, credentials and private addresses are
allowed); when it was downloaded completely, proxies that left it are removed, except favorites, the
connected proxy and those that are now in another list of the user's. A list is complete only when
every one of its addresses answered with proxies: an empty answer or an error text of one address
removes nothing. A list under half the size of its previous complete download removes nothing that
time (the provider may have answered incompletely); when the next download says the same, the shrink
is taken as real. While connected, downloads go through the active proxy, but the hosts of "My
proxies" list addresses are requested directly (`direct` in the routing decision) while the lists
are being downloaded; the rule is removed as soon as the download phase ends. On Chrome, Edge and
Opera it is per host and for the whole browser, tabs included; in Firefox it applies to the
extension's own requests only. It does not cover a redirect to another host, so while a proxy is
connected the redirect of a "My proxies" list address is not followed (`redirect: 'manual'`): the
download fails with `listRedirect`.

**Background schedule.** Periodic work runs from `chrome.alarms`: `watch` (every 2 minutes by
default: checks the connected proxy), `recheck` (optional re-test of working proxies, at least 5
minutes apart), `syncPull` (every 15 minutes; it also finishes a clean-up that was cut short),
`mineRefresh` (every hour: downloads the enabled "My proxies" lists; new proxies are tested only
while a proxy is connected) and the one-shot `syncPush`. A periodic alarm is created only when it is
missing, its period has changed or it is scheduled more than one period ahead (the system clock was
set back), and not at every start of the service worker: creating an alarm that already exists
restarts its countdown, and a Manifest V3 worker restarts so often that the longer alarms would
never fire. `syncPush` is different on purpose: every change sets it again, a minute ahead and not
earlier than two minutes after the last write, so the write happens once changes have stopped; after
a write that failed with a network error it is set 10 minutes ahead, at most three times in a row,
and then once an hour as long as pulls succeed. Outside the alarms, a proxy error reported by the
browser starts a check of the connected proxy 5 seconds later (not while a check runs or within a
minute after one), and a change delivered by browser sync starts a pull.

**Saving.** What must survive a restart is a record in `RECORDS` and is written only with `save`,
`trySave` or `scheduleSave` (`npm test` fails on a direct `storage.local.set` of the state). A write
that fails is repeated after 1, 2, 4 … seconds, at most a minute apart, until it succeeds; the worker is
kept awake for that for seven minutes. Records that belong together are named in one call and go in one
write until they are stored (`tied`): a value and its timestamp, a change and its "to be sent" mark. The
list of proxies is never tied to anything, because it is the one record that may not fit; what must be
on the disk before it (the mark of a job's results) is written first. A change the user makes to the list
is written after 100 ms, the results of a job every few seconds, and "off" at once and alone.
A copy of another device counts as merged only when its proxies are stored too. Until then the `sync`
record is written with the device ID, the acks and the "seen" marks from before that copy (`unmerged`;
`RECORDS.sync` gets them unless the list is part of the same write), so that a browser that closes now
reads it again. The `active` record holds the row of the connected proxy as well: `init` takes it from
there when the stored list lacks it.

**The pages** get the state over a port: once in full, then only what changed. Browsers refuse a message
over 64 MiB, so proxies are sent 5,000 at a time (`postRows`). `more` on a part of the whole state says
that another one follows; the page (`createStore` in `lib/ui.js`) uses the state when the last one is there.

**Time.** Waits, time limits and "how long ago" use `performance.now()`; `Date.now()` is only for
timestamps that are stored or sent to other devices, because the system clock can be changed at any
moment.

## Sync internals

- The snapshot (`lib/sync.js`) holds working proxies, favorites and user-added proxies (these two in
  any state), proxies whose star was removed, sources and settings, compressed; other dead/untested
  proxies are left out. Browser sync takes at most 2,000 proxies (about 60 KB; fewer if that is
  needed to stay inside the 100 KB of `chrome.storage.sync`), Google Drive at most 5,000; when there
  are more, favorites are kept first. For built-in sources only the choices (on/off, types) are
  carried, for custom sources their definition. Usernames/passwords and "My proxies" list sources
  are included only while credential sync (`syncCreds`) is on and, on Firefox, the "authentication
  information" data permission is granted. While a list is not sent, the proxies it downloaded are
  not sent either (favorites excepted): they would arrive without their list and could never be
  cleaned up there. The same goes for what is left of a deleted list (`fromList`). A proxy whose
  password is left out carries a flag for that; the receiving device shows it as "needs a password",
  does not pick it by itself and does not mark it dead (`needsAuth`). `syncCreds` is off for new
  installs; an install upgraded from 1.2.7 gets it on if it had already written a synced copy, so
  that its other devices do not lose their credentials, and off otherwise.
- Four settings are device-local (`LOCAL_ONLY_SETTINGS` in `lib/settings.js`): `syncChrome` (the
  browser-sync switch), `syncCreds`, `webrtcProtect` and `driveClientId`. They are never written to
  a snapshot and never taken from one. The snapshot also carries a random ID of the installation
  that wrote it, so that a device can skip its own snapshot (a snapshot with its own ID that it did
  not write comes from a copied profile: it is merged and the device takes a new ID), and an ack map
  (`acks`): for every device whose snapshot the writer has merged, directly or through a third
  device, the time of the newest one (the 32 newest devices). A device that reads a snapshot which
  does not acknowledge its own last push (`sent`) knows that the push was overwritten before it was
  merged (two devices wrote at the same moment) and pushes the merged state once more. The map is
  written even when it is empty (a device that has merged nobody yet). Snapshots of older versions
  carry no map and never cause that; neither does a full map that does not name the device. A
  snapshot that left credentials or list addresses out says so (`partial`); a device that shares
  them pushes the full state once more after merging it, so that a third device can still get them
  from the account. A push that somebody has only taken by way of such a snapshot is in `acks`, but not
  in the second map, `whole` (written where the two differ), and is answered in the same way. `seen`
  names the last copies the writer has taken by their identity: the times in the maps are limited when
  the clocks differ, the names are not.
- It is written in one go, about a minute after a job (download or test) that changed something or
  after a manual change, and not earlier than two minutes after the previous write. Browser sync and
  Google Drive each have a mark of their own (`due`) that a change is waiting for them. It is saved
  in one write with the change, and only a push to that target that succeeded removes it; a push
  writes only to the targets that wait. What a device takes from one target is marked for the other one
  too: devices that use only that one learn of it here. This mark is the identity of the copy
  (`device@time`) instead of `true`; it goes away without a push when a copy that holds the news is met
  there (`holdsCopy`), or when the push would repeat this device's last copy there (`said`).
  The status also holds the last failed push (`failedAt`,
  `tries`, `pushError`): a network error is retried three times at 10 minutes, after that, and after
  any other error, at most once an hour. If the alarm is lost (Firefox drops alarms when it closes;
  the retries are used up), it is created again at start-up and after the next pull that succeeds.
  Newer remote data is fetched and merged first, "last writer wins" item by item: a proxy's test
  result, its favorite flag (`favTs`), its My proxies flag (`flagTs`) and its credentials (`credTs`)
  each have their own timestamp; every setting has its own; a built-in source has one for its
  choices; custom sources are merged as a union, each with its own timestamp, and a deleted one
  leaves a tombstone (the 200 newest are kept) so that another device does not bring it back, unless
  it was edited there after the deletion. Deletions of proxies are not synced, with one exception: a
  "My proxies" row older than this device's last complete download of its list (`lastFull` of the
  source) is not added back, so an address the provider removed does not return from another device
  (a favorite still is added). What arrives is validated before it is used: settings pass the same
  checks as the settings form (`sanitizeSettings` / `cleanSetting` in `lib/settings.js`), sources
  are reduced to their known fields (`cleanSource`), malformed proxy rows are dropped. Times travel
  in steps of 60 ms, rounded down: a copy never looks newer than the result it came from, and two
  changes within a minute keep their order. A new timestamp is never lower than the one it replaces
  (`later`), so a change also counts on a device whose clock runs behind.
- A proxy is one array in the snapshot (`packProxy` / `unpackProxy`): type, host, port, status,
  anonymity, HTTPS, HTTPS ms, latency, country, city, last check, successes, failures, flags (1
  favorite, 2 mine, 4 password left out), `flagTs`, source, user name, password, `credTs`, `favTs`.
  New fields go to the end and keep their place: 1.2.7 ignores what it does not know.
- A timestamp from the future (a device with a wrong clock) is counted as at most five minutes ahead of
  the receiving device's clock, at every merge. That keeps a far-future timestamp from being stored on
  the other devices.
- When the clocks of two devices are more than five minutes apart, the timestamps of a copy are first
  converted into the receiving device's time (`clockOf`), so that the later choice wins and not the
  faster clock. A copy that was written "in the future" tells how far its clock is ahead. How far a clock
  is behind follows from `pairs`: for every device whose copy the writer took directly, when that copy was
  written (by the clock of its device) and when it was taken (by the writer's clock), the 32 newest. A copy
  that arrived later and sooner than such a difference allows makes it void: that clock is right again. The
  same value with a converted stamp less than an hour later keeps its stamp. When the conversion changes the outcome, the merged state is pushed again
  (`differs`): a device that does not know the difference has decided otherwise. A copy of 1.2.7 has no
  acks and is only limited as above.
- Once a wrong clock is right again, the device's own timestamps that lie more than five minutes
  ahead are pulled back to the present (`clampLocalStamps`: at start, before every pull and in every
  merge), together with the "last push / last check / seen" marks of the sync status, which would
  otherwise stop its pushes and pulls until that date. Acks from the future are dropped.
- What a merge changed, its timestamps and the "seen" mark are saved in one write: a worker that stops in
  between must not keep the new timestamps without the values. When the proxies do not fit on the disk,
  the rest is saved without them and the copy does not count as merged yet (see
  [Saving](#how-the-tests-work)).
- Other devices pick up changes when their background script starts (only if the last check is more
  than 14 minutes old, because a Manifest V3 worker starts often), when browser sync delivers a change
  and with the `syncPull` alarm. Pushes and pulls run one after another on a single promise chain, so a
  push is never dropped because a pull is running. A snapshot that was already merged is recognised
  by its identity (device ID and time, the last 16 per target in `seen`; a device adds its own before
  it writes), not by its time alone: a snapshot from a device whose clock runs behind is still merged,
  once. A copy that cannot be read (damaged, mixed from two writes, larger than 8 MB, not a snapshot of
  this format, or still incomplete after four minutes) is not an error: it is logged once and the next
  push writes over it; a device that only reads it writes its own copy, at most once in six hours.
- A changed bypass list, "only these sites" list or test server address that arrives from another device
  is written to the log; while connected, the icon's tooltip and the popup name the exceptions.
- Browser sync uses `chrome.storage.sync` (Chrome: Google account, Edge: Microsoft account, Firefox:
  Mozilla account; Opera and Firefox for Android have none) and is on by default; turning it off
  removes the snapshot from the sync storage. Google Drive uses the `drive.appdata` scope; access
  tokens last one hour and are renewed silently for the chosen account (`lib/drive.js`);
  disconnecting deletes the file (up to five files of that name) and revokes the token. There are several
  when two devices wrote for the first time at the same moment: all use the newest one, and the next push
  deletes the others. Either
  switch is saved at once, together with a mark (`wipe`) that the copy still has to be removed: if
  the browser closes first, that is done at the next start or poll (Drive: with one silent sign-in
  if the token has expired). A Drive file that cannot be deleted, because there is no network at the
  click or because Google asks for the user later, is left, and the log says so. Every Drive
  request, its body included, and every silent token renewal is cut off after 25 seconds and then
  counts as a network error, so one step without an answer cannot hold the queue. When the copy is
  gone because another device switched sync off, a device that still syncs writes its own again (to
  Drive as long as its sign-in is still valid). On Firefox a changed "authentication information"
  permission has the copy written again, with or without passwords.

## Configuring Google sign-in

> `BUILTIN_CLIENT_ID` in this repository belongs to the developer's own Google Cloud project. If you
> fork and distribute your own build, create your own client. Users can also enter their own client in
> **Settings → Sync → Advanced**.

Google does not let any app access Drive without a registered OAuth client (~10 minutes, once):

1. <https://console.cloud.google.com> → **New project** (e.g. "ProxyScout").
2. **APIs & Services → Library** → "Google Drive API" → **Enable**.
3. **Google Auth Platform → Branding / Audience**: app name **ProxyScout**, support e-mail, audience
   **External**. **Data Access**: `.../auth/drive.appdata`, `openid`, `.../auth/userinfo.email` (all
   non-sensitive).
4. **Clients → Create client** → **Web application** → **Authorized redirect URIs**: one per extension
   ID — `https://<extension-id>.chromiumapp.org/` for Chromium browsers,
   `https://<hash>.extensions.allizom.org/` for Firefox. Settings → Sync → Advanced shows the exact
   address with a **Copy** button. Every store gives the extension its own ID, so add one for each
   store build plus the development ID.
5. Put the **Client ID** (`…apps.googleusercontent.com`) into `BUILTIN_CLIENT_ID` in
   `extension/lib/drive.js`. The client ID is not a secret; the client **secret** is not used and must
   not be added to the extension.
6. In **Testing** only listed test users can sign in. **Publish app** to let everyone in (Branding needs
   a homepage and privacy policy URL); the scopes are non-sensitive, so no app verification is needed.

**Extension ID:** `manifest.json` contains a fixed `key` so the development build has the same ID on
every computer (`bbhjnmkfdcibcmeikpmpcobfkiajfklc`). The private key (`extension-key.pem`) is **not** in
the repository; keep it secret. `node tools/make-key.mjs` creates a key or prints the ID.

## Release and automatic deployment

On every push to `main`, GitHub Actions runs the tests and the mutation check
([`.github/workflows/release.yml`](../.github/workflows/release.yml)). If both pass and there is no
`vX.Y.Z` tag yet for the version in `extension/manifest.json`, it also:

1. builds the store packages and creates a GitHub Release with all three,
2. uploads them to the **Chrome Web Store**, **Edge Add-ons** and **Firefox Add-ons** and submits them
   for review (`tools/publish.mjs`),
3. opens a GitHub issue with the Opera package link and upload steps (Opera add-ons has no upload API).

To ship a fix, bump the version and push:

```
npm run bump            # 1.2.1 → 1.2.2  (also: minor / major / 1.3.0)
git commit -am "Version 1.2.2"
git push
```

`git commit -a` takes only files that git already tracks: add new files (a new module, a new test
listed in the `test` script of `package.json`) with `git add` first, or the tests fail on GitHub.

Pushes without a version bump only run the tests and the mutation check. Pushes to other branches and
pull requests run them and a trial build ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)).
A mutant that is not `KILLED` fails the run like a failing test: nothing is released until the guard
is restored (see [SECURITY.md](SECURITY.md)). To check the store
secrets without uploading anything: **Actions → Release → Run workflow → "Yalnızca mağaza anahtarlarını
sına"** (it runs `node tools/publish.mjs <chrome|edge|firefox> --check`).

Every job that uses a secret (release, stores, Opera and the secrets check) runs only on `main`: **Run
workflow** on another branch runs only the tests. The workflow token is read-only; only the
release job may write to the repository (tag and GitHub Release) and only the Opera job may open an
issue. Store secrets are given to the single step that runs `tools/publish.mjs`, not to the whole job,
and step outputs reach shell scripts as environment variables, never as part of the script text.
`tests/manifest.test.mjs` checks these rules.

The Chrome Web Store may process an upload in the background. `tools/publish.mjs` waits until the store
reports the upload as finished and stops with an error if it failed, was not found or is still running
after 2.5 minutes; nothing is submitted for review in that case. If a store job fails, use **Re-run
failed jobs** on the same workflow run: the release and the packages are reused. A new push does not
help, because the tag already exists and the store jobs are skipped.

The workflow sends only the package. What has to be done by hand when it changes:

- **Store listings:** descriptions, permission justifications, data-use answers and reviewer notes
  live in each store's dashboard. After editing [`store/LISTING.md`](../store/LISTING.md), paste the
  new text there (some lines differ per browser, see the top of that file). When a version adds a
  permission, the Chrome Web Store does not accept the submission until the permission's justification
  has been entered on the item's **Privacy** tab: the upload job fails at its last step; enter the
  justification and submit the uploaded draft in the dashboard. Do not re-run the job after that: the
  item is already in review.
- **Privacy policy:** the Chrome Web Store and Edge listings link to `PRIVACY.md` on GitHub, which is
  current as soon as it is pushed. The copy on the project website
  (<https://halil-kaplan.github.io/proxyscout/privacy.html>, used by the Firefox listing) is not built
  from this repository: update it whenever `PRIVACY.md` changes.
- **Opera:** upload the package as described in the issue the workflow opens.

## One-time store setup

Store descriptions, permission justifications and images (EN/TR): [`store/LISTING.md`](../store/LISTING.md)
and the [`store/`](../store) folder. The **first version is uploaded manually** in each store's
dashboard; later versions are sent by the workflow. Secrets go under **Settings → Secrets and
variables → Actions**; a store is skipped when its secrets are missing.

**Chrome Web Store** (one-time USD 5 registration, 2-step verification required)

1. <https://chrome.google.com/webstore/devconsole> → **New item** → upload the zip, fill in the listing,
   screenshots and **Privacy** tab → submit for review.
2. Item ID → `CWS_EXTENSION_ID`, publisher ID (Account page) → `CWS_PUBLISHER_ID`.
3. In Google Cloud enable the "Chrome Web Store API" and create an OAuth client (Web application,
   redirect URI `https://developers.google.com/oauthplayground`) → `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`.
4. In the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground) use your own client and
   authorize `https://www.googleapis.com/auth/chromewebstore`; the **refresh token** →
   `CWS_REFRESH_TOKEN`.

**Microsoft Edge Add-ons** (free)

1. <https://partner.microsoft.com/dashboard/microsoftedge> → **Create new extension** → upload the zip,
   fill in the details → submit.
2. The extension's **Product ID** → `EDGE_PRODUCT_ID`.
3. **Publish API** → **Create API credentials** → `EDGE_CLIENT_ID`, `EDGE_API_KEY` (API keys expire;
   update the secret when renewed).

**Firefox Add-ons** (free)

1. <https://addons.mozilla.org/developers/> → **Submit a New Add-on** → *On this site* → upload
   `dist/proxyscout-firefox-<version>.zip` (no source upload needed: the code is not minified or
   bundled) → fill in the listing → submit.
2. **Tools → Manage API Keys** → JWT issuer → `AMO_JWT_ISSUER`, JWT secret → `AMO_JWT_SECRET`.
3. The add-on ID is fixed in the build (`proxyscout@halil-kaplan.github.io`); never change it, or
   updates become a new add-on.

**Opera add-ons** (free, no API: semi-automatic)

1. <https://addons.opera.com/developer/> → **Upload package** → `dist/proxyscout-opera-<version>.zip`
   (not the Chrome zip).
2. Listing: 64×64 icon (`store/opera-icon-64.png`), at most 3 screenshots per language
   (`store/screenshots/opera/`, 800×500). Each field is saved only after clicking the ✔ next to it;
   then **General → Submit changes**.
3. Turn on **automatic moderation**: versions that pass the automatic checks are published without a
   manual review.
4. For every new version, follow the issue the workflow opens: **Versions → Upload new version** →
   upload the zip → confirm the fields with ✔ → **Submit changes**, then close the issue. The package ID
   in the link is `OPERA_PACKAGE_ID` in the workflow.

Once a store is live, replace its `<!-- …_LINK -->` placeholder in both READMEs with the store link.

## Project layout

```
extension/
  manifest.json          Manifest V3 (Chrome/Edge/Opera; the Firefox MV2 manifest is generated)
  background.js          download, test, connect, auto switch, sync (service worker / Firefox background page)
  lib/pac.js             routing decision (shared by the PAC script and Firefox proxy.onRequest), signed test markers
  lib/signin.js          the rule that keeps the Windows sign-in from a proxy in Chrome, Edge and Opera
  lib/throttle.js        which requests Chromium does not send at the moment (after 500/503 answers), and how
                         many connections a test may keep open
  lib/settings.js        default settings, validation of settings (stored, from the form, from sync), device-local settings
  lib/platform.js        browser differences (Firefox, Opera), private-window check, Firefox data-collection permission
  lib/firefox-shim.js    Firefox only: maps chrome.* to the promise-based browser.*
  lib/parse.js           list parser
  lib/sources.js         built-in sources
  lib/sites.js           built-in sites for the site test, URL checks
  lib/geoip.js           offline IP → country lookup (data/ipv4-country.bin; Opera: .json)
  lib/sync.js            sync snapshot: build, merge, compress, chrome.storage.sync packing
  lib/drive.js           Google Drive appDataFolder client and OAuth helpers
  lib/i18n.js            language selection and translation helpers
  lib/messages.js        English / Turkish strings (add new languages here)
  lib/ui.js              shared UI code
  lib/icons.js           line icons (inline SVG)
  manager.*              full-page manager
  popup.*                toolbar popup
  _locales/              extension name/description translations
  fonts/                 flag font (Twemoji, CC-BY 4.0)
tests/
  logic.test.mjs         parser, PAC and geo database tests
  pac.test.mjs           routing decision: local and IP-literal hosts, list entries, signed markers, PAC/Firefox parity
  parse.test.mjs         list parser: linear time, public addresses only, manual import, credentials
  settings.test.mjs      settings validation: ranges, lists, test address, device-local settings
  background.test.mjs    the real background script in a mock browser (helpers/chrome-mock.mjs): connecting, checks, jobs, proxy auth, sync
  mutants.mjs            mutation check of the audited fixes (npm run mutants)
  i18n.test.mjs          translation keys and source structure
  sync.test.mjs          sync snapshot, merge, quota, input validation, Drive client
  background-sync.test.mjs  sync in the real background script: when it pushes and pulls, failures, two devices
  sync-world.test.mjs    random sequences on three devices with outages and killed workers (helpers/world.mjs)
  firefox.test.mjs       Firefox: PAC/JS decision parity, ProxyInfo, generated manifest
  android.test.mjs       Firefox for Android: manifest, platform detection, sync options
  opera.test.mjs         Opera: generated manifest, JSON country database
  manifest.test.mjs      page security policy, exact permission lists, release workflow rules, Chrome upload polling
  security.test.mjs      docs/SECURITY.md and mutants.mjs agree with the tests; npm test runs every test file
  sites.test.mjs         site test: URL checks, site list, host routing
  e2e.mjs                end-to-end test in Chrome for Testing (needs puppeteer)
  e2e-firefox.mjs        end-to-end test in Firefox (needs selenium-webdriver)
  sync-e2e.mjs           two-browser sync test
  bench.mjs              real-site comparison of proxies that passed / failed the HTTPS test
tools/
  build-zip.mjs          store packages (npm run build)
  publish.mjs            upload to Chrome Web Store / Edge Add-ons / Firefox Add-ons (GitHub Actions)
  bump-version.mjs       bump the version (npm run bump)
  store-assets.mjs       store screenshots and promo tiles (puppeteer)
  build-geo.mjs          country database from DB-IP Lite
  make-icons.mjs         icons
  make-key.mjs           fixed-ID key / print the extension ID
```
