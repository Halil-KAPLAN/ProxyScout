// Ayarlar: varsayılan değerler ve doğrulama; kayıtlı veri, ayar formu ve senkrondan gelen her ayar buradan geçer.
import { DEFAULT_SITES, normalizeSiteUrl } from './sites.js';
import { cleanSiteEntry, cleanBypassEntry } from './pac.js';

export const DEFAULT_SETTINGS = {
  lang: 'auto',           // 'auto' | 'tr' | 'en'
  judgeUrl: 'http://httpbin.org/get',
  timeout: 8000,          // HTTP testi zaman aşımı (ms)
  concurrency: 100,       // aynı anda test edilen proxy sayısı
  sslTest: true,          // çalışan proxy'lerde HTTPS testi (iki ayrı HTTPS bağlantısı)
  sslTimeout: 10000,
  geo: true,              // çalışan proxy'lerin ülke/şehir bilgisini bul (ip-api.com)
  siteTest: true,         // çalışan proxy'lerle aşağıdaki sitelere erişimi ve yanıt süresini ölç
  sites: DEFAULT_SITES,   // site testi listesi (URL'ler; bkz. lib/sites.js)
  autoTestAfterDownload: true,
  maxPerSource: 0,        // 0 = sınırsız
  watchMinutes: 2,        // bağlı proxy'nin canlılık kontrol aralığı
  recheckMinutes: 0,      // çalışan proxy'leri periyodik yeniden test (0 = kapalı)
  bypass: ['<local>', 'localhost', '127.0.0.1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '*.local'],
  syncChrome: true,       // listeyi Chrome'un Google hesabı senkronuyla diğer cihazlara taşı
  driveClientId: '',      // Google Drive senkronu için OAuth istemci kimliği (cihaza özel)
  webrtcProtect: false,   // proxy açıkken WebRTC'nin gerçek IP'yi göstermesini engelle (isteğe bağlı "privacy" izni)
  routeOnly: false,       // yalnızca onlySites'taki siteler proxy'den geçsin, gerisi doğrudan
  onlySites: [],          // "ornek.com" alt alan adlarını da kapsar; joker ve CIDR de olur (bkz. lib/pac.js)
  syncCreds: false,       // kendi proxy'lerin kullanıcı adı/şifresi ve "Benim proxy'lerim" liste adresleri yalnızca bu açıkken senkronize edilir
};

// Cihazda kalan ayarlar (senkronize edilmez): izinler ve şifrelerin cihazdan çıkması her cihazda ayrıca karara
// bağlanır; tarayıcı senkronunu kapatan cihaz da diğerlerininkini kapatmasın.
export const LOCAL_ONLY_SETTINGS = ['driveClientId', 'webrtcProtect', 'syncCreds', 'syncChrome'];

// Bağlıyken proxy'den geçmeyenler, sayfada ve simgenin ipucunda yazılmak üzere [metin anahtarı, sayı]: "yalnızca bu
// siteler" listesi ya da varsayılana eklenmiş atlama adresleri; ikisi de yoksa null.
export function routeScope(s) {
  if (s?.routeOnly && s.onlySites?.length) return ['conn.onlySites', { n: s.onlySites.length }];
  const n = (s?.bypass || []).filter((x) => !DEFAULT_SETTINGS.bypass.includes(x)).length;
  return n ? ['conn.bypass', { n }] : null;
}

// ---------------------------------------------------------------- doğrulama
// Her kural geçerli değeri (gerekirse sınıra çekilmiş, temizlenmiş hâliyle), geçersiz değer için undefined döndürür.

// Tam sayı: formdan metin olarak da gelebilir ("8000"). Aralık dışı değer en yakın sınıra çekilir.
const int = (min, max) => (v) => {
  if (typeof v === 'string' && v.trim()) v = Number(v);
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : undefined;
};

const bool = (v) => (typeof v === 'boolean' ? v : undefined);

// Metin listesi: her giriş temizlenir, geçersizler ve yinelenenler atılır, en çok max giriş kalır.
// Bakılan giriş sayısı da sınırlıdır: çok büyük bir dizi (senkrondan) arka planı oyalamasın.
const list = (clean, max) => (v) => {
  if (!Array.isArray(v)) return undefined;
  const out = new Set();
  for (let i = 0; i < v.length && i < max * 10 && out.size < max; i++) {
    const c = typeof v[i] === 'string' ? clean(v[i]) : '';
    if (c) out.add(c);
  }
  return [...out];
};

// "Yalnızca bu siteler" girişi: tek satıra yazılmış siteler ("a.com, b.com") ayrılır, noktasız parçalar atılır;
// geçerli bir giriş bölünmez.
const siteEntries = (x) => (typeof x !== 'string' ? [] : cleanSiteEntry(x) ? [x] : x.split(/[\s,;]+/).filter((p) => p.includes('.')));

const parses = (url) => {
  try {
    return !!new URL(url);
  } catch {
    return false;
  }
};

const RULES = {
  lang: (v) => (['auto', 'tr', 'en'].includes(v) ? v : undefined),
  // Test adresi düz HTTP olmalıdır: PAC, proxy işaretini yalnızca HTTP isteklerinin adresinde görür (bkz. lib/pac.js).
  judgeUrl: (v) => {
    if (typeof v !== 'string') return undefined;
    v = v.trim();
    return v.length <= 500 && /^http:\/\//i.test(v) && parses(v) ? v : undefined;
  },
  timeout: int(1000, 60000),
  concurrency: int(5, 250),
  sslTest: bool,
  sslTimeout: int(1000, 60000),
  geo: bool,
  siteTest: bool,
  sites: list((u) => (u.length <= 2048 ? normalizeSiteUrl(u) : null), 30),
  autoTestAfterDownload: bool,
  maxPerSource: int(0, 1000000),
  watchMinutes: int(1, 60),
  // 0 = kapalı; açıksa en az 5 dakika (daha sık yeniden test, çalışan proxy'leri sürekli meşgul eder).
  recheckMinutes: (v) => {
    const n = int(0, 1440)(v);
    return n > 0 && n < 5 ? 5 : n;
  },
  bypass: list(cleanBypassEntry, 500),
  syncChrome: bool,
  driveClientId: (v) => (typeof v === 'string' && v.trim().length <= 200 ? v.trim() : undefined),
  webrtcProtect: bool,
  routeOnly: bool,
  onlySites: (v) => list(cleanSiteEntry, 500)(Array.isArray(v) ? v.slice(0, 5000).flatMap(siteEntries) : v),
  syncCreds: bool,
};

// Tek bir ayarın denetimi: geçerli değer; bilinmeyen ayar ya da geçersiz değer için undefined.
// (Senkron, başka cihazdan gelen geçersiz değeri varsayılana çevirmek yerine hiç almaz.)
export const cleanSetting = (key, value) => (Object.hasOwn(RULES, key) ? RULES[key](value) : undefined);

// Eksiksiz ve geçerli bir ayar nesnesi döndürür: bilinmeyen anahtarlar atılır, geçersiz ya da eksik her değer
// varsayılana döner. Sonuca yeniden uygulamak bir şey değiştirmez.
export function sanitizeSettings(raw) {
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    const v = raw && typeof raw === 'object' && Object.hasOwn(raw, k) ? RULES[k](raw[k]) : undefined;
    out[k] = v !== undefined ? v : Array.isArray(def) ? [...def] : def;
  }
  return out;
}

// ---------------------------------------------------------------- ayar formu (manager.js)
// field: { type, value, checked } (form denetimi ya da aynı biçimde düz nesne).

// Kayıtlı değerin formda gösterilen hâli.
export const shownSetting = (v) => (Array.isArray(v) ? v.join('\n') : String(v ?? ''));

// Alan kayıtlı değeri mi gösteriyor (kullanıcı değiştirmemiş ya da geri almış)?
export const fieldMatches = (field, v) => (field.type === 'checkbox' ? field.checked === !!v : field.value === shownSetting(v));

/**
 * Formdan kaydedilecek ayarlar: yalnızca kullanıcının değiştirdiği alanlar. Dokunulmayan alan gönderilmez; o arada
 * başka yerde (diğer sekme, senkron) değişmiş olabilir.
 * @param {Iterable<string>} dirty Değiştirilen alan adları.
 * @param {(name: string) => ({ type: string, value: string, checked?: boolean } | null | undefined)} field Alan okuyucu.
 * @param {Record<string, unknown>} [defaults] Boş bırakılan sayı alanının döneceği değerler.
 * @returns {Record<string, unknown>}
 */
export function collectSettings(dirty, field, defaults = DEFAULT_SETTINGS) {
  const lines = (text, clean, split = (x) => [x]) => [...new Set(String(text).split(/\r?\n/).flatMap(split).map(clean).filter(Boolean))];
  const out = {};
  for (const k of dirty) {
    const inp = Object.hasOwn(DEFAULT_SETTINGS, k) ? field(k) : null;
    if (!inp) continue;
    if (inp.type === 'checkbox') out[k] = !!inp.checked;
    else if (inp.type === 'number') {
      // Boş ya da sayı olmayan alan 0 diye kaydedilmez (zaman aşımı 0 iken her proxy ölü görünür).
      const v = String(inp.value).trim() === '' ? NaN : Number(inp.value);
      out[k] = Number.isFinite(v) ? v : (defaults[k] ?? DEFAULT_SETTINGS[k]);
    } else if (k === 'bypass') out[k] = lines(inp.value, cleanBypassEntry);
    else if (k === 'onlySites') out[k] = lines(inp.value, cleanSiteEntry, siteEntries);
    else out[k] = String(inp.value).trim();
  }
  return out;
}
