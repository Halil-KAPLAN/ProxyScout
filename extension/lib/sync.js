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
// Geçerli (sonlu, pozitif) damga, en çok max; değilse 0.
const stamp = (v, max) => (Number.isFinite(v) && v > 0 ? Math.min(v, max) : 0);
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
  if (favTs !== undefined || (old && p.mine)) p.favTs = old ? p.flagTs : stamp(Math.round(num(favTs) * 60000), max);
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

// state: { proxies, settings, settingsTs, sources, sourcesTs, device } ve isteğe bağlı keyTs, srcTs, srcDel, creds.
// creds = false: kullanıcı adı/şifreler ve "Benim proxy'lerim" kaynakları yazılmaz. Eski sürüm yalnızca *Ts'ye bakar.
export function buildSnapshot({ proxies, settings, settingsTs, sources, sourcesTs, device, keyTs, srcTs, srcDel, acks, creds = true }, maxProxies) {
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
    acks: mergeAcks(acks, {}, Infinity),
    proxies: list.map((p) => packProxy(p, creds)),
  };
}

// Onay haritası: bu durumda birleştirilmiş özetlerin cihaz başına en yeni anı (dolaylı alınanlar dahil). Özetle
// gider; alan cihaz, kendi son gönderiminin özeti yazan cihaza ulaşıp ulaşmadığını buradan anlar.
function mergeAcks(mine, snap, max) {
  const all = new Map();
  const put = (k, v) => typeof k === 'string' && SOURCE_ID.test(k) && stamp(v, max) > (all.get(k) || 0) && all.set(k, stamp(v, max));
  for (const m of [mine, snap.acks]) if (isObj(m)) for (const k of Object.keys(m).slice(0, MAX_ACKS * 2)) put(k, m[k]);
  put(snap.device, snap.ts);
  return Object.fromEntries([...all].sort((a, b) => b[1] - a[1]).slice(0, MAX_ACKS));
}

// Dolu haritada (en yeni MAX_ACKS cihaz) eksik anahtar bir şey söylemez: çok cihazlı hesapta herkes sırayla
// haritadan düşüp yeniden göndermesin.
const acked = (acks, device) => (Object.hasOwn(acks, device) || Object.keys(acks).length < MAX_ACKS ? tsOf(acks, device) : Infinity);
// Özeti yazan cihaz, bu cihazın sent anındaki gönderimini almamış mı? Harita taşımayan (eski sürüm) özette bilinmez.
export const lacksPush = (snap, device, sent) => sent > 0 && isObj(snap?.acks) && acked(snap.acks, device) < sent;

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
  if (isObj(local.acks)) for (const k of Object.keys(local.acks)) if (local.acks[k] > max) meta = delete local.acks[k];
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

const TEST_FIELDS = ['status', 'anon', 'ssl', 'sslMs', 'latency', 'lastCheck', 'ok', 'fail', 'country', 'city'];

/**
 * Uzak özeti yerel duruma uygular; değişen nesneler ve damgalar local üzerinde güncellenir (çağıran geri almalıdır).
 * @param {object} local { proxies: Map, settings, settingsTs, keyTs, sources, sourcesTs, srcTs, srcDel, acks }
 * @param {object} snap Uzak özet; kendi anı (ts) da yerinde sınırlanır (çağıran onu "görüldü" işareti olarak saklar).
 * @param {{ now?: number, maxProxies?: number }} [opts] now: sınama için saat.
 * @returns {{ added, updated, healed, settings: boolean, sources: boolean }} healed: yalnızca damgası düzeltilen proxy'ler.
 */
export function mergeSnapshot(local, snap, opts) {
  const res = { added: [], updated: [], healed: [], settings: false, sources: false };
  if (!isObj(snap) || snap.v !== SNAPSHOT_VERSION) return res;
  const now = opts?.now ?? Date.now();
  const max = now + FUTURE_MS;
  snap.ts = stamp(snap.ts, max);
  res.healed = clampLocalStamps(local, now).ids;
  const acks = mergeAcks(local.acks, snap, max);
  if (Object.keys(acks).length) local.acks = acks;
  // Bu cihazın eksiksiz indirdiği "Benim proxy'lerim" listesinden eski kayıt eklenmez: listede olsaydı burada da
  // olurdu (diğer cihazın henüz yenilemediği liste, buradan çıkarılan adresleri geri getirirdi).
  const lists = new Map((Array.isArray(local.sources) ? local.sources : []).filter((s) => s?.custom && s.mine && s.lastFull > 0).map((s) => [s.id, s.lastFull]));
  for (const row of Array.isArray(snap.proxies) ? snap.proxies.slice(0, MAX_ROWS) : []) {
    const r = unpackProxy(row, max, !isObj(snap.acks));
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
    // Şifre bilinmeden yapılan test, şifresi olan proxy hakkında bir şey söylemez (407 alan proxy "ölü" görünür).
    const blind = (p) => !p.user && p.needsAuth === undefined;
    if (blind(r) === blind(l) ? r.lastCheck > (l.lastCheck || 0) : blind(l) && r.lastCheck > 0) {
      for (const k of TEST_FIELDS) if (r[k] !== undefined) l[k] = r[k];
      if (r.status === 'alive') (l.error = null), (l.streak = 0);
      changed = true;
    } else if (r.lastCheck > 0 && r.lastCheck === l.lastCheck) {
      // Aynı testin HTTPS sonucu ve konumu sonradan gelebilir: burada bilinmeyen alınır.
      if (l.ssl == null && r.ssl != null) Object.assign(l, { ssl: r.ssl, sslMs: r.sslMs }), (changed = true);
      for (const k of ['country', 'city']) if (r[k] && !l[k]) (l[k] = r[k]), (changed = true);
    }
    // Şifre gerekip gerekmediğini kaydı en son ekleyen bilir; o kayıt burada da ekliyse eski kopya onu kilitlemez.
    const added = r.mine && r.flagTs > Math.max(l.flagTs || 0, favTsOf(r));
    const lock = added ? r.needsAuth : l.needsAuth ?? (!l.mine || r.flagTs === l.flagTs ? r.needsAuth : undefined);
    if (!l.user && !r.user && lock !== l.needsAuth) (l.needsAuth = lock), (changed = true);
    const decided = favTsOf(l);
    // "Benim" işareti birleştirmeyle kalkmaz: orada yalnızca genel listeden gelmiş kaydın favoriye alınması bunu istemez.
    if (r.flagTs > (l.flagTs || 0)) Object.assign(l, { mine: l.mine || r.mine, flagTs: r.flagTs, favTs: decided }), (changed = true);
    if (favTsOf(r) > decided) Object.assign(l, { fav: r.fav, favTs: favTsOf(r) }), (changed = true);
    // Kimlik bilgisi: yerelde yoksa ya da uzaktaki daha yeni değiştirildiyse alınır. Damgasız satır (eski sürüm)
    // yereldekinin yerini almaz; eskiden damga hiç yoktu ve değişen şifre diğer cihazlara hiç ulaşmıyordu.
    if (r.user && (!l.user || (r.credTs || 0) > (l.credTs || 0))) {
      if (r.user !== l.user || r.pass !== l.pass) changed = true;
      Object.assign(l, { user: r.user, pass: r.pass }, r.credTs && { credTs: r.credTs });
    }
    if (changed) res.updated.push(r.id);
  }
  mergeSettings(local, snap, max, res);
  mergeSources(local, snap, max, res);
  return res;
}

// Ayarlar tek tek birleştirilir: uzaktaki ayar, damgası yereldekinden yeniyse alınır. Hiç değiştirilmemiş ayarın
// damgası yoktur (0): değiştirilmiş bir değerin yerini alamaz, kendisi her değiştirilmiş değeri kabul eder.
function mergeSettings(local, snap, max, res) {
  const keyTs = isObj(local.keyTs) ? local.keyTs : (local.keyTs = {});
  const rs = snap.settings;
  if (!isObj(rs)) return;
  // keyTs göndermeyen cihaz eski sürümdür: tek damgası, gönderdiği her ayarın damgası sayılır.
  const perKey = isObj(snap.keyTs) ? snap.keyTs : null;
  const block = stamp(snap.settingsTs, max);
  const taken = {};
  let top = 0;
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    // Yalnızca bilinen ve cihaza özgü olmayan ayarlar.
    if (LOCAL_ONLY_SETTINGS.includes(k) || !Object.hasOwn(rs, k)) continue;
    const t = perKey ? tsOf(perKey, k, max) : block;
    if (t <= tsOf(keyTs, k)) continue;
    // Önce tür (liste ise metin listesi), sonra ayarın kendi kuralı: aralık dışı sayı sınıra çekilir, listenin
    // bozuk girişleri atılır, geçersiz değer hiç alınmaz.
    const v = rs[k];
    if (Array.isArray(def) ? !(Array.isArray(v) && v.every((x) => typeof x === 'string')) : typeof v !== typeof def) continue;
    const c = cleanSetting(k, v);
    if (c === undefined) continue;
    keyTs[k] = t;
    top = Math.max(top, t);
    // Her adrese uyan bir atlama girişi kopyadan alınmaz: bağlı cihazın bütün trafiği doğrudan çıkardı.
    const value = k === 'bypass' ? c.filter((x) => /[a-z0-9]/.test(x) && !x.endsWith('/0')) : c;
    if (JSON.stringify(value) !== JSON.stringify(local.settings[k])) taken[k] = value;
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
function mergeSources(local, snap, max, res) {
  // srcTs göndermeyen cihaz eski sürümdür: liste damgası, gönderdiği her kaynağın damgası sayılır.
  const perSrc = isObj(snap.srcTs) ? snap.srcTs : null;
  const block = stamp(snap.sourcesTs, max);
  const srcTs = isObj(local.srcTs) ? local.srcTs : (local.srcTs = {});
  const dels = tombstones(local.srcDel);
  const rdels = tombstones(snap.srcDel, max);
  const list = Array.isArray(local.sources) ? local.sources : [];
  const byId = new Map(list.map((s) => [s.id, s]));
  const customs = list.filter((s) => s.custom).length;
  const fresh = [];
  const swap = new Map();
  const gone = new Set();
  const seen = new Set();
  let top = 0;
  for (const raw of Array.isArray(snap.sources) ? snap.sources.slice(0, MAX_SOURCES) : []) {
    const rs = cleanSource(raw);
    if (!rs || seen.has(rs.id)) continue;
    seen.add(rs.id);
    const t = perSrc ? tsOf(perSrc, rs.id, max) : block;
    const ls = byId.get(rs.id);
    // Kimlik çakışması (varsayılan kaynağın kimliğini taşıyan kullanıcı kaynağı ya da tersi) ve bu sürümde
    // olmayan varsayılan kaynak alınmaz.
    if (ls ? !ls.custom !== !rs.custom : !rs.custom || DEFAULT_IDS.has(rs.id)) continue;
    if (rs.custom) {
      // Gönderenin kendi silme kaydı bu hâlinden eski değilse kaynak onda da silinmiştir.
      if (rdels.has(rs.id) && rdels.get(rs.id) >= t) continue;
      if (!ls) {
        // Burada silinmiş kaynak, silindikten sonra değiştirilmediyse geri gelmez.
        if (dels.has(rs.id) && dels.get(rs.id) >= t) continue;
        if (customs + fresh.length >= MAX_SOURCES) continue; // toplam da sınırlıdır: her özet bin kaynak ekleyemez
        fresh.push(rs);
        if (t) srcTs[rs.id] = t;
        top = Math.max(top, t);
        continue;
      }
    }
    if (t <= tsOf(srcTs, rs.id)) continue;
    srcTs[rs.id] = t;
    top = Math.max(top, t);
    if (form(ls) === JSON.stringify(rs)) continue;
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
  let delChanged = false;
  for (const [id, t] of rdels) {
    const ls = byId.get(id);
    // Silme, kaynağın yereldeki son hâlinden yeniyse geçerlidir (silindikten sonra düzenlenen kaynak kalır).
    if (ls && ls.custom && t > tsOf(srcTs, id)) {
      gone.add(id);
      delete srcTs[id];
    }
    if (t > (dels.get(id) || 0)) {
      dels.set(id, t);
      top = Math.max(top, t);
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

// 1.2.7'den yükseltme (damga haritaları yok): varsayılandan farklı her ayar ve kaynak seçimi ile kullanıcı kaynakları
// o sürümün tek damgasını alır (yoksa 1: değiştirilmemişten yeni, her gerçek değişiklikten eski).
export function initSyncMeta({ settings, settingsTs, sources, sourcesTs, keyTs, srcTs } = {}) {
  if (!isObj(keyTs)) {
    keyTs = {};
    const t = stamp(settingsTs, Infinity) || 1;
    for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
      if (LOCAL_ONLY_SETTINGS.includes(k) || !isObj(settings) || !Object.hasOwn(settings, k)) continue;
      if (JSON.stringify(settings[k]) !== JSON.stringify(def)) keyTs[k] = t;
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

// Özeti chrome.storage.sync'e sığacak şekilde (gerekirse proxy sayısını azaltarak) paketler.
// Dönüş: { items: { pxs_meta, pxs_0.. }, count, bytes }
export async function packForChromeSync(state, maxProxies = 2000) {
  let n = maxProxies;
  for (;;) {
    const snap = buildSnapshot(state, n);
    const data = await compress(snap);
    if (data.length <= SYNC_TOTAL_BYTES - 500 || n <= 50) {
      const parts = chunk(data);
      const items = { [SYNC_PREFIX + 'meta']: { ts: snap.ts, device: snap.device, parts: parts.length, count: snap.proxies.length } };
      parts.forEach((p, i) => (items[SYNC_PREFIX + i] = p));
      return { items, count: snap.proxies.length, bytes: data.length, ts: snap.ts };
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
