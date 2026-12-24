// Senkronizasyon özeti (snapshot): cihazlar arasında taşınan küçük, sıkıştırılmış durum ve alan bazında birleştirme.
import { DEFAULT_SETTINGS, LOCAL_ONLY_SETTINGS, cleanSetting } from './settings.js';
import { DEFAULT_SOURCES } from './sources.js';
import { validProxyHost, isPublicIPv4, needsPassword } from './parse.js';

export const SNAPSHOT_VERSION = 1;
// Cihazda kalan (senkronize edilmeyen) ayarlar: bkz. lib/settings.js.
export { LOCAL_ONLY_SETTINGS };

const TYPE_CODE = { http: 'h', socks4: '4', socks5: '5' };
const CODE_TYPE = { h: 'http', 4: 'socks4', 5: 'socks5' };
const ANON_CODE = { elite: 'e', anonymous: 'a', transparent: 't' };
const CODE_ANON = { e: 'elite', a: 'anonymous', t: 'transparent' };
const STATUS_CODE = { alive: 'a', dead: 'd', new: 'n' };
const CODE_STATUS = { a: 'alive', d: 'dead', n: 'new' };

// Özet başka bir cihazdan / Drive'dan gelir; boyutuna güvenilmez.
const MAX_ROWS = 10000; // bir özetten işlenen proxy satırı
const MAX_SOURCES = 1000; // bir özetten işlenen kaynak; cihazda tutulan kullanıcı kaynağı
const MAX_TOMBSTONES = 200; // saklanan silme kaydı (en yenileri)
const MAX_BYTES = 8 * 1024 * 1024; // açılmış özetin boyutu
const MAX_ACKS = 32; // onay haritasındaki cihaz (en yenileri)

// Gelen her damga en çok bu kadar ileride sayılır (pay: küçük saat farkları ve dakikaya yuvarlama); yoksa saati
// ileride bir cihazın damgası yerelde kalıcı olur, o tarihe dek hiçbir değişiklik üstün gelemezdi.
const FUTURE_MS = 5 * 60000;
const SAME_MS = 60 * 60000;
// Geçerli (sonlu, pozitif) damga, en çok max (işlevse onun çevirdiği an); değilse 0.
const stamp = (v, max) => (Number.isFinite(v) && v > 0 ? (typeof max === 'function' ? max(v) : Math.min(v, max)) : 0);
// Başka cihazdan gelen bir anı (ör. storage.sync'teki özet anı) aynı kuralla sınırlar.
export const clampTs = (ts, now = Date.now()) => stamp(ts, now + FUTURE_MS);

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
// Özetin kimliği (cihaz@an): hangi özetin birleştirildiği bununla hatırlanır. Alanları geçersizse null.
export const snapshotId = (o) => (isObj(o) && typeof o.device === 'string' && Number.isFinite(o.ts) ? `${o.device.slice(0, 64)}@${o.ts}` : null);
// Bu sürümün okuyabildiği bir özet mi? Hesaptaki kopya bozuk ya da başka bir biçimde olabilir.
export const isSnapshot = (o) => isObj(o) && o.v === SNAPSHOT_VERSION && snapshotId(o) !== null;
// Haritadaki damga: yalnızca nesnenin kendi anahtarı sayılır (prototipten gelen "constructor" vb. değil).
const tsOf = (map, k, max = Infinity) => (Object.hasOwn(map, k) ? stamp(map[k], max) : 0);

// Kullanıcının bu proxy için verdiği favori kararının anı (0: karar yok). Ayrı damgası olmayan kayıtta (eski sürüm) tek
// damga ancak kendi eklediklerinde belirsizdir: onu listenin indirilmesi de yazar.
const favTsOf = (p) => p.favTs ?? (p.fav || !p.mine ? p.flagTs || 0 : 0);
// Damga yalnızca ilerler: saati geride kalmış cihazda yapılan değişiklik, yerini aldığı değerden eski sayılmasın.
// Adım, özetteki en ince çözünürlüktür.
const STEP = 60;
export const later = (old, now = Date.now()) => Math.max(now, old ? old + STEP : 0);
// Kullanıcının favori kararı; eski sürüm yalnızca flagTs'ye bakar.
export function markFav(p, fav) {
  const t = later(Math.max(p.flagTs || 0, favTsOf(p)));
  return Object.assign(p, { fav, flagTs: t, favTs: t });
}
// Kaydı kullanıcının kendi proxy'si yapar (içe aktarma, "Benim proxy'lerim" listesi): favori kararı değildir.
export const markMine = (p, source) => Object.assign(p, { mine: true, favTs: favTsOf(p), flagTs: later(p.flagTs) }, source && { source });

const priority = (p) => (p.fav || p.mine ? 0 : p.status === 'alive' && p.ssl === true ? 1 : p.status === 'alive' ? 2 : 3);
const score = (p) => p.sslMs ?? (p.latency != null ? p.latency + 1e5 : 1e9);

export function snapshotCandidates(proxies) {
  return [...proxies]
    .filter((p) => p.status === 'alive' || p.fav || p.mine || favTsOf(p))
    .sort((a, b) => priority(a) - priority(b) || score(a) - score(b));
}

// Proxy → kısa dizi. Zamanlar kesirli dakikadır (60 ms adım): aynı dakikadaki ikinci değişiklik de ulaşsın. Aşağı
// yuvarlanır: yukarı yuvarlanan eski sonuç başka cihazdaki daha yeninin yerini alırdı. creds = false: şifre yazılmaz.
function packProxy(p, creds = true) {
  const fine = (t) => (t ? Math.floor(t / 60) / 1000 : 0);
  const row = [
    TYPE_CODE[p.type] || 'h', p.host, p.port, STATUS_CODE[p.status] || 'n', ANON_CODE[p.anon] || '',
    p.ssl === true ? 1 : p.ssl === false ? 0 : -1, p.sslMs ?? -1, p.latency ?? -1,
    p.country || '', p.city || '', fine(p.lastCheck), p.ok || 0, p.fail || 0,
    (p.fav ? 1 : 0) | (p.mine ? 2 : 0) | (needsPassword(p) || (!creds && p.user) ? 4 : 0), fine(p.flagTs), p.source || '',
  ];
  // Kimlik bilgisinin son değiştiği an da gider (değişen şifre eskisinin yerini alabilsin). Yuvarlanmaz: aynı
  // dakikadaki ikinci değişiklik de ulaşsın, yukarı yuvarlanan eski damga yeni şifreyi ezmesin.
  if (creds && p.user) row.push(p.user, p.pass || '', stamp(p.credTs, Infinity) / 60000);
  // Favori kararının anı yalnızca işaret damgasından anlaşılmıyorsa yazılır, hep 20. öğedir (eski sürüm okumaz).
  if (fine(favTsOf(p)) !== fine(favTsOf({ ...p, favTs: undefined }))) {
    if (row.length < 19) row.push('', '', 0);
    row.push(fine(p.favTs));
  }
  return row;
}

// Senkron verisi başka bir cihazdan / Drive'dan gelir: eklentiye alınmadan önce her alan doğrulanır.
const num = (v) => (Number.isFinite(v) ? v : -1);
// İşaret alanı bit dizisidir: geçerli değilse hiçbir işaret yok sayılır (-1'in bütün bitleri açıktır).
const bits = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
// Kod → değer. Yalnızca tablonun kendi anahtarı geçerlidir: "constructor" gibi prototipten gelen bir ad da tabloda
// "var" görünür ve türü metin olmayan bir proxy üretirdi (liste ekranı açılmaz, test işi yarıda kesilirdi).
const code = (map, c) => (typeof c === 'string' && Object.hasOwn(map, c) ? map[c] : undefined);

// max: zaman damgalarının üst sınırı (bkz. FUTURE_MS). old: eski sürümün özeti; tek damgası favori kararını da kapsar.
function unpackProxy(r, max, old) {
  if (!Array.isArray(r)) return null;
  const [t, host, port, st, an, ssl, sslMs, lat, country, city, lc, ok, fail, flags, fts, source, user, pass, cts, favTs] = r;
  const type = code(CODE_TYPE, t);
  if (!type || typeof host !== 'string' || !validProxyHost(host.toLowerCase()) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  // Kullanıcının eklemediği ve favorilemediği kayıt yalnızca internetten erişilen bir IPv4 adresi olabilir (indirmedeki kural).
  const fl = bits(flags);
  if (!(fl & 3) && !isPublicIPv4(host)) return null;
  const p = {
    id: `${type}://${host}:${port}`, type, host, port,
    status: code(CODE_STATUS, st) || 'new', anon: code(CODE_ANON, an),
    ssl: ssl === 1 ? true : ssl === 0 ? false : null,
    sslMs: num(sslMs) >= 0 ? sslMs : null, latency: num(lat) >= 0 ? lat : null,
    country: typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : undefined,
    city: str(city, 80) || undefined,
    lastCheck: stamp(num(lc) * 60000, max), ok: Math.max(0, num(ok)), fail: Math.max(0, num(fail)),
    fav: !!(fl & 1), mine: !!(fl & 2), flagTs: stamp(Math.round(num(fts) * 60000), max),
    source: str(source, 40) || 'sync',
  };
  if (typeof user === 'string' && user) {
    Object.assign(p, { user: str(user, 256), pass: str(pass, 256) });
    // Eski sürümün satırında bu öğe yoktur (damga 0 sayılır). Kesirli dakika, milisaniyeye tam olarak geri döner.
    const ct = stamp(Math.round(num(cts) * 60000), max);
    if (ct) p.credTs = ct;
  } else if (fl & 4) p.needsAuth = true;
  const fav = stamp(Math.round(num(favTs) * 60000), max);
  // Saat farkı çevrilirken eklemeden önce verilmiş favori kararı öne geçmesin (sıraları, şifresiz yeniden eklemeyi gösterir).
  if (favTs !== undefined || (old && p.mine)) p.favTs = old ? p.flagTs : num(favTs) < num(fts) ? Math.min(fav, Math.max(0, p.flagTs - 1)) : fav;
  return p;
}

// Kaynağın cihaza özgü alanları (indirme istatistikleri, süren indirmenin sayaçları): senkrona girmez,
// uzaktan gelen kaynak yerelin yerini alırken korunur.
const SOURCE_STATS = ['lastFetch', 'lastCount', 'lastNew', 'lastRemoved', 'lastFull', 'listCount', 'error', 'failed', 'stat'];

const TYPES = ['http', 'socks4', 'socks5', 'auto'];
// Kimlik, damga haritalarında anahtar olur: harf ya da rakamla başlamalıdır ("__proto__" olamaz).
const SOURCE_ID = /^[a-z0-9][\w.:-]{0,63}$/i;
// Elle eklenen ve senkrondan gelen satırların kaynak etiketleri: bu kimliği taşıyan bir liste, yenilenirken o satırları
// kendi listesinden çıkmış sayıp silerdi.
export const ROW_LABELS = new Set(['manual', 'sync']);
const typeList = (a) => Array.isArray(a) && a.length <= TYPES.length && a.every((t) => TYPES.includes(t));
function parses(url) {
  try {
    return !!new URL(url);
  } catch {
    return false;
  }
}
// Liste adresi ayrıştırılabilmelidir: "http://" gibi bir adres Kaynaklar ekranını (sourceHome) hataya düşürürdü.
const feedOk = (f) => !!f && TYPES.includes(f.type) && typeof f.url === 'string' && f.url.length < 2048 && /^https?:\/\//i.test(f.url) && parses(f.url);

// Kaynağın senkrona giren hâli: yalnızca bilinen, denetlenmiş alanlar; geçersiz kaynak için null.
// Varsayılan kaynaklarda yalnızca seçim (açık/kapalı, türler) taşınır; adresleri her cihazın kendi listesindedir.
export function cleanSource(s) {
  if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !SOURCE_ID.test(s.id) || ROW_LABELS.has(s.id)) return null;
  if (s.types != null && !typeList(s.types)) return null;
  const out = { id: s.id };
  if (!s.custom) {
    out.enabled = !!s.enabled;
    if (s.types) out.types = [...s.types];
    return out;
  }
  if (typeof s.name !== 'string') return null;
  if (!Array.isArray(s.feeds) || !s.feeds.length || s.feeds.length > 10 || !s.feeds.every(feedOk)) return null;
  if (s.autoTypes != null && !typeList(s.autoTypes)) return null;
  // mine her zaman yazılır: eski sürüm (1.2.7) eksik alanı "değişmedi" sayar, kaldırılan işaret ona hiç ulaşmazdı.
  Object.assign(out, { name: s.name.slice(0, 100), custom: true, enabled: !!s.enabled, mine: !!s.mine });
  if (s.types) out.types = [...s.types];
  if (s.autoTypes) out.autoTypes = [...s.autoTypes];
  out.feeds = s.feeds.map((f) => ({ type: f.type, url: f.url }));
  return out;
}

export const validSource = (s) => !!cleanSource(s);

// İki kaynağın senkrona giren hâli aynı mı diye bakmak için.
const form = (s) => JSON.stringify(cleanSource(s));

// Silme kayıtları ([kimlik, an] dizisi) → kimlik başına en yeni an. max: gelen damgaların üst sınırı.
function tombstones(list, max = Infinity) {
  const m = new Map();
  for (const d of Array.isArray(list) ? list.slice(0, MAX_TOMBSTONES) : []) {
    if (!Array.isArray(d) || typeof d[0] !== 'string' || !SOURCE_ID.test(d[0])) continue;
    const t = stamp(d[1], max);
    if (t > (m.get(d[0]) || 0)) m.set(d[0], t);
  }
  return m;
}
const tombList = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, MAX_TOMBSTONES);

// state: { proxies, settings, settingsTs, sources, sourcesTs, device } ve isteğe bağlı keyTs, srcTs, srcDel, acks, whole, seen, pairs, creds.
// creds = false: kullanıcı adı/şifreler ve "Benim proxy'lerim" kaynakları yazılmaz. Eski sürüm yalnızca *Ts'ye bakar.
export function buildSnapshot({ proxies, settings, settingsTs, sources, sourcesTs, device, keyTs, srcTs, srcDel, acks, whole, seen, pairs, creds = true }, maxProxies) {
  const s = { ...settings };
  for (const k of LOCAL_ONLY_SETTINGS) delete s[k];
  // Varsayılan kaynaklar için yalnızca seçimler; kullanıcı kaynakları bilinen alanlarıyla.
  const all = sources.map(cleanSource).filter(Boolean);
  const src = creds ? all : all.filter((x) => !x.mine);
  // Özete yazılmayan listenin kayıtları da yazılmaz (favoriler dışında): kaynağı gitmeyen kayıt diğer cihazda
  // sahipsiz kalır, listeden çıktıktan sonra da oradan geri dönerdi.
  const unsent = new Set(all.filter((x) => !src.includes(x)).map((x) => x.id));
  const fit = snapshotCandidates(proxies).filter((p) => p.fav || !(unsent.has(p.source) || (!creds && p.fromList)));
  // Sınır aşılınca önce tek tek verilmiş favori kararları kalır: kullanıcının kendi listesi binlerce kayıt olabilir.
  const kept = new Set([...fit].sort((a, b) => !!(b.fav || favTsOf(b)) - !!(a.fav || favTsOf(a))).slice(0, maxProxies));
  const list = fit.filter((p) => kept.has(p));
  const pick = (map, keys) => Object.fromEntries(keys.filter((k) => tsOf(map, k)).map((k) => [k, map[k]]));
  const kts = isObj(keyTs) ? pick(keyTs, Object.keys(s)) : null;
  const sts = isObj(srcTs) ? pick(srcTs, src.map((x) => x.id)) : null;
  const dels = Array.isArray(srcDel) ? tombList(tombstones(srcDel)) : null;
  const top = (base, ...ts) => Math.max(stamp(base, Infinity), ...ts);
  // Şifre ya da liste adresi dışarıda kaldıysa özet bunu söyler: onları paylaşan bir cihaz yeniden yazar.
  const partial = !creds && (src.length < all.length || list.some((p) => p.user));
  const [merged, full] = [acks, whole ?? acks].map((m) => mergeAcks(m, {}, Infinity));
  return {
    v: SNAPSHOT_VERSION,
    ts: Date.now(),
    device,
    settings: s,
    // Eski sürümler tek damgaya bakar: en yeni değişikliğin anı.
    settingsTs: top(settingsTs, ...Object.values(kts || {})),
    ...(kts && { keyTs: kts }),
    sources: src,
    // Eski sürüm, damgası yeni olan listeyi kendisininkinin yerine koyar. "Benim proxy'lerim" kaynakları çıkarılmış
    // liste ona yeni diye sunulmaz (damga 0), yoksa o cihazdaki liste kaynakları silinirdi.
    sourcesTs: src.length < all.length ? 0 : top(sourcesTs, ...Object.values(sts || {}), ...(dels || []).map((d) => d[1])),
    ...(sts && { srcTs: sts }),
    ...(dels && { srcDel: dels }),
    ...(partial && { partial }),
    // Boş harita da gider: haritası olmayan özet eski sürümdendir ve hiçbir şey söylemez (bkz. lacksPush).
    acks: merged,
    // Şifreleri ve liste adresleriyle birlikte alınmış olanlar, farklıysa (eksik kopya için söylenecek bir şey yok).
    ...(!partial && JSON.stringify(full) !== JSON.stringify(merged) && { whole: full }),
    // Yazanın kendisinin aldığı son özetler, kimlikleriyle: onay anı kırpılır, saati ileri cihaz kendini orada bulamazdı.
    ...(seen?.length && { seen }),
    ...(isObj(pairs) && Object.keys(pairs).length && { pairs }),
    proxies: list.map((p) => packProxy(p, creds)),
  };
}

// Onay haritası: bu durumda birleştirilmiş özetlerin cihaz başına en yeni anı (dolaylı alınanlar dahil). Özetle
// gider; alan cihaz, kendi son gönderiminin özeti yazan cihaza ulaşıp ulaşmadığını buradan anlar.
function mergeAcks(mine, snap, max) {
  const all = new Map();
  const put = (k, t) => typeof k === 'string' && SOURCE_ID.test(k) && t > (all.get(k) || 0) && all.set(k, t);
  for (const [m, cap] of [[mine, Infinity], [snap.acks, max]]) if (isObj(m)) for (const k of Object.keys(m).slice(0, MAX_ACKS * 2)) put(k, tsOf(m, k, cap));
  put(snap.device, stamp(snap.ts, max));
  return Object.fromEntries([...all].sort((a, b) => b[1] - a[1]).slice(0, MAX_ACKS));
}

// Dolu haritada (en yeni MAX_ACKS cihaz) eksik anahtar bir şey söylemez: çok cihazlı hesapta herkes sırayla
// haritadan düşüp yeniden göndermesin.
const acked = (acks, device) => (Object.hasOwn(acks, device) || Object.keys(acks).length < MAX_ACKS ? tsOf(acks, device) : Infinity);
// Özeti yazan cihaz, bu cihazın sent anındaki gönderimini almamış mı? Harita taşımayan (eski sürüm) özette bilinmez.
const took = (snap, device, ts) => Array.isArray(snap.seen) && snap.seen.includes(snapshotId({ device, ts }));
export const lacksPush = (snap, device, sent, acks = snap?.acks) => sent > 0 && isObj(snap?.acks) && !took(snap, device, sent) && acked(acks, device) < sent;
// Bu cihazın gönderdiği şifreler ve liste adresleri özette eksik mi? Yazan onları koymamış ya da bu cihazın gönderimini
// yalnızca onları koymayan bir cihazın kopyası üzerinden almış olabilir.
const wholeOf = (snap) => (isObj(snap.whole) ? snap.whole : snap.acks);
export const lacksSecrets = (snap, device, sent) => snap.partial === true || lacksPush(snap, device, sent, wholeOf(snap));
// Kimliği (cihaz@an) verilen kopyadaki her şey bu özette de var mı: aynı cihazın ondan eski olmayan özeti ya da onu almış
// bir cihazınki. Bilinmiyorsa yok sayılır.
export function holdsCopy(snap, id) {
  const at = id.lastIndexOf('@');
  const [device, ts] = [id.slice(0, at), +id.slice(at + 1)];
  if (snap.device === device) return snap.ts >= ts;
  return isObj(snap.acks) && (took(snap, device, ts) || tsOf(wholeOf(snap), device) >= ts);
}

/**
 * Saati bir süre ileride kalmış cihazın kendi damgalarını şimdiye çeker: yoksa saat düzelince de her birleştirmeyi
 * kazanır, "son gönderim / yoklama" anı ileride kaldığı için senkronu da durur.
 * @param {object} local mergeSnapshot'taki local; isteğe bağlı status: senkron durum nesneleri ({ seenTs, lastPush… }), acks.
 * @param {number} [now]
 * @returns {{ ids: string[], meta: boolean }} Damgası değişen proxy'ler; başka bir damga değişti mi.
 */
export function clampLocalStamps(local, now = Date.now()) {
  const max = now + FUTURE_MS;
  const fix = (o, k, to = now) => o[k] > max && ((o[k] = to), true);
  let meta = false;
  for (const m of [local.keyTs, local.srcTs]) if (isObj(m)) for (const k of Object.keys(m)) meta = fix(m, k) || meta;
  for (const d of Array.isArray(local.srcDel) ? local.srcDel : []) if (Array.isArray(d)) meta = fix(d, 1) || meta;
  for (const k of ['settingsTs', 'sourcesTs']) meta = fix(local, k) || meta;
  // İlerideki onay silinir: bu cihazın almadığı bir gönderimi "alındı" gösterip yeniden gönderilmesini engellerdi.
  for (const m of [local.acks, local.whole]) if (isObj(m)) for (const k of Object.keys(m)) if (m[k] > max) meta = delete m[k];
  // Görülen özet anı sıfırlanır: ileride kalırsa diğer cihazların özetleri "eski" sayılıp hiç alınmaz.
  for (const s of Array.isArray(local.status) ? local.status : []) {
    if (isObj(s)) for (const k of ['seenTs', 'lastPush', 'lastPull', 'lastCheck', 'sent', 'healAt', 'failedAt']) meta = fix(s, k, k === 'seenTs' ? 0 : now) || meta;
  }
  const ids = [];
  for (const p of local.proxies.values()) {
    let hit = false;
    for (const k of ['lastCheck', 'flagTs', 'favTs', 'credTs']) hit = fix(p, k) || hit;
    if (hit) ids.push(p.id);
  }
  return { ids, meta };
}

// Doğrudan alınan kopyaların saatleri: cihaz → [yazıldığı an (onun saati), alındığı an (bu cihazın saati)].
const pairOf = (map, k) => {
  const p = isObj(map) && Object.hasOwn(map, k) ? map[k] : null;
  return Array.isArray(p) && stamp(p[0], Infinity) && stamp(p[1], Infinity) ? p : [0, 0];
};
function withPair(map, { device, ts }, now) {
  if (typeof device !== 'string' || !SOURCE_ID.test(device) || !stamp(ts, Infinity) || pairOf(map, device)[0] === ts) return map;
  return Object.fromEntries(Object.entries({ ...map, [device]: [ts, now] }).sort((a, b) => b[1][1] - a[1][1]).slice(0, MAX_ACKS));
}

// Saatleri ayrı cihazların damgaları bu cihazın saatine çevrilir: ileri saatlinin farkı kopyasının anından bilinir, geri
// saatlininki bu cihazın (me) son gönderimini hangi anda aldığından. Eski sürümün kopyası bunları söylemez.
function clockOf(snap, me, now, pairs) {
  const limit = now + FUTURE_MS;
  const ts = stamp(snap.ts, Infinity);
  const ahead = isObj(snap.acks) && ts > limit ? ts - now : 0;
  const [sent, taken] = pairOf(snap.pairs, me);
  // Ondan sonra alınan bir kopyası daha kısa sürede geldiyse saati düzelmiştir: eski fark geçersizdir.
  const [wrote, got] = pairOf(pairs, snap.device);
  const at = sent <= now && !(got >= sent && got - wrote < sent - taken) ? taken : 0;
  const gap = at && Math.max(0, sent - at);
  const holds = gap > 0 && ts + gap <= limit; // saati o gönderimden sonra düzelmemiş
  const cap = (t) => (ahead && t > now ? Math.min(Math.max(t - ahead, 1), now) : Math.min(t, limit));
  const read = (t) => (holds && t > at ? Math.min(t + gap, now) : cap(t));
  // Uzaktaki damga yeniyse saklanacak an, değilse 0. Gönderimi almadan önceki damga çevrilmez, yazanın saatinde
  // karşılaştırılır: çevrilseydi eski karar her kopyada biraz daha yeni görünürdü.
  const stampOf = (theirs, ours) => {
    if (theirs > ours) return theirs;
    const raw = holds ? theirs <= at : ours <= sent;
    return gap && raw && ours > at && theirs > ours - (ours % STEP) - gap ? Math.max(Math.min(theirs + gap, now), ours + STEP) : 0;
  };
  const apart = ahead > 0 || gap > 0;
  // same: değer aynı. Çevrilen damga teslim süresi kadar şaşar; saatten azıyla yeni görünen, aynı kararın kendisidir.
  const newer = (theirs, ours = 0, same = false) => {
    const t = stampOf(theirs, ours);
    return same && apart && ours && t - ours < SAME_MS ? 0 : t;
  };
  return { cap, read, newer, apart };
}

const TEST_FIELDS = ['status', 'anon', 'ssl', 'sslMs', 'latency', 'lastCheck', 'ok', 'fail', 'country', 'city'];

/**
 * Uzak özeti yerel duruma uygular; değişen nesneler ve damgalar local üzerinde güncellenir (çağıran geri almalıdır).
 * @param {object} local { proxies: Map, settings, settingsTs, keyTs, sources, sourcesTs, srcTs, srcDel, acks }
 * @param {object} snap Uzak özet; kendi anı (ts) da yerinde sınırlanır (çağıran onu "görüldü" işareti olarak saklar).
 * @param {{ now?: number, maxProxies?: number, device?: string }} [opts] now: sınama için saat; device: bu cihazın kimliği.
 * @returns {{ added, updated, healed, settings: boolean, sources: boolean, differs?: true }} healed: yalnızca damgası
 *   düzeltilen proxy'ler; differs: saat çevirisi kararı değiştirdi, birleşik durum yeniden gönderilmeli.
 */
export function mergeSnapshot(local, snap, opts) {
  if (!isObj(snap) || snap.v !== SNAPSHOT_VERSION) return { added: [], updated: [], healed: [], settings: false, sources: false };
  const now = opts?.now ?? Date.now();
  const clock = clockOf(snap, opts?.device, now, local.pairs);
  // Saati yazanınkinden ayrı olmayan (ya da farkı bilmeyen) cihaz bu kopyayı ham damgalarıyla okur. O başka karar verirse
  // buradaki sonuç söylenmelidir: kimse yazmazsa cihazlar ayrı değerlerde kalırdı.
  const plain = clock.apart && structuredClone(Object.fromEntries(MERGED.map((k) => [k, local[k]])));
  if (plain) merge(plain, { ...snap }, opts, now, clockOf({ ts: snap.ts }, '', now));
  const res = merge(local, snap, opts, now, clock);
  if (plain && valuesOf(plain) !== valuesOf(local)) res.differs = true;
  return res;
}

const MERGED = ['proxies', 'settings', 'settingsTs', 'keyTs', 'sources', 'sourcesTs', 'srcTs', 'srcDel', 'acks', 'whole', 'pairs'];
// Kullanıcının gördüğü değerler (damgalar ve test ayrıntıları dışında).
const valuesOf = ({ settings, sources, proxies }) => JSON.stringify([settings, sources, [...proxies.values()].map((p) => [p.id, !!p.fav, !!p.mine, p.user, p.pass, p.needsAuth, p.status])]);

function merge(local, snap, opts, now, { cap, read, newer }) {
  const res = { added: [], updated: [], healed: [], settings: false, sources: false };
  if (isObj(snap.acks)) local.pairs = withPair(local.pairs, snap, now);
  snap.ts = stamp(snap.ts, cap);
  res.healed = clampLocalStamps(local, now).ids;
  // Onaylar yalnızca geri çevrilir: ileri alınan onay, ulaşmamış bir gönderimi alınmış gösterirdi.
  const acks = mergeAcks(local.acks, snap, cap);
  const whole = mergeAcks(local.whole ?? local.acks, { ...snap, acks: snap.partial === true ? null : wholeOf(snap) }, cap);
  if (Object.keys(acks).length) Object.assign(local, { acks, whole });
  // Bu cihazın eksiksiz indirdiği "Benim proxy'lerim" listesinden eski kayıt eklenmez: listede olsaydı burada da
  // olurdu (diğer cihazın henüz yenilemediği liste, buradan çıkarılan adresleri geri getirirdi).
  const lists = new Map((Array.isArray(local.sources) ? local.sources : []).filter((s) => s?.custom && s.mine && s.lastFull > 0).map((s) => [s.id, s.lastFull]));
  for (const row of Array.isArray(snap.proxies) ? snap.proxies.slice(0, MAX_ROWS) : []) {
    const r = unpackProxy(row, read, !isObj(snap.acks));
    if (!r) continue; // geçersiz satır
    const l = local.proxies.get(r.id);
    if (!l) {
      if ((!r.fav && r.flagTs <= (lists.get(r.source) ?? -1)) || local.proxies.size >= (opts?.maxProxies ?? Infinity)) continue;
      if (r.status !== 'alive' && r.flagTs && !r.fav && !r.mine) continue; // yalnızca favoriden çıkarıldığını bildiren satır
      local.proxies.set(r.id, { ...r, added: now, streak: 0 });
      res.added.push(r.id);
      continue;
    }
    let changed = false;
    const sameUser = r.user === l.user && r.pass === l.pass;
    const sameLock = l.user ? sameUser || r.needsAuth : !r.user && r.needsAuth === l.needsAuth;
    const flagTs = newer(r.flagTs, l.flagTs, !r.fav === !l.fav && !r.mine === !l.mine && sameLock);
    // Şifre gerekip gerekmediğini kaydı en son ekleyen bilir (damgası eklemenindir, favori kararının değil); kayıt burada
    // da eklendiyse eski kopya onu kilitlemez.
    const adds = r.mine && r.flagTs > favTsOf(r);
    const added = adds && flagTs;
    const lock = added ? r.needsAuth : l.needsAuth ?? (!l.mine || (adds && r.flagTs === l.flagTs) ? r.needsAuth : undefined);
    // Şifre bilinmeden yapılan test, şifresi olan proxy hakkında bir şey söylemez (407 alan proxy "ölü" görünür): şifreyi
    // ya da gerektiğini şimdi öğrenen eski sonucu da alır, iki taraf da şifresizse yenisi geçerlidir.
    const blind = (p) => !p.user && p.needsAuth === undefined;
    const learns = blind(l) && (r.user || lock);
    const open = !l.user && !lock && blind(r);
    const lastCheck = learns ? r.lastCheck : (open || blind(r) === blind(l)) && newer(r.lastCheck, l.lastCheck, TEST_FIELDS.every((k) => k === 'lastCheck' || r[k] === undefined || r[k] === l[k]));
    if (lastCheck > 0) {
      for (const k of TEST_FIELDS) if (r[k] !== undefined) l[k] = r[k];
      l.lastCheck = lastCheck;
      if (r.status === 'alive') (l.error = null), (l.streak = 0);
      changed = true;
    } else if (r.lastCheck > 0 && r.lastCheck === l.lastCheck) {
      // Aynı testin HTTPS sonucu ve konumu sonradan gelebilir: burada bilinmeyen alınır.
      if (l.ssl == null && r.ssl != null) Object.assign(l, { ssl: r.ssl, sslMs: r.sslMs }), (changed = true);
      for (const k of ['country', 'city']) if (r[k] && !l[k]) (l[k] = r[k]), (changed = true);
    }
    if (!l.user && !r.user && lock !== l.needsAuth) (l.needsAuth = lock), (changed = true);
    const decided = favTsOf(l);
    const favTs = newer(favTsOf(r), decided, !r.fav === !l.fav);
    // "Benim" işareti birleştirmeyle kalkmaz. Başka cihazda şifresiz eklenmişse damga, buradaki şifrenin eklendiği an
    // olarak kalır: yoksa bu cihazın kopyası "şifre gerekli"yi yeni ekleme gibi gösterirdi.
    if (flagTs && !(added && blind(r) && l.user && l.mine)) Object.assign(l, { mine: l.mine || r.mine, flagTs, favTs: decided }), (changed = true);
    // Kararın iki damgası eşit kalır: ayrılsalar "kullanıcı yeniden ekledi" anlamına gelirdi.
    if (favTs) Object.assign(l, { fav: r.fav, favTs: flagTs && r.flagTs === favTsOf(r) ? flagTs : favTs }), (changed = true);
    // Kimlik bilgisi: yerelde yoksa ya da uzaktaki daha yeni değiştirildiyse alınır. Damgasız satır (eski sürüm)
    // yereldekinin yerini almaz; eskiden damga hiç yoktu ve değişen şifre diğer cihazlara hiç ulaşmıyordu.
    const credTs = newer(r.credTs || 0, l.credTs, sameUser);
    if (r.user && (!l.user || credTs)) {
      if (r.user !== l.user || r.pass !== l.pass) changed = true;
      Object.assign(l, { user: r.user, pass: r.pass }, r.credTs && { credTs: credTs || r.credTs });
    }
    if (changed) res.updated.push(r.id);
  }
  mergeSettings(local, snap, read, res, newer);
  mergeSources(local, snap, read, res, newer);
  return res;
}

// Ayarlar tek tek birleştirilir: uzaktaki ayar, damgası yereldekinden yeniyse alınır. Hiç değiştirilmemiş ayarın
// damgası yoktur (0): değiştirilmiş bir değerin yerini alamaz, kendisi her değiştirilmiş değeri kabul eder.
function mergeSettings(local, snap, read, res, newer) {
  const keyTs = isObj(local.keyTs) ? local.keyTs : (local.keyTs = {});
  const rs = snap.settings;
  if (!isObj(rs)) return;
  // keyTs göndermeyen cihaz eski sürümdür: tek damgası, gönderdiği her ayarın damgası sayılır.
  const perKey = isObj(snap.keyTs) ? snap.keyTs : null;
  const block = stamp(snap.settingsTs, read);
  const taken = {};
  let top = 0;
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    // Yalnızca bilinen ve cihaza özgü olmayan ayarlar.
    if (LOCAL_ONLY_SETTINGS.includes(k) || !Object.hasOwn(rs, k)) continue;
    // Önce tür (liste ise metin listesi), sonra ayarın kendi kuralı: aralık dışı sayı sınıra çekilir, listenin
    // bozuk girişleri atılır, geçersiz değer hiç alınmaz.
    const v = rs[k];
    if (Array.isArray(def) ? !(Array.isArray(v) && v.every((x) => typeof x === 'string')) : typeof v !== typeof def) continue;
    const c = cleanSetting(k, v);
    if (c === undefined) continue;
    // Her adrese uyan bir atlama girişi kopyadan alınmaz: bağlı cihazın bütün trafiği doğrudan çıkardı.
    const value = k === 'bypass' ? c.filter((x) => /[a-z0-9]/.test(x) && !x.endsWith('/0')) : c;
    const same = JSON.stringify(value) === JSON.stringify(local.settings[k]);
    const t = newer(perKey ? tsOf(perKey, k, read) : block, tsOf(keyTs, k), same);
    if (!t) continue;
    keyTs[k] = t;
    top = Math.max(top, t);
    if (!same) taken[k] = value;
  }
  if (Object.keys(taken).length) {
    local.settings = { ...local.settings, ...taken };
    res.settings = true;
  }
  if (top > (local.settingsTs || 0)) local.settingsTs = top;
}

const DEFAULT_IDS = new Set(DEFAULT_SOURCES.map((s) => s.id));

// Kaynaklar tek tek birleştirilir: varsayılanlarda seçim damgası yeni olandan alınır. Kullanıcı kaynakları
// birleşimdir: uzakta olmayan yerel kaynak silinmez; silme yalnızca silme kaydıyla (srcDel) taşınır.
function mergeSources(local, snap, read, res, newer) {
  // srcTs göndermeyen cihaz eski sürümdür: liste damgası, gönderdiği her kaynağın damgası sayılır.
  const perSrc = isObj(snap.srcTs) ? snap.srcTs : null;
  const block = stamp(snap.sourcesTs, read);
  const srcTs = isObj(local.srcTs) ? local.srcTs : (local.srcTs = {});
  const dels = tombstones(local.srcDel);
  const rdels = tombstones(snap.srcDel, read);
  const cuts = tombstones(snap.srcDel);
  const list = Array.isArray(local.sources) ? local.sources : [];
  const byId = new Map(list.map((s) => [s.id, s]));
  const customs = list.filter((s) => s.custom).length;
  const fresh = [];
  const swap = new Map();
  const gone = new Set();
  const seen = new Set();
  let top = 0;
  let delChanged = false;
  for (const raw of Array.isArray(snap.sources) ? snap.sources.slice(0, MAX_SOURCES) : []) {
    const rs = cleanSource(raw);
    if (!rs || seen.has(rs.id)) continue;
    seen.add(rs.id);
    const ls = byId.get(rs.id);
    let t = perSrc ? tsOf(perSrc, rs.id, read) : block;
    // Kimlik çakışması (varsayılan kaynağın kimliğini taşıyan kullanıcı kaynağı ya da tersi) ve bu sürümde
    // olmayan varsayılan kaynak alınmaz.
    if (ls ? !ls.custom !== !rs.custom : !rs.custom || DEFAULT_IDS.has(rs.id)) continue;
    if (rs.custom) {
      // Gönderenin kendi silme kaydı bu hâlinden eski değilse kaynak onda da silinmiştir; eskiyse silinip yeniden eklenmiştir.
      // Kendi damgalarıyla karşılaştırılır: bu cihazın saatine çevrilince sıraları değişebilir.
      if (cuts.get(rs.id) >= (perSrc ? tsOf(perSrc, rs.id) : stamp(snap.sourcesTs, Infinity))) continue;
      if (rdels.has(rs.id)) rdels.set(rs.id, Math.min(rdels.get(rs.id), t - 1));
      if (!ls) {
        // Burada silinmiş kaynak, silindikten sonra değiştirilmediyse geri gelmez.
        if (dels.has(rs.id) && !(t = newer(t, dels.get(rs.id)))) continue;
        if (customs + fresh.length >= MAX_SOURCES) continue; // toplam da sınırlıdır: her özet bin kaynak ekleyemez
        if (dels.delete(rs.id)) delChanged = true;
        fresh.push(rs);
        if (t) srcTs[rs.id] = t;
        top = Math.max(top, t);
        continue;
      }
    }
    const same = form(ls) === JSON.stringify(rs);
    if (!(t = newer(t, tsOf(srcTs, rs.id), same))) continue;
    srcTs[rs.id] = t;
    top = Math.max(top, t);
    if (same) continue;
    if (rs.custom) {
      const next = { ...rs };
      for (const k of SOURCE_STATS) if (k in ls) next[k] = ls[k];
      swap.set(rs.id, next);
    } else {
      const next = { ...ls, enabled: rs.enabled, types: rs.types };
      if (!rs.types) delete next.types;
      swap.set(rs.id, next);
    }
  }
  for (const [id, t] of rdels) {
    const ls = byId.get(id);
    // Silme, kaynağın yereldeki son hâlinden yeniyse geçerlidir (silindikten sonra düzenlenen kaynak kalır).
    const off = ls?.custom ? newer(t, tsOf(srcTs, id)) : 0;
    if (off) {
      gone.add(id);
      delete srcTs[id];
    }
    const del = Math.max(off, newer(t, dels.get(id), true));
    if (del) {
      dels.set(id, del);
      top = Math.max(top, del);
      delChanged = true;
    }
  }
  if (fresh.length || swap.size || gone.size) {
    local.sources = [...fresh, ...list.filter((s) => !gone.has(s.id)).map((s) => swap.get(s.id) || s)];
    res.sources = true;
  }
  if (!Array.isArray(local.srcDel)) local.srcDel = tombList(dels);
  else if (delChanged) local.srcDel.splice(0, local.srcDel.length, ...tombList(dels));
  if (top > (local.sourcesTs || 0)) local.sourcesTs = top;
}

// ---------------------------------------------------------------- damgalar (arka plan kullanır)

// Kaydedilen ayarları damgalar: değeri değişen her ayar now damgasını alır. Cihaza özgü ayarlar damgalanmaz;
// yalnızca onlar değiştiyse changed false kalır (eskiden kaydedilen her ayar, hepsinin ortak damgasını yeniliyordu).
export function stampSettings(prev, next, keyTs, now = Date.now()) {
  const out = { ...keyTs };
  let changed = false;
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (LOCAL_ONLY_SETTINGS.includes(k) || !next || !Object.hasOwn(next, k)) continue;
    if (JSON.stringify(prev?.[k]) === JSON.stringify(next[k])) continue;
    out[k] = later(tsOf(out, k), now);
    changed = true;
  }
  return { keyTs: out, changed };
}

// Kaydedilen kaynak listesini damgalar: senkrona giren hâli değişen ya da yeni her kaynak now damgasını alır, listeden
// çıkan kullanıcı kaynağı için silme kaydı tutulur. İndirme istatistikleri değişiklik sayılmaz.
export function stampSources(prev, next, srcTs, srcDel, now = Date.now()) {
  const out = { ...srcTs };
  const dels = tombstones(srcDel);
  const before = new Map((prev || []).map((s) => [s.id, s]));
  let changed = false;
  for (const s of next || []) {
    const old = before.get(s.id);
    before.delete(s.id);
    if (old && form(old) === form(s)) continue;
    out[s.id] = later(Math.max(tsOf(out, s.id), dels.get(s.id) || 0), now);
    changed = true;
  }
  for (const s of before.values()) {
    if (!s.custom) continue;
    dels.set(s.id, Math.max(later(tsOf(out, s.id), now), dels.get(s.id) || 0));
    delete out[s.id];
    changed = true;
  }
  return { srcTs: out, srcDel: tombList(dels), changed };
}

// Yükseltmede varsayılanda da damga alırlar: başka cihazın eski değeri siteleri doğrudan bağlantıya çıkarmasın.
const ROUTING = ['bypass', 'routeOnly', 'onlySites'];

// 1.2.7'den yükseltme (damga haritaları yok): varsayılandan farklı her ayar ve kaynak seçimi ile kullanıcı kaynakları
// o sürümün tek damgasını alır (yoksa 1: değiştirilmemişten yeni, her gerçek değişiklikten eski).
export function initSyncMeta({ settings, settingsTs, sources, sourcesTs, keyTs, srcTs } = {}) {
  if (!isObj(keyTs)) {
    keyTs = {};
    const known = stamp(settingsTs, Infinity);
    const t = known || 1;
    for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
      if (LOCAL_ONLY_SETTINGS.includes(k) || !isObj(settings) || !Object.hasOwn(settings, k)) continue;
      if ((known && ROUTING.includes(k)) || JSON.stringify(settings[k]) !== JSON.stringify(def)) keyTs[k] = t;
    }
  }
  if (!isObj(srcTs)) {
    srcTs = {};
    const t = stamp(sourcesTs, Infinity) || 1;
    const defs = new Map(DEFAULT_SOURCES.map((s) => [s.id, form(s)]));
    for (const s of Array.isArray(sources) ? sources : []) {
      if (s.custom ? !DEFAULT_IDS.has(s.id) : defs.has(s.id) && form(s) !== defs.get(s.id)) srcTs[s.id] = t;
    }
  }
  return { keyTs, srcTs };
}

// ---------------------------------------------------------------- sıkıştırma ve parçalama

async function streamBytes(stream) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function compress(obj) {
  const input = new Blob([JSON.stringify(obj)]).stream().pipeThrough(new CompressionStream('gzip'));
  return toBase64(await streamBytes(input));
}

// Açılan veri MAX_BYTES'ı geçerse okuma kesilir: birkaç KB'lik bir gzip yüzlerce MB'ye açılıp belleği doldurabilir.
export async function decompress(b64) {
  const reader = new Blob([fromBase64(b64)]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      reader.cancel().catch(() => {});
      throw new Error('e.syncTooLarge');
    }
    parts.push(value);
  }
  return JSON.parse(await new Blob(parts).text());
}

// chrome.storage.sync sınırları: öğe başına 8 KB, toplam 100 KB.
export const SYNC_ITEM_BYTES = 7900;
export const SYNC_TOTAL_BYTES = 96000;
export const SYNC_PREFIX = 'pxs_';

export function chunk(str, size = SYNC_ITEM_BYTES) {
  const out = [];
  for (let i = 0; i < str.length; i += size) out.push(str.slice(i, i + size));
  return out;
}

// Özetin söylediklerinin kısa izi; yazan, an ve onaylar dışında.
export function saying({ device, ts, acks, whole, seen, pairs, ...rest }) {
  const text = JSON.stringify(rest);
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return h;
}

// Özeti chrome.storage.sync'e sığacak şekilde (gerekirse proxy sayısını azaltarak) paketler.
// Dönüş: { items: { pxs_meta, pxs_0.. }, count, bytes, ts, says }
export async function packForChromeSync(state, maxProxies = 2000) {
  let n = maxProxies;
  for (;;) {
    const snap = buildSnapshot(state, n);
    const data = await compress(snap);
    if (data.length <= SYNC_TOTAL_BYTES - 500 || n <= 50) {
      const parts = chunk(data);
      const items = { [SYNC_PREFIX + 'meta']: { ts: snap.ts, device: snap.device, parts: parts.length, count: snap.proxies.length } };
      parts.forEach((p, i) => (items[SYNC_PREFIX + i] = p));
      return { items, count: snap.proxies.length, bytes: data.length, ts: snap.ts, says: saying(snap) };
    }
    n = Math.floor(n * 0.75);
  }
}

export async function unpackFromChromeSync(all) {
  const meta = all[SYNC_PREFIX + 'meta'];
  if (!meta?.parts) return null;
  let data = '';
  for (let i = 0; i < meta.parts; i++) {
    const part = all[SYNC_PREFIX + i];
    if (typeof part !== 'string') return null; // yazım yarıda kalmış olabilir
    data += part;
  }
  const snap = await decompress(data);
  if (!isSnapshot(snap)) throw new Error('not a snapshot');
  return snap;
}
