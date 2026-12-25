# ProxyScout — Proxy Bulucu ve Değiştirici

[![Release](https://github.com/Halil-KAPLAN/ProxyScout/actions/workflows/release.yml/badge.svg)](https://github.com/Halil-KAPLAN/ProxyScout/actions/workflows/release.yml)
[![Sürüm](https://img.shields.io/github/v/release/Halil-KAPLAN/ProxyScout)](https://github.com/Halil-KAPLAN/ProxyScout/releases/latest)
[![Lisans: GPL-3.0](https://img.shields.io/badge/lisans-GPL--3.0-blue.svg)](LICENSE)

[English](README.md) · **Türkçe**

Chrome, Edge, Firefox ve Opera (ve Brave, Vivaldi gibi diğer Chromium tarayıcılar) için proxy bulucu ve
değiştirici. ProxyScout ücretsiz proxy listelerini onlarca kaynaktan indirir, her proxy'yi HTTP ve HTTPS
üzerinden gerçekten test eder ve çalışanları gizlilik düzeyine göre ayırır. Bir proxy'ye tıklayınca
tarayıcı trafiği o proxy üzerinden geçer (gizli pencereler yalnızca eklentiye orada izin verirseniz);
tek anahtarla kapatılır.

## Kurulum

| Tarayıcı | Mağaza |
| --- | --- |
| Chrome, Brave, Vivaldi | [![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/dldogmkmofnbapihicpkholeldcipmik) |
| Microsoft Edge | [![Microsoft Edge Add-ons](https://img.shields.io/badge/Edge_Add--ons-0078D7?style=for-the-badge&logo=data%3Aimage%2Fpng%3Bbase64%2CiVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8%2F9hAAAAYElEQVR4nO3MsQ2AIBBG4X8TwkJixzLiFpdcL0MAQxlE%2BzMWdlxPQfF1Lw%2FXakXTnKVQQHuGaDAHIwxuZ0jBz2L8VuBDBocM6gFiJQUjNi8JH5YE6gGOU3T1D0UzByMMXqt1XbOLLoZFAAAAAElFTkSuQmCC)](https://microsoftedge.microsoft.com/addons/detail/fmgnnkkdafjkkdfbohbgcgpblondogon) |
| Firefox (masaüstü 140+, Android 142+) | [![Firefox Add-ons](https://img.shields.io/badge/Firefox_Add--ons-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/proxyscout/) |
| Opera | **Opera add-ons** — _yayın onayı bekleniyor_ <!-- OPERA_LINK --><br>O zamana kadar [Chrome Web Store](https://chromewebstore.google.com/detail/dldogmkmofnbapihicpkholeldcipmik)'dan kurabilirsiniz: Opera orada eklentiyi doğrudan kurmanıza izin verir. |

**Mağazasız (Chromium tarayıcılar):** [son sürümün](https://github.com/Halil-KAPLAN/ProxyScout/releases/latest)
`proxyscout-x.y.z.zip` dosyasını indirip açın, `chrome://extensions` (Edge'de `edge://extensions`)
sayfasında **Geliştirici modu**nu açın ve **Paketlenmemiş öğe yükle** → açtığınız klasörü seçin.

![Çalışan proxy'ler, test edilmiş ve ayrılmış](store/screenshots/tr/01-list.png)

| | |
| --- | --- |
| ![Popup'tan tek tıkla bağlanma](store/screenshots/tr/02-popup.png) | ![Her proxy ile hangi siteler açılıyor](store/screenshots/tr/03-sites.png) |
| ![Kaynak ve tür seçimi](store/screenshots/tr/04-sources.png) | ![Tarayıcılar arası senkron](store/screenshots/tr/05-sync.png) |
| ![Gizlilik kontrolü: çıkış IP'si, WebRTC ve DNS](store/screenshots/tr/06-privacy.png) | ![Android telefonda: popup ve yönetici](store/screenshots/tr/07-phone.png) |

## Özellikler

- **21 hazır liste kaynağı** (ProxyScrape, free-proxy-list.net, Spys.me, monosans, TheSpeedX…), kaynak
  başına **HTTP / SOCKS4 / SOCKS5** seçimi, kendi liste adresleriniz. Varsayılan olarak yalnızca en
  güvenilir kaynaklar açıktır (yaklaşık 500 proxy); daha fazlasını **Kaynaklar**'dan açabilirsiniz.
- **Gerçek test:** her proxy önce HTTP, sonra iki ayrı HTTPS bağlantısıyla test edilir. Küçük bir test
  sayfasını açıp gerçek siteleri açamayan proxy'ler elenir.
- **Yalnızca kullanılabilir proxy'ler çalışan sayılır:** proxy HTTP testini, HTTPS testini ve sayfa yükü
  testini geçmelidir. Her çalışan proxy tam olarak bir gruptadır:
  - **Elit + HTTPS** – HTTPS sitelerde çalışır; ne IP'niz ne de proxy kullandığınız anlaşılır.
  - **HTTPS (elit değil)** – HTTPS sitelerde çalışır; `http://` sitelerde proxy (şeffafsa IP'niz) görünür.
  - **HTTPS test edilmedi** – HTTP testini geçen ama HTTPS testi yapılmayanlar (HTTPS testi kapalıdır ya
    da proxy IP adresiyle değil alan adıyla verilmiştir).

  Yalnızca HTTP testini geçenler ayrı bir **Yalnız HTTP** grubunda listelenir: HTTPS siteleri açamadıkları
  için çalışan sayılmazlar. Bir proxy ancak test sunucusunun yanıt verdiği biliniyorken (doğrudan ya da
  başka bir proxy üzerinden) başarısız sayılır: ağ ya da sunucu kesintisinde proxy'ler toplu hâlde
  **Ölüler**e taşınmaz, durumlarını korur. Çalışan bir proxy tek bir bağlantı hatası, zaman aşımı ya da
  sunucu hatasıyla da (HTTP 5xx) **Ölüler**e taşınmaz: test sunucusunun yanıt verdiği görülünce ikinci kez
  denenir, o da başarısız olursa taşınır (yönlendirme ya da değiştirilmiş içerik gibi başka bir yanlış
  yanıt ise ilk seferde sayılır).
- **Site testi:** en iyi 30 çalışan proxy seçtiğiniz siteleri de açmayı dener (varsayılan olarak YouTube,
  Discord, Google, Instagram ve X; **Ayarlar → Site testi**'nden site ekleyip çıkarabilirsiniz). Her satırda
  hangi sitelerin ne kadar sürede açıldığı görünür, ör. `YT 320 · DC —`; **YouTube açılanlar** filtresi
  yalnızca o siteyi açan proxy'leri listeler.
- **Ülke, şehir ve bayrak:** her proxy için (çevrimdışı ülke veritabanı; çalışanlar için şehir ve
  servis sağlayıcı).
- **Tek tıkla bağlanma**, **tek anahtarla** kapatma. Araç çubuğu ikonu durumu gösterir: yeşil bağlı,
  turuncu bağlanıyor, kırmızı yanıt yok, gri kapalı. Popup'taki ⚡ düğmesi listedeki en hızlı proxy'ye
  bağlanır (isterseniz önce ülke seçin); **Alt+Shift+P** proxy'yi her yerden açıp kapatır (tarayıcının
  eklenti kısayolları ayarından değiştirilebilir).
- **Doğrudan bağlantıya düşmez:** bağlı proxy ölürse trafik doğrudan gönderilmez. **Otomatik geçiş**
  açıksa sıradaki en iyi çalışan proxy'ye geçilir; aday, sizin bağlanmanızdaki aynı doğrulamadan
  geçmelidir. Hiçbiri geçemezse seçtiğiniz proxy yerinde kalır ve "yanıt yok" olarak gösterilir. Bağlı
  proxy silme komutlarının hiçbiriyle de kaldırılmaz; önce proxy'yi kapatın.
- **Gizlilik kontrolü** (**IP'mi göster**): çıkış IP'niz ve ülkesi, WebRTC'nin gerçek IP'nizi gösterip
  göstermediği ve DNS'in proxy'den geçip geçmediği. Yalnızca seçtiğiniz siteler proxy'den geçiyorsa
  kontrol bunu da söyler; gerçek IP'niz öğrenilemediyse çıkış IP'sinin proxy'ye ait olduğunu
  doğrulayamadığını belirtir.
- **WebRTC koruması**, bağlıyken WebRTC'nin proxy'yi atlamasını engeller. Siz açana kadar kapalıdır (tek
  tık; tarayıcı bir izin ister); koruma kapalıyken bağlandığınızda popup ve yönetici bunu hatırlatır.
- **Yalnızca seçtiğiniz siteler proxy'den** (isteğe bağlı): `youtube.com` gibi siteleri **Ayarlar →
  Bağlantı**'ya yazın; geri kalan her şey doğrudan gider.
- **Benim proxy'lerim:** içe aktardığınız proxy'ler ve ücretli bir sağlayıcının listeleri. Sağlayıcının
  liste adresini **Kaynaklar**'a **Benim proxy'lerim** açık olarak ekleyin; liste saatte bir güncellenir,
  yeni proxy'ler eklenir, listeden çıkanlar kaldırılır. Benim proxy'lerim ve favoriler **Tüm ölüleri sil**
  ya da **Tüm listeyi temizle** ile silinmez; metin dosyasına kaydedilebilir.
- Her satırda **Bağlan**'ın yanında **Ölülere taşı**: görmek istemediğiniz proxy'ler için.
- **Senkron:** tarayıcının kendi senkronu ya da Google Drive ile tüm tarayıcılarınızda aynı liste.
- Türkçe ve İngilizce arayüz, koyu ve açık tema. Reklam yok, izleme yok, hesap gerekmez.

## Kullanım

| İşlem | Nerede |
| --- | --- |
| Listeleri indir ve test et | Popup veya yönetici → **Listeleri indir ve test et** |
| Proxy'ye bağlan | Popup'ta proxy'ye tıklayın ya da yönetici sayfasında satıra **çift tıklayın** |
| Proxy'yi kapat | Popup'ın üstündeki ya da yöneticideki bağlantı kartındaki anahtar |
| Yeniden test et, temizle | **Test et ▾** (seçilenler, yeniler, çalışanlar, ölüler…) ve **Sil ▾** (ölüler) |
| Kendi proxy'lerinizi ekleyin | **İçe aktar** (`ip:port`, `socks5://ip:port`, `kullanıcı:şifre@ip:port`, `ip:port:kullanıcı:şifre`) |
| Sağlayıcı listesini güncel tutun | **Kaynaklar** → liste adresini ekleyin ve **Benim proxy'lerim**'i açın |
| Kaynak seçin ya da ekleyin | Sol menü → **Kaynaklar** (telefonda: üstteki ⚙ → **Kaynaklar**) |
| IP sızıntısını kontrol edin | Yöneticinin üstündeki **IP'mi göster** |
| Yalnızca bazı siteleri proxy'den geçirin | **Ayarlar → Bağlantı** → **Yalnızca aşağıdaki siteler proxy'den geçsin** |
| Listeyi kopyalayın ya da dosyaya kaydedin | **Kopyala ▾**. Kopyalar panoya kullanıcı adı ve şifre olmadan yazılır; **Benim proxy'lerimi dosyaya kaydet** / **Görünenleri dosyaya kaydet** bunları da dosyaya yazar, dosya **İçe aktar** ile geri yüklenir |

Klavye: `Alt+Shift+P` = proxy aç/kapat (tarayıcının her yerinde). Yöneticide: `Enter` = seçiliye
bağlan, `Del` = sil, `Ctrl+A` = tümünü seç, `Shift/Ctrl+tık` = çoklu seçim.

## Nasıl çalışıyor?

Eklentiler ham bağlantı açamadığı için ProxyScout proxy'leri tarayıcının kendisiyle test eder: bir PAC
betiği her test isteğini yalnızca test edilen proxy'ye yönlendirir; böylece yüzlerce proxy aynı anda
test edilirken kendi sekmeleriniz her zamanki yolundan gider (istisnalar
[Sınırlamalar](#sınırlamalar)'da yazılıdır). Proxy önce HTTP üzerinden `httpbin.org`'u açmalıdır (çıkış
IP'si ve başlıklar gizlilik düzeyini gösterir), sonra Cloudflare'e iki ayrı HTTPS bağlantısı kurmalıdır.
Ölçümlerimizde testi geçen proxy'lerin **%83**'ü, geçemeyenlerin **%7**'si gerçek siteleri açabildi.
Ülkeler eklentiyle gelen çevrimdışı veritabanından (DB-IP Lite), çalışan proxy'lerin şehri ve servis
sağlayıcısı ip-api.com'dan gelir.

## Senkronizasyon

Bir tarayıcıda oluşturduğunuz liste diğer tarayıcılarınızda da görünür (**Ayarlar → Senkronizasyon**).
Çalışan proxy'ler, favoriler ve kendi eklediğiniz proxy'ler (bu ikisi durumu ne olursa olsun), kaynaklar
ve ayarlar taşınır; diğer ölü ve test edilmemiş proxy'ler taşınmaz (böyle birinin yıldızını
kaldırırsanız yalnızca bu bilgi iletilir). Kendi proxy'lerinizin kullanıcı
adı/şifresi ve **Benim proxy'lerim** liste adresleri yalnızca kimlik bilgisi senkronunu da açarsanız
taşınır (**Kendi proxy'lerimin kullanıcı adı / şifresini ve Benim proxy'lerim liste adreslerini de
senkronla**); kapalıyken bu listelerin indirdiği proxy'ler de (favoriler dışında) cihazda kalır. Bu
seçenek cihaza özeldir ve yeni kurulumlarda kapalıdır (seçenek gelmeden önce senkrona
yazmış bir kurulumda açık kalır); Firefox ayrıca "kimlik doğrulama bilgisi" veri iznini ister. Seçeneği
kapatınca bu bilgiler tarayıcının yazdığı bir sonraki kopyaya girmez; daha önce almış olan
tarayıcılarda kalır. Bu bilgileri almayan tarayıcıda böyle bir proxy **Şifre gerekli** olarak görünür:
orada şifresiyle içe aktarın ya da seçeneği iki tarayıcıda da açın. Üç ayar daha cihazda kalır,
senkronlanmaz: tarayıcı senkronu anahtarı, WebRTC koruması ve kendi Google istemci kimliğiniz.

- **Tarayıcı senkronu** (kurulum gerektirmez, varsayılan olarak açıktır): tarayıcıya giriş yaptığınız
  hesapla çalışır (Chrome: Google, Edge: Microsoft, Firefox: Mozilla), yalnızca aynı tarayıcılar arasında
  (Chrome ↔ Chrome, Edge ↔ Edge, Firefox ↔ Firefox). Opera'da ve Android için Firefox'ta yoktur.
  Kapatınca tarayıcının senkron alanındaki kopya da silinir; senkronu hâlâ açık olan başka bir
  tarayıcınız kendi kopyasını oraya yeniden yazar.
- **Google Drive** (Android için Firefox dışında her tarayıcıda): **Google ile bağlan** deyin; aynı
  hesapla bağlanan tüm tarayıcılarda liste aynıdır. Liste Drive'ınızda yalnızca ProxyScout'un
  erişebildiği gizli bir uygulama klasöründe tutulur; diğer dosyalarınızı göremez. **Bağlantıyı kaldır**
  bu dosyayı siler ve Google'dan ProxyScout'un erişimini iptal etmesini ister; dosya silinemezse (ör.
  çevrimdışıyken) kayıtta belirtilir.

Aynı tarayıcıda ikisini birden kullanabilirsiniz. O tarayıcı değişiklikleri birinden ötekine aktarır:
yalnızca tarayıcı senkronunu kullanan ikinci bir Chrome ile yalnızca Google Drive'ı kullanan bir Firefox
birbirinin değişikliklerini onun üzerinden alır.

Kendi Google istemcinizi kullanmak için (ör. bir çatalda):
[Configuring Google sign-in](docs/DEVELOPMENT.md#configuring-google-sign-in) (İngilizce).

## Sınırlamalar

- Ücretsiz/açık proxy'ler güvenilir değildir: şifresiz (`http://`) trafiğinizi görebilir veya
  değiştirebilirler. Şifre girdiğiniz ya da hassas işlem yaptığınız sitelerde kullanmayın. HTTPS siteler
  uçtan uca şifreli kalır.
- Windows: bir proxy, kullanıcı adı ve şifre yerine Windows oturumunuzu (NTLM ya da Negotiate)
  isteyebilir. Tarayıcılar buna size sormadan kendiliğinden yanıt verir: proxy, Windows hesap adınızı ve
  şifrenizden hesaplanan bir yanıt alır; zayıf bir şifre bu yanıttan tahmin edilebilir. ProxyScout bu
  yanıtı testlerde ve sayfalarda engeller (Chrome, Edge ve Opera'da Chromium 128 ve sonrası). Bu yüzden Windows
  oturumu isteyen bir proxy, kurumunuzunki de olsa, ProxyScout üzerinden çalışmaz; ProxyScout kapalıyken
  kurumunuzun proxy'si her zamanki gibi çalışır. Bağlı olduğunuz proxy bu yanıtı, istediğini ProxyScout
  fark edene kadar, tarayıcının ya da başka bir eklentinin kendi yaptığı bir istekten (örneğin güncelleme
  denetimi) yine de alabilir. Onu da kapatmak için Chrome ve Edge'de tarayıcının `AuthSchemes` ilkesini
  `basic,digest` yapın ([Chrome](https://chromeenterprise.google/policies/auth-schemes/),
  [Edge](https://learn.microsoft.com/deployedge/microsoft-edge-browser-policies/authschemes));
  Windows oturumuyla açılan kurum siteleri ve proxy'leri o zaman bu tarayıcıda çalışmaz. Firefox'ta
  `about:config` sayfasında
  `network.automatic-ntlm-auth.allow-proxies` ve `network.negotiate-auth.allow-proxies` ayarlarını
  `false` yapın (Windows oturumuyla çalışan bir kurum proxy'si o zaman bu Firefox'ta çalışmaz).
- Gizli pencereler, eklentiye orada izin vermedikçe proxy'den geçmez: Chrome ve Opera'da eklentinin
  ayrıntılar sayfasındaki **Gizli modda izin ver** (Allow in Incognito; Edge'de InPrivate), Firefox'ta
  **Gizli pencerelerde çalıştır** (Run in Private Windows) seçeneği. İzin verilene kadar bu pencereler
  doğrudan, gerçek IP'nizle bağlanır; ProxyScout bunu bir uyarıyla gösterir.
- Chrome, Edge ve Opera, SOCKS5 proxy'lerde kullanıcı adı/şifreyi desteklemez (HTTP proxy'lerde
  destekler); Firefox ikisini de destekler.
- Proxy ayarını aynı anda tek bir eklenti kontrol edebilir; başka bir proxy/VPN eklentisi varsa devre
  dışı bırakın. Ayar başka bir eklentinin ya da kurumunuzun bir ilkesinin kontrolündeyken (Chrome, Edge
  ve Opera bunu bildirir) ProxyScout test başlatmaz; bağlanma da bağlı görünmek yerine bir hata
  iletisiyle başarısız olur.
- Yerel adresler, **Ayarlar → Bağlantı**'daki listede yazdığı kadarıyla proxy'yi atlar (varsayılan:
  noktasız adlar, `localhost`, `127.0.0.1`, özel IPv4 aralıkları ve `*.local`). IPv6 adresleri (`[::1]`
  dahil) yerel sayılmaz; gerekenleri bu listeye ekleyin.
- WebRTC koruması siz açana kadar kapalıdır; kapalıyken siteler, bağlı olsanız bile WebRTC ile gerçek
  IP'nizi görebilir. Koruma isteğe bağlı "privacy" iznini ister (tarayıcı bir kez sorar). Açıkken
  görüntülü görüşme gibi özellikler yavaşlayabilir ya da çalışmayabilir; Firefox'ta bu, proxy'den
  geçmeyen siteler (atlama listesi, **Yalnızca seçtiğiniz siteler**) için de geçerlidir.
- SOCKS4 proxy'de alan adları kendi DNS'inizle çözülür (gizlilik kontrolü bunu uyarır); HTTP ve SOCKS5
  proxy'lerde proxy tarafında çözülür.
- Firefox: kullanıcı adları, şifreler ve Benim proxy'lerim liste adresleri, isteğe bağlı "kimlik
  doğrulama bilgisi" iznini de verdikten sonra senkronlanır; o zamana kadar yalnızca bu cihazda kalır.
- Firefox: bir proxy bağlıyken ProxyScout'un yeni sürümü kurulmaz. Firefox bir eklentiyi güncellemek
  için yeniden başlatır; o sırada yapılan istekler doğrudan çıkardı. Güncelleme, proxy ve ProxyScout
  sayfaları kapalıyken ya da tarayıcı yeniden açılınca kurulur (bekleyen güncelleme kayıtta
  belirtilir). Bağlıyken eklentiyi kendiniz yeniden yükler ya da devre dışı bırakırsanız aynı şey
  olur: istekler kısa bir an doğrudan gider.
- Chrome, Edge ve Opera: bir proxy bağlıyken eklenti yeniden yüklenir ya da güncellenirse, o an
  (saniyenin yüzde birkaçı) yapılan istekler doğrudan çıkabilir. Tarayıcı eklentileri kendiliğinden
  günceller; ProxyScout'u kendiniz yeniden yükleyecekseniz önce proxy'yi kapatın.
- Bağlıyken liste indirme aktif proxy üzerinden yapılır. **Benim proxy'lerim** listeleri bunun
  dışındadır: liste adresindeki alan adı bağlı proxy üzerinden değil, doğrudan istenir; yani liste
  sağlayıcınız gerçek IP'nizi görür. Chrome, Edge ve Opera'da bu, listeler indirilirken tüm tarayıcı
  için geçerlidir: o sırada listenin alan adında açtığınız başka her şey de doğrudan gider (Firefox'ta
  yalnızca eklentinin kendi isteği). Başka bir adrese yönlendiren liste adresi, proxy bağlıyken
  izlenmez; çünkü yönlendirme o proxy'den geçerdi: son adresi girin ya da listeyi proxy kapalıyken
  yenileyin. `https://` ile başlayan bir liste adresi kullanın: `http://` adreste liste (proxy
  kullanıcı adları ve şifreleri dahil) ve adresteki anahtar ağda şifresiz gider (böyle bir adres
  eklediğinizde ProxyScout uyarır).
- Chrome, Edge ve Opera: site testi, listedeki siteleri tüm tarayıcı için o an test edilen proxy'ye
  yönlendirir. Bir sekmede açık olan site o turda atlanır (önceki sonuçları yerinde kalır); ama test
  sürerken başlattığınız bir ziyaret ya da başka bir sayfanın listedeki bir siteden yüklediği içerik
  yine de test edilen proxy üzerinden gidebilir. Firefox'ta yalnızca eklentinin kendi istekleri
  yönlendirilir: sekmeleriniz, diğer eklentiler ve sitelerin servis çalışanları (service worker) kendi
  yolundan gider.
- Chrome, Edge ve Opera, birkaç kez 500 ya da 503 yanıtı veren bir siteye eklentinin isteklerini bir süre
  göndermez. Site testinde bu yüzden bazı proxy'lerin sonucu eksik kalır; hangi sitelerde olduğu
  kayıtta yazar.
- Chrome, Edge ve Opera: test sürerken bağlı bir proxy yoksa tarayıcının geri kalan trafiği, sistemde
  ayrı bir proxy tanımlı olsa bile doğrudan gider.
- Liste en çok 200.000 proxy tutar ve tek bir liste dosyasının en çok 16 MB'ı okunur; sınıra
  ulaşıldığında kayıtta belirtilir.
- Proxy silme işlemleri senkronlanmaz: bir cihazda silinen çalışan proxy başka bir cihazdan geri
  gelebilir.

## Geliştirme

Derleme adımı yoktur: `extension/` klasörünü düzenleyip eklentiyi yenileyin. `npm test` birim
testlerini çalıştırır; `npm run build` (Node.js 26+, bağımlılık yok) mağaza paketlerini `dist/`
klasörüne üretir. Derleme, testler, yayın ve mağaza kurulumu: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)
(İngilizce). Trafiğin sızmamasını ve test sonuçlarının doğru kalmasını sağlayan kurallar ile onları
koruyan testler [docs/SECURITY.md](docs/SECURITY.md) dosyasındadır (İngilizce); kodu değiştirmeden önce
okuyun.

## Gizlilik

ProxyScout'un sunucusu yoktur ve geliştiriciye hiçbir kişisel veri göndermez. Bkz. [PRIVACY.md](PRIVACY.md).

## Lisans

[GPL-3.0](LICENSE) © Halil KAPLAN

Üçüncü taraf veri ve varlıklar:

- IP → ülke verisi: [IP Geolocation by DB-IP](https://db-ip.com) — "IP to Country Lite", CC-BY 4.0.
- Bayrak fontu (`extension/fonts/TwemojiCountryFlags.woff2`):
  [country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill) (MIT); bayrak
  çizimleri [Twemoji](https://github.com/twitter/twemoji) — CC-BY 4.0.
