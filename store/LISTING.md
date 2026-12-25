# Mağaza girişi metinleri / Store listing copy

Chrome Web Store ve Microsoft Edge Add-ons formlarına kopyalanacak metinler (Firefox ve Opera için de
kullanılır). "Chrome senkronu" satırı tarayıcıya göre değişir: Edge ve Firefox'un satırları kendi
bölümlerindedir, Opera'da satır çıkarılır (Opera'da tarayıcı senkronu yoktur). Görseller bu
klasörde:

| Dosya | Nerede kullanılır |
| --- | --- |
| `screenshots/tr/*.png`, `screenshots/en/*.png` (1280×800) | Ekran görüntüleri (Firefox: 7'si de · Edge en fazla 6 alır: `04-sources` yerine `07-phone` · CWS en fazla 5 alır: 01, 02, 03, 06, 05 — `04-sources` ve Android'de Chrome eklentisi olmadığından `07-phone` dışarıda) |
| `promo/small-440x280-*.png` | CWS **Small promo tile** (zorunlu) · Edge **Small promotional tile** |
| `promo/marquee-1400x560-*.png` | CWS **Marquee promo tile** · Edge **Large promotional tile** (isteğe bağlı) |
| `logo-300.png` | Edge **Store logo** (300×300) |
| `../extension/icons/brand128.png` | CWS **Store icon** (128×128) |

Görselleri yeniden üretmek için: `node tools/store-assets.mjs <puppeteer klasörü>`

---

## Ortak bilgiler / Common fields

- **Ad / Name:** ProxyScout — Proxy Finder & Switcher (TR: ProxyScout — Proxy Bulucu ve Değiştirici)
- **Kategori / Category:** Chrome Web Store → *Tools* (Araçlar) · Edge → *Productivity*
- **Dil / Language:** English (varsayılan) + Türkçe (`_locales` ile otomatik)
- **Web sitesi / Homepage:** https://github.com/Halil-KAPLAN/ProxyScout
- **Destek / Support:** https://github.com/Halil-KAPLAN/ProxyScout/issues
- **Gizlilik politikası / Privacy policy:** https://github.com/Halil-KAPLAN/ProxyScout/blob/main/PRIVACY.md
- **Fiyat / Price:** Ücretsiz / Free · **Görünürlük / Visibility:** Public

---

## Türkçe

### Kısa açıklama (≤ 132 karakter — manifestten otomatik gelir)

> Ücretsiz proxy listelerini indirir, test eder, çalışanları ayıklar ve tek tıkla tarayıcı trafiğini seçtiğiniz proxy'ye yönlendirir.

### Ayrıntılı açıklama

```
ProxyScout, onlarca kaynaktan ücretsiz proxy listelerini indirir, her birini gerçekten test eder ve yalnızca çalışanları önünüze koyar. Listeden bir proxy'ye tıklayın; tarayıcı trafiğiniz o proxy üzerinden geçsin. Tek tıkla kapatın, doğrudan bağlantıya dönün.

■ GERÇEKTEN ÇALIŞANLARI AYIKLAR
• 21 hazır kaynak (ProxyScrape, free-proxy-list.net, Spys.me, monosans, TheSpeedX…) — her kaynakta HTTP / SOCKS4 / SOCKS5 türlerini ayrı ayrı seçin, kendi liste adreslerinizi ekleyin.
• Her proxy önce HTTP, sonra iki ayrı HTTPS bağlantısı ve bir sayfa yükü testiyle denenir. Küçük bir test sayfasını açıp gerçek siteleri açamayan proxy'ler elenir; yalnızca HTTPS sitelerde çalışanlar "çalışan" sayılır.
• Yüzlerce proxy aynı anda test edilir; bağlanırken seçtiğiniz proxy yeniden doğrulanır.

■ AÇIK GRUPLAR
• Elit + HTTPS · HTTPS (elit değil) · HTTPS test edilmedi — her çalışan proxy tek bir grupta.
• Elit: ne IP'niz ne de proxy kullandığınız anlaşılır. Şeffaf proxy'ler gerçek IP'nizi sızdırır (uyarıyla gösterilir).
• HTTPS siteleri açamayanlar ayrı bir "Yalnız HTTP" grubunda, ölüler ayrı listede; tek tıkla temizleyin.

■ SİTE TESTİ
• YouTube, Discord, Google, Instagram, X gibi seçtiğiniz siteler en iyi çalışan proxy'lerle denenir; her proxy için hangi sitenin açıldığı ve yanıt süresi listede görünür.
• Hazır siteleri açıp kapatın ya da kendi sitenizi ekleyin; "YouTube açılanlar" filtresiyle yalnızca o siteyi açan proxy'leri görün.

■ TEK TIKLA BAĞLAN
• Popup'tan ya da yönetici sayfasında çift tıklayarak bağlanın; tek anahtarla açıp kapatın.
• Araç çubuğu ikonu durumu gösterir: yeşil bağlı, turuncu bağlanıyor, kırmızı yanıt yok, gri kapalı.
• Popup'taki ⚡ düğmesi listedeki en hızlı proxy'ye bağlanır; önce ülke seçebilirsiniz.
• Alt+Shift+P ile proxy'yi her yerden açıp kapatın (kısayol değiştirilebilir).
• Otomatik geçiş: bağlı proxy ölürse en iyi çalışan proxy'ye kendiliğinden geçer.
• Yerel ağ adresleri ve sizin belirlediğiniz alan adları proxy'yi atlar.
• İsterseniz yalnızca seçtiğiniz siteler (ör. youtube.com) proxy'den geçer, geri kalanı doğrudan gider.
• Gizli pencereler yalnızca eklentiye gizli modda izin verirseniz proxy'den geçer; izin yokken eklenti uyarır.

■ GİZLİLİK KONTROLÜ
• "IP'mi göster" tek ekranda çıkış IP'nizi ve ülkesini, WebRTC'nin gerçek IP'nizi gösterip göstermediğini ve DNS'in proxy'den geçip geçmediğini gösterir.
• WebRTC koruması siz açana kadar kapalıdır; tek tıkla açın: bağlıyken WebRTC proxy'yi atlayıp gerçek IP'nizi gösteremez.

■ BENİM PROXY'LERİM
• Elinizdeki proxy'leri içe aktarın (kullanıcı adı/şifreli HTTP proxy'ler dahil).
• Ücretli bir sağlayıcının liste adresini ekleyin: liste saatte bir güncellenir, yeni proxy'ler eklenir, listeden çıkanlar kaldırılır.
• Benim proxy'lerim ve favoriler toplu silmede korunur; listeyi metin dosyasına kaydedin.

■ ÜLKE, ŞEHİR VE BAYRAK
• Her proxy'nin ülkesi indirildiği anda bayrağıyla görünür (çevrimdışı veritabanı); çalışanların şehri ve servis sağlayıcısı da gösterilir.
• Ülkeye, türe ve açtığı siteye göre filtreleyin; yanıt süresine göre sıralayın.

■ TÜM TARAYICILARINIZDA AYNI LİSTE
• Chrome senkronu: kurulum gerektirmez, varsayılan olarak açıktır; Ayarlar'dan kapatabilirsiniz.
• Google Drive: "Google ile bağlan" deyin; liste Drive'ınızda yalnızca eklentinin erişebildiği gizli bir klasörde tutulur — Chrome, Edge, Brave… hepsinde aynı liste.
• Kendi proxy'lerinizin kullanıcı adı ve şifreleri ile Benim proxy'lerim liste adresleriniz yalnızca siz açarsanız senkronlanır.

■ DİĞER
• Türkçe ve İngilizce arayüz (tarayıcı diline göre otomatik).
• Görmek istemediğiniz proxy'leri tek tıkla Ölülere taşıyın; listeleri panoya kopyalayın (kullanıcı adı ve şifreler kopyalanmaz).
• Reklam yok, izleme yok, hesap gerekmez. Açık kaynak (GPL-3.0): https://github.com/Halil-KAPLAN/ProxyScout

⚠ ÖNEMLİ: Ücretsiz/açık proxy'ler üçüncü kişilerce işletilir ve güvenilir değildir. Bağlıyken şifrelenmemiş (http://) trafiğinizi görebilir veya değiştirebilirler; HTTPS sitelerin içeriği şifreli kalır. Şifre girdiğiniz ya da hassas işlem yaptığınız sitelerde ücretsiz proxy kullanmayın.
```

---

## English

### Short description (≤ 132 characters — comes from the manifest)

> Downloads free proxy lists, tests them over HTTP and HTTPS and routes your browser through a working proxy in one click.

### Detailed description

```
ProxyScout downloads free proxy lists from dozens of sources, really tests every proxy and shows you only the ones that work. Click a proxy and your browser traffic goes through it. One click to turn it off and go back to a direct connection.

■ KEEPS ONLY THE PROXIES THAT REALLY WORK
• 21 built-in sources (ProxyScrape, free-proxy-list.net, Spys.me, monosans, TheSpeedX…) — pick HTTP / SOCKS4 / SOCKS5 per source and add your own list URLs.
• Every proxy is tested over HTTP, then with two separate HTTPS connections and a page-load test. Proxies that can load a tiny test page but fail on real websites are filtered out; only proxies that work on HTTPS sites count as working.
• Hundreds of proxies are tested in parallel; the proxy you pick is verified again when you connect.

■ CLEAR GROUPS
• Elite + HTTPS · HTTPS (not elite) · HTTPS not tested — each working proxy in exactly one group.
• Elite: neither your IP nor the fact that you use a proxy is revealed. Transparent proxies leak your real IP (clearly marked).
• Proxies that cannot open HTTPS sites are listed under "HTTP only", dead ones separately; clean them up in one click.

■ SITE TEST
• The sites you pick — YouTube, Discord, Google, Instagram, X and more — are tried through the best working proxies; the list shows which sites opened through each proxy and how fast.
• Turn built-in sites on or off or add your own; the "Opens YouTube" filter shows only the proxies that open that site.

■ ONE-CLICK CONNECT
• Connect from the popup or by double-clicking in the manager; one switch turns it on and off.
• The toolbar icon shows the state: green connected, amber connecting, red not responding, grey off.
• The ⚡ button in the popup connects to the fastest proxy in the list; pick a country first if you like.
• Alt+Shift+P turns the proxy on or off from anywhere (you can change the shortcut).
• Auto switch: if the connected proxy dies, ProxyScout switches to the best working one.
• Local network addresses and domains you choose bypass the proxy.
• Optionally send only the sites you choose (e.g. youtube.com) through the proxy; everything else goes direct.
• Private windows go through the proxy only if you allow the extension in Incognito / private windows; the extension warns you while it is not allowed.

■ PRIVACY CHECK
• "Show my IP" shows on one screen your exit IP and its country, whether WebRTC reveals your real IP, and whether DNS goes through the proxy.
• WebRTC protection is off until you turn it on; turn it on in one click: while connected, WebRTC cannot go around the proxy and reveal your real IP.

■ MY PROXIES
• Import the proxies you have (including HTTP proxies with username/password).
• Add a paid provider's list address: the list is updated every hour, new proxies are added and removed ones are dropped.
• My proxies and favorites are kept when you bulk-delete; save the list to a text file.

■ COUNTRY, CITY AND FLAGS
• Every proxy shows its country flag as soon as it is downloaded (offline database); working ones also show city and ISP.
• Filter by country, type and the sites a proxy opens; sort by response time.

■ THE SAME LIST IN ALL YOUR BROWSERS
• Chrome sync: no setup needed, on by default; you can turn it off in Settings.
• Google Drive: click "Sign in with Google"; the list is kept in a hidden app folder in your Drive that only the extension can access — the same list in Chrome, Edge, Brave…
• Usernames and passwords of your own proxies and the addresses of your My proxies lists are synced only if you turn that on.

■ MORE
• English and Turkish interface (follows your browser language).
• Move proxies you don't want to see to Dead in one click; copy lists to the clipboard (usernames and passwords are left out).
• No ads, no tracking, no account required. Open source (GPL-3.0): https://github.com/Halil-KAPLAN/ProxyScout

⚠ IMPORTANT: Free/public proxies are run by third parties and are not trustworthy. While connected they can see or modify unencrypted (http://) traffic; the content of HTTPS sites stays encrypted. Do not use free proxies for logins or sensitive tasks.
```

---

## İnceleme formu / Review form answers

### Tek amaç / Single purpose

> ProxyScout finds working free proxy servers (downloads public proxy lists, tests them) and lets the user route the browser's traffic through a selected proxy, or turn the proxy off.

### İzin gerekçeleri / Permission justifications

| İzin / Permission | Gerekçe / Justification |
| --- | --- |
| `proxy` | Core feature: applies the user-selected proxy to the browser (PAC script) and turns it off again. Also used to route individual test requests to the proxy being tested. |
| `storage`, `unlimitedStorage` | Stores the proxy list (thousands of entries), test results, favorites and settings locally. Browser sync (on by default, can be turned off in Settings) keeps a summary of the list, source choices and settings in `chrome.storage.sync`. |
| `alarms` | Periodically checks whether the connected proxy still works (auto switch), refreshes the list addresses the user added as "My proxies" once an hour, runs the optional periodic re-test and schedules sync. |
| `webRequest`, `webRequestAuthProvider` | Supplies the username/password of private HTTP proxies the user adds when the proxy asks for authentication (`onAuthRequired`). Only proxies in the user's list are answered: with their stored credentials, or, for a listed proxy that has none, by cancelling the challenge so that no login prompt opens during tests. A challenge from any other proxy is left to the browser. While a proxy is on or a test runs, `onHeadersReceived` and `onErrorOccurred` are listened to for the hosts of the extension's own test requests only, to tell a proxy that asks for a Windows sign-in from one that does not answer. The content of requests is not read, logged or modified. |
| `declarativeNetRequestWithHostAccess` | Protects the user's Windows account. A proxy can answer with `Proxy-Authenticate: NTLM` or `Negotiate`; the browser then sends it the Windows account name and a response computed from the password, without asking the user. One dynamic rule blocks exactly these answers. It exists only while the extension's own proxy setting is in force (a proxy is on or a test runs) and is removed afterwards, so a company's own proxy keeps working. No other request is blocked, redirected or changed, and the extension does not learn which requests the rule matched. |
| `privacy` (optional) | Requested only when the user turns on WebRTC protection (Settings → Connection, or the privacy check). While the proxy is on, sets `privacy.network.webRTCIPHandlingPolicy` to `disable_non_proxied_udp` (Firefox: `proxy_only`) so WebRTC cannot reveal the user's real IP by going around the selected proxy; the setting is cleared when the proxy is turned off. No other privacy setting is read or changed. |
| `identity` | Optional Google Drive sync: `launchWebAuthFlow` to let the user sign in with Google (scope: `drive.appdata` + email). |
| Host permission `<all_urls>` | Downloads proxy lists from any list website the user enables or adds, and sends test requests through the proxies (test endpoints: httpbin.org, Cloudflare, ip-api.com, ipify, icanhazip, ifconfig.me, www.wikipedia.org; with the site test, which is on by default and can be turned off, the sites listed in Settings). On Chrome, Edge and Opera the site test also reads the addresses of the open tabs (`tabs.query`; used on the device only, not stored) to leave a listed site that is open in a tab out of the run. The extension does not inject scripts into or read the content of web pages. |

### Uzaktan kod / Remote code

> No. All code is included in the package. The PAC script is generated locally by the extension.

### Veri kullanımı / Data usage (Chrome Web Store → Privacy practices)

İşaretlenecekler / Check:
- **Authentication information** — usernames/passwords of private proxies the user adds and the addresses of "My proxies" lists (stored locally; written to the user's own browser sync storage or Google Drive app folder only if the user also turns on credential sync, which is off on new installs).
- **Personally identifiable information** — only the e-mail address of the Google account, shown as "Connected as …", when the user turns on Google Drive sync.
- **Location** — only if the form names "IP address" among its examples: the user's IP address is stored locally to recognise proxies that reveal it, and sent to ip-api.com for the country/city shown in "Show my IP".

Hepsini onaylayın / Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

### Edge — açıklamada değişen satır / Description line that differs

```
• Tarayıcı senkronu: kurulum gerektirmez (tarayıcıya giriş yaptığınız hesapla eşitlenir), varsayılan olarak açıktır; Ayarlar'dan kapatabilirsiniz.
• Browser sync: no setup needed (syncs through the account you are signed in to the browser with), on by default; you can turn it off in Settings.
```

### Edge — sertifikasyon notu / Notes for certification

```
No account or login is needed. To test: open the extension popup → "Download & test" (takes 1–3 minutes), then click any proxy in the "Elite+HTTPS" tab to connect; use the switch at the top to turn it off. The full manager opens with the "Manager" button. Google Drive sync (Settings → Sync → Sign in with Google) is optional. Source code: https://github.com/Halil-KAPLAN/ProxyScout
```

---

## Firefox Add-ons (addons.mozilla.org)

Paket / Package: `dist/proxyscout-firefox-<sürüm>.zip` (`npm run build`). Mağaza açıklaması yukarıdaki
TR/EN ayrıntılı açıklamalardır; yalnızca aşağıdaki satırlar değişir.
The detailed descriptions above are used; only the lines below differ.

```
• Kullanıcı adı/şifreli özel HTTP ve SOCKS5 proxy'ler desteklenir.   ("İsterseniz yalnızca seçtiğiniz siteler…" satırından sonra eklenir)
• Elinizdeki proxy'leri içe aktarın.
• Firefox senkronu: kurulum gerektirmez (Mozilla hesabınızla çalışır), varsayılan olarak açıktır; Ayarlar'dan kapatabilirsiniz.
• Google Drive: … — Firefox, Chrome, Edge, Brave… hepsinde aynı liste.

• Private HTTP and SOCKS5 proxies with username/password are supported.   (added after "Optionally send only the sites you choose…")
• Import the proxies you have.
• Firefox sync: no setup needed (uses your Mozilla account), on by default; you can turn it off in Settings.
• Google Drive: … — the same list in Firefox, Chrome, Edge, Brave…
```

- **Ad / Name:** ProxyScout — Proxy Finder & Switcher (manifestten / from the manifest)
- **Özet / Summary (≤ 250):** manifestteki kısa açıklama / the manifest short description
- **Kategori / Categories:** Privacy & Security
- **Etiketler / Tags:** proxy, socks5, privacy, network
- **Lisans / License:** GNU General Public License v3.0
- **Ana sayfa / Homepage:** https://halil-kaplan.github.io/proxyscout/
- **Destek / Support site:** https://github.com/Halil-KAPLAN/ProxyScout/issues
- **Gizlilik politikası / Privacy policy:** https://halil-kaplan.github.io/proxyscout/privacy.html
- **Kaynak kodu gerekli mi? / Source code required?** Hayır / No — the code is not minified, bundled or
  transpiled; the package contains the original files.
- **Veri toplama / Data collection (manifest):** required `none`, optional `authenticationInfo`
  (usernames/passwords of user-added private proxies and the addresses of "My proxies" lists, written
  to sync only if the user turns on credential sync and grants it).

### Firefox — inceleme notu / Notes to reviewer

```
No account or login is needed. To test: open the toolbar popup → "Download & test" (1–3 minutes while public proxy lists are downloaded and tested), then click any proxy in the "Elite+HTTPS" tab to connect; the toolbar icon turns green and browser traffic goes through that proxy. The switch at the top turns it off. The full manager opens with the "Manager" button.

Why Manifest V2: the extension routes traffic with proxy.onRequest. A persistent background page guarantees the listener is always active, so traffic can never bypass the selected proxy (and leak the user's real IP) while a non-persistent background is suspended. For the same reason an update is installed only once no proxy is connected (runtime.onUpdateAvailable): Firefox drops the listener while it restarts an add-on. The same source code is published as Manifest V3 for Chrome/Edge; the Firefox manifest is generated by tools/build-zip.mjs.

lib/firefox-shim.js maps chrome.* to the promise-based browser.* (the code uses await chrome.* everywhere).

Network requests: proxy list sites chosen by the user, httpbin.org and *.cloudflareaccess.com (proxy tests, repeated every few minutes for the connected proxy; *.cloudflareaccess.com also shows the exit IP when the addresses of the connection check do not go through the proxy; httpbin.org is also asked directly for the user's real IP at the start of a test and in the privacy check, and to see that the test server is reachable), ip-api.com (country/city of working proxies and of the exit IP, asked directly; also the fallback for the real-IP lookup), api.ipify.org/icanhazip.com and, as fallbacks, httpbin.org/ifconfig.me ("Show my IP" and the connection check), www.wikipedia.org (connection check: the proxy must open a real site), the sites of the site test (Settings → Site test, by default YouTube, Discord, Google, Instagram and X; requested through the proxies being tested and the proxy the user connects to), stun.l.google.com (only when the user runs the privacy check, to see whether WebRTC reveals the real IP), list addresses the user adds as "My proxies" sources (refreshed hourly; the list is requested directly, not through the connected proxy, and its redirect is not followed while a proxy is connected), and Google OAuth/Drive only if the user turns on Drive sync. Test requests carry a signature that is valid for about a minute; the signing key never leaves the device.

webRequest: onAuthRequired supplies the username/password of the proxies the user added. Once a proxy or a test has been used, onHeadersReceived (blocking) looks at the status code of answers and at the Proxy-Authenticate header of a proxy's 407 answer, nothing else: a request that is refused with 407 more than four times in a row is cancelled (Firefox can repeat a rejected password without end), and so is one that a proxy in the user's list answers by asking for a Windows sign-in (NTLM/Negotiate), because Firefox would send the user's Windows account name and password response to it without asking. For such an answer webRequest.getSecurityInfo is asked whether the connection was already secure: that tells the answer of the proxy from the same answer sent by a website.

Optional "privacy" permission: requested only when the user turns on WebRTC protection; while the proxy is on, privacy.network.webRTCIPHandlingPolicy is set to "proxy_only" and cleared again when the proxy is turned off ("disable_non_proxied_udp", which the Chrome package uses, is not enough in Firefox: an empty frame in a page, or a tab opened before the connection, still sends UDP directly). No remote code, no analytics; extension pages run under a content security policy with script-src 'self'.

Data collection: required "none"; optional "authenticationInfo" is requested only for credential sync, which the user has to turn on (it is off on new installs) — without the permission, usernames, passwords and "My proxies" list addresses are never written to sync, and neither are the proxies those lists download (favorites excepted).

Source code: https://github.com/Halil-KAPLAN/ProxyScout (GPL-3.0)
```
