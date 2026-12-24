# ProxyScout — Gizlilik Politikası / Privacy Policy

_Son güncelleme / Last updated: 24.12.2026_

## Türkçe

ProxyScout, ücretsiz proxy listelerini indirip test eden ve tarayıcı trafiğini kullanıcının seçtiği
proxy'ye yönlendiren bir tarayıcı eklentisidir. Geliştiricinin hiçbir sunucusu yoktur; eklenti
**hiçbir kişisel veriyi geliştiriciye göndermez, satmaz veya paylaşmaz**, reklam ya da analiz
(izleme) aracı içermez.

**Cihazınızda saklananlar** (`chrome.storage.local`): proxy listesi ve test sonuçları, favoriler,
eklediğiniz proxy'ler (kullanıcı adı/şifre dahil), kaynak seçimleri, ayarlar, son belirlenen gerçek IP
adresiniz (onu sızdıran proxy'leri tanımak için), başarılı bağlantı sayısı ve ilk bağlantının tarihi
(bir kez gösterilen değerlendirme notu için; hiçbir yere gönderilmez), senkron kayıtları (bu kurulumun
rastgele kimliği, zaman damgaları, bağlı Google hesabının e-posta adresi) ve test isteklerini imzalayan
anahtar (cihazınızdan çıkmaz).

**Eklentinin bağlandığı üçüncü taraflar** (yalnızca işlevin gerektirdiği ölçüde):

| Hizmet | Amaç | Gönderilen |
| --- | --- | --- |
| Proxy listesi siteleri (Kaynaklar ekranındaki adresler) | Liste indirme: siz başlattığınızda; "Benim proxy'lerim" listeleri ayrıca saatte bir | Standart HTTP isteği, çerezsiz. Bağlıyken aktif proxy üzerinden gider; "Benim proxy'lerim" liste adreslerinin alan adları **doğrudan, kendi IP'nizden** istenir (Chrome, Edge ve Opera'da, böyle bir indirme sürerken tarayıcının o alan adına yaptığı her istek için geçerlidir) |
| httpbin.org (test adresi Ayarlar'dan değiştirilebilir; gerçek IP sorgusu her zaman httpbin.org'a gider) | Proxy'nin çalışıp çalışmadığını ve gizlilik düzeyini test etme (bağlı proxy için birkaç dakikada bir yinelenir); gerçek IP'nizi öğrenme (her testin başında ve gizlilik kontrolünde) ve test sunucusuna ulaşılabildiğini denetleme (testin başında; test sürerken ya da bağlı proxy denetlenirken, bir proxy başarısız olduğunda ve sunucunun yanıt verdiğini gösteren başka bir şey yoksa, saniyede en çok bir kez) | Test isteği test edilen proxy üzerinden; gerçek IP sorgusu ve ulaşılabilirlik denetimi **doğrudan, kendi IP'nizden** (bu denetim ayrıca listenizdeki en çok üç başka çalışan proxy üzerinden de yapılır). Bu istekler şifresizdir (http://) |
| Cloudflare (`*.cloudflareaccess.com`) | HTTPS ve sayfa yükü testi; bağlı proxy'nin HTTPS taşıdığını denetleme (birkaç dakikada bir); bağlantıyı doğrularken ve "IP'mi göster"de, alttaki adresler proxy'den geçmiyorsa (yalnızca seçtiğiniz siteler proxy'den geçiyorsa ya da adres atlama listesindeyse) çıkış IP'sini okuma | Test isteği (test edilen ya da bağlı proxy üzerinden; ağın çalıştığını anlamak için listenizdeki en çok üç başka çalışan proxy üzerinden de) |
| ip-api.com | Çalışan proxy'lerin ve "IP'mi göster"de ya da bağlanınca görülen çıkış IP'sinin ülke/şehir bilgisi; httpbin.org yanıt vermezse gerçek IP sorgusu | İlgili IP adresleri. İstek şifresizdir (http://) ve **doğrudan, kendi IP'nizden** gider |
| api.ipify.org, icanhazip.com; yanıt vermezlerse httpbin.org ve ifconfig.me | "IP'mi göster" ve bağlantıyı doğrulama | Standart HTTP isteği (bağlıyken proxy üzerinden) |
| www.wikipedia.org | Proxy'nin gerçek bir siteyi açabildiğini doğrulama: bağlanırken ve bağlı proxy HTTPS denetimini geçemediği sürece her denetimde | Standart HTTP isteği (proxy üzerinden) |
| Site testi siteleri (Ayarlar → Site testi; varsayılan: YouTube, Discord, Google, Instagram, X) | Sitelerin proxy üzerinden açılıp açılmadığını ölçme | Standart HTTP isteği, çerezsiz (test edilen proxy'ler ve bağlandığınız proxy üzerinden) |
| Google STUN sunucusu (`stun.l.google.com`) | Yalnızca "IP'mi göster" → gizlilik kontrolünde: WebRTC'nin gerçek IP'nizi gösterip göstermediğini anlamak | Standart WebRTC/STUN isteği (her web sayfasının yapabildiği gibi) |
| Seçtiğiniz proxy sunucusu | Siz bağlandığınızda tarayıcı trafiğiniz bu sunucudan geçer (gizli pencereler yalnızca eklentiye orada izin verdiyseniz) | Gezinme trafiği; kullanıcı adı/şifresiyle eklediğiniz bir proxy bunları istediğinde bu bilgiler |
| Tarayıcınızın hesabı: Google (Chrome), Microsoft (Edge), Mozilla (Firefox) | Tarayıcı senkronu (varsayılan olarak açık) | Aşağıya bakın |
| Google Drive (yalnızca bağlarsanız) | Listeyi tarayıcılarınız arasında taşımak | Aşağıya bakın |

Test istekleri kurulumunuzu tanıtan bir kimlik taşımaz: yalnızca yaklaşık bir dakika geçerli bir imza
taşırlar ve imzalama anahtarı cihazınızdan çıkmaz. Yalnızca seçtiğiniz siteleri proxy'den
geçiriyorsanız eklentinin kendi istekleri de aynı kurala uyar: listenizde olmayan adreslere gidenler
(liste indirme, Google Drive senkronu gibi) doğrudan gider. Chrome, Edge ve Opera'da site testi, açık
olan siteleri atlamak için açık sekmelerinizin adreslerine bakar; bu bilgi cihazınızdan çıkmaz ve
saklanmaz. Chrome, Edge ve Opera'da site testi sürerken, test başladığında bir sekmede açık olmayan
listedeki bir siteye giden kendi istekleriniz de test edilen proxy üzerinden geçebilir; Firefox'ta
yalnızca eklentinin kendi istekleri geçer. Ayrıntı: README → Sınırlamalar.

**Windows oturumu isteyen proxy'ler:** Bir proxy, kullanıcı adı ve şifre yerine Windows oturumunuzu
(NTLM ya da Negotiate) isteyebilir. Windows'ta tarayıcılar buna size sormadan kendiliğinden yanıt
verir: proxy, Windows hesap adınızı ve şifrenizden hesaplanan bir yanıt alır (şifrenin kendisini değil;
zayıf bir şifre bu yanıttan tahmin edilebilir). Eklenti bu yanıtı testlerde ve sayfalarda engeller:
Firefox'ta kendisi keser; Chrome, Edge ve Opera'da (Chromium 128 ve sonrası) yalnızca proxy açıkken ya da test
sürerken var olan bir tarayıcı kuralıyla engeller. Kural yalnızca proxy'nin yanıt başlığına bakar;
eklenti hangi siteleri açtığınızı bu yolla öğrenmez. Bağlı olduğunuz proxy bu yanıtı yine de tarayıcının
ya da başka bir eklentinin kendi yaptığı bir istekten alabilir; bunu tümüyle kapatan ayarlar README →
Sınırlamalar'da yazar.

**WebRTC koruması (isteğe bağlı):** Siz açana kadar kapalıdır; kapalıyken siteler, bağlı olsanız bile
WebRTC ile gerçek IP'nizi görebilir (bağlıyken popup ve yönetici bunu hatırlatır). Açarsanız eklenti
tarayıcının isteğe bağlı "privacy" iznini ister ve yalnızca proxy açıkken tarayıcının WebRTC ayarını
"proxy'siz UDP'yi kapat" (Firefox'ta "yalnızca proxy üzerinden") olarak değiştirir; proxy kapanınca
ayar eski haline döner. Bu izin başka hiçbir veriye erişmek için kullanılmaz.

**Senkronizasyon:**
- _Tarayıcı senkronu_ **varsayılan olarak açıktır**; Ayarlar → Senkronizasyon'dan kapatabilirsiniz.
  Özet (çalışan proxy'ler, favoriler ve yıldızını kaldırdıklarınız, kendi proxy'leriniz, kaynak
  seçimleri — "Benim proxy'lerim" açılmadan eklediğiniz listelerin adı ve adresi dahil —, ayarlar)
  tarayıcıya giriş yaptığınız hesabın senkron alanında (`chrome.storage.sync`) saklanır: Chrome'da Google hesabınız,
  Edge'de Microsoft hesabınız, Firefox'ta Mozilla hesabınız (Firefox Sync). Tarayıcı bu veriyi yalnızca
  hesabınıza giriş yaptıysanız ve kendi senkronu açıksa hesabınıza yükler. Opera'da ve Android için
  Firefox'ta tarayıcı senkronu yoktur. Özet, onu yazan kurulumun rastgele bir kimliğini de taşır
  (tarayıcı kendi kopyasını başkasınınkinden ayırabilsin diye); ayrıca o kurulumun daha önce aldığı
  diğer kurulumlarınızın rastgele kimliklerini ve aldığı kopyaların zamanını da taşır (iki tarayıcı
  aynı anda yazdığında birinin değişikliği kaybolmasın diye). Şifre ya da liste adresi dışarıda
  bırakıldıysa özet bunu da belirtir (bilgilerin kendisi yazılmaz). Senkronu kapattığınızda senkron
  alanındaki kopya silinir; senkronu hâlâ açık olan başka bir tarayıcınız kendi kopyasını yeniden yazar.
- _Kullanıcı adları, şifreler ve liste adresleri_: Kendi eklediğiniz proxy'lerin kullanıcı adı/şifresi
  ve "Benim proxy'lerim" liste adresleri (adres, sağlayıcınızın erişim anahtarını içerebilir) yalnızca
  kimlik bilgisi senkronunu da açarsanız senkrona yazılır; kapalıyken bu listelerin indirdiği proxy'ler
  de (favorileriniz dışında) yazılmaz. Bu seçenek cihaza özeldir ve yeni
  kurulumlarda kapalıdır; bu sürümden önce senkrona yazmış kurulumlarda açık kalır ve Ayarlar'dan
  kapatılabilir. Kapattığınızda bu bilgiler tarayıcının yazdığı bir sonraki kopyaya girmez; daha önce
  almış olan tarayıcılarda kalır. Firefox ayrıca isteğe bağlı "kimlik doğrulama bilgisi" veri iznini
  ister; izin vermezseniz bu bilgiler yalnızca bu cihazda kalır, izni sonradan geri alırsanız kopya
  onlarsız yeniden yazılır. Şifresi dışarıda bırakılan bir proxy'nin kaydı, şifre gerektiğini belirtir.
- _Google Drive_ (isteğe bağlı): "Google ile bağlan" derseniz aynı özet, Google Drive'ınızda yalnızca bu
  eklentinin erişebildiği gizli uygulama klasöründe (`drive.appdata`) tek bir dosya olarak tutulur.
  Eklenti yalnızca bu klasöre ve hesabınızın e-posta adresine (hangi hesapla bağlı olduğunuzu
  göstermek için) erişir; Drive'daki diğer dosyalarınızı göremez. Erişim anahtarı yalnızca tarayıcı
  oturumu boyunca bellekte tutulur. "Bağlantıyı kaldır" dosyayı siler ve Google'dan izni geri almasını
  ister (dosya silinemezse, ör. çevrimdışıyken, kayıtta belirtilir; tarayıcı bu iş bitmeden kapanırsa
  sonraki açılışta, gerekirse erişim bir kez sessizce yenilenerek tamamlanır); izni
  <https://myaccount.google.com/permissions> adresinden de kaldırabilirsiniz. Tarayıcı senkronu da
  açıksa bu tarayıcı, birinden aldığı değişikliği ötekindeki özete de yazar.
- Google kullanıcı verilerinin kullanımı [Google API Hizmetleri Kullanıcı Verileri Politikası](https://developers.google.com/terms/api-services-user-data-policy)'na,
  Sınırlı Kullanım (Limited Use) koşulları dahil, uygundur: veriler yalnızca senkronizasyon için
  kullanılır, aktarılmaz, reklam için kullanılmaz ve insanlar tarafından okunmaz.

**Önemli uyarı:** Ücretsiz/açık proxy'ler üçüncü kişilerce işletilir. Bir proxy'ye bağlandığınızda
şifrelenmemiş (http://) trafiğinizi görebilir veya değiştirebilir; HTTPS sitelerin içeriği şifreli
kalır ancak hangi sitelere bağlandığınızı görebilir. Hassas işlemler için ücretsiz proxy kullanmayın.

**Veri silme:** Eklentiyi kaldırmak yerel verileri siler. Senkron kopyalarını silmek için eklentiyi
kaldırmadan önce Ayarlar → Senkronizasyon'dan tarayıcı senkronunu kapatın (tarayıcının senkron
alanındaki kopya silinir) ve Google Drive bağlantısını kaldırın (Drive'daki dosya silinir). Bunu
senkron kullanan her tarayıcınızda yapın: senkronu açık kalan bir tarayıcı kendi kopyasını yeniden
yazar.

**İletişim:** <https://github.com/Halil-KAPLAN/ProxyScout/issues>

## English

ProxyScout is a browser extension that downloads free proxy lists, tests them and routes browser
traffic through the proxy the user selects. The developer runs no servers; the extension **does not
send, sell or share any personal data with the developer** and contains no ads or analytics.

**Stored on your device** (`chrome.storage.local`): the proxy list and test results, favorites, proxies
you add (including username/password), source choices, settings, your real IP address as last detected
(to recognise proxies that reveal it), the number of successful connections and the date of the first
one (for a one-time hint to rate the extension; never sent anywhere), sync bookkeeping (a random ID of
this installation, timestamps, the e-mail address of the connected Google account) and the key that
signs test requests (it never leaves your device).

**Third parties contacted** (only as needed for the features):

| Service | Purpose | What is sent |
| --- | --- | --- |
| Proxy list websites (the addresses on the Sources screen) | Downloading lists: when you start a download; your "My proxies" lists also once an hour | A standard HTTP request without cookies. While connected it goes through the active proxy; the hosts of your "My proxies" list addresses are requested **directly, from your own IP** (on Chrome, Edge and Opera, while such a list is being downloaded this applies to every request the browser makes to that host) |
| httpbin.org (the test address can be changed in Settings; the real-IP lookup always goes to httpbin.org) | Testing whether a proxy works and how anonymous it is (repeated every few minutes for the connected proxy); learning your real IP (at the start of every test and in the privacy check) and checking that the test server can be reached (at the start of a test; while a test runs or the connected proxy is checked, whenever a proxy fails and nothing else shows that the server answers, at most once a second) | The test request goes through the proxy being tested; the real-IP lookup and the reachability check go **directly, from your own IP** (that check is also made through up to three other working proxies in your list). These requests are unencrypted (http://) |
| Cloudflare (`*.cloudflareaccess.com`) | HTTPS and page-load test; checking that the connected proxy carries HTTPS (every few minutes); reading the exit IP when verifying a connection and for "Show my IP" if the addresses below do not go through the proxy (only chosen sites go through it, or the address is in the bypass list) | Test request (through the proxy being tested or the connected one; to see whether the network works, also through up to three other working proxies in your list) |
| ip-api.com | Country/city of working proxies and of the exit IP seen in "Show my IP" or after connecting; real-IP lookup if httpbin.org does not answer | The IP addresses concerned. The request is unencrypted (http://) and goes **directly, from your own IP** |
| api.ipify.org, icanhazip.com; if they do not answer, httpbin.org and ifconfig.me | "Show my IP" and connection check | A standard HTTP request (through the proxy while connected) |
| www.wikipedia.org | Checking that the proxy can open a real site: when you connect, and at every check while the connected proxy fails its HTTPS check | A standard HTTP request (through the proxy) |
| Site-test sites (Settings → Site test; by default YouTube, Discord, Google, Instagram, X) | Measuring whether the sites open through a proxy | A standard HTTP request without cookies (through the proxies being tested and the proxy you connect to) |
| Google's STUN server (`stun.l.google.com`) | Only in the privacy check under "Show my IP": to see whether WebRTC reveals your real IP | A standard WebRTC/STUN request (as any web page can make) |
| The proxy server you choose | While you are connected your browser traffic goes through it (private windows only if you allowed the extension there) | Browsing traffic; for a proxy you added with a username/password, those credentials when the proxy asks for them |
| Your browser account: Google (Chrome), Microsoft (Edge), Mozilla (Firefox) | Browser sync (on by default) | See below |
| Google Drive (only if you connect it) | Carrying the list between your browsers | See below |

Test requests carry no identifier of your installation: only a signature that is valid for about a
minute, and the signing key never leaves your device. If you send only chosen sites through the proxy,
the extension's own requests follow the same rule: those to addresses outside your list (list
downloads or Google Drive sync, for example) go directly. On Chrome, Edge and Opera the site test looks
at the addresses of your open tabs to skip sites you have open; this information does not leave your
device and is not stored. On Chrome, Edge and Opera, while the site test runs, requests of your own to
a listed site that was not open in a tab when the test started can also pass through the proxy being
tested; in Firefox only the extension's own requests do. Details: README → Limitations.

**Proxies that ask for a Windows sign-in:** instead of a user name and password, a proxy can ask
for your Windows sign-in (NTLM or Negotiate). On Windows, browsers answer by themselves, without
asking you: the proxy receives your Windows account name and an answer computed from your password
(not the password itself; a weak one can be guessed from it). The extension prevents that answer in
tests and on pages: in Firefox it cancels it; in Chrome, Edge and Opera (from Chromium 128 on) it uses a browser
rule that exists only while a proxy is on or a test runs. The rule looks only at the header of the
proxy's answer; the extension does not learn from it which sites you open. The proxy you are connected
to can still get that answer from a request the browser or another extension makes for itself; README →
Limitations names the settings that switch it off completely.

**WebRTC protection (optional):** It is off until you turn it on; while it is off, websites can see your
real IP through WebRTC even while you are connected (the popup and the manager then remind you). If
you turn it on, the extension asks for the browser's optional "privacy" permission and, only while the
proxy is on, sets the browser's WebRTC policy to "disable non-proxied UDP" (in Firefox to "proxy
only"); the setting is restored when the proxy is turned off. The permission is not used to access any
other data.

**Sync:**
- _Browser sync_ is **on by default**; you can turn it off in Settings → Sync. A summary (working
  proxies, favorites and those whose star you removed, your proxies, source choices including the
  name and address of lists you added without "My proxies", settings) is stored in the sync storage
  (`chrome.storage.sync`) of the account you are signed in to the browser with: your Google account in
  Chrome, your Microsoft account in Edge, your Mozilla account in Firefox (Firefox Sync). The browser
  uploads it only if you are signed in and the browser's own sync is on. Opera and Firefox for Android
  have no browser sync. The summary also carries a random ID of the installation that wrote it (so
  that a browser can tell its own copy from another's), and the random IDs of your other installations
  whose copies it has already taken in, with the time of each copy (so that a change is not lost when
  two browsers write at the same moment). If passwords or list addresses were left out, the summary
  says so (the information itself is not written). Turning sync off deletes the copy in the sync
  storage; another browser of yours that still has sync on writes its own copy again.
- _Usernames, passwords and list addresses_: the usernames/passwords of proxies you added and the
  addresses of your "My proxies" lists (an address can contain your provider's access key) are written
  to sync only if you also turn on credential sync; while it is off, the proxies those lists download
  are left out as well (except your favorites). That option is set per device and is off on new
  installs; installs that had already written a synced copy before this version keep it on and can
  turn it off in Settings. After you turn it off, this information is left out of the next copy the
  browser writes; browsers that already received it keep it. Firefox additionally asks for its
  optional "authentication information" data permission; without it this information stays on this
  device, and if you withdraw it later the copy is written again without it. The entry of a proxy
  whose password was left out says that it needs one.
- _Google Drive_ (optional): if you choose "Sign in with Google", the same summary is stored as one
  file in a hidden app folder in your Google Drive that only this extension can access
  (`drive.appdata`). The extension accesses only that folder and your account e-mail (to show which
  account is connected) and cannot see your other Drive files. The access token is kept in memory for
  the browser session only. "Disconnect" deletes the file and asks Google to revoke the access (if
  the file cannot be deleted, for example while offline, the log says so; if the browser closes before
  this is done, it is finished at the next start, renewing the access silently once if needed); you can
  also revoke access at <https://myaccount.google.com/permissions>. If browser sync is on as well, this
  browser writes what it takes from one of the two to the summary in the other one too.
- Use of Google user data complies with the
  [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
  including the Limited Use requirements: the data is used only for sync, is not transferred, is not
  used for advertising and is not read by humans.

**Important:** Free/public proxies are operated by third parties. While connected, a proxy can see or
modify unencrypted (http://) traffic; the content of HTTPS sites stays encrypted, but the proxy can see
which sites you connect to. Do not use free proxies for sensitive tasks.

**Deleting data:** Uninstalling the extension removes local data. To delete the synced copies, before
uninstalling turn off browser sync in Settings → Sync (this deletes the copy in the browser's sync
storage) and disconnect Google Drive (this deletes the file in Drive). Do this in every browser of
yours that syncs: a browser that still has sync on writes its own copy again.

**Contact:** <https://github.com/Halil-KAPLAN/ProxyScout/issues>
