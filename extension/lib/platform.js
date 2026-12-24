// Tarayıcı farkları: Chrome/Edge paketi MV3 (servis çalışanı, PAC), Firefox paketi MV2 (arka plan sayfası, proxy.onRequest).

// Firefox'ta da `chrome` ad alanı vardır; ayırt etmek için yalnızca Firefox'taki browser.runtime.getBrowserInfo kullanılır.
export const IS_FIREFOX = typeof browser !== 'undefined' && typeof browser.runtime?.getBrowserInfo === 'function';

// Mobil tarayıcı (Firefox for Android). Arayüz dar ekran düzenine geçer.
export const IS_ANDROID = /\bAndroid\b/.test(navigator.userAgent);

// Sitelerin WebRTC ile gerçek IP'yi göremediği ayar. Firefox'ta 'disable_non_proxied_udp' yetmez: sayfanın içindeki boş
// çerçeve ve bağlanmadan önce açılmış sekme yine proxy'yi atlar.
export const RTC_SHUT = IS_FIREFOX ? 'proxy_only' : 'disable_non_proxied_udp';

// Opera'da storage.sync yoktur, identity'de yalnızca launchWebAuthFlow vardır: ikisi de varlık kontrolüyle kullanılır.
// Firefox for Android'de storage.sync vardır ama Mozilla hesabıyla eşitlenmez; senkron seçeneği gösterilmez.
export const HAS_BROWSER_SYNC = !!chrome.storage?.sync && !(IS_FIREFOX && IS_ANDROID);

// Eklentinin bu tarayıcıdaki mağaza sayfası (değerlendirme bağlantısı için). Opera mağazası henüz yayında değil;
// Opera kullanıcıları eklentiyi Chrome Web Mağazası'ndan kurar.
export function storeReviewUrl() {
  if (IS_FIREFOX) return 'https://addons.mozilla.org/firefox/addon/proxyscout/reviews/';
  if (/\bEdg\//.test(navigator.userAgent)) return 'https://microsoftedge.microsoft.com/addons/detail/fmgnnkkdafjkkdfbohbgcgpblondogon';
  return 'https://chromewebstore.google.com/detail/dldogmkmofnbapihicpkholeldcipmik/reviews';
}

// Eklentinin gizli / özel pencerelerde izni var mı? Yoksa o pencereler bağlıyken bile doğrudan çıkar; bu koddan
// değiştirilemez, yalnızca uyarılabilir. API yoksa ya da hata verirse true döner (yanlış uyarı çıkmasın).
export async function incognitoAllowed() {
  try {
    const api = chrome.extension;
    let r;
    try {
      r = api.isAllowedIncognitoAccess();
    } catch {}
    if (typeof r?.then !== 'function') r = new Promise((res) => api.isAllowedIncognitoAccess((v) => res(chrome.runtime.lastError ? true : v)));
    return (await r) !== false;
  } catch {
    return true;
  }
}

// Google Drive girişi identity.launchWebAuthFlow ister; Firefox for Android'de bu API yoktur.
export const HAS_WEB_AUTH = typeof chrome.identity?.launchWebAuthFlow === 'function';

// identity.getRedirectURL yoksa Chromium'un aynı adresi (https://<eklenti kimliği>.chromiumapp.org/) kullanılır.
export const authRedirectUrl = () => chrome.identity?.getRedirectURL?.() || `https://${chrome.runtime.id}.chromiumapp.org/`;

// Firefox veri toplama beyanı ister: dışarı giden tek kişisel veri özel proxy'lerin kullanıcı adı/şifresidir (senkron).
// "authenticationInfo" isteğe bağlıdır: izin verilmedikçe senkrona şifre yazılmaz.
export const CREDS_PERMISSION = { data_collection: ['authenticationInfo'] };

// Firefox'un veri toplama izinlerini bilip bilmediği (Firefox 140+). Bilmiyorsa (eski sürüm) ya da tarayıcı
// Chrome/Edge ise şifreler eskisi gibi senkronlanır. Sorulamadıysa null: izin verilmiş sayılmaz.
async function supportsDataCollection() {
  if (!IS_FIREFOX) return false;
  try {
    const all = await browser.permissions.getAll();
    return 'data_collection' in all;
  } catch {
    return null;
  }
}

export async function credsSyncAllowed() {
  if ((await supportsDataCollection()) === false) return true;
  try {
    return await browser.permissions.contains(CREDS_PERMISSION);
  } catch {
    return false;
  }
}

// Kullanıcı bir düğmeye bastığında (eklenti sayfasında) ilk iş olarak, araya await koymadan çağrılmalıdır:
// Firefox izin penceresini yalnızca kullanıcı etkileşimi sürerken açar.
export function requestCredsSync() {
  if (!IS_FIREFOX) return Promise.resolve(true);
  return browser.permissions.request(CREDS_PERMISSION).catch(async () => (await supportsDataCollection()) === false);
}
