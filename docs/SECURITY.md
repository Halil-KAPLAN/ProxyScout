# ProxyScout: security and reliability rules

ProxyScout routes a browser's traffic and decides which proxies count as working. A mistake here
rarely shows up as a crash. It shows up as a request that quietly leaves from the real IP address, a
password that reaches the wrong server, or a list that calls dead proxies alive.

This file records the rules the code keeps, why each one exists and which tests enforce it. It was
written after the code audit of version 1.2.7; the findings (K1 to K154) are listed at the end.
[DEVELOPMENT.md](DEVELOPMENT.md) explains how things work; this file says what must not break.

**Read it before changing anything under `extension/`, `tools/` or `.github/`.**

## Working rules

1. **A failing K test means the code is wrong, not the test.** Tests whose names start with `K<n>:`
   state a rule a user depends on. Never delete, skip, rename or loosen one to make a change pass. If
   the rule itself has to change, say so first, then change the test, this file and the mutant in one
   commit.
2. **A fix starts with a test that fails.** Reproduce the problem in the mock browser
   (`tests/helpers/chrome-mock.mjs` runs the real `extension/background.js` with a fake `chrome.*`, a
   fake network and a virtual clock), name the test `K<n>: <the rule, as the user would notice it>`,
   then fix the code. A new finding takes the next free number and a row in the table below.
3. **Prove the test bites.** Add a row to `tests/mutants.mjs` that undoes the fix in one place, and
   run `npm run mutants`: the K test must fail on the mutated copy. A test that passes with and
   without the fix guards nothing.
4. **Behaviour that depends on the browser is checked in a browser.** The mock encodes what we believe
   about Chromium and Firefox (how an unparsable PAC directive is treated, when a worker is killed,
   what `proxy.onRequest` receives). A new belief of that kind is confirmed in the real browser
   before the mock is taught it.
5. **Text follows behaviour.** A new network request, a new piece of data that leaves the device or a
   change the user can see goes into `PRIVACY.md`, both READMEs and `store/LISTING.md` in the same
   change.

```bash
npm test             # all unit and background tests (a few seconds)
npm run mutants      # every mutant must be KILLED; STALE means the fixed line moved: update the row
node tests/mutants.mjs K14   # only the mutants whose name contains "K14"
```

`npm test` also keeps this file, the tests and the mutants in step (`tests/security.test.mjs`). It
fails when a guard test named here was deleted or renamed, when a `K` test has no row in the findings
table, when a row of `tests/mutants.mjs` no longer finds the line it undoes, and when a test file is
missing from the `test` script. The answer is to restore the guard or to update the row so that it
undoes the same fix, never to loosen the check.

## Threat model

### What is protected

- **The real IP address and the traffic.** While a proxy is connected, nothing the user did not
  exempt may leave directly, and nothing may go through a proxy the user did not choose.
- **Credentials and keys.** Proxy usernames and passwords, "My proxies" list addresses (they carry
  the provider's customer key), the marker key, the Google token, the user's Windows sign-in, the store
  secrets in CI.
- **The truth of what is shown.** "Connected", "working", the exit IP and the country are claims the
  user acts on.
- **The list and the settings** across restarts, upgrades and sync.
- **The browser around the extension:** the system or company proxy, other extensions, the pages the
  user has open.

### What is not trusted

| Source | What it can do | Where it is handled |
| --- | --- | --- |
| Web pages | Request any URL and host name: forged markers, IPv6 literals, hosts on the bypass list | `pxDecide`, `pxValid`, `pxInList` (`lib/pac.js`) |
| Proxies (under test or connected) | Read and rewrite every plain-HTTP request and answer (also write the judge's answer themselves), see HTTPS host names, answer slowly, endlessly, with 5xx, redirects or 407, ask the browser for the user's Windows sign-in | `classify`, `checkHttp`, `checkTwice`, `fetchText` limits, `proxyAuth`, `authLoop`, markers bound to one host and one minute |
| Plain-HTTP services (the judge, ip-api.com) | Anyone on the path can rewrite the answer | `applyGeo`, `classify`, `checkIp` return only validated fields |
| Proxy list sites, pasted text, provider lists | Any text of any size; private addresses; input built to stall a regular expression | `lib/parse.js`, `LIST_MAX`, `MAX_PROXIES`, `isPublicIPv4` |
| Sync data (browser sync, the Drive file) | Written by other devices, older versions or anyone with the account: hostile JSON, sizes and clocks | `lib/sync.js` (`unpackProxy`, `validSource`, `mergeSnapshot`), `cleanSetting` |
| Other extensions, company policy | Take over the proxy setting, for a moment or for good; trigger proxy sign-in requests for proxies that are not ours | `lostControl`, `inControl`, `heldSince`, `proxyAuth` |
| The network | Disappears at any moment, silently and for seconds; answers every request with its own sign-in page. A dead network is not a dead proxy | `reachability`, `judgeAnswers`, `judgeReachable`, `checkTwice` |
| The platform | The MV3 worker is killed after 30 s without an event; the browser can stop at any moment; storage, alarm and badge calls can fail; a message over 64 MiB is refused; the clock can jump | `keepAwake`, `readState`, `step`, `save`, `recheckRoute`, `ensureAlarm`, `postRows`, `performance.now()` for durations, `later`, `clampLocalStamps` |
| Data stored by older versions | Malformed records, private addresses from lists, the 1.2.7 marker key | `init` in `background.js` |
| Contributors and CI | A workflow change can leak the store secrets or publish from a branch | `.github/workflows`, `tests/manifest.test.mjs` |

### What is trusted

Only the extension's own pages (popup and manager). The message handler in `background.js` does not
check the sender. That is safe only because the manifest exposes nothing to web pages: no content
scripts, no `externally_connectable`, no `web_accessible_resources`. The permission test in
`tests/manifest.test.mjs` pins this; adding any of them requires a sender check first.

## Invariants

Each rule names the code that keeps it and the tests that guard it (`bg` =
`tests/background.test.mjs`, `pac` = `tests/pac.test.mjs`, and so on).

### Routing

**R1. One decision, one implementation.** `pxDecide` in `lib/pac.js` decides where every request
goes. `buildPac` embeds the source text of the `px*` functions in the PAC script (Chromium);
`findProxy` calls the same functions for Firefox's `proxy.onRequest`. There is no second copy to
drift. So the `px*` functions must stay plain ES5, use nothing from module scope, be listed in `PX`,
contain ASCII only (comments included: Chromium rejects a PAC with other characters), call no PAC
built-in (`shExpMatch`, `dnsResolve`…) and never build a regular expression from user text.
Guards: `pac` K4, `tests/firefox.test.mjs`, the last test of `tests/sites.test.mjs`.

**R2. While a proxy is connected, nothing falls back to a direct connection.**
- The PAC is `mandatory` whenever a proxy is active (`applyProxy`), so a PAC that fails to run breaks
  the request instead of sending it directly. It is not mandatory for a test-only PAC, which must
  never be able to break the user's browsing.
- Chromium treats a directive it cannot parse as `DIRECT`. `cleanDirective` and `pxVia` therefore
  turn any such address or port into the black hole `PROXY 0.0.0.0:9`.
- Firefox: the listener returns `[info, null]`, so a proxy that does not answer is not replaced by
  the browser's own proxy; if the listener throws while a proxy is on, the request goes to the black
  hole. The listener is registered at top level and waits for `ready`, so requests made during
  start-up are not decided before the state is loaded.
- Firefox routes only while the background page is alive: when the add-on restarts, requests made
  in the gap go out directly. An update is the one restart the add-on decides about. It listens for
  `runtime.onUpdateAvailable` (Firefox then waits instead of restarting it at once) and installs the
  update with `runtime.reload()` only while the proxy is off, none of its pages is open, no work holds
  `keepAwake`, and every change is written, not merely on its way (`unsaved`, `writing`): the
  restarted add-on restores the saved copy. That is tried when the update arrives, then at every
  watchdog tick; at the latest the browser's restart installs it (`applyUpdate`).

Guards: `bg` K4, K36, K79, K82; `pac` K4, K44.

**R3. An address the browser would read differently never reaches it.** When the last label of a
host is numeric (decimal or `0x…`), browsers parse it as IPv4. `pxHostOk` and `validProxyHost`
accept such a host only as a clean dotted quad without leading zeros. `08.8.8.8`, `1.2.3` or
`a.0x1` are refused at import, at sync and again in the PAC. Guards: `pac` K44, `tests/parse.test.mjs`
("elle içe aktarma: adres…"), `tests/sync.test.mjs` K44.

**R4. `<local>` and CIDR entries never match an IPv6 literal.** `<local>` means "a name without a
dot" and an IPv6 literal has none; a page could otherwise request `http://[2001:db8::1]/` past the
proxy. CIDR entries match dotted quads only. Guard: `pac` K1.

**R5. List entries are data.** Bypass and "only these sites" entries are cleaned to one safe form
(`cleanBypassEntry`, `cleanSiteEntry`) when saved, when synced and again when the PAC is built, and
are matched by `pxGlob`, which cannot throw. One entry with `(` used to break the whole PAC.
Guard: `pac` K4.

**R6. The record of the connected proxy is never removed.** Not by Delete, "Delete dead", "Clear the
whole list", the start-up clean-up or a "My proxies" refresh: removing it would switch the connection
off without the user noticing. Guards: `bg` K15, K44.

**R7. The extension knows whether it controls the proxy setting.** `applyProxy` returns
`{ ok, control, error }`. Only `controlled_by_other_extensions` and `not_controllable` count as lost
control. Without control `connect` fails with `control`, a running test stops (`lostMidJob`), and a
connection is shown as failed; when control comes back the route is verified again before it is
shown as working. Control that was lost and came back in the middle of an operation counts as lost
for that operation: `controlEpoch` counts every loss and `heldSince` compares it. The listener cannot
start the verification while a connection, a watchdog check or a job is running, so each of them
does it when it ends (`recheckRoute`). Guards: `bg` K4/K16, K16, K51, K56, K57, K85.

**R8. The proxy setting is touched only when needed and given back afterwards.** A job that only
downloads lists installs no PAC (`noPac`), so the system or company proxy stays in force. The test
PAC is installed when testing starts, and the setting is put back when the job ends. The hourly
"My proxies" refresh does not test while the proxy is off, also when it had to wait behind another
job (`mineQueue` remembers who asked). Guards: `bg` K20, K60.

**R9. Test routing does not capture the user's traffic.**
- Chromium applies a PAC to the whole browser. The site test therefore skips sites that are open in
  a tab at that moment, and the "always direct" list exists only while a "My proxies" list is being
  downloaded.
- Firefox applies markers, the site-test map and the direct list only to the extension's own
  requests: `tabId === -1` **and** an origin under the extension's own URL. A request without a tab
  can also come from another extension or a site's service worker.

Guards: `bg` K19, K2/K35, K35.

**R10. The WebRTC setting follows the connection.** With the option on and the optional permission
given, `applyWebrtc` sets `disable_non_proxied_udp` while a proxy is connected and gives the browser's
own value back when it is off. It writes until the browser has the value that is wanted now: off and
on again within one write used to end without the protection. A write that fails is logged and
repeated at the next change of the route; a permission that comes back applies the setting again.
Guards: `bg` K147, K151.

### Markers

A marker tells the PAC that a request belongs to a test: `__pxc=` (through this proxy), `__pxd=`
(directly), and the host names `pxs…` / `pxa….cloudflareaccess.com` for HTTPS, where a PAC sees only
the host.

**M1. The key never leaves the device.** A marker carries an expiry time and the first hex digits of
SHA-256(key + "\n" + content), never the key. The key is 16 random bytes under `markKey` in local
storage and is not synced. Version 1.2.7 wrote the key itself into URLs; that key (`token`) is
ignored and deleted at start-up. Guards: `pac` K2; `bg` K2, K43.

**M2. A marker authorises one thing for one minute.** It expires after 60 s (`MARKER_TTL`) and is
refused when it claims to be valid more than 10 minutes ahead. Both markers are bound to the host
they were made for: a proxy reads the marker of its own check in clear, and a web page that got hold
of it could otherwise send any request through that proxy. When a URL holds several, only the last
one counts. A PAC never sees what follows a `#`: `judgeAddress` leaves that part of the test address
out, a marker behind it would be lost and every check would go direct. The location requests carry
`__pxd`: they hold the addresses of the working proxies, and the connected proxy could write the city
that is shown. Guards: `pac` K2, K121, `bg` K103, K121, K149.

**M3. An invalid marker changes nothing.** A missing, broken, expired or forged marker is ignored
and the request is routed like any other. Sending it to the black hole would let pages detect the
extension. Guard: `pac` K2.

### Untrusted input

**I1. Parsing takes linear time and bounded memory.** `LIST_RE` has no nested or overlapping
repetition (user ≤ 64, password ≤ 128 characters). A list body is cut at 16 MB (`LIST_MAX`) at the
last complete line, a judge answer at 128 KB, a snapshot at 8 MB and 10,000 rows. The list holds at
most 200,000 proxies (`MAX_PROXIES`) whatever the source: download, import or sync.
Guards: `tests/parse.test.mjs` ("süre doğrusaldır…"), `bg` K8, K49; `tests/sync.test.mjs` K10, K49.

**I2. A public list can add only public IPv4 addresses.** `isPublicIPv4` refuses loopback, private,
link-local, reserved ranges and octets with leading zeros. Otherwise a list could make the browser
probe the user's router or local services. Addresses the user imports by hand are theirs to choose.
Records left by older versions are dropped at start-up unless they are the user's own, a favourite
or the connected proxy; sync applies the same rule. A public list adds at most 50 ports of one address
(`PORTS_MAX`): 65,000 rows that name one server would aim the test at it from the user's address.
Guards: `tests/parse.test.mjs` ("herkese açık liste: yerel…"), `bg` K44, K127, `tests/sync.test.mjs`
K44.

**I3. A remote answer is validated field by field, by type.** `applyGeo` stores a country code only
if it is a string of two capital letters; `checkIp` returns named, validated fields and never
spreads a remote object; an exit IP must look like an IP address. A judge answer over 64 KB, or one
that is HTML, is "modified", not "working". The proxy can write the plain-HTTP answer itself: the exit
address that is stored, located and shown is the one read over HTTPS wherever there is one
(`setExit`), and a new address drops the location of the old one. Guards: `bg` K6, K7, K31, K126.

**I4. Start-up always completes.** A malformed record is dropped, a failing late step (alarms,
badge) is logged and skipped (`step`), and storage is read up to five times until a read succeeds
(`readState`). An `init` that throws leaves a browser whose proxy can no longer be switched off.
Guards: `bg` K7, K52.

**I5. Settings and sources are cleaned at every entry.** Stored data, the settings form and sync all
pass through `sanitizeSettings` / `cleanSetting` (`lib/settings.js`) and `cleanSource`. The judge
address must be plain `http://`: a PAC sees the marker only in HTTP URLs. Built-in sources are
rebuilt from `DEFAULT_SOURCES`; a snapshot cannot change their address. No list may carry an ID that
marks rows without a list (`ROW_LABELS`: `manual`, `sync`): its next refresh would delete every proxy
the user added by hand.
Guards: `tests/settings.test.mjs`, `bg` K10/K28, K30, `tests/sync.test.mjs` K10,
`tests/background-sync.test.mjs` K122.

**I6. Data never becomes markup or script.** Pages build HTML from state only through `esc()`,
`num()` and `flag()` (`lib/ui.js`, `lib/i18n.js`). The content security policy allows scripts from
the package only, in all three manifests. A `%` code in a credential that stands for a control
character (a line break included) stays as it is: decoded, it would add lines of its own to an
exported list. Guards: `tests/i18n.test.mjs` K6, `tests/manifest.test.mjs` K6,
`tests/parse.test.mjs` K123.

**I7. Proxy sign-in is answered only for our own proxies, once.** `proxyAuth` returns `{}` for a
proxy it does not know (the browser's own dialog and other extensions keep working), supplies stored
credentials once per request, cancels when they are refused, and answers only after `ready`. On
Firefox a SOCKS5 proxy gets the credentials of its own address and port only, and a changed password
is used at once. Firefox also repeats a refused password from its own cache, without asking the
add-on and without end: `authLoop` cancels a request after four refusals in a row (`AUTH_ROUNDS`).
Guards: `bg` K5, K24, K108.

**I8. A provider list is fetched directly or not at all.** While a proxy is connected, "My proxies"
list addresses bypass it for the length of the download, and their redirects are not followed: the
address carries the customer key and the answer carries passwords. Connecting in the middle of a
download aborts the requests that follow redirects (`following`); they are repeated without. If the
rule that sends the address directly cannot be installed, the list is not requested.
Guards: `bg` K35, K90.

**I9. A proxy does not get the user's Windows sign-in.** A proxy can ask for one (`NTLM`,
`Negotiate`). The browser then answers by itself, without a question and without `onAuthRequired`: it
sends the Windows account name and an answer computed from the password, which can be used to guess a
weak password. One request through such a proxy is enough, so a test sends it to every proxy of a
public list that asks. On Firefox `authLoop` cancels the answer of a proxy that is in the list, the
proxy counts as refused (`auth`), and the requests Firefox makes for itself, which an add-on cannot
cancel, go to the black hole while that proxy is connected (`signIn`). A proxy that is only in the
browser's own settings (a company network) may ask. Chromium: see the known limits.
Guard: `bg` K128.

### Test results

**T1. A failure is recorded only while the judge is known to answer.** A failed check is written
only if something proved, **after the attempt started**, that the network and the judge work: another
proxy answered, the direct probe returned the judge's own answer, or one of up to three witness
proxies answered (`reachability`, `judgeAnswers`). Any other 200 proves nothing: a network that
shows a sign-in page answers every request with it (`judgeReachable` classifies the body). For a
proxy that was working, the proof must come after its failure. Without proof the proxy is left
exactly as it was. The HTTPS and site phases follow the same rule. 400 such results in a row stop
the HTTP or the HTTPS phase (`UNSURE_MAX`), two candidates in a row stop the site phase
(`SITE_UNSURE_MAX`): the site map must not stay in the PAC through an outage. An outage used to
mark the whole list dead.
- "After the attempt started" means after the request left, not after the proxy's turn came: a check
  can wait for the browser (T8) or for the line (T9), and the network can go down meanwhile (`at`).
- The witnesses are not always the same three (`witnesses`): the last ones that answered, then others
  at random, and those that stayed silent at the end. With three fixed ones, no proof was ever found
  again once those three had died.
- A 5xx that comes through a proxy is not the proxy's when the judge has just given a 5xx to the
  direct probe as well (`judgeFailing`).
- Moments and waits are measured with `performance.now()`. `Date.now()` is for stamps that are stored:
  a clock that was set back made the proof of an hour ago look fresh, or no proof ever fresh enough.

Guards: `bg` K14, K54, K59, K111, K115, K116, K153.

**T2. A working proxy is not condemned by one transient error, nor by a short outage.** After a
connection error, a timeout or a 5xx it is tried once more, and only after the judge was seen to
answer (`checkTwice`): two attempts sent into the same silent outage prove nothing. The HTTPS
phase does the same for a proxy whose HTTPS was working, the watchdog for the connected proxy and
for every candidate. The proof itself can be false: one listed proxy that writes the judge's answer
by itself is enough while the judge is down. The second try of a proxy whose HTTPS worked therefore
also asks over HTTPS, and a proxy that still carries HTTPS is working. Guards: `bg` K14, K58, K116.

**T3. A result is written only for a request that went through the proxy under test.** If control of
the setting is lost, even for a moment (R7), the site-test map cannot be written or the job is
stopped, nothing more is written. Waiting for proof (T1) takes seconds, so control is checked again
after it. The real IP follows the same rule: it is read from the lookup service's own JSON answer
and kept only if the setting was ours for the whole request. The sites that are refreshed after
connecting are only those whose route is that proxy, and their results are dropped when the route
changed meanwhile (`routeRev`: another connection, a job's site map, a setting) or when none opened
and nothing proves that the network works. Guards: `bg` K51, K16, K56, K54, K88, K89.

**T4. A flag is set only by the test that measures it.** Stop does not turn "HTTPS not tested" into
"HTTPS works"; an HTTPS failure during an outage leaves the old value. Guards: `bg` K17, K14.

**T5. Stop cancels the job's own requests, and only those; nothing starts afterwards.**
`fetchText` registers a request with the job it was given, never with whatever job is running, and
refuses to start one for a job that is stopped or has ended. A wait inside a job (`pause`) ends
with Stop, and what is still in flight when a job ends is aborted: a late probe would leave without
the test PAC. `siteProbe` does not use `fetchText` and refuses by itself. Guards: `bg` K40, K51, K55,
K87.

**T6. Ranking is a total order.** `pickBest` ranks an unknown anonymity level last instead of
comparing with `undefined`. Guard: `bg` K18.

**T7. An incomplete download changes nothing it did not finish.** A source keeps its last result unless
every one of its lists was fetched, and a fetch cut short by Stop is not a failure. A "My proxies"
list removes the addresses it no longer contains only after a complete download: every address
answered, nothing was cut off at the size limit, and none of the answers was empty or an error text.
Guards: `bg` K61, K150.

**T8. A request the browser did not send is no result.** After the third answer 500, 503 or 509
from an address (the URL without its query) Chromium stops sending the extension's requests to it: for
0.7 seconds, then 1.4 times longer with every further one, up to 15 minutes. JavaScript only sees
the error of a failed connection. The proxies under test give such answers themselves, so a few of
them had most working proxies marked dead without a single request.
- Every check asks the judge at an address of its own where the server has one (`judgeAddress`:
  `/anything/<random>` instead of `/get`). The default judge has; `firstProbe` finds out about another.
- `lib/throttle.js` keeps Chromium's count and `request` feeds it with every answer, so all requests of
  the background go through `request` or `fetchText`, never through `fetch` alone. The requests to
  Google (`lib/drive.js`, the revoke request) are the exception: a request held back there is a network
  error like any other and is repeated later.
- `waitTurn` waits until an address is open again, up to a limit; beyond it the result is `held`: not
  written, and no evidence (T1). It runs before the marker is made, which lives only a minute (M2).
- The site test drops a `held` answer: the earlier result stays, the second round asks again (those
  without a result first), and what is still missing is logged.

Guards: `bg` K101, K102, `tests/logic.test.mjs` K101.

**T9. The user's own line is not blamed on a proxy.** The page-load test downloads 256 KB through each
proxy, and all of them share the user's line. `lineGate` starts only as many at a time as the line has
been seen to carry, and the time limit of each runs from its own start. A hundred at once had most
good proxies marked "too slow" on an ordinary line. Guard: `bg` K118.

**T10. "Anonymous" needs a real IP that is known now.** The label compares what the judge saw with the
user's own address, and that address changes (another network, a new address from the provider). When
it was not read again for this test, a label can get worse but not better, and a foreign address that
a proxy passes on counts as the user's. The direct probe of the judge keeps the address current while
a test runs (`setRealIp`, `realKnown`, `anonOf`). Guard: `bg` K117.

**T11. A proxy that needs a password this device does not have is not judged.** `needsAuth` on a row
says that another device has one (Y18). A refusal here leaves the state as it was, and the proxy is
not chosen by itself; seen to work without a password, or added again without one, it is an ordinary
proxy again. Guards: `tests/background-sync.test.mjs` K129, `tests/sync.test.mjs` K129.

### Connection and watchdog

**C1. "Connected" means verified through the route.** `verifyRoute` reads the exit IP over HTTPS,
opens an ordinary site, and fails with `direct` when the exit IP is the real one. A 5xx answer of that
site is its own outage: it came over HTTPS, so the proxy did carry it. Control of the
setting must have been ours without a break from the moment the route was installed until the
result is stored, the location lookup included (`heldSince`).
- An answer counts only when its address went through the connected proxy before and after the request
  (`viaProxy`): the bypass list, "only these sites" or a running site test can send it another way. A
  signed name that always goes through the connected proxy is asked instead (`traceUrl`). The IP check
  of the pages follows the same rule, otherwise it would show the real address as the exit.
- An IPv6 exit address counts only when there is no IPv4 one. The real IP is known as an IPv4 address:
  a proxy that shows it to sites must be noticed, whichever answer comes first.

Guards: `bg` K16, K31, K57, K104, K110, K154.

**C2. A watchdog result applies only to the connection it checked.** After every `await`,
`watchActive` confirms that the same connection is still current (`same()`: `connectSeq`, enabled,
id) and that control of the setting was not lost since the check began. A loss keeps the `control`
mark, whatever the check answered, and the route is verified again as soon as control is back.
Guards: `bg` K13, K57.

**C3. A failure found by the strong check is cleared only by the strong check.** A plain-HTTP judge
answer does not turn a failed route green again. Proxy error events are ignored while a check runs
and for 60 s after it. Guards: `bg` K33, K115.

**C4. Auto-switch connects through the same verification.** If no candidate passes, the user's own
proxy stays selected and is shown as failed. That also holds when a candidate is deleted while it
is tried, when the network goes down in the middle and when a candidate's state cannot be saved
(C6): without proof (T1) a candidate is marked neither dead nor HTTP-only, and the search stops.
A problem of the proxy setting stops it as well (C7), and so does switching Auto switch off while it
runs: the user has just said that no other proxy is wanted. Guards: `bg` K47, K58, K63, K65, K78,
K111, K114.

**C5. A dead connected proxy is told apart from an outage.** The watchdog asks witness proxies
before it blames the connected one, and logs an outage once. A sign-in page is not an answer (T1).
- It checks what the user needs, not only the plain-HTTP judge (`checkActive`): a proxy that no longer
  carries HTTPS is not "connected", and one that carries it works, whatever the judge says. One failed
  HTTPS request is not enough, the verification of C1 decides.
- It works while the judge is down for everybody, and while the browser holds back the requests to it
  (T8): the HTTPS answer of a witness is evidence too, for a proxy that failed over HTTPS.
- It also runs while a job does: the test of a long list takes many minutes, and the user browses
  meanwhile.

Guards: `bg` K46, K54, K111, K112, K113.

**C6. What is shown is what is routed and what is saved, also when storage fails.** State is written
in one place, `save`, from the records in `RECORDS`; `tests/security.test.mjs` fails when a direct
`storage.local.set` is added.
- A part that cannot be written stays in `unsaved` and is tried again (after 1 s, 2 s … at most a
  minute) until it is written; the first tries keep the worker awake. The log says so once. A write
  that succeeds, or a new change, does not wait for the end of a long pause.
- Parts that belong together go in one call (`save('settings', 'sync')`): a value never lands without
  its stamp, whenever the worker stops. Refused together, they are written together again (`tied`).
  "Off" is always written alone: it must not wait behind a list of thousands of rows.
- A change the user makes to the list is written after 100 ms, also while a job runs
  (`scheduleSave(true)`); the results of a job are collected for up to 8 s.
- A decision that is made once at start-up (`syncCreds` after the upgrade) is written like any other
  part: made again later, it could come out differently.
- `connect` does not connect when the new state cannot be saved: it goes back to what the user saw
  before the click, not to the saved copy, which may be older (a switch-off that could not be saved).
  If the user switched off or chose another proxy meanwhile, it changes nothing.
- Everything else takes effect although it cannot be saved (switching off, settings, sources); the
  error is reported. The route does not wait for the save (`commitActive`): on a slow disk "off"
  would be shown while requests still go through the proxy.
- A save error carries `unsaved`, so a loop that tries candidates tells it from other errors and puts
  the user's proxy back. A save nobody waits for uses `trySave`, which never rejects.

Guards: `bg` K62, K78, K81, K83, K84, K109, K141, K142, K143.

**C7. A problem of the browser's proxy setting is not blamed on the proxy.** For `control`, `apply`,
`pac` and `pending` (`SETTING_ERRORS`) the pages and the toolbar tooltip give the reason instead of
"not responding". Guards: `tests/i18n.test.mjs` ("bağlantı sorunu metni…"), `bg` K65.

**C8. The pages always get the state.** The browser refuses a message over 64 MiB, and a page that gets
nothing stays empty: the user could not even switch the proxy off. Rows go in parts of 5,000
(`postRows`). Guard: `bg` K123.

### Worker lifecycle

**W1. Long work keeps the worker alive.** A fetch in flight does not count as activity; Chromium
kills an MV3 worker after 30 s without an event or API call. `keepAwake()` is held during jobs,
`connect`, `watchActive` and sync. Guard: `bg` K45 (the watchdog and sync).

**W2. Alarms survive a restart.** `ensureAlarm` creates an alarm only when it is missing, has
another period or is stuck in the future (the clock was set back). Re-creating alarms at every
start restarted their countdown, so they never fired. Guard: `bg` K12.

**W3. What the user sees survives a restart.** State that the badge or the pages show is saved when
it changes (C6). While a connection is being verified the saved copy says `pending`, whichever
command writes it (`RECORDS.active`): a browser that stops in the middle does not come back
"connected", the route is verified again at start-up. The list is saved before the connection to a
proxy that was just added; a saved connection whose proxy is not in the list is switched off in the
saved copy as well, so that it does not come back by itself when the address is added again.
Guards: `bg` K33, K64, K80, K86, K109.

### Sync

**Y1. A snapshot is untrusted input.** Every row, source, setting and stamp is validated; unknown
fields are dropped; codes are looked up with `Object.hasOwn`. The flag field of a row counts only
as a non-negative integer: a missing or invalid one must not read as "favourite and mine", which
would let a private address in. However many snapshots arrive, a device holds at most 1,000 custom
sources. Guards: `tests/sync.test.mjs` K10, K66, K73.

**Y2. Merging is per item.** Each setting and each source has its own stamp (`keyTs`, `srcTs`),
deleted sources leave a tombstone (`srcDel`), and stamps from the future are clamped. A new device
that changed one setting used to wipe the settings and sources of every other device.
Guards: `tests/sync.test.mjs` K21, K10, K53; `bg` K10; `tests/background-sync.test.mjs` K72.

**Y3. Passwords leave the device only by a choice made on this device.** `syncCreds` is off unless
the user switched it on (or the installation had already synced before the setting existed), and on
Firefox the data permission must be granted as well; a permission that cannot be asked (the API
throws) counts as not granted. When that permission is withdrawn or given in Firefox's add-on
settings, the copy is written again (`permChanged`): passwords sent under a withdrawn permission
must not stay in the account. No event comes for a change made while the add-on is off, so the start
compares the permission with the last copy this device wrote (`creds`). Guards: `bg` K25, K142,
`tests/sync.test.mjs` K25, `tests/background-sync.test.mjs` K74, K119.

**Y4. Device settings stay on the device.** `syncChrome`, `syncCreds`, `webrtcProtect` and
`driveClientId` are neither written to nor taken from a snapshot. Guard: `tests/sync.test.mjs`
("cihazda kalan ayarlar…").

**Y5. One sync step at a time, and a merge is one step.** Every pull, push and clean-up runs on one
chain (`chainSync`); a settings save does not wait behind it. Everything a merge waits for
(`loadGeo`, the data permission) is awaited before it starts; from `mergeSnapshot` to the save there
is no `await`, and the values, their stamps and the "seen" mark are saved in one write (C6). Written
one after the other, a worker that stopped in between kept the old value under the new stamp, and
then no device sent the change again. An open page gets the merged state before the save has
finished: it sends the whole source list back, and a choice made with the old list would delete what
had just arrived. Guards: `bg` K11, K50, `tests/background-sync.test.mjs` K99, K100.

**Y6. Switching a sync target off is a decision, kept at the click; removing the copy is its clean-up.**
"Disconnect" and "browser sync off" are saved at once, together with a `wipe` mark. The copy is removed
as soon as the queue (Y5) lets it, and when the browser closes first, at the next start or poll
(`resumeWipes`). A removal that the browser refuses is repeated in the same way. Until then nothing is
written to that target.
- Disconnecting Drive also revokes Google's grant, for every token of the account. A new sign-in
  therefore waits for a clean-up that is running, and none starts while the sign-in window is open
  (`wiping`, `linking`). "Disconnect" pressed during a sign-in wins.
- A Drive copy that cannot be deleted at the click (no network), or for which Google asks for a new
  sign-in later, is left there, and the log says so.
- Browser sync that is switched on again before the clean-up ran keeps its copy.

Guards: `bg` K25, `tests/background-sync.test.mjs` K138, K139, K144, K145.

**Y7. A copy that disappeared is written again.** A device that still syncs writes its own when the
copy it knew is gone, in Drive or in the browser account (`missingCopy`): another device removed it
by switching sync off, and a third one would get nothing until the next change. A device that never
saw a copy writes none. Guards: `tests/sync.test.mjs` K23, `tests/background-sync.test.mjs` K132.

**Y8. A copy that cannot be read is neither an error nor merged.** A damaged copy, one mixed from
two writes, one larger than 8 MB or one that is not a snapshot of this format (`isSnapshot`: format
number, device ID, time) is logged once and overwritten by the next push (`unreadableCopy`). It is
never marked as merged: the change that another device had put there would be lost without a word.
A device that only reads it writes its own copy, at most once in six hours (`HEAL_GAP`), so that
devices that cannot read each other do not write in turns. A transport error still stops the push:
a newer copy that could not be fetched must not be overwritten blindly. A copy of which a part is
missing may still be on its way; when it is still incomplete after four minutes (`torn`), two devices
have written at the same moment and it counts as unreadable.
Guards: `tests/background-sync.test.mjs` K67, K91, K152, `tests/sync.test.mjs` K91.

**Y9. "Seen" is the identity of a snapshot, not its time.** A copy is skipped when its device ID and
time (`snapshotId`) are in the target's `seen` list. Comparing times skipped every snapshot of a
device whose clock runs behind, and the next push then overwrote it. A status saved by an older
version has only `seenTs`: the copy with exactly that time is the one it took. The list is emptied
wherever `seenTs` is reset (another Google account); an e-mail address that could not be read is not
another account.
- A device notes its own copy before it writes it (`rememberOwn`): stopped in between, it would take
  its own copy for another device's and bring back what the user has deleted meanwhile.
- A copy with this device's ID that it does not know comes from a copied or restored profile. It is
  merged, and this device takes a new ID: two devices with one ID would skip each other's changes.

Guards: `tests/background-sync.test.mjs` K68, K136, K140.

**Y10. A push that was overwritten unmerged is sent again.** Every snapshot carries `acks`: per
device, the time of the newest snapshot its writer has merged, directly or through a third device.
A device that reads a snapshot which does not acknowledge its own last push (`lacksPush`, `sent`)
pushes the merged state once more. The map is untrusted input (keys checked like source IDs, times
clamped, the 32 newest devices kept); a stored ack that lies in the future is dropped when the
clock is right again (`clampLocalStamps`). The map is always written, empty too: an empty one says
"I have merged nobody", the first push of a new device. A snapshot without a map (an older version),
and a full map that does not name this device, say nothing and trigger no push. The same answer goes
to a copy that left passwords or list addresses out (`partial`): a device that shares them writes the
full state once more, because a third device could not get them from that copy. A device that does
not share them, or has none, stays silent. The merge itself still runs inside the queue (Y5).
Guards: `tests/background-sync.test.mjs` K69, K92, K98, `tests/sync.test.mjs` K69, K92, K98.

**Y11. A "My proxies" list and its rows travel together.** While the list is not sent (Y3) its rows
are not sent either, favourites excepted: they would arrive without the list and be kept for good.
A row older than this device's last complete download of the list (`lastFull`) is not added back,
so an address the provider removed does not return from another device; a favourite still is. The
clean-up of a list is measured against its previous complete download (`listCount`), not against the
rows present; a list under half that size removes nothing once, and is believed when the next
download agrees.
When a list is deleted, its rows stay on the device as "added by hand" (`adoptOrphans`), whichever way
the list went, and carry `fromList`: they still hold the provider's passwords, so without password sync
they are not sent. Guards: `tests/sync.test.mjs` K70, K131, `bg` K70,
`tests/background-sync.test.mjs` K70, K131, K137.

**Y12. A change waits until its target has it.** Each target keeps its own mark (`due`), saved in the
same write as the change itself (a job: before its results); only a push to that target that
succeeded, with no newer change since, removes it. A push writes only to targets that wait, so an
outage of Google Drive does not rewrite browser sync. A failed push is tried again after 10 minutes,
three times, and after that at most once an hour (`armPush`), and then only when a pull succeeded or
the extension starts: without a network no alarm keeps waking the worker. Any other failure (quota,
sign-in) goes straight to the hourly pace. A pull that succeeds after one that failed ends the wait
at once. The alarm is created again when it is missing (W2), and removed when nothing waits any more.
The results a job has saved carry the mark as well: they are sent although the browser closed before
the job's end. Guards: `tests/background-sync.test.mjs` K71, K93, K95, K99, K146.

**Y13. A stamp never gains time on the way.** Times travel in steps of 60 ms, rounded down. Rounding to
the nearest minute let an older result from another device replace a newer local one, and undid a
favourite removed within the same minute. Whole minutes also hid the second half of a test: the HTTPS
result had the time of the HTTP result that was sent before it, and was skipped as known. A result with
the time of the local one fills in what is not known here yet.
Guards: `tests/sync.test.mjs` K72, K130, `tests/background-sync.test.mjs` K72, K130.

**Y14. A Drive step ends.** Every request, its body included, and every silent renewal of the token
is cut off after 25 s (`CALL_MS`) and then counts as a network error: the queue moves on and the push
is retried. The second attempt with a renewed token has a time of its own. Reading the account's
e-mail address while connecting ends after 10 s and is not needed for the connection. On Chromium the
hidden sign-in page also gets a limit of its own (`AUTH_MS`): Chrome keeps a page that never answers
open without end, with the worker alive, and every retry added another. Firefox refuses an option it
does not know, so it does not get that one.
Guards: `tests/background-sync.test.mjs` K76, K96, K105, `tests/sync.test.mjs` K96.

**Y15. The sync status says what is true now.** A pull that succeeded clears an earlier pull error;
the error of a push (`pushError`) stays until a push succeeds. Without a network a Google sign-in that
cannot be renewed is a network error, not "expired, connect again"; Firefox reports that case with the
words for "the user must act" (`AUTH_NET`). Whether the user really must act is what Google says in the
address it sends back (`interaction_required` …): that is shown as the instruction, never as the code.
A Google window that was closed while reconnecting leaves a working Drive connection as it was; only a
missing Drive permission drops it.
Guards: `tests/background-sync.test.mjs` K75, K77, K94, K106, K107.

**Y16. No change, no push.** Work that runs by itself asks for a push only when it changed something:
a job counts the rows it touched (`rowsRev`), a download touches a known row only when a field
differs. Every push that is not needed is a chance to overwrite another device's change, and the
browser limits the writes.
Guard: `tests/background-sync.test.mjs` K97.

**Y17. A favourite and list membership are two decisions with two stamps.** `favTs` is the time of the
user's own choice, `flagTs` also moves when a list claims the row. With one stamp, a "My proxies" list
that was added on another device removed a star that was newer than the row there. Change them only
through `markFav` and `markMine`. A star that was removed is told for a proxy that does not work, too;
the row that tells it adds nothing on a device that does not have the proxy.
Guards: `tests/sync.test.mjs` K133, K148, `tests/background-sync.test.mjs` K133.

**Y18. A row says when its password was left out.** With password sync off, the row of a proxy that has
one carries a flag for that (bit 4, `needsAuth` on the receiving device), see T11. A result measured
without the password never replaces one measured with it. The mark is no lock: it goes when the proxy
is seen to work without a password, or is added again without one, and that travels as well.
Guards: `tests/sync.test.mjs` K129, `tests/background-sync.test.mjs` K129.

**Y19. A later change has the later stamp.** A device whose clock runs a few minutes behind may change
what another device wrote "in the future". A new stamp is therefore never lower than the one it
replaces (`later`), for settings, sources, deletions, favourites and passwords alike.
Guards: `tests/sync.test.mjs` K134, `tests/background-sync.test.mjs` K134.

**Y20. When a copy is full, the user's single choices stay first.** Favourites and removed stars come
before the thousands of rows the user's own list can hold (`buildSnapshot`), and list order is kept.
Guard: `tests/sync.test.mjs` K135.

**Y21. What another device changed about the route is said.** The bypass list, "only these sites" and
the test server address decide which traffic goes through the proxy and which proxies count as working.
A change that arrives through sync is written to the log, and while a proxy is connected the icon and
the popup name the exceptions next to "Connected". An entry that matches every address is not taken
from a copy at all. Guards: `tests/background-sync.test.mjs` K124, `tests/i18n.test.mjs` K124.

### Pages

U1 to U5 have no automated test; check them by hand when the pages change.

- **U1.** Delete, "mark dead" and the like act only on rows the user can see: the selection is
  cut down to the visible rows whenever the category, the search or the list changes (K41).
- **U2.** A dialog acts only on this opening's answer: `returnValue` is reset before `showModal()`
  (K29).
- **U3.** The settings form saves only the fields the user changed, and an emptied number field is
  never saved as 0 (K30; `collectSettings` is tested in `tests/settings.test.mjs`).
- **U4.** The popup takes a click even when the list was rebuilt between press and release (K39).
- **U5.** What the extension does not cover is said on screen: private windows without the browser's
  permission (K3), WebRTC without the optional protection (K27), "only these sites" in the IP check
  (K28).
- **U6.** After a command the switch shows the state the background reports, not the click, also when
  the command failed: "off" is in force although it could not be saved. Guard: `tests/i18n.test.mjs`
  K120.
- **U7.** A page reloads for another language at most once, whatever is stored and whether or not
  the new language could be saved. Guard: `tests/i18n.test.mjs` K125.

### Release pipeline

- **P1.** The workflow token is read-only by default; a job asks for exactly what it writes.
- **P2.** Store secrets are given to the `tools/publish.mjs` step only, never to a whole job.
- **P3.** No `${{ … }}` inside script text (it is injected before the shell parses it).
- **P4.** Publishing jobs run on `main` only, and only for a version without a tag.
- **P5.** The Chrome upload is awaited and checked before publishing.
- **P6.** Every push runs the tests and the mutation check, without a condition and without ignoring
  a failure; the release job waits for them, and the store jobs wait for the release job. A weakened
  guard stops a release the same way a failing test does.

Guards: `tests/manifest.test.mjs` K37, K38 and the workflow test ("iş akışları: testler ve mutasyon
denetimi…").

## Before you change…

**`lib/pac.js`, `applyProxy`, the Firefox listener**
- Is the decision still made only in `pxDecide`? Does the new `px*` function follow R1?
- Which path does a request take if this code throws, or if the browser cannot parse the result?
  It must not be the direct one while a proxy is connected (R2).
- Did you run the Firefox tests too? The Firefox package has no PAC.
- Can this restart the add-on or unload the Firefox background page (`runtime.reload()`, a
  non-persistent page) while a proxy may be connected (R2)?
- What can a proxy or a page do with a marker it has seen: for which host, and for how long (M2)?
- What does a proxy get that answers 407, with any sign-in method (I7, I9)? Try it in a real browser:
  the browser answers some methods by itself.

**The test job (`testProxies`, `sslPhase`, `sitesPhase`, `checkHttp`)**
- Can this write "dead" or "no HTTPS" during a network outage, or behind a sign-in page (T1, T2)?
- Can it write anything after Stop, after control was lost (even for a moment), or for a request
  that did not go through the proxy (T3, T5)?
- Can a request or a wait start after Stop or after the job ended? Pass `job` to `fetchText` and
  wait with `pause` (T5).
- Does a new request carry a marker made immediately before it is sent (M2)?
- Is the same address asked for many proxies? Then Chromium may not send the request at all (T8).
- From which moment does the evidence count? From when the request left, not from when its turn came
  (T1). Moments come from `performance.now()`.
- Can one proxy produce the evidence by writing the answer itself (T2)?
- Do all of them share something that belongs to the user, such as the line or the address (T9, T10)?

**`connect`, `watchActive`, `setEnabled`**
- After each `await`: is this still the connection that was being checked, and was control of the
  setting ours the whole time (C1, C2)?
- Does every exit path save what the badge shows (W3)? What happens if that save fails (C6)?
- Can the route be left unverified, because the listener or the watchdog could not run at that
  moment (`recheckRoute`, R7)?
- Does the address that proves something really go through the connected proxy (`viaProxy`, C1)?
- Does it still work while a job runs, while the judge is down for everybody, and with three dead
  witnesses (T1, C5)?
- Does every path that gives up on a candidate put the user's own proxy back (C4)?
- Is `keepAwake()` held across the whole operation (W1)?

**Saving, or a new piece of state**
- Is it a record in `RECORDS`, written with `save` / `trySave` (C6)? Never call `storage.local.set`
  directly.
- Which other part must never be saved without it? Write them in one call.
- What do memory, the saved copy and the route say if this write fails, takes three seconds, or if
  the worker stops right after it?
- Is it a decision of the user? Then it is saved at the click, and whatever has to be cleaned up after
  it is resumed at the next start (Y6).
- Does a message to a page grow with the list (C8)?

**Parsing, or any new input (a list format, a service, a setting, a message)**
- What is the largest and the most hostile input, and what does it cost (I1)?
- Is every field checked by type before it is stored or shown (I3, I6)?
- Does it pass through `sanitizeSettings` / `cleanSource` / `validProxyHost` on every path,
  including sync and data stored by an older version (I5)?

**Sync**
- **Run the several-device test with more seeds: `node tests/sync-world.test.mjs 1-20`** (about a
  minute). Three devices change things at nearly the same moment, with outages and workers that stop
  half-way; every device must end with the last value of everything, and the writing must stop. A
  sync change that looks right in a test with two devices often fails here.
- Is the new field validated in `unpackProxy` / `validSource` / `cleanSetting` (Y1)?
- Should it leave the device at all (Y3, Y4)?
- Does the work run inside `chainSync` (Y5)?
- What does a device on the previous version do with the new snapshot, and what does this version
  do with a status that the previous one saved (Y9)?
- Can a copy that cannot be read, or one from a device with a wrong clock, block a step or be
  skipped for good (Y8, Y9)?
- If the push fails, is interrupted or is overwritten by another device, is the change sent later
  (Y10, Y12)? Can two devices end up answering each other without end?
- Is there an `await` between taking something from a snapshot and saving it, or between a change and
  its `markDue` (Y5, Y12)? What is left if the worker stops there?
- Does it push when nothing changed (Y16), or write to a target that was not waiting (Y12)?
- Does a new stamp or status field pass `clampLocalStamps`, and is it reset with `seenTs`? Is a new
  stamp made with `later` (Y19)?
- What does the receiving device show for a row that came without its password (Y18)?
- Does the test also pass when both sides are `undefined`? Compare with a value that can be wrong.
- What happens to rows whose source is not sent (Y11)?

**Pages**
- Is every value from state escaped (I6)?
- Does the action apply to what the user sees and just confirmed (U1, U2)?
- What does the page show when the command fails (U6)?

**`manifest.json`, `tools/`, `.github/`**
- A new permission, content script or exposed resource changes the trust boundary: update the
  permission test on purpose, with a sender check where needed.
- Does a secret reach only the step that needs it (P2)?
- Do the tests and the mutation check still run before anything is released (P6)?

**A new network request**
- Does it go through the proxy or directly, and is that what the user expects while connected?
- Add it to `PRIVACY.md` (both languages) and to the reviewer notes in `store/LISTING.md`.

## Findings of the audit

`bg` = `tests/background.test.mjs`. "Manual" = no automated guard.

| # | Problem | Guard |
| --- | --- | --- |
| K1 | A page could bypass the proxy with an IPv6 address (`<local>` matched every name without a dot) | `pac` K1 |
| K2 | The marker key was sent in clear inside test URLs | `pac` K2, `bg` K2 |
| K3 | Private windows are not covered and nothing said so | manual (U5); `tests/android.test.mjs` |
| K4 | The PAC failed open: not mandatory, one bad list entry broke it, two diverging implementations | `pac` K4, `bg` K4 |
| K5 | Proxy sign-in was cancelled for every proxy that was not ours, and answered before start-up finished | `bg` K5 |
| K6 | The IP check passed a remote object to the page (HTML injection); weak page policy | `bg` K6, `tests/manifest.test.mjs` K6, `tests/i18n.test.mjs` |
| K7 | A non-string country from a remote answer broke the list and start-up | `bg` K7 |
| K8 | List parsing was quadratic and nothing was size-limited | `tests/parse.test.mjs`, `bg` K8 |
| K9 | A bad `%` sequence in a password dropped the whole list | `tests/parse.test.mjs` |
| K10 | A sync snapshot was trusted: settings, sources, type codes, clocks | `tests/sync.test.mjs` K10, `bg` K10 |
| K11 | A scheduled sync push was dropped when it met the start-up pull | `bg` K11 |
| K12 | Alarms were re-created at every worker start and never fired | `bg` K12 |
| K13 | The watchdog wrote its result into a connection the user had changed meanwhile | `bg` K13 |
| K14 | One failed request, or a network outage, marked proxies dead | `bg` K14 |
| K15 | Deleting the connected proxy switched the connection off silently | `bg` K15 |
| K16 | "Connected" was shown while another extension controlled the proxy setting | `bg` K16 |
| K17 | Stop marked untested SOCKS proxies as HTTPS-capable | `bg` K17 |
| K18 | A proxy with unknown anonymity could be ranked first | `bg` K18 |
| K19 | The site test sent the user's own traffic for those sites through each tested proxy | `bg` K19 |
| K20 | Any job replaced the system proxy with a direct connection | `bg` K20 |
| K21 | Sync merged all settings and all sources as one block | `tests/sync.test.mjs` K21 |
| K22 | Deleted sources came back from other devices (proxy deletions are still not synced) | `tests/sync.test.mjs` K21 |
| K23 | A Drive file deleted remotely was never written again | `tests/sync.test.mjs` K23 |
| K24 | A changed password never reached the other devices | `tests/sync.test.mjs` K24 |
| K25 | Passwords and list addresses were synced by default, without a choice | `bg` K25, `tests/sync.test.mjs` K25 |
| K26 | The privacy policy did not name every service contacted | `bg` K26 (no cookies on any of them), manual (working rule 5) |
| K27 | WebRTC protection is off by default and nothing said so | manual (U5) |
| K28 | The IP check claimed protection that "only these sites" does not give | `bg` K10/K28, manual (U5) |
| K29 | Esc in the import dialog repeated the previous import | manual (U2) |
| K30 | An emptied number field was saved as 0; every state update refilled the form | `tests/settings.test.mjs` |
| K31 | With an IPv6 exit, the browser version was taken for the exit IP | `bg` K31 |
| K32 | Public lists could add private and local addresses; ports and hosts were not validated | `tests/parse.test.mjs` |
| K33 | A weak check turned a failed connection green; proxy errors caused a check loop | `bg` K33 |
| K34 | A page could hold two live connections to the worker and apply every update twice | `tests/i18n.test.mjs` ("createStore…") |
| K35 | Provider lists (with the customer key) were fetched through the connected free proxy | `bg` K35 |
| K36 | Firefox fell back to the browser's proxy or a direct connection when the proxy failed | `bg` K36 |
| K37 | The release workflow gave every step write access and the store secrets | `tests/manifest.test.mjs` K37 |
| K38 | The Chrome upload was published without waiting for its result | `tests/manifest.test.mjs` K38 |
| K39 | Popup clicks were lost when the list was rebuilt | manual (U4) |
| K40 | Stop aborted requests that did not belong to the job | `bg` K40 |
| K41 | Delete acted on selected rows hidden by a filter | manual (U1) |
| K42 | The README described the test differently from the code | manual (working rule 5) |
| K43 | After the upgrade the leaked 1.2.7 marker key stayed valid | `bg` K43 |
| K44 | Addresses the browser cannot parse went direct; old records with private addresses stayed | `pac` K44, `bg` K44, `tests/sync.test.mjs` K44 |
| K45 | The worker was killed in the middle of a long watchdog check or sync | `bg` K45 |
| K46 | With the judge unreachable directly, a dead connected proxy was not noticed | `bg` K46 |
| K47 | Auto-switch connected to a candidate without verifying it | `bg` K47 |
| K48 | A connection was shown as working as soon as control of the setting returned | `bg` K16 |
| K49 | Import and sync could grow the list without limit | `bg` K49, `tests/sync.test.mjs` K49 |
| K50 | A settings save waited behind sync; a remote change was merged in the middle of another step | `bg` K50 |
| K51 | Stop during preparation was ignored; results were written after control or the site map was lost | `bg` K51 |
| K52 | One failed storage read at start-up left the extension dead | `bg` K52 |
| K53 | A removed "My proxies" flag did not reach devices on the old version | `tests/sync.test.mjs` K53 |
| K54 | A network sign-in page (200 to every request) counted as proof that the judge answers: working proxies were marked dead or HTTP-only, and an address on that page was stored as the real IP | `bg` K54 |
| K55 | Stop and the end of a job did not end the evidence check: requests started afterwards (without the test PAC), the job outlived Stop, a site result was written after Stop | `bg` K55 |
| K56 | Results were written for checks sent while another extension briefly held the proxy setting; its exit address could be stored as the real IP | `bg` K56 |
| K57 | A loss of control during a watchdog check, or during the location lookup of a new connection, was erased by that check's result ("connected" while another extension routed the traffic) | `bg` K57 |
| K58 | A short silent outage marked working proxies dead (both attempts fell into it), HTTPS-capable ones HTTP-only, and auto-switch candidates dead | `bg` K58 |
| K59 | Only the HTTP phase stopped in an outage: the HTTPS phase checked the whole list, the site phase kept its map in the PAC for minutes | `bg` K59 |
| K60 | An hourly "My proxies" refresh that waited behind a job ran as a user request: it tested, and installed the test PAC, while the proxy was off | `bg` K60 |
| K61 | Stop during a download stamped sources that were never fetched with "0 proxies, just now" and counted the aborted lists as failures | `bg` K61 |
| K62 | A failed storage write left "connected" shown with no route (traffic went directly), or "off" shown with the proxy still routing | `bg` K62 |
| K63 | A candidate deleted while a fallback loop was trying it broke the loop: the user's proxy was not put back | `bg` K63 |
| K64 | A browser that stopped during verification came back showing the unverified proxy as connected | `bg` K64 |
| K65 | The toolbar tooltip said the proxy "is not responding" when the problem was the browser's proxy setting | `bg` K65 |
| K66 | A synced row without a valid flag field counted as the user's own favourite: a private-network address was accepted from a snapshot | `tests/sync.test.mjs` K66 |
| K67 | A synced copy that could not be read (damaged, mixed, too large) blocked every push for good | `tests/background-sync.test.mjs` K67 |
| K68 | A snapshot from a device whose clock runs behind was skipped as "already seen" and then overwritten | `tests/background-sync.test.mjs` K68 |
| K69 | Two devices writing at the same moment: the later write replaced the earlier one unmerged, and nothing sent it again | `tests/background-sync.test.mjs` K69, `tests/sync.test.mjs` K69 |
| K70 | "My proxies" rows were synced without their list and kept for good; addresses the provider had removed came back from another device and then blocked the list's own clean-up | `tests/sync.test.mjs` K70, `tests/background-sync.test.mjs` K70 |
| K71 | A change waiting to be sent was forgotten when its alarm was lost (browser closed, retries used up) | `tests/background-sync.test.mjs` K71 |
| K72 | Stamps rounded to the nearest minute: an older result replaced a newer one, a favourite removed within the same minute came back | `tests/sync.test.mjs` K72 |
| K73 | Every snapshot could add another 1,000 sources: the source list could grow without limit | `tests/sync.test.mjs` K73 |
| K74 | On Firefox a permissions API that throws read as "no data permission needed": passwords and list addresses would have been synced | `tests/background-sync.test.mjs` K74 |
| K75 | An earlier pull error stayed in the sync status after a later change was merged | `tests/background-sync.test.mjs` K75 |
| K76 | A Drive request that never answered held the sync queue until the browser restarted; "disconnect" did not finish | `tests/background-sync.test.mjs` K76 |
| K77 | Closing the Google window while reconnecting dropped a working Drive connection | `tests/background-sync.test.mjs` K77 |
| K78 | A storage write that failed while auto-switch tried candidates broke the loop: the last failed candidate stayed selected, and Connect answered with the storage error | `bg` K78 |
| K79 | Firefox: an update that arrived while a proxy was connected restarted the add-on at once, and requests made during the restart went out directly | `bg` K79 |
| K80 | Another command during the verification (auto-switch, Delete) saved the connection as verified: a browser that stopped then came back "connected" | `bg` K80 |
| K81 | A failed storage write was never repeated, or only once: changes were lost, a proxy that was switched off came back, a job's end stopped half-way, a setting was shown but not applied | `bg` K81 |
| K82 | Firefox: a waiting update was installed while changes were still being written | `bg` K82 |
| K83 | When a connection could not be saved, the state went back to the saved copy: a proxy the user had switched off was on again, an unverified connection stayed unverified | `bg` K83 |
| K84 | On a slow disk "off" was shown while requests still went through the proxy, until the save had finished | `bg` K84 |
| K85 | Control of the setting that was lost and came back while connecting or during a job left the connection shown as failed until the next watchdog tick (up to an hour) | `bg` K85 |
| K86 | A connection to a proxy that was just added was saved without the proxy; the dangling connection stayed in storage and came back when the address was added again | `bg` K86 |
| K87 | Stop while the site map was being written: a round of site requests still started, and the job ended only after it | `bg` K87 |
| K88 | Results were written although control of the setting was lost while the test waited for proof | `bg` K88 |
| K89 | The site results of the connected proxy, refreshed after connecting, could come from another route: a take-over, a job's site map, a bypassed site, an outage | `bg` K89 |
| K90 | Connecting during a "My proxies" download sent the redirected list request (with the customer key) through the connected proxy, and so did every list request when the direct rule could not be installed | `bg` K90 |
| K91 | A copy in the account that was not a sync snapshot (another format, a damaged Drive file) was marked as merged: it was neither reported nor replaced | `tests/background-sync.test.mjs` K91, `tests/sync.test.mjs` K91 |
| K92 | The first push of a new device named nobody it had merged, which read as "an older version": a push it had overwritten was not sent again | `tests/background-sync.test.mjs` K92, `tests/sync.test.mjs` K92 |
| K93 | A change that could not be sent was forgotten after an error other than a network error, when the retries were used up and when it was made during an upload to Drive | `tests/background-sync.test.mjs` K93 |
| K94 | The error of a push that failed disappeared from the sync status at the next pull; without a network, Google Drive was shown as "expired, connect again" | `tests/background-sync.test.mjs` K94 |
| K95 | One change was written twice (a worker woken by the alarm, "Sync now"); while Drive was down the push was repeated without end and rewrote browser sync every time | `tests/background-sync.test.mjs` K95 |
| K96 | A silent Google sign-in that never answered held the sync queue; the second attempt of a request had only the rest of the first one's time | `tests/background-sync.test.mjs` K96, `tests/sync.test.mjs` K96 |
| K97 | The hourly "My proxies" download wrote to sync although nothing had changed | `tests/background-sync.test.mjs` K97 |
| K98 | A device without password sync replaced the copy that carried passwords and list addresses: a device that connected later never got them | `tests/background-sync.test.mjs` K98, `tests/sync.test.mjs` K98 |
| K99 | A worker that stopped during a merge kept the new stamps without the values, or a change without its "to be sent" mark: the change was lost on that device, or never sent | `tests/background-sync.test.mjs` K99 |
| K100 | An open page got what sync had brought only after it was saved: switching a source in that moment deleted the custom source that had just arrived, on every device | `tests/background-sync.test.mjs` K100 |
| K101 | After three proxies had answered 500/503 themselves, Chrome held back the checks of the others: in a list with 80 such proxies, 230 of 300 working ones were marked dead without having been asked | `bg` K101, `tests/logic.test.mjs` K101 |
| K102 | The site test recorded "does not open" for requests Chrome had not sent, after the site had answered other proxies with 503 | `bg` K102 |
| K103 | A `#` in the test address hid the marker from the PAC: the checks went direct, so every proxy looked the same, dead ones included | `bg` K103 |
| K104 | While Wikipedia itself was down, connecting failed, and auto-switch marked working proxies as HTTP-only | `bg` K104 |
| K105 | A Google sign-in page that never answered (a connected proxy that accepts and then stays silent) stayed open in the background for good, kept the worker alive, and each retry added another | `tests/background-sync.test.mjs` K105 |
| K106 | When Google asked for a new sign-in, or the user cancelled it, the sync status showed a bare code (`drive:interaction_required`) instead of what to do | `tests/background-sync.test.mjs` K106 |
| K107 | Firefox: a network failure during the silent sign-in was shown as "session expired, reconnect" and then retried only once an hour | `tests/background-sync.test.mjs` K107 |
| K108 | Firefox: a proxy that refuses the stored password and closes the connection was sent the password again and again, without end and without the add-on being asked | `bg` K108 |
| K109 | A change to the list (import, delete, favourite) was saved only after one second, during a job after eight: a browser that was closed then undid it | `bg` K109 |
| K110 | The addresses that verify a connection could take another way than the connected proxy (bypass list, "only these sites", a running site test): a working proxy was refused, another proxy's answer was accepted, and "Show my IP" gave the real address as the exit | `bg` K110 |
| K111 | The same three witnesses were always asked: once those had died nothing could be proved any more, and a dead connected proxy was not noticed | `bg` K111 |
| K112 | The watchdog asked only the plain-HTTP test server: a connected proxy that no longer carried HTTPS stayed green, and while that server was down for everybody a dead one was not noticed | `bg` K112 |
| K113 | The watchdog did not run while a job did: during a long test a dead connected proxy was noticed only at the end | `bg` K113 |
| K114 | Switching Auto switch off while it was looking for another proxy did not stop it | `bg` K114 |
| K115 | Durations were measured with the system clock: a clock that was set back stopped a test, made old proof look fresh and silenced the watchdog | `bg` K115 |
| K116 | While the test server was down, one listed proxy that writes the answer itself had working proxies marked dead; a server that answers some requests with 503 had the proxies blamed for it | `bg` K116 |
| K117 | The anonymity label was decided with a real address that was out of date: after a change of network, proxies that pass the user's address on were shown as anonymous | `bg` K117 |
| K118 | A hundred page-load downloads shared the user's own line: on an ordinary line good proxies were marked "too slow" | `bg` K118 |
| K119 | Firefox: passwords and list addresses that were already synced stayed in the account after the data permission was withdrawn | `tests/background-sync.test.mjs` K119 |
| K120 | The switch jumped back to "on" when switching off could not be saved, although the proxy was off | `tests/i18n.test.mjs` K120 |
| K121 | A marker was valid for every plain-HTTP address: the proxy that saw it, or a page that got it from there, could answer in the name of the router, a local device or any other site | `bg` K121, `pac` K121 |
| K122 | A list with the ID "manual" or "sync", from a copy or an old record, took the proxies the user had added by hand for its own and deleted them at its next refresh | `tests/background-sync.test.mjs` K122 |
| K123 | The whole state went to the pages in one message: with a very large list they stayed empty; a line break hidden in a password added addresses of its own to an exported list | `bg` K123, `tests/parse.test.mjs` K123 |
| K124 | Bypass list, "only these sites" and the test server address that were changed on another device took effect without a word, next to "Connected" | `tests/background-sync.test.mjs` K124, `tests/i18n.test.mjs` K124 |
| K125 | The pages reloaded without end when the stored language was unknown or a new one could not be saved | `tests/i18n.test.mjs` K125 |
| K126 | Country, city and exit address came from the plain-HTTP answer, which the proxy can write itself | `bg` K126 |
| K127 | A public list could aim the test at thousands of ports of one address | `bg` K127 |
| K128 | A proxy that asks for a Windows sign-in (NTLM, Negotiate) got the Windows account name and an answer computed from the password from the browser itself, during a test of a public list too. Fixed on Firefox; Chrome, Edge and Opera: see the known limits | `bg` K128 |
| K129 | A proxy whose password stays on another device was tested without it, marked dead and, once synced, dead there as well; auto-switch picked it | `tests/background-sync.test.mjs` K129, `tests/sync.test.mjs` K129 |
| K130 | The complete result of a test had the same time stamp as the half that was synced earlier, and was skipped as known | `tests/background-sync.test.mjs` K130, `tests/sync.test.mjs` K130 |
| K131 | With password sync off, the rows of a deleted "My proxies" list were sent | `tests/background-sync.test.mjs` K131, `tests/sync.test.mjs` K131 |
| K132 | When one device switched sync off, the others that still used it did not write the removed copy again until their next change | `tests/background-sync.test.mjs` K132 |
| K133 | A star and list membership shared one time stamp: a list added on another device removed a newer star | `tests/background-sync.test.mjs` K133, `tests/sync.test.mjs` K133 |
| K134 | On a device whose clock runs behind, a later change got an older stamp and lost | `tests/background-sync.test.mjs` K134, `tests/sync.test.mjs` K134 |
| K135 | A long list of the user's own pushed the starred proxies out of a copy that was full | `tests/sync.test.mjs` K135 |
| K136 | A device that stopped right after writing did not know its own copy and brought deleted proxies back; a copied or restored profile took the other computer's changes for its own and skipped them | `tests/background-sync.test.mjs` K136 |
| K137 | Rows of a list that was deleted on another device showed the raw list ID as their source | `tests/background-sync.test.mjs` K137 |
| K138 | "Disconnect" was saved only after Google had answered: a browser closed before that came back connected and wrote to Drive again | `tests/background-sync.test.mjs` K138 |
| K139 | Disconnecting and connecting shortly after one another got mixed up: the clean-up revoked the grant that had just been given | `tests/background-sync.test.mjs` K139 |
| K140 | An account address that could not be read counted as another Google account: deleted proxies came back from the old copy | `tests/background-sync.test.mjs` K140 |
| K141 | After a long storage failure a new change waited up to a minute for its write, and waiting parts were not written when another one succeeded | `bg` K141 |
| K142 | The decision "password sync off", taken at the upgrade, was forgotten when it could not be saved: at the next start it came out as "on" | `bg` K142 |
| K143 | Parts that belong together were repeated one by one after a refused write: a value could land without its stamp, and "off" waited behind the list | `bg` K143 |
| K144 | Browser sync that was switched off left its copy in the account when the browser closed first or the removal was refused | `tests/background-sync.test.mjs` K144 |
| K145 | Browser sync switched off and on again at once: the copy was removed and later changes were not sent | `tests/background-sync.test.mjs` K145 |
| K146 | The saved results of a test that the end of the browser had cut short were never sent to the other devices | `tests/background-sync.test.mjs` K146 |
| K147 | Nothing guarded the optional WebRTC protection (R10) | `bg` K147 |
| K148 | Removing the star from a proxy that does not work did not reach the other devices | `tests/sync.test.mjs` K148 |
| K149 | Nothing guarded that the location requests, which carry the addresses of the working proxies over plain HTTP, go directly | `bg` K149 |
| K150 | One address of a two-address "My proxies" list that answered with nothing or an error text had its proxies removed | `bg` K150 |
| K151 | Switching the proxy off and on again quickly left the WebRTC protection off | `bg` K151 |
| K152 | A browser copy of which one part never arrives (two devices wrote at the same moment) was neither read nor replaced | `tests/background-sync.test.mjs` K152 |
| K153 | A check that had waited for its turn used proof from before its own request: an outage in between marked new proxies dead or HTTP-only | `bg` K153 |
| K154 | A proxy whose exit address is IPv6 only could not be connected, although it works | `bg` K154 |

## Known limits

Accepted on purpose. Do not report them as new findings; do not "fix" one without discussing the
trade-off.

- **Chrome, Edge and Opera: a proxy that asks for a Windows sign-in gets it** (I9), from a computer that
  runs Windows: the account name and an answer computed from the password. The browser does this by
  itself, an extension without further permissions is neither asked nor told. A `declarativeNetRequest`
  rule that blocks answers with `Proxy-Authenticate: NTLM` or `Negotiate` stops it (tried in Chrome,
  from version 128), but needs a new permission, which is the owner's decision; Edge's own requests
  are not covered by such a rule. Users can switch it off themselves: the browser policy `AuthSchemes`,
  or in Windows the policy "Restrict NTLM: Outgoing NTLM traffic to remote servers".
- **Firefox: a proxy that starts to ask for a Windows sign-in only after it was connected** can get it
  from a request Firefox makes for itself, until a request of a page has shown it (I9). A proxy that
  asks for such a sign-in cannot be used on Firefox at all, the user's own included.
- **Chromium applies a PAC to the whole browser.** During a test, the site-test map and the "always
  direct" list affect ordinary tabs for the sites involved (R9 narrows this, it cannot remove it).
  Chromium also never proxies loopback addresses.
- **A marker can be used again for one minute, on its own host** (M2): a proxy under test can write the
  answer of the test server's host for the other checks of that minute, and a page that learned the
  signed name of an HTTPS check can send requests to that name through the proxy it was made for. No
  other address is reached either way.
- **Firefox sends some of its own service requests directly** when the proxy is dead, and
  `proxy.onRequest` is not called for private windows without the user's permission.
- **Firefox: a restart of the add-on other than an update** (reloading it by hand, disabling and
  enabling it, installing a temporary build over it) while a proxy is connected lets the requests
  of some ten milliseconds out directly. An update waits instead (R2), so a user who never switches
  the proxy off gets a new version when the browser restarts. The waiting itself was checked in
  Firefox with a temporary add-on and a simulated update event; the update of a signed build from
  the store was not, because a temporary add-on cannot receive one.
- **Chrome, Edge and Opera: replacing the extension while a proxy is connected** lets the requests of
  some ten milliseconds out directly: the browser removes the extension's proxy setting and applies it
  again. Seen when the extension is reloaded (one to three requests of a page that sends them without
  a pause); an update by the store replaces the extension in the same way, but was not observed.
  Unlike Firefox, Chromium installs an update as soon as the worker is idle and offers no way to
  postpone it. A worker that merely stops leaves the setting in place.
- **A site that answers 500 or 503 to most proxies gets few results on Chromium** (T8): the browser
  sends only so many requests. The same holds for a test address of the user's own that is not
  httpbin compatible; with such an address, a test that is started just after the worker restarted can
  end without results. Nothing is marked dead.
- **While the test server is down for everybody**, one listed proxy that writes its answer itself counts
  as proof (T2): proxies that were not working before can be marked dead. Those that worked are not.
- **On a line under about 2 Mbit/s** the page-load test can still call good proxies "too slow" (T9): it
  assumes 3 Mbit/s until it has measured more.
- **A dead connected proxy cannot be told from an outage** when the direct path is blocked and no
  other working proxy exists. In the same situation 400 results without proof stop a test; a break of
  about ten seconds is enough for that. Nothing is marked dead.
- **Checks already in flight when an outage starts** (at most the concurrency setting) can still
  mark proxies that were not working as dead.
- **A short plain-text answer that contains an IPv4 address** is taken for the judge's answer (a
  judge in the "azenv" format looks like that). A network whose sign-in page is such a text is not
  told apart from the judge.
- **A check that was in flight while another extension held the setting for a moment** is thrown
  away with the whole job, although its own request may have left before the take-over.
- **An outage of the HTTPS test target** (`cloudflareaccess.com`) marks proxies as HTTP-only.
- **Sync with a device on 1.2.7** falls back to that version's whole-list rule on that device. Its
  snapshots carry no ack map, so a push it overwrote is not sent again (Y10), and it still skips
  snapshots by their time (Y9). It knows neither the stamp of a star (Y17) nor the mark for a missing
  password (Y18): proxies whose password was left out are tested without it there. A copy left in the
  account is not removed when sync was switched off under 1.2.7.
- **Drive disconnected without a network, or after Google's token had expired:** the copy stays when it
  cannot be deleted at the click, or when Google wants the user for the one silent sign-in the clean-up
  tries. The log says so.
- **A profile that was copied before it ever synced** has the same device ID on both computers, and each
  takes the first copy of the other for its own (Y9). From the first push on, the second one gets an ID
  of its own.
- **A copy written by a later version in another format** counts as unreadable here (Y8): this version
  overwrites it, at most once in six hours unless it has changes of its own. A change of
  `SNAPSHOT_VERSION` therefore needs a plan for devices that are not updated yet.
- **Two accounts are two circles.** What arrives through Google Drive is not passed on to browser sync
  by itself, and the other way round; it goes along with this device's next push there.
- **Proxy deletions are not synced**, nor is removing a favourite from a "My proxies" row on a device
  without password sync (the row is no longer in its copy), and a favourite from another device is
  silently not added when the list is full. Y11 covers one case only: a device that cannot download a
  "My proxies" list itself (the provider allows another device's address only) keeps the addresses the
  list has dropped, and rows that an older version already relabelled "added by hand" stay.
- **An address of a "My proxies" list that answers with nothing for good** stops the clean-up of the
  whole list (T7): addresses the provider has dropped stay until that address is taken out of the
  source.
- **A device whose clock runs far ahead** answers every snapshot of another device with one more
  push of its own: the acknowledgement it gets back is clamped below its own time (Y10).
- **A copy that no device can read** is rewritten by a device that only reads it at most once in six
  hours; a device with a change of its own overwrites it at once (Y8). Two copies in a row that were
  mixed from two writes can therefore take six hours to be repaired.
- **Bypass entries saved by an older version** are rewritten into the cleaned form at the upgrade.
- **A device whose clock runs ahead** keeps winning merges within the five-minute clamp. One whose clock
  is more than five minutes behind loses against newer changes of the others until it is right (Y19).
- **Five failed storage reads in a row** at start-up leave the extension stopped until the browser
  restarts.
- **If storage keeps failing**, a change is lost when the browser closes, and a proxy that was
  switched off is on again after the restart: the saved state still says "connected". C6 repeats the
  save, it cannot force it: the tries are up to a minute apart, and after about seven minutes a
  Chromium worker that has nothing else to do is allowed to stop.
- **If the browser stops while auto-switch verifies a candidate**, that candidate is verified again
  at start-up and stays selected; the user's own proxy is not put back.
- **The watchdog's "not responding" and "no candidate" log lines** repeat at every check while the
  problem lasts.
- **`saveSettings` answers only after the sync queue** when browser sync was switched off in that
  save (the remote copy is being removed).
- `tests/sync-e2e.mjs`, `tests/e2e*.mjs` and `tests/bench.mjs` are manual scripts, not part of
  `npm test`.
