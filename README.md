# ProxyScout — Proxy Finder & Switcher

[![Release](https://github.com/Halil-KAPLAN/ProxyScout/actions/workflows/release.yml/badge.svg)](https://github.com/Halil-KAPLAN/ProxyScout/actions/workflows/release.yml)
[![Version](https://img.shields.io/github/v/release/Halil-KAPLAN/ProxyScout)](https://github.com/Halil-KAPLAN/ProxyScout/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)

**English** · [Türkçe](README.tr.md)

A proxy finder and switcher for Chrome, Edge, Firefox and Opera (and other Chromium browsers such as
Brave and Vivaldi). ProxyScout downloads free proxy lists from dozens of sources, really tests every
proxy over HTTP and HTTPS, and sorts the working ones by anonymity. Click a proxy and the browser's
traffic goes through it (private windows only if you allow the extension there); one switch turns it
off again.

## Install

| Browser | Store |
| --- | --- |
| Chrome, Brave, Vivaldi | [![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/dldogmkmofnbapihicpkholeldcipmik) |
| Microsoft Edge | [![Microsoft Edge Add-ons](https://img.shields.io/badge/Edge_Add--ons-0078D7?style=for-the-badge&logo=data%3Aimage%2Fpng%3Bbase64%2CiVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8%2F9hAAAAYElEQVR4nO3MsQ2AIBBG4X8TwkJixzLiFpdcL0MAQxlE%2BzMWdlxPQfF1Lw%2FXakXTnKVQQHuGaDAHIwxuZ0jBz2L8VuBDBocM6gFiJQUjNi8JH5YE6gGOU3T1D0UzByMMXqt1XbOLLoZFAAAAAElFTkSuQmCC)](https://microsoftedge.microsoft.com/addons/detail/fmgnnkkdafjkkdfbohbgcgpblondogon) |
| Firefox (desktop 140+, Android 142+) | [![Firefox Add-ons](https://img.shields.io/badge/Firefox_Add--ons-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/proxyscout/) |
| Opera | **Opera add-ons** — _awaiting review_ <!-- OPERA_LINK --><br>Until then, install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/dldogmkmofnbapihicpkholeldcipmik): Opera offers **Add to Opera** there. |

**Without a store (Chromium browsers):** download `proxyscout-x.y.z.zip` from the
[latest release](https://github.com/Halil-KAPLAN/ProxyScout/releases/latest) and extract it, open
`chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode** and choose
**Load unpacked** → the extracted folder.

![Working proxies, tested and sorted](store/screenshots/en/01-list.png)

| | |
| --- | --- |
| ![One-click connect from the popup](store/screenshots/en/02-popup.png) | ![Which sites open through each proxy](store/screenshots/en/03-sites.png) |
| ![Choose sources and proxy types](store/screenshots/en/04-sources.png) | ![Sync across browsers](store/screenshots/en/05-sync.png) |
| ![Privacy check: exit IP, WebRTC and DNS](store/screenshots/en/06-privacy.png) | ![On an Android phone: the popup and the manager](store/screenshots/en/07-phone.png) |

## Features

- **21 built-in list sources** (ProxyScrape, free-proxy-list.net, Spys.me, monosans, TheSpeedX, …),
  **HTTP / SOCKS4 / SOCKS5** per source, plus your own list URLs. Only the most reliable ones are on by
  default (about 500 proxies); turn on more under **Sources**.
- **Real tests:** every proxy is tested over HTTP, then with two separate HTTPS connections. Proxies
  that load a tiny test page but fail on real websites are filtered out.
- **Only usable proxies count as working:** a proxy must pass the HTTP test, the HTTPS test and a page-load
  test. Working proxies are in exactly one group:
  - **Elite + HTTPS** – works on HTTPS sites and reveals neither your IP nor that you use a proxy.
  - **HTTPS (not elite)** – works on HTTPS sites; on `http://` sites the proxy (and, if transparent, your
    IP) is visible.
  - **HTTPS not tested** – passed the HTTP test, but no HTTPS test was made (the HTTPS test is off, or
    the proxy is given by a host name instead of an IP address).

  Proxies that pass only the HTTP test are listed separately under **HTTP only**: they cannot open HTTPS
  sites, so they are not counted as working. A proxy is marked as failed only while the test server is
  known to answer, directly or through another proxy: during a network or server outage the proxies
  keep their state instead of all moving to **Dead**. A working proxy is not moved to **Dead** by a
  single connection error, timeout or server error (HTTP 5xx) either: once the test server is seen to
  answer it is tried a second time, and it is moved only if that fails too (any other wrong answer,
  such as a redirect or changed content, counts at once).
- **Site test:** the 30 best working proxies also try to open the sites you pick (YouTube, Discord,
  Google, Instagram and X by default; add or remove sites under **Settings → Site test**). Each row shows
  which sites opened and how fast, e.g. `YT 320 · DC —`, and the **Opens YouTube** filter lists only the
  proxies that open that site.
- **Country, city and flag** for every proxy (offline country database, city/ISP for working proxies).
- **One-click connect** and **one switch** to turn it off. The toolbar icon shows the state: green
  connected, amber connecting, red not responding, grey off. The ⚡ button in the popup connects to the
  fastest proxy in the list (pick a country first if you like), and **Alt+Shift+P** turns the proxy on or
  off from anywhere (change it in the browser's extension shortcuts).
- **No fallback to a direct connection:** if the connected proxy dies, traffic is not sent directly.
  With **Auto switch** on, ProxyScout moves to the next best working proxy, after verifying it the
  same way as when you connect yourself; if none passes, your proxy stays selected and is shown as not
  responding. The connected proxy is not removed by any of the delete commands either; turn the proxy
  off first.
- **Privacy check** (**Show my IP**): your exit IP and its country, whether WebRTC shows your real IP,
  and whether DNS goes through the proxy. If only chosen sites go through the proxy, the check says so;
  if your real IP could not be determined, it says that it could not confirm that the exit IP is the
  proxy's.
- **WebRTC protection** keeps WebRTC from going around the proxy while you are connected. It is off
  until you turn it on (one click; the browser asks for a permission); while you are connected without
  it, the popup and the manager show a hint.
- **Only chosen sites through the proxy** (optional): list sites such as `youtube.com` in
  **Settings → Connection**; everything else goes direct.
- **My proxies:** proxies you import, and lists from a paid provider. Add the provider's list address
  under **Sources** with **My proxies** on and it is updated every hour: new proxies are added, removed
  ones are dropped. My proxies and favorites are never removed by **Delete all dead** or **Clear the whole list**,
  and you can save them to a text file.
- **Move to Dead** next to **Connect** in every row, for proxies you do not want to see.
- **Sync** your list across browsers with the browser's own sync or Google Drive.
- English and Turkish interface, dark and light themes. No ads, no tracking, no account needed.

## Usage

| Action | Where |
| --- | --- |
| Download and test lists | Popup or manager → **Download & test lists** |
| Connect to a proxy | Click it in the popup, or **double-click** the row in the manager |
| Turn the proxy off | The switch at the top of the popup or in the manager's connection card |
| Re-test or clean up | **Test ▾** (selected, new, working, dead, …) and **Delete ▾** (dead proxies) |
| Add your own proxies | **Import** (`ip:port`, `socks5://ip:port`, `user:pass@ip:port`, `ip:port:user:pass`) |
| Keep a provider's list in sync | **Sources** → add the list address and turn on **My proxies** |
| Choose or add sources | Sidebar → **Sources** (on a phone: ⚙ at the top → **Sources**) |
| Check for IP leaks | **Show my IP** at the top of the manager |
| Send only some sites through the proxy | **Settings → Connection** → **Send only the sites below through the proxy** |
| Copy a list or save it to a file | **Copy ▾**. Copies go to the clipboard without usernames and passwords; **Save My proxies to a file** / **Save visible to a file** write them into the file, which **Import** can load back |

Keyboard: `Alt+Shift+P` = proxy on/off (anywhere in the browser). In the manager: `Enter` = connect to
selected, `Del` = delete, `Ctrl+A` = select all, `Shift/Ctrl+click` = multi-select.

## How it works

Extensions cannot open raw connections, so ProxyScout tests proxies through the browser itself: a PAC
script routes each test request through the proxy being tested, so hundreds of proxies are tested in
parallel while your own tabs keep their route (the exceptions are listed under
[Limitations](#limitations)). A proxy must first load `httpbin.org` over HTTP (which shows
its exit IP and headers, and so its anonymity), then open two separate HTTPS connections to Cloudflare.
In our measurements real websites opened through **83%** of the proxies that passed and **7%** of
those that failed. Countries come from a bundled offline database (DB-IP Lite); city and ISP of working
proxies from ip-api.com.

## Sync

The list you build in one browser shows up in your other browsers (**Settings → Sync**). Working
proxies, favorites and the proxies you added (these two whatever their state), sources and settings are
synced; other dead and untested proxies are not (when you remove a star from one of them, only that is
passed on). Usernames and passwords of your own proxies and the
addresses of your **My proxies** lists are synced only if you also turn on credential sync (**Also sync
the usernames / passwords of my own proxies and the addresses of my My proxies lists**); while it is
off, the proxies those lists download stay on the device as well (favorites excepted). That option is
set per device and is off on new installs (an install that had already synced before the option existed
keeps it on); Firefox additionally asks for its "authentication information" data permission. Turning
it off leaves them out of the next copy this browser writes; browsers that already received them keep
them. In a browser that did not get them, such a proxy is shown as **Password needed**: import it there
with its password, or turn the option on in both browsers. Three more settings stay on the device and
are not synced: the browser-sync switch, WebRTC protection and a Google client ID of your own.

- **Browser sync** (no setup, on by default): uses the account you are signed in to the browser with
  (Chrome: Google, Edge: Microsoft, Firefox: Mozilla), and works only between the same browser
  (Chrome ↔ Chrome, Edge ↔ Edge, Firefox ↔ Firefox). Not available in Opera and in Firefox for
  Android. Turning it off also deletes the copy kept in the browser's sync storage; another browser of
  yours that still has it on writes its own copy there again.
- **Google Drive** (any browser except Firefox for Android): **Sign in with Google** and every browser
  connected with the same account gets the same list. It is kept in a hidden app folder that only
  ProxyScout can access; your other Drive files are not visible to it. **Disconnect** deletes that file
  and asks Google to revoke ProxyScout's access; if the file cannot be deleted (for example while
  offline), the log says so.

You can use both in one browser. It then passes changes on from one to the other: a second Chrome with
browser sync only and a Firefox with Google Drive only get each other's changes through it.

To use your own Google client (for example in a fork), see
[Configuring Google sign-in](docs/DEVELOPMENT.md#configuring-google-sign-in).

## Limitations

- Free/public proxies are not trustworthy: they can see or modify unencrypted (`http://`) traffic.
  Do not use them for logins or sensitive tasks. HTTPS sites stay end-to-end encrypted.
- Windows: a proxy can ask for your Windows sign-in (NTLM or Negotiate) instead of a user name and
  password. Browsers answer that by themselves, without asking you: the proxy receives your Windows
  account name and an answer computed from your password, from which a weak password can be guessed.
  ProxyScout prevents that answer in tests and on pages (Chrome, Edge and Opera: from Chromium 128 on),
  so a proxy that asks for a Windows sign-in, a company's included, does not work through ProxyScout;
  while ProxyScout is off, your company's proxy works as usual. The proxy you are connected to can still
  get the answer from a request the browser or another extension makes for itself, such as the search for
  updates, until ProxyScout notices that it asks. To switch that off too: in Chrome and Edge set the
  browser policy `AuthSchemes` to `basic,digest`
  ([Chrome](https://chromeenterprise.google/policies/auth-schemes/),
  [Edge](https://learn.microsoft.com/deployedge/microsoft-edge-browser-policies/authschemes)); company
  sites and proxies that rely on the Windows sign-in then stop working in that browser. In Firefox set
  `network.automatic-ntlm-auth.allow-proxies` and `network.negotiate-auth.allow-proxies` to `false` in
  `about:config` (a company proxy that relies on the Windows sign-in then stops working in that Firefox).
- Private windows are not routed through the proxy unless you allow the extension there: **Allow in
  Incognito** in Chrome and Opera (Edge: **Allow in InPrivate**) on the extension's details page,
  **Run in Private Windows** in Firefox. Until then those windows connect directly, with your real IP;
  ProxyScout shows a warning.
- Chrome, Edge and Opera do not support username/password for SOCKS5 proxies (HTTP proxies are
  supported); Firefox supports both.
- Only one extension can control the proxy setting at a time — disable other proxy/VPN extensions.
  While another extension or a policy of your organization controls the setting (Chrome, Edge and Opera
  report this), ProxyScout does not start tests, and connecting fails with a message instead of looking
  connected.
- Local addresses bypass the proxy as listed under **Settings → Connection** (by default: names without
  a dot, `localhost`, `127.0.0.1`, the private IPv4 ranges and `*.local`). IPv6 addresses, `[::1]`
  included, are not treated as local; add the ones you need to that list.
- WebRTC protection is off until you turn it on; without it, WebRTC can show sites your real IP even
  while you are connected. It needs the optional "privacy" permission (the browser asks once). While it
  is on, video calls and similar features may be slower or may not work; in Firefox also on sites that
  do not go through the proxy (the bypass list, **Only chosen sites**).
- With a SOCKS4 proxy, domain names are resolved by your own DNS (the privacy check warns about this);
  HTTP and SOCKS5 proxies resolve them on the proxy side.
- Firefox: usernames, passwords and My proxies list addresses are synced only after you also grant the
  optional "authentication information" permission; until then they stay on this device.
- Firefox: a new version of ProxyScout is not installed while a proxy is connected. Firefox restarts
  an add-on to update it, and requests made during that restart would go out directly. The update is
  installed once the proxy is off and ProxyScout's pages are closed, or when the browser restarts (the
  log says when one is waiting). Reloading or disabling the add-on yourself while connected has that
  effect: for a moment requests go direct.
- Chrome, Edge and Opera: when the extension is reloaded or updated while a proxy is connected, requests
  made in that moment (some ten milliseconds) can go out directly. The browser updates extensions on
  its own; switch the proxy off before you reload ProxyScout yourself.
- While connected, list downloads go through the active proxy. Your **My proxies** lists are the
  exception: the host in a list address is requested directly, not through the connected proxy, so the
  list provider sees your real IP. On Chrome, Edge and Opera this applies to the whole browser while
  the lists are being downloaded: anything else you open on the list's host meanwhile goes direct too
  (in Firefox only the extension's own request does). A list address that redirects to another address
  is not followed while a proxy is connected, because the redirect would pass through that proxy: enter
  the final address, or refresh the list while disconnected.
  Use an `https://` list address: with `http://` the list, including the proxies' usernames and
  passwords, and any key in the address travel unencrypted (ProxyScout warns when you add one).
- Chrome, Edge and Opera: the site test routes the listed sites through the proxy being tested for the
  whole browser. A listed site that is open in a tab is skipped for that run (its earlier results stay),
  but a visit you start while the test is running, or content that another page loads from a listed
  site, may still go through the proxy being tested. In Firefox only the extension's own requests are
  rerouted: your tabs, other extensions and the service workers of sites keep their route.
- Chrome, Edge and Opera stop sending an extension's requests for a while to a site that answered 500 or
  503 several times. The site test then has no result for some proxies; the log says for which sites.
- Chrome, Edge and Opera: while a test runs and no proxy is connected, the rest of the browser's traffic
  goes direct, even if the system has its own proxy configured.
- The list holds at most 200,000 proxies and a single list file is read up to 16 MB; the log says so
  when a limit is reached.
- Proxy deletions are not synced: a working proxy deleted on one device can come back from another
  device.

## Development

No build step: edit `extension/` and reload the extension. `npm test` runs the unit tests;
`npm run build` (Node.js 26+, no dependencies) creates the store packages in `dist/`. Building, tests,
releases and store setup: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). The rules that keep traffic
from leaking and test results honest, with the tests that guard them, are in
[docs/SECURITY.md](docs/SECURITY.md); read it before changing the code.

## Privacy

ProxyScout has no servers and sends no personal data to the developer. See [PRIVACY.md](PRIVACY.md).

## License

[GPL-3.0](LICENSE) © Halil KAPLAN

Third-party data and assets:

- IP → country data: [IP Geolocation by DB-IP](https://db-ip.com) — "IP to Country Lite", CC-BY 4.0.
- Flag font (`extension/fonts/TwemojiCountryFlags.woff2`):
  [country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill) (MIT); flag artwork
  [Twemoji](https://github.com/twitter/twemoji) — CC-BY 4.0.
