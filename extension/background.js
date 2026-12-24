// ProxyScout arka plan servisi: liste indirme, proxy testi, proxy'ye bağlanma, otomatik geçiş.
// Kayıtlar ve hatalar dil anahtarı olarak tutulur; arayüz bunları seçili dilde gösterir (lib/messages.js).
import { IS_FIREFOX, HAS_BROWSER_SYNC, HAS_WEB_AUTH, RTC_SHUT, authRedirectUrl, credsSyncAllowed } from './lib/platform.js';
import { DEFAULT_SETTINGS, sanitizeSettings, routeScope } from './lib/settings.js';
import { DEFAULT_SOURCES, enabledTypes } from './lib/sources.js';
import { siteHost, siteHostname, siteInfo } from './lib/sites.js';
import { parseProxyList, parseManualList, proxyId, isPublicIPv4, needsPassword } from './lib/parse.js';
import { buildPac, findProxy, toProxyInfo, directiveFor, checkMarker, directMarker, markDirect, httpsCheckHost, activeCheckHost, cleanSiteEntry, HTTPS_CHECK_DOMAIN } from './lib/pac.js';
import { asksWindows, canGuard, guard, guarding } from './lib/signin.js';
import { t, has, setLang, resolveLang, SETTING_ERRORS } from './lib/i18n.js';
import { Throttle, OpenConnections } from './lib/throttle.js';
import { loadGeo } from './lib/geoip.js';
import { buildSnapshot, mergeSnapshot, packForChromeSync, unpackFromChromeSync, SYNC_PREFIX, stampSettings, stampSources, initSyncMeta, cleanSource, ROW_LABELS, clampLocalStamps, snapshotId, isSnapshot, saying, lacksPush, lacksSecrets, holdsCopy, later, markFav, markMine } from './lib/sync.js';
import { createDriveClient, authUrl, parseAuthRedirect, fetchEmail, BUILTIN_CLIENT_ID } from './lib/drive.js';

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
// IPv4 ya da IPv6 adresine benzeyen metin (en çok 45 karakter): uzak yanıttan gelen adres ancak böyleyse saklanır.
const isIp = (s) => typeof s === 'string' && s.length <= 45 && (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) || (s.includes(':') && /^[0-9a-f:.]+$/i.test(s)));
const PROXY_HEADER_RE = /^(via|x-forwarded-for|x-forwarded|forwarded|forwarded-for|x-real-ip|client-ip|x-client-ip|x-proxy-id|proxy-connection|x-proxy-connection|x-bluecoat-via|x-originating-ip|proxy-agent)$/i;
const PROXY_ENV_RE = /\b(HTTP_)?(VIA|X[-_]FORWARDED[-_]FOR|FORWARDED|X[-_]REAL[-_]IP|CLIENT[-_]IP|PROXY[-_]CONNECTION)\b/i;

const S = {
  proxies: new Map(),
  settings: { ...DEFAULT_SETTINGS },
  sources: [],
  active: { enabled: false, id: null, autoSwitch: false, since: null },
  connecting: null,
  token: '',
  realIp: null,
  job: null,
  logs: [],
  control: 'controllable_by_this_extension',
  deviceId: '',
  settingsTs: 0,          // ayarların / kaynakların son değiştiği an (senkronda son yazan kazanır)
  sourcesTs: 0,
  keyTs: {},              // ayar başına ve kaynak başına değişiklik anı, silinen kullanıcı kaynakları (bkz. lib/sync.js)
  srcTs: {},
  srcDel: [],
  acks: {},               // birleştirilmiş özetlerin onayı (bkz. lib/sync.js mergeAcks)
  whole: {},              // aynısı, şifreleri ve liste adresleriyle birlikte alınmış olanlar
  pairs: {},              // cihaz → doğrudan alınan son kopyasının [yazıldığı, alındığı] anı: saat farkı buradan bilinir
  sync: { chrome: {}, drive: {} },
};

const ports = new Set();
let ready = init();

// ---------------------------------------------------------------- başlangıç

// Depolama geçici olarak yanıt vermeyebilir: ilk okuma birkaç kez denenir (istekler ve komutlar bu sürede bekler).
async function readState(keys) {
  for (let i = 0; ; i++) {
    try {
      return await chrome.storage.local.get(keys);
    } catch (e) {
      if (i === 4) throw e;
      await sleep(250 << i);
    }
  }
}

// Kullanıcının eklemediği (mine) ve favorilemediği kayıt ancak internetten erişilen bir IPv4 adresiyse saklanır:
// listelerden gelen özel ağ adresleri yoklanmaz. Kullanıcının kendi kayıtlarına dokunulmaz.
const keepProxy = (p) => !!(p.mine || p.fav) || isPublicIPv4(p.host);

async function init() {
  const d = await readState(['proxies', 'settings', 'sources', 'active', 'markKey', 'token', 'realIp', 'sync']);
  // Yalnızca bu ilk okuma vazgeçilmezdir. Sonraki adımlardan biri hata verse de init tamamlanmalı: ready reddedilirse
  // hiçbir komut (proxy'yi kapatmak dahil) çalışmaz, Firefox'ta istekler tarayıcının kendi rotasına düşer.
  const step = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      log('err', 'log.jobError', { label: 'init', err: errParam(e) });
    }
  };
  // İşaret anahtarı "markKey" adıyla saklanır. 1.2.7'nin "token" kaydı kullanılmaz ve silinir: o sürüm anahtarı
  // isteklerin adresine yazıyordu, onu görmüş bir sunucu ya da proxy yeni işaretleri de üretebilirdi.
  S.token = typeof d.markKey === 'string' && /^[0-9a-f]{32}$/.test(d.markKey) ? d.markKey : randomHex(16);
  if (S.token !== d.markKey) await step(() => chrome.storage.local.set({ markKey: S.token }));
  if ('token' in d) await step(() => chrome.storage.local.remove('token'));
  const stored = d.settings && typeof d.settings === 'object' && !Array.isArray(d.settings) ? d.settings : {};
  const sy = d.sync || {};
  // 1.2.7'den yükseltme: daha önce senkrona yazmış kurulumda şifre senkronu açık kalır (diğer cihazlar şifresiz
  // kalmasın), yazmamışsa kapalı başlar. Karar bir kez verilir ve kaydedilir.
  let undecided = false;
  if (!Object.hasOwn(stored, 'syncCreds')) {
    stored.syncCreds = !!(sy.chrome?.lastPush || sy.drive?.lastPush);
    undecided = !(await step(() => chrome.storage.local.set({ settings: stored }).then(() => true)));
  }
  // Kayıtlı ayarlar doğrulanarak alınır (eski sürümün yazdığı "zaman aşımı 0" gibi değerler düzelir).
  S.settings = sanitizeSettings({ ...DEFAULT_SETTINGS, ...stored });
  if (undecided) await trySave('settings'); // karar yazılamadı: bir gönderimden sonra yeniden verilseydi "açık" çıkardı
  setLang(resolveLang(S.settings.lang));
  S.sources = mergeSources(d.sources);
  const { row, ...active } = d.active || {};
  S.active = { ...S.active, ...active };
  S.realIp = d.realIp || null;
  // Bozuk kayıtlar ve listelerden gelmiş özel ağ adresli kayıtlar atılır (bkz. keepProxy). Bağlı olunan kayıt kalır:
  // silinseydi bağlantı sessizce kapanır, trafik doğrudan çıkardı.
  let fixed = 0;
  let purged = 0;
  const list = Array.isArray(d.proxies) ? d.proxies : [];
  // Liste diske sığmadıysa bağlı proxy orada olmayabilir: satırı bağlantı kaydından alınır (bkz. RECORDS.active).
  if (S.active.enabled && row && !list.some((p) => p?.id === row.id)) list.push(row), fixed++;
  for (const p of list) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.type !== 'string' || typeof p.host !== 'string') {
      fixed++;
      continue;
    }
    if (!keepProxy(p) && !(S.active.enabled && S.active.id === p.id)) {
      purged++;
      continue;
    }
    for (const k of ['country', 'countryName', 'city', 'isp']) if (k in p && typeof p[k] !== 'string') delete p[k], fixed++;
    S.proxies.set(p.id, p);
  }
  if (purged) log('warn', 'log.purged', { n: purged });
  fixed += purged;
  if (adoptOrphans()) fixed++; // eski sürüm sahipsiz kalan kayıtları saklamıyordu
  // Ülkesi bilinmeyen proxy'lere çevrimdışı veritabanından ülke ata (eski kayıtlar için).
  await step(async () => {
    const rows = [...S.proxies.values()].filter((p) => !p.country);
    const geo = rows.length && (await loadGeo()); // çalışan her uyanışında veritabanını yüklemesin
    for (const p of rows) if (geoFill(geo, p)) fixed++;
  });
  if (fixed) scheduleSave();
  // Proxy'si listede olmayan bağlantı kayıtta da kapatılır: adres listeye yeniden gelince kendiliğinden açılmasın.
  if (inList(S.active) !== S.active) {
    if (S.active.enabled) log('warn', 'log.activeMissing');
    S.active = inList(S.active);
    trySave('active');
  }
  S.deviceId = sy.deviceId || randomHex(8);
  S.settingsTs = sy.settingsTs || 0;
  S.sourcesTs = sy.sourcesTs || 0;
  S.sync = { chrome: sy.chrome || {}, drive: sy.drive || {} };
  const map = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : null);
  S.acks = map(sy.acks) || {};
  S.whole = map(sy.whole) || { ...S.acks };
  S.pairs = map(sy.pairs) || {};
  // Ayar / kaynak başına damgalar 1.2.7'de yoktu: ilk açılışta o sürümün tek damgasından türetilir (var olan aynen kalır).
  await step(() => Object.assign(S, initSyncMeta({ settings: S.settings, settingsTs: S.settingsTs, sources: S.sources, sourcesTs: S.sourcesTs, keyTs: sy.keyTs, srcTs: sy.srcTs })));
  S.srcDel = Array.isArray(sy.srcDel) ? sy.srcDel : [];
  const healed = await step(healStamps);
  if (healed || !sy.deviceId || S.keyTs !== sy.keyTs || S.srcTs !== sy.srcTs) await trySave('sync');
  await step(async () => {
    const ap = await applyProxy({});
    // Kayıtlı bağlantı yürürlüğe konamadıysa (ayar yazılamadı ya da denetimi başkasında) bağlı görünmesin.
    if (ap.ok || !S.active.enabled) return;
    S.active = { ...S.active, failed: ap.error ? 'apply' : 'control' };
    if (!ap.error) log('err', 'log.controlLost');
    trySave('active');
  });
  await step(setupAlarms);
  // Düzeltilen damgalarla yeniden gönderilir (ileri tarihe kurulmuş gönderim alarmı da yenilenir).
  if (healed) scheduleSyncPush();
  else await step(resumePush);
}

// Açılışta diğer cihazların kaydettiği listeyi al (init'i bekletmeden). Servis çalışanı her uyanışında baştan
// çalıştığı için yalnızca açık bir hedefin son yoklaması 14 dakikadan eskiyse; gerisini 15 dakikalık alarm yapar.
ready.then(() => (resumeWipes(), pullDue(14) && syncPullAll())).catch(() => {});
// Doğrulanırken yarıda kalmış bağlantı (tarayıcı o sırada kapanmış) açılışta hemen yeniden doğrulanır; Firefox'ta
// sayfaları bekletilen de (bkz. signIn).
ready.then(() => (signIn.size ? watchActive() : recheckRoute())).catch(() => {});

// Kayıtlı kaynakları varsayılanlarla birleştir. Eski sürümün tür başına ayrı kaynakları
// (ör. "proxyscrape-http") yeni gruplu yapıya taşınmaz; kullanıcının eklediği kaynaklar korunur.
function mergeSources(stored) {
  const defs = DEFAULT_SOURCES.map((s) => ({ ...s }));
  if (!Array.isArray(stored)) return defs;
  stored = stored.filter((s) => s && typeof s === 'object'); // bozuk bir kayıt init'i düşürmesin
  const byId = new Map(stored.map((s) => [s.id, s]));
  const out = defs.map((d) => {
    const s = byId.get(d.id);
    if (!s) return d;
    const { enabled, types, lastFetch, lastCount, lastNew, error, failed } = s;
    return { ...d, enabled: enabled ?? d.enabled, types, lastFetch, lastCount, lastNew, error, failed };
  });
  const custom = stored
    .filter((s) => s.custom && !ROW_LABELS.has(s.id))
    .map((s) => (s.feeds ? s : { id: s.id, name: s.name, custom: true, enabled: s.enabled, feeds: [{ type: s.type || 'http', url: s.url }] }));
  return [...custom, ...out];
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('manager.html') });
});

chrome.runtime.onStartup.addListener(() => ready);

// Firefox, dinleyen yokken güncellemeyi hemen kurup eklentiyi yeniden başlatır; arka plan sayfası yokken
// proxy.onRequest de yoktur, istekler doğrudan çıkar. Dinleyen varken güncelleme, eklenti yeniden başlayana dek bekler.
let updateWaiting = false;

// Bekleyen güncelleme, yeniden başlamanın bir şey bozmayacağı anda kurulur: proxy kapalı, sayfa açık değil, süren iş
// (awakeCount) yok, her şey kayıtta. Yeniden başlayan eklenti kayıttakini geri yükler.
async function applyUpdate() {
  if (!updateWaiting) return false;
  if (saveTimer) await saveNow();
  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;
  chrome.runtime.reload();
  return true;
}
const checkUpdate = () => applyUpdate().catch(() => false);

if (IS_FIREFOX)
  chrome.runtime.onUpdateAvailable?.addListener(async () => {
    updateWaiting = true;
    await ready;
    if (!(await checkUpdate())) log('info', 'log.updateHeld');
  });

// ---------------------------------------------------------------- yardımcılar

function randomHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// HTTPS üzerinden okunan çıkış adresi. HTTP testindekini proxy'nin kendisi yazmış olabilir: adres değişince eski
// adresin konumu da gider.
function setExit(geo, p, ip) {
  if (!ip || ip === p.exitIp) return;
  p.exitIp = ip;
  if (p.city === undefined) return;
  for (const k of ['country', 'countryName', 'city', 'isp']) delete p[k];
  geoFill(geo, p);
}

// Çevrimdışı IP → ülke veritabanından ülke kodunu yaz (indirme/içe aktarma anında, test beklemeden).
function geoFill(geo, p) {
  const cc = geo.lookup(p.host);
  if (!cc) return false;
  p.country = cc;
  return true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// MV3 servis çalışanı 30 sn olay ya da API çağrısı görmezse sonlandırılır (süren ağ isteği sayılmaz): uzun işler
// boyunca 20 saniyede bir API çağrılır. Dönen işlev bırakır.
let awakeCount = 0;
let awakeTimer = null;
function keepAwake() {
  if (!awakeCount++) awakeTimer = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (!--awakeCount) clearInterval(awakeTimer);
  };
}
const rnd = () => Math.random().toString(36).slice(2, 10);
const fmt = (p) => `${p.host}:${p.port}`;

// Durdurulmuş ya da bitmiş iş: onun adına artık istek başlatılmaz.
const jobOff = (job) => !!job && (job.cancelled || job.ended);

// Bekleme; bir işin içindeyse Durdur keser.
function pause(ms, job) {
  return new Promise((done) => {
    if (jobOff(job)) return done();
    const ctrl = new AbortController();
    const end = () => (clearTimeout(timer), job?.ctrls.delete(ctrl), done());
    const timer = setTimeout(end, ms);
    ctrl.signal.addEventListener('abort', end);
    job?.ctrls.add(ctrl);
  });
}

// Chromium'un göndermeden reddettiği istek (bkz. lib/throttle.js) proxy ya da site hakkında bir sonuç değildir ('held').
const throttle = new Throttle();
const held = () => new Error('held');
const connections = new OpenConnections();

// Adrese yeniden istek gönderilebileceği anı bekler; patience ms'den uzaksa hemen 'held' hatası atar.
async function waitTurn(url, patience, job) {
  const end = performance.now() + patience;
  for (let at; (at = throttle.until(url)) > performance.now() && !jobOff(job); ) {
    if (at > end) throw held();
    await pause(Math.ceil(at - performance.now()), job);
  }
}

// Proxy şifre (false) ya da Windows oturumu (true; bkz. hearOwn) istediği için kesilen kendi isteklerimiz. Firefox bunu
// bağlantı hatası gibi bildirir; Chrome 407 yanıtı verir, reddedilen tünelde hata ancak gövdesi okunurken çıkardı.
const authCut = new Map();

// Chrome, kuralın kestiği isteği (bkz. lib/signin.js) fetch()'e bağlantı hatası gibi verir; nedenini birkaç ms sonra
// olaylarla bildirir. Yalnızca denetimlerin adresleri dinlenir: her isteği dinlemek çalışanı hep ayakta tutardı.
const VERIFY_HOSTS = ['api.ipify.org', 'icanhazip.com', 'www.wikipedia.org'];
let heardJudge = null; // dinlenen test sunucusu; null: dinlenmiyor
const isHeard = (u) => heardJudge !== null && (u.hostname === heardJudge || u.hostname.endsWith('.' + HTTPS_CHECK_DOMAIN) || VERIFY_HOSTS.includes(u.hostname));
const outcomes = new Map(); // adres → nedeni gelince çağrılacak işlev
const onAsked = (d) => void (asksWindows(d) && isOwn(d) && authCut.set(d.url, true));
const onFailed = (d) => void (isOwn(d) && outcomes.get(d.url)?.());
function hearOwn(want) {
  const judge = want && canGuard() ? new URL(S.settings.judgeUrl).hostname : null;
  if (judge === heardJudge) return;
  const { onHeadersReceived, onErrorOccurred } = chrome.webRequest;
  onHeadersReceived.removeListener(onAsked);
  onErrorOccurred.removeListener(onFailed);
  heardJudge = judge;
  if (judge === null) return;
  const filter = { urls: [judge, '*.' + HTTPS_CHECK_DOMAIN, ...VERIFY_HOSTS].map((h) => `*://${h}/` + '*'), types: ['xmlhttprequest'] };
  onHeadersReceived.addListener(onAsked, filter, ['responseHeaders']);
  onErrorOccurred.addListener(onFailed, filter);
}
// Yanıtı beklenen, bir proxy'den geçen isteklerimiz: koruma kalkarken kesilirler, 407 yanıtı ondan sonra da gelebilir.
const routed = new Set();
const inForce = new Set(); // tarayıcıda yürürlükte olabilecek rotalar, eskiden yeniye: son yazılan ve yazılmakta olanlar
const routeOf = (cfg, u) => (canGuard() && cfg?.token ? findProxy(cfg, u.href, siteHostname(u.href)) : 'DIRECT');

// Proxy'lerin isteklerimize son yanıtları (rota → performance.now()): Windows oturumunu istedi / istemeden yanıtladı.
// İsteyen, o sırada bağlı olmasa da yazılır: otomatik geçiş aday bulamayınca ona dönebilir.
const asks = new Map();
let answered = { route: null, at: -Infinity };
const askedSince = (p, t0) => (asks.get(directiveFor(p)) >= t0 ? true : answered.route === directiveFor(p) && answered.at >= t0 ? false : null);
// Adaylar denendikten sonra dönülen proxy: bu sırada oturumu istediyse kapalı geri konur.
const heldBack = (p, t0, hold, failed) => (askedSince(p, t0) ? { hold: true, failed: 'auth' } : { hold, failed });
// İsteyen proxy sayfalara o anda kapatılır (bkz. applyRoute); yeniden açmaya bütün denetimler bitince bakılır.
function sawReply(route, epoch, asked) {
  if (route === 'DIRECT' || !heldSince(epoch)) return;
  if (asked) asks.set(route, performance.now());
  const act = S.active.enabled && S.proxies.get(S.active.id);
  if (!act || route !== directiveFor(act)) return;
  if (!asked) answered = { route, at: performance.now() };
  if (!asked || S.active.hold) return;
  S.active = { ...S.active, hold: true, ...(!S.connecting && { failed: 'auth' }) };
  trySave('active');
  applyProxy();
  scheduleFlush();
}

// stay: istek koruma kalkarken de sürer (liste indirme: sayfaların isteklerinden farkı yoktur, bkz. docs/SECURITY.md).
async function request(url, { stay, ...opts } = {}) {
  const t0 = performance.now();
  const u = new URL(url);
  const { href } = u;
  const outcome = isHeard(u) && new Promise((r) => outcomes.set(href, r));
  const epoch = controlEpoch;
  const route = routeOf(routeCfg, u);
  const cut = new AbortController();
  let { signal } = opts;
  if (!stay && (route !== 'DIRECT' || [...inForce].some((cfg) => routeOf(cfg, u) !== 'DIRECT'))) routed.add(cut), (signal = AbortSignal.any([cut.signal, ...(signal ? [signal] : [])]));
  try {
    const res = await fetch(url, { cache: 'no-store', credentials: 'omit', ...opts, signal });
    connections.answered(performance.now(), /close/i.test(res.headers.get('connection')));
    if (!IS_FIREFOX) throttle.answered(url, res.status, performance.now());
    if (authCut.has(href)) throw new Error('auth');
    sawReply(route, epoch, false);
    return res;
  } catch (e) {
    if (e?.name === 'AbortError' || cut.signal.aborted) throw e;
    const at = performance.now();
    if (outcome && !authCut.has(href)) await Promise.race([outcome, sleep(200)]);
    throw authCut.has(href) ? new Error('auth') : throttle.until(url) > t0 ? held() : Object.assign(e, { at });
  } finally {
    if (authCut.has(href)) sawReply(route, epoch, authCut.get(href));
    authCut.delete(href);
    outcomes.delete(href);
    routed.delete(cut);
  }
}

// Zaman aşımlı fetch; gövde aynı süre içinde, en çok max bayt okunur (sınırda kesildiyse truncated).
// job verilirse istek yalnızca o işin "Durdur" komutuyla iptal edilir; group: iptal denetleyicisinin ekleneceği küme.
async function fetchText(url, ms, { max = 1 << 20, group, onData, ...opts } = {}, job) {
  if (jobOff(job)) throw new DOMException('cancelled', 'AbortError');
  const ctrl = new AbortController();
  job?.ctrls.add(ctrl);
  group?.add(ctrl);
  const timer = setTimeout(() => ctrl.abort(), ms);
  const t0 = performance.now();
  try {
    const res = await request(url, { ...opts, signal: ctrl.signal });
    let text = '';
    let truncated = false;
    if (res.body && res.type !== 'opaqueredirect') {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      for (let left = max; ; ) {
        const { done, value } = await reader.read();
        if (done) break;
        onData?.(value.length);
        truncated = value.length > left;
        text += dec.decode(truncated ? value.subarray(0, left) : value, { stream: true });
        left -= value.length;
        if (truncated) break;
      }
      text += dec.decode();
      if (truncated) reader.cancel().catch(() => {});
    }
    return { res, text, ms: Math.round(performance.now() - t0), truncated };
  } finally {
    clearTimeout(timer);
    job?.ctrls.delete(ctrl);
    group?.delete(ctrl);
  }
}

// Ağ hatası → hata kodu (lib/messages.js içindeki "err.*"). job: isteği yapan iş (varsa).
function errCode(e, job) {
  if (e?.name === 'AbortError') return job?.cancelled ? 'cancelled' : 'timeout';
  return e?.message === 'held' || e?.message === 'auth' ? e.message : 'connect';
}

const errParam = (e) => (has(e?.message) ? '@' + e.message : e?.message || String(e));

async function runPool(items, limit, fn, job) {
  let i = 0;
  const n = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length && !job?.cancelled) {
        const wait = connections.wait(performance.now());
        if (!wait) {
          await fn(items[i++]);
          continue;
        }
        if (job && !job.waited) (job.waited = true), log('info', 'log.connsFull');
        await pause(wait, job);
      }
    }),
  );
}

// ---------------------------------------------------------------- arayüze yayın

const dirty = new Set();
let removed = [];
let pendingLogs = [];
let flushTimer = null;

let rowsRev = 0; // listede bir kayıt değiştikçe artar: hiçbir şey değiştirmeyen iş senkrona yazılmaz (bkz. startJob)
function touch(p) {
  rowsRev++;
  dirty.add(p.id);
  scheduleFlush();
}

function scheduleFlush() {
  if (!flushTimer) flushTimer = setTimeout(flush, 300);
}

function flush() {
  clearTimeout(flushTimer);
  flushTimer = null;
  updateBadge();
  const rows = [...dirty].map((id) => S.proxies.get(id)).filter(Boolean);
  const msg = { ...patch(), removed, logs: pendingLogs };
  dirty.clear();
  removed = [];
  pendingLogs = [];
  postRows(ports, msg, rows);
}

const patch = () => ({
  type: 'patch', proxies: [], removed: [], logs: [], job: jobView(), active: S.active, connecting: S.connecting, realIp: S.realIp, control: S.control, sync: syncView(),
});

// Tarayıcı 64 MiB'yi aşan iletiyi reddeder, sayfalar da boş kalırdı: satırların ilk parçası iletinin kendisiyle, kalanı
// ardından güncelleme iletileriyle gider. more: tam durumun devamı var, sayfa hepsini bekler (lib/ui.js).
const ROWS_MAX = 5000;
function postRows(to, msg, rows) {
  const first = rows.slice(0, ROWS_MAX);
  const all = [msg.type === 'full' ? { ...msg, state: { ...msg.state, proxies: first } } : { ...msg, proxies: first }];
  for (let i = ROWS_MAX; i < rows.length; i += ROWS_MAX) all.push({ ...patch(), proxies: rows.slice(i, i + ROWS_MAX) });
  if (msg.type === 'full') for (const m of all.slice(0, -1)) m.more = true;
  for (const port of to) for (const m of all) port.postMessage(m);
}

function broadcastFull() {
  dirty.clear();
  removed = [];
  pendingLogs = [];
  postRows(ports, { type: 'full', state: fullState() }, [...S.proxies.values()]);
  updateBadge();
}

function fullState() {
  return {
    proxies: [...S.proxies.values()],
    settings: S.settings,
    sources: S.sources,
    active: S.active,
    connecting: S.connecting,
    job: jobView(),
    realIp: S.realIp,
    logs: S.logs,
    control: S.control,
    sync: syncView(),
    defaults: { settings: DEFAULT_SETTINGS },
  };
}

function jobView() {
  if (!S.job) return null;
  const { ctrls, rev, ...v } = S.job;
  return v;
}

// Kayıt satırı: metin değil, dil anahtarı + parametreler. "@" ile başlayan parametreler de çevrilir.
function log(level, key, params = {}) {
  const e = { t: Date.now(), level, key, params };
  S.logs.push(e);
  if (S.logs.length > 500) S.logs.splice(0, S.logs.length - 500);
  pendingLogs.push(e);
  scheduleFlush();
}

chrome.runtime.onConnect.addListener(async (port) => {
  if (port.name !== 'ui') return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  // Sayfa bağlantının canlı olduğunu yoklar (lib/ui.js createStore).
  port.onMessage.addListener((msg) => msg?.type === 'ping' && port.postMessage({ type: 'pong' }));
  await ready;
  postRows([port], { type: 'full', state: fullState() }, [...S.proxies.values()]);
});

// ---------------------------------------------------------------- kalıcı kayıt

// Doğrulanmakta olan bağlantı, onu hangi komut yazarsa yazsın "doğrulanmadı" diye kaydedilir: tarayıcı o sırada
// kapanırsa açılışta "bağlı" görünmez, yeniden doğrulanır.
const activeNow = () => (S.connecting && !S.active.failed ? { ...S.active, failed: 'pending' } : S.active);
const storedRow = ({ checking, ...rest }) => rest;

// Kaydın parçaları.
const RECORDS = {
  proxies: () => ({ proxies: [...S.proxies.values()].map(storedRow), realIp: S.realIp }),
  // Bağlı proxy'nin satırıyla birlikte: liste diske sığmasa da yeniden başlayan eklenti bağlantıyı sürdürebilsin.
  active: (_, p = S.active.enabled && S.proxies.get(S.active.id)) => ({ active: { ...activeNow(), ...(p && { row: storedRow(p) }) } }),
  settings: () => ({ settings: S.settings }),
  sources: () => ({ sources: S.sources }),
  // Liste aynı yazmada değilse (rows) satırları diske inmemiş kopyalar burada "alındı" görünmez: yeniden açılan
  // tarayıcı onları bir daha birleştirir. Kimlik de o kayıtlardandır: yenisiyle her açılışta bir daha değişirdi.
  sync: (rows, old = rows ? null : unmerged[0]) => ({
    sync: { deviceId: (old || S).deviceId, settingsTs: S.settingsTs, sourcesTs: S.sourcesTs, keyTs: S.keyTs, srcTs: S.srcTs, srcDel: S.srcDel, acks: (old || S).acks, whole: (old || S).whole, pairs: S.pairs, chrome: { ...S.sync.chrome, ...old?.chrome }, drive: { ...S.sync.drive, ...old?.drive } },
  }),
};

// Yazılamayan parça unsaved'da kalır ve yazılana dek, arası açılarak (1 sn … 1 dk) yeniden denenir. Bir süre çalışan
// ayakta tutulur: boşta sonlansaydı değişiklik yiterdi.
const unsaved = new Set();
let writing = 0; // yazılmakta olan parça sayısı
let saveTimer = null;
let retry = null; // süren kayıt sorunu: { n, since, parts (geri çevrilenler), awake, soon }
const RETRY_AWAKE = 7 * 60000;

// Birlikte verilen parçalar tek yazmadır: ya hepsi kaydedilir ya hiçbiri (yeni damga eski değerin üstünde kalmaz).
// Yazılana dek sonraki kayıtlarda da birlikte giderler. Büyük liste hiçbirini kendine bağlamaz: sığmayabilir.
let tied = [];
const withTied = (keys) => [...new Set([...keys, ...tied.filter((set) => set.some((k) => keys.includes(k))).flat()])];
// Satırları henüz diske inmemiş her kopya için, ondan önceki kimlik ve "alındı" kayıtları (bkz. takeRemote, RECORDS.sync).
let unmerged = [];
const marksOf = ({ seen, seenTs, sent }) => ({ seen: seen ?? (seenTs ? undefined : []), seenTs, sent });

const save = (...keys) => put(keys);
// Hata fırlatmayan kayıt: yazılamadıysa hatayı döndürür (yazılana dek yeniden denenir).
const trySave = (...keys) => put(keys).then(() => null, (e) => e);

// retrying: bekleyenler zaten yeniden yazılıyor (saveNow); başarısı onları bir daha başlatmaz.
async function put(asked, retrying) {
  const rows = asked.includes('proxies');
  const landing = rows ? unmerged : [];
  const keys = withTied(landing.length ? [...asked, 'sync'] : asked);
  const set = keys.filter((k) => k !== 'proxies');
  tied = [...tied.filter((x) => !x.some((k) => set.includes(k))), ...(set.length > 1 ? [set] : [])];
  for (const k of keys) unsaved.delete(k);
  writing++;
  try {
    await chrome.storage.local.set(Object.assign({}, ...keys.map((k) => RECORDS[k](rows))));
    tied = tied.filter((x) => x !== set);
    unmerged = unmerged.filter((m) => !landing.includes(m));
    for (const k of keys) retry?.parts.delete(k);
    if (retry?.parts.size) retrying || (clearTimeout(saveTimer), (saveTimer = setTimeout(saveNow, 0))); // depolama düzelmiş
    else if (retry && writing === 1) retry.awake(), (retry = null);
  } catch (e) {
    for (const k of keys) unsaved.add(k);
    if (!retry) (retry = { n: 0, since: performance.now(), parts: new Set(), awake: keepAwake() }), log('err', 'log.saveFail', { err: errParam(e) });
    for (const k of keys) retry.parts.add(k);
    if (!saveTimer) {
      retry.soon = false;
      if (performance.now() - retry.since > RETRY_AWAKE) retry.awake();
      saveTimer = setTimeout(saveNow, Math.min(60000, 500 * 2 ** ++retry.n));
    }
    throw Object.assign(e, { unsaved: true }); // çağıran, kayıt hatasını diğer hatalardan ayırır
  } finally {
    writing--;
  }
}

// Bekleyen parçaların tümünü yazar (birlikte verilmiş olanlar bir kez, birlikte); büyük liste en sonda.
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const again = (k) => put([k], true).catch(() => {});
  // Süren işin sonuçları "gönderilecek" işaretinden sonra yazılır: iş yarıda kalsa da diğer cihazlara ulaşırlar. İşaret
  // listeye bağlanmaz: sığmayan liste, kullanıcının sonraki kararlarını da geri çevirtirdi.
  if (S.job && S.job.rev !== rowsRev && unsaved.has('proxies') && markDue()) await again('sync');
  const parts = [...unsaved].filter((k) => k !== 'proxies');
  await Promise.all([...parts, 'proxies'].map((k) => unsaved.has(k) && again(k)));
}

// Liste sık değişir ve büyüktür: kaydı biriktirilir. soon: kullanıcının değişikliği iş sürerken de hemen yazılır.
function scheduleSave(soon) {
  unsaved.add('proxies');
  // Kayıt sorunu sürerken gelen değişiklik uzun yeniden deneme aralığını beklemez (bir kez öne alınır).
  const hurry = retry && !S.job && !retry.soon && (retry.soon = true);
  soon &&= !retry;
  if (soon || hurry) clearTimeout(saveTimer), (saveTimer = null);
  saveTimer ||= setTimeout(saveNow, soon ? 100 : S.job ? 8000 : 1000);
}

// Etkin kaydı saklar ve rotayı bellekteki duruma uydurur. Rota kaydı beklemez ("kapalı" görünürken istekler proxy'den
// geçmesin) ve kayıt hatasından etkilenmez (hata döner).
async function commitActive() {
  const [err] = await Promise.all([trySave('active'), applyProxy()]);
  return err;
}

// Listede olmayan proxy'ye bağlantı olmaz.
const inList = (a) => (a.id && !S.proxies.has(a.id) ? { ...a, enabled: false, id: null } : a);

// ---------------------------------------------------------------- proxy ayarı

let hostMap = {};
// Daima doğrudan istenen alan adları (iş sürerken "Benim proxy'lerim" liste adresleri; bkz. downloadSources).
let directHosts = [];
let warnedOtherExt = false;
// Yürürlükteki rota ve değişiklik sayacı: bir yoklama sürerken rota değiştiyse sonucu yazılmaz (bkz. refreshSites).
let routeCfg = {};
let routeKey = '';
let routeRev = 0;

// Firefox: her isteğe proxy.onRequest karar verir. own eklentinin kendi isteklerinin, tab geri kalan her isteğin
// yapılandırmasıdır (bkz. applyProxy). null = eklenti proxy'ye karışmıyor.
let ffProxy = null;

// İsteği eklentinin kendisi mi yaptı? Sekmesiz istek başka bir eklentinin ya da bir sitenin servis çalışanının da olabilir:
// kaynağına bakılır.
const OWN = chrome.runtime.getURL('');
const isOwn = (d) => d.tabId === -1 && `${d.originUrl || d.documentUrl || d.initiator || ''}/`.startsWith(OWN);

if (IS_FIREFOX) {
  // Üst düzeyde kaydedilir ve init'i bekler: açılıştaki istekler bağlı proxy varken doğrudan çıkmasın.
  chrome.proxy.onRequest.addListener(
    async (d) => {
      try {
        if (!/^(https?|wss?|ftp):/i.test(d.url)) return { type: 'direct' };
        await ready;
        if (!ffProxy) return { type: 'direct' };
        let host = '';
        try {
          host = new URL(d.url).hostname.replace(/^\[|\]$/g, '');
        } catch {}
        const own = isOwn(d);
        const info = toProxyInfo(findProxy(own ? ffProxy.own : ffProxy.tab, d.url, host));
        if (info.type === 'direct') return info;
        // Tarayıcının kendi istekleri eklentiye görünmez, yanıtları kesilemez: Windows oturumu isteyen proxy'ye gitmesinler.
        if (!own && wantsSignIn(info)) {
          checkSoon(); // proxy artık kabul ediyorsa sayfa bir sonraki denetimi beklemesin
          return [toProxyInfo('PROXY 0.0.0.0:9'), null];
        }
        // Chrome'un aksine Firefox, SOCKS5 proxy'ler için kullanıcı adı/şifreyi destekler.
        const cred = info.type === 'socks' && ffProxy.socksAuth[info.host + ':' + info.port];
        if (cred) Object.assign(info, { username: cred.user, password: cred.pass });
        // Sondaki null: proxy yanıt vermezse Firefox, tarayıcıda tanımlı proxy'ye geçmesin.
        return [info, null];
      } catch {
        // Karar verilemedi (ör. init başarısız oldu): proxy açıkken istek tarayıcının kendi rotasına düşeceğine
        // hiçbir yere gitmesin (kara delik).
        return S.active.enabled ? [toProxyInfo('PROXY 0.0.0.0:9'), null] : { type: 'direct' };
      }
    },
    { urls: ['<all_urls>'] },
  );
}

// Koruma açıksa ve proxy bağlıyken tarayıcı proxy'den geçmeyen UDP'yi (WebRTC) kullanmaz; proxy kapanınca ayar
// geri bırakılır. chrome.privacy yalnızca isteğe bağlı "privacy" izni verildiyse vardır.
let webrtcOn = null;
let webrtcWant = false; // tarayıcı öncekini yazarken değişebilir
async function applyWebrtc(on) {
  webrtcWant = on;
  try {
    for (let pol; (pol = chrome.privacy?.network?.webRTCIPHandlingPolicy) && webrtcOn !== webrtcWant; ) {
      const want = webrtcWant;
      if (want) await pol.set({ value: RTC_SHUT });
      else await pol.clear({});
      webrtcOn = want;
    }
    if (!chrome.privacy?.network) webrtcOn = null; // izin yok (ya da geri alındı): yeniden verilince baştan uygulansın
  } catch (e) {
    log('err', 'log.webrtcFail', { err: e.message });
  }
}

// IP servisi yanıtındaki IP (IPv4 ya da IPv6): Cloudflare trace'te "ip=" satırı, düz yanıtta metnin kendisi. trace'teki
// tarayıcı sürümü de IPv4'e benzer: IPv4 görünümlü parça yalnızca "ip=" satırı yoksa aranır.
const exitIpOf = (text) => {
  const m = /^ip=(.*)$/m.exec(text);
  const ip = (m ? m[1] : text).trim();
  return isIp(ip) ? ip : m ? undefined : (text.match(IPV4) || []).pop();
};

// "Yalnızca bu siteler" açık ve liste doluysa liste, değilse null (tüm trafik proxy'den).
const onlyList = () => {
  const list = S.settings.routeOnly ? (S.settings.onlySites || []).map(cleanSiteEntry).filter(Boolean) : [];
  return list.length ? list : null;
};

// newHostMap (site testi haritası) ve newDirectHosts (doğrudan istenecek alan adları) verilirse hatırlanır.
// Dönüş { ok, control, error }; ok = false: ayar yazılamadı ya da denetimi bu eklentide değil. Firefox'ta hep ok.
const applyProxy = (...args) => (lastApply = applyRoute(...args));
let lastApply = null;
let applySeq = 0;
async function applyRoute(newHostMap, newDirectHosts) {
  if (newHostMap) hostMap = newHostMap;
  if (newDirectHosts) directHosts = newDirectHosts;
  const act = S.active.enabled && S.proxies.get(S.active.id);
  applyWebrtc(!!(act && S.settings.webrtcProtect));
  const want = !!(act || jobPac());
  // Her çağrıda yeni nesne (lib/pac.js temizlenmiş hâlini nesne başına saklar); listeleri pac.js kendisi temizler.
  const cfg = { token: S.token, active: act ? directiveFor(act) : null, hold: act && S.active.hold ? VERIFY_HOSTS : null, bypass: S.settings.bypass, only: onlyList(), hostMap, direct: directHosts };
  const key = want ? JSON.stringify(cfg) : '';
  if (key !== routeKey) (routeKey = key), routeRev++;
  routeCfg = cfg;
  if (IS_FIREFOX) {
    S.control = 'controllable_by_this_extension';
    const socksAuth = {};
    for (const p of S.proxies.values()) if (p.user && p.type === 'socks5') socksAuth[p.host + ':' + p.port] = { user: p.user, pass: p.pass || '' };
    // Açılıştaki ilk rota: kayıt, şifrenin mi reddedildiğini yoksa Windows oturumunun mu istendiğini söylemez. Sonrasını
    // yanıtları gören authLoop bilir.
    if (act && S.active.failed === 'auth' && !authWatched) signIn.add(act.host + ':' + act.port);
    if (want && !authWatched) (authWatched = true), chrome.webRequest.onHeadersReceived.addListener(authLoop, { urls: ['<all_urls>'] }, ['blocking', 'responseHeaders']);
    // Sekmeler ve başka eklentiler: site testi haritası, doğrudan listesi ve işaretler (anahtarsız geçersiz) uygulanmaz.
    ffProxy = want ? { own: cfg, tab: { ...cfg, hostMap: {}, direct: [], token: '' }, socksAuth } : null;
    updateBadge();
    return { ok: true, control: S.control };
  }
  const seq = ++applySeq;
  inForce.add(cfg);
  const readControl = async () => {
    try {
      S.control = (await chrome.proxy.settings.get({})).levelOfControl;
    } catch {}
  };
  hearOwn(want);
  // Kural proxy ayarından önce kurulur. Ayar başkasınınsa hiç kurulmaz: kurumun kendi proxy'si Windows oturumunu isteyebilir.
  if (want && canGuard() && !guarding()) {
    await readControl();
    if (seq === applySeq && !lostControl(S.control)) await protect(true);
    if (seq !== applySeq) return lastApply; // bu sırada başka bir rota istendi: eskisi onun üzerine yazılmasın
  }
  let error;
  try {
    // mandatory: proxy bağlıyken PAC hata verirse istekler doğrudan çıkacağına başarısız olur. Yalnızca test için
    // kurulan PAC'te (bağlı proxy yok) geri kalan trafik zaten doğrudandır.
    if (want) await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: buildPac(cfg), mandatory: !!act } }, scope: 'regular' });
    else await chrome.proxy.settings.clear({ scope: 'regular' });
    for (const old of inForce) if (old !== cfg) inForce.delete(old); else break;
  } catch (e) {
    inForce.delete(cfg);
    error = e?.message || String(e);
    log('err', 'log.applyFail', { err: error });
  }
  // Ayarın kimin denetiminde olduğu yazdıktan sonra okunur: başka bir eklenti ya da kurum ilkesi öndeyse yazılan
  // PAC yürürlükte değildir.
  await readControl();
  // Yazma başarısızsa yürürlükteki neyse odur: eskisi bizimse koruması da kalır.
  if (seq === applySeq) await protect(error ? S.control === 'controlled_by_this_extension' : want && !lostControl(S.control));
  if (seq !== applySeq) return lastApply; // koruması da kurulmuş olsun: çağıran bunun ardından istek gönderir
  const other = S.control === 'controlled_by_other_extensions';
  if (other && !warnedOtherExt) log('err', 'log.otherExt');
  warnedOtherExt = other;
  updateBadge();
  return { ok: !error && !(want && lostControl(S.control)), control: S.control, error };
}

// Kural yazılamazsa bağlantı engellenmez (yalnızca kayda yazılır); sonraki uygulama yeniden dener.
async function protect(on) {
  if (!on) for (const c of routed) c.abort(held()); // kesilen istek bir sonuç değildir
  try {
    await guard(on);
    guardErr = null;
  } catch (e) {
    const err = e?.message || String(e);
    if (err !== guardErr) log('err', 'log.guardFail', { err: (guardErr = err) });
  }
}
let guardErr = null;

// Yalnızca tarayıcının açıkça bildirdiği bu iki durum "denetim yok" sayılır: değeri hiç ya da başka biçimde
// bildiren tarayıcıda (ör. mobil) bağlantı boş yere reddedilmesin.
function lostControl(c) {
  return c === 'controlled_by_other_extensions' || c === 'not_controllable';
}

// Bağlıyken ayarın denetimi başka bir eklentiye ya da kurum ilkesine geçerse bağlantı başarısız gösterilir.
// Denetim geri gelince işaret kendiliğinden kalkmaz: rota yeniden doğrulanır (watchActive).
const inControl = () => IS_FIREFOX || !lostControl(S.control);
// controlEpoch denetimin her kaybında artar: bir işlem sürerken gidip geldiyse de (heldSince) fark edilir.
let controlEpoch = 0;
const heldSince = (epoch) => inControl() && controlEpoch === epoch;
if (!IS_FIREFOX)
  chrome.proxy.settings.onChange?.addListener(async (d) => {
    await ready;
    if (lostControl(d?.levelOfControl)) controlEpoch++;
    if (d?.levelOfControl && d.levelOfControl !== S.control) (S.control = d.levelOfControl), scheduleFlush();
    protect(d?.levelOfControl === 'controlled_by_this_extension' || (routeKey !== '' && inControl())); // bırakılamamış ayar da
    // Bağlanma sürerken sonucu connect() kendisi değerlendirir.
    if (S.connecting || !(S.active.enabled && S.proxies.has(S.active.id))) return;
    if (inControl()) return void (S.active.failed === 'control' && !S.job && watchActive());
    if (S.active.failed === 'control') return;
    S.active = { ...S.active, failed: 'control' };
    trySave('active');
    log('err', 'log.controlLost');
    flush();
  });

// Araç çubuğu ikonu bağlantı durumunu renkle gösterir:
// yeşil = bağlı, kırmızı = bağlı ama proxy yanıt vermiyor / koptu, turuncu = bağlanıyor, gri = kapalı.
let lastIcon = null;

function iconState() {
  if (S.connecting) return 'wait';
  const act = S.active.enabled && S.proxies.get(S.active.id);
  if (!act) return 'off';
  if (S.active.failed === 'pending') return 'wait'; // açılışta yeniden doğrulanıyor
  return S.active.failed || act.status === 'dead' ? 'bad' : 'on';
}

const BADGE_COLOR = { on: '#16a34a', bad: '#dc2626', wait: '#f59e0b', off: '#6b7280' };
// MV3'te chrome.action, Firefox'un MV2 paketinde browserAction.
const toolbarButton = IS_FIREFOX ? chrome.browserAction : chrome.action;

function updateBadge() {
  // Görsel bir hata (ör. beklenmeyen türde bir ülke kodu) init()'i ya da bir komutu başarısız kılmamalı.
  try {
    const act = S.active.enabled && S.proxies.get(S.active.id);
    const state = iconState();
    let text = '';
    let color = BADGE_COLOR[state];
    if (S.job) {
      text = S.job.total ? Math.floor((S.job.done * 100) / S.job.total) + '%' : '…';
      color = '#2563eb';
    } else if (state === 'wait') {
      text = '…';
    } else if (state === 'bad') {
      text = '!';
    } else if (act) {
      text = act.country || 'ON';
    }
    toolbarButton.setBadgeText({ text: String(text) });
    toolbarButton.setBadgeBackgroundColor({ color });
    // Sorun proxy'de değil tarayıcının proxy ayarındaysa ipucu "yanıt vermiyor" demez, nedeni yazar.
    const why = state === 'bad' && SETTING_ERRORS.includes(S.active.failed) ? t('title.setting', { err: t('err.' + S.active.failed) }) : null;
    const scope = routeScope(S.settings);
    toolbarButton.setTitle({
      title: state === 'wait' ? t('title.wait') : why || (state === 'bad' ? t('title.bad', { addr: fmt(act) }) : act ? t('title.on', { addr: fmt(act) }) + (scope ? ` (${t(...scope)})` : '') : t('title.off')),
    });
    if (state !== lastIcon) {
      lastIcon = state;
      toolbarButton.setIcon({ path: { 16: `icons/${state}16.png`, 32: `icons/${state}32.png`, 48: `icons/${state}48.png` } });
    }
  } catch {}
}

// Yalnızca ProxyScout'un bildiği proxy'ler yanıtlanır; bilgisi olmayan bilinen proxy iptal edilir (giriş penceresi
// açılmasın). Tanınmayan proxy'de {} dönülür: tarayıcının kendi giriş penceresi ve diğer eklentiler çalışsın.
const authTries = new Map();
const cutAuth = (d) => {
  if (authCut.size > 5000) authCut.clear();
  if (isOwn(d)) authCut.set(d.url, !!authCut.get(d.url)); // reddedilen Windows oturumundan sonra şifre de sorulur
  return { cancel: true };
};
function proxyAuth(details) {
  if (!details.isProxy) return {};
  const host = String(details.challenger?.host || '').toLowerCase();
  const port = +details.challenger?.port;
  const hit = (x) => !!x && +x.port === port && String(x.host).toLowerCase() === host;
  // Önce bağlı proxy; sonra liste (kopyalanmadan). Aynı adresin kimlik bilgili kaydı önceliklidir.
  const act = S.active.enabled && S.proxies.get(S.active.id);
  let p = hit(act) ? act : null;
  if (!p?.user) for (const x of S.proxies.values()) if (hit(x) && (p = x).user) break;
  if (!p) return {};
  if (!p.user) return cutAuth(details);
  // Kimlik bilgisi istek başına bir kez verilir: reddedildiyse (yanlış şifre) sonsuz döngüye girilmez.
  const n = (authTries.get(details.requestId) || 0) + 1;
  if (authTries.size > 500) authTries.clear();
  authTries.set(details.requestId, n);
  if (n > 1) return cutAuth(details);
  return { authCredentials: { username: p.user, password: p.pass || '' } };
}

// Firefox: rota ilk kez kurulduğundan beri izlenen yanıtlar. Proxy 407'den sonra bağlantıyı kapattığında Firefox reddedilen
// şifreyi önbelleğinden, eklentiye sormadan durmadan yeniden gönderebiliyor: art arda 407 alan istek iptal edilir.
const AUTH_ROUNDS = 4;
const refusals = new Map(); // istek kimliği → art arda 407 sayısı
// Windows oturumu isteyen (NTLM, Negotiate) proxy'ler, "ip:port". Tarayıcı böyle bir proxy'ye Windows kullanıcı adını ve
// parola yanıtını sormadan gönderir: listedeki bir proxy'den gelen ve bunu isteyen yanıt kesilir.
const signIn = new Set();
const wantsSignIn = (p) => signIn.has(p.host + ':' + p.port);
let authWatched = false;
// Yanıtı proxy'nin kendisi mi verdi? HTTPS'te tünel kurulmadıysa odur; düz HTTP'de yalnızca test isteğinde bilinir,
// ötekilerin yanıtını site de vermiş olabilir.
async function fromProxy(d) {
  if (/^(https|wss):/i.test(d.url)) return (await chrome.webRequest.getSecurityInfo(d.requestId, {})).state === 'insecure';
  return isOwn(d) && siteHostname(d.url) === siteHostname(S.settings.judgeUrl);
}
function authLoop(d) {
  const { requestId, statusCode, proxyInfo } = d;
  const at = proxyInfo ? proxyInfo.host + ':' + proxyInfo.port : '';
  const n = statusCode === 407 ? (refusals.get(requestId) || 0) + 1 : 0;
  if (refusals.size > 5000) refusals.clear();
  if (n) refusals.set(requestId, n);
  else refusals.delete(requestId);
  if (asksWindows(d) && S.proxies.has('http://' + at)) {
    if (S.active.id === 'http://' + at) checkSoon();
    return fromProxy(d).then((yes) => yes && signIn.add(at), () => {}).then(() => cutAuth(d));
  }
  signIn.delete(at); // yalnızca şifre isteyen 407 de proxy'nin Windows oturumu istemediğini gösterir
  return n > AUTH_ROUNDS ? cutAuth(d) : {};
}
// Chrome: asyncBlocking; Firefox: blocking (söz döndürülür). Yanıt init bitince verilir: çalışan bu olayla
// uyandıysa liste henüz yüklenmemiştir.
const authAnswer = (d) => ready.then(() => proxyAuth(d)).catch(() => ({}));
if (IS_FIREFOX) chrome.webRequest.onAuthRequired.addListener(authAnswer, { urls: ['<all_urls>'] }, ['blocking']);
else chrome.webRequest.onAuthRequired.addListener((d, callback) => void authAnswer(d).then(callback), { urls: ['<all_urls>'] }, ['asyncBlocking']);

// ---------------------------------------------------------------- işler

// label: iş adı dil anahtarı. noPac: iş henüz teste başlamadı, tarayıcının proxy ayarına dokunmaz (sistemin ya da
// başka bir eklentinin proxy'si DIRECT ile ezilmesin); test başlarken kalkar (testProxies).
const jobPac = () => !!(S.job && !S.job.noPac);

function startJob(label, fn) {
  if (S.job) throw new Error('e.jobRunning');
  S.job = { label, phase: 'start', total: 0, done: 0, alive: 0, dead: 0, cancelled: false, started: performance.now(), ctrls: new Set(), noPac: true, rev: rowsRev };
  const awake = keepAwake();
  scheduleFlush();
  (async () => {
    try {
      await fn(S.job);
    } catch (e) {
      log('err', 'log.jobError', { label: '@' + label, err: errParam(e) });
    } finally {
      const j = S.job;
      S.job = null;
      // Biten iş adına istek başlamaz (fetchText); yolda kalan yoklamaları da kesilir.
      j.ended = true;
      for (const c of j.ctrls) c.abort();
      for (const p of S.proxies.values()) if (p.checking) { p.checking = false; touch(p); }
      await applyProxy({}, []); // site testi haritası ve doğrudan istenen alan adları da sıfırlanır
      adoptOrphans(); // liste inerken silinmiş olabilir
      if (rowsRev !== j.rev) scheduleSyncPush(); // kayıttan önce: arada sonlanan çalışan sonuçları göndermeyi unutmasın
      scheduleSave();
      await saveNow();
      awake();
      log('info', j.cancelled ? 'log.jobStopped' : 'log.jobDone', { label: '@' + j.label, s: Math.round((performance.now() - j.started) / 1000) });
      flush();
      recheckRoute();
      // İş sürerken eklenen Benim proxy'lerim kaynakları beklemiş olabilir.
      if (mineQueue.size) {
        const queued = [...mineQueue];
        mineQueue.clear();
        // Kullanıcının istedikleri ile saatlik yenilemenin sıraya koydukları ayrı çalışır (ikincisi test etmez).
        for (const user of [true, false]) refreshMineSources(queued.filter(([, u]) => u === user).map(([id]) => id), { user });
      }
    }
  })();
}

// Bir liste en çok LIST_MAX bayt okunur. Toplam liste MAX_PROXIES ile sınırlıdır: her kayıt belleğe, depoya ve açık
// sayfalara yazılır.
const LIST_MAX = 16 << 20;
const MAX_PROXIES = 200000;
const PORTS_MAX = 50; // genel bir liste, testi tek bir adresin en çok bu kadar portuna yöneltebilir

// credTs: kimlik bilgisinin değiştiği an (senkronda yeni şifre, diğer cihazlardaki eskisinin yerini alır).
const setCreds = (p, { user, pass }) => Object.assign(p, { user, pass, credTs: later(p.credTs) });

// Yönlendirmesi izlenen "Benim proxy'lerim" istekleri.
const following = new Set();

async function downloadSources(job, ids) {
  // Her kaynağın seçili türlerine ait listeleri (feed) tek tek indir.
  const tasks = [];
  const mineHosts = new Set();
  for (const s of S.sources) {
    if (ids ? !ids.includes(s.id) : !s.enabled) continue;
    const types = enabledTypes(s);
    if (!types.length) continue;
    s.stat = { count: 0, fresh: 0, failed: 0, feeds: 0, tried: 0, error: null, seen: new Set() };
    for (const f of s.feeds) if (f.type === 'auto' || types.includes(f.type)) tasks.push({ s, f, types }), s.stat.feeds++, s.mine && mineHosts.add(siteHostname(f.url));
  }
  // "Benim proxy'lerim" liste adresi müşteri anahtarını taşır: bağlı (ücretsiz) proxy'den geçmesin diye alan adı
  // indirme bitene kadar doğrudan istenir. Bağlı değilken yalnızca hatırlanır (indirme sürerken bağlanılabilir).
  mineHosts.delete('');
  let ruleFailed = false; // doğrudan kuralı yazılamadı: liste bağlı proxy'den isteneceğine hiç istenmez
  if (mineHosts.size && S.active.enabled) ruleFailed = !!(await applyProxy(undefined, [...mineHosts])).error;
  else if (mineHosts.size) directHosts = [...mineHosts];
  job.phase = 'download';
  job.total = tasks.length;
  job.done = 0;
  const addedIds = [];
  let full = false;
  log('info', 'log.dlStart', { n: tasks.length });
  const geo = await loadGeo();
  const perHost = new Map();
  await runPool(tasks, 6, async ({ s, f, types }) => {
    const name = `${s.name} · ${f.type === 'auto' ? types.map((x) => x.toUpperCase()).join('/') : f.type.toUpperCase()}`;
    try {
      // Yönlendirmenin hedefi doğrudan listesinde değildir: proxy bağlıyken izlenmez, anahtar o proxy'den geçmesin.
      // İndirme sürerken bağlanılırsa izlenen istek kesilir (bkz. connect) ve izlenmeden yinelenir.
      const get = async () => {
        const seq = connectSeq;
        const redirect = s.mine && S.active.enabled ? 'manual' : 'follow';
        const group = s.mine && redirect === 'follow' ? following : null;
        if (s.mine && ruleFailed && S.active.enabled) throw Object.assign(new Error('apply'), { code: 'apply' });
        try {
          return await fetchText(f.url, 25000, { headers: { Accept: 'text/plain,text/html,*/*' }, max: LIST_MAX, redirect, group, stay: true }, job);
        } catch (e) {
          if (!group || seq === connectSeq) throw e;
          return get();
        }
      };
      const { res, text: body, truncated } = await get();
      if (res.type === 'opaqueredirect') throw Object.assign(new Error('redirect'), { code: 'listRedirect' });
      if (!res.ok) throw Object.assign(new Error('http'), { code: 'http:' + res.status });
      // Sınırda kesilen liste son tam satırına kadar okunur (yarım kalan adres başka bir proxy gibi eklenmesin).
      const text = truncated ? body.slice(0, body.lastIndexOf('\n') + 1) : body;
      if (truncated) (s.stat.cut = true), log('warn', 'log.dlTruncated', { name, mb: LIST_MAX >> 20 });
      // "Benim proxy'lerim" kaynağı İçe aktar'daki gibi okunur, sınır uygulanmaz. Yalnızca IP ya da noktalı alan adı
      // kabul edilir: "Limit 1000 reached" gibi bir hata metni proxy sayılmasın.
      let found = s.mine ? parseManualList(text, f.type === 'auto' ? 'http' : f.type).filter((p) => p.host.includes('.')) : [];
      if (!found.length) found = parseProxyList(text, f.type);
      if (f.type === 'auto') found = found.filter((p) => types.includes(p.type));
      if (!s.mine) {
        found = found.filter((p) => {
          const n = (perHost.get(s.id + ' ' + p.host) || 0) + 1;
          perHost.set(s.id + ' ' + p.host, n);
          return n <= PORTS_MAX;
        });
        if (S.settings.maxPerSource > 0) found = found.slice(0, S.settings.maxPerSource);
      }
      let fresh = 0;
      for (const p of found) {
        const id = proxyId(p.type, p.host, p.port);
        s.stat.seen.add(id);
        const old = S.proxies.get(id);
        if (old) {
          // Ücretsiz kaynaktan gelmiş bir proxy bu listeye geçer. Kullanıcının elle eklediği ya da başka bir
          // Benim proxy'lerim kaynağına ait olan proxy'ye dokunulmaz (sonradan bu listeden çıkınca silinmesin).
          if (s.mine && (!old.mine || old.source === s.id || old.fromList)) {
            if (p.user && (p.user !== old.user || p.pass !== old.pass)) {
              setCreds(old, p), touch(old);
              if (id === S.active.id) retryAuth();
            }
            if (!old.mine || old.source !== s.id) markMine(old, s.id), delete old.fromList, touch(old);
          }
          continue;
        }
        if (S.proxies.size >= MAX_PROXIES) {
          if (!full) (full = true), log('warn', 'log.listFull', { max: MAX_PROXIES });
          continue;
        }
        const np = { id, ...p, status: 'new', source: s.id, added: Date.now(), ok: 0, fail: 0, streak: 0 };
        if (p.user) np.credTs = Date.now();
        if (s.mine) Object.assign(np, { mine: true, flagTs: Date.now() });
        const cc = geo.lookup(p.host);
        if (cc) np.country = cc;
        S.proxies.set(id, np);
        touch(np);
        addedIds.push(id);
        fresh++;
      }
      if (!found.length) s.stat.cut = true; // adreslerinden biri boş yanıt veren liste eksiksiz sayılmaz
      s.stat.count += found.length;
      s.stat.fresh += fresh;
      log(found.length ? 'ok' : 'warn', 'log.dlFound', { name, n: found.length, fresh });
    } catch (e) {
      if (job.cancelled) return; // durdurulan indirme hata sayılmaz
      // e.code yalnızca kendi "http:…" kodumuzsa kullanılır (iptal hatası DOMException'ının code alanı 20 sayısıdır).
      const code = typeof e.code === 'string' ? e.code : errCode(e, job);
      s.stat.failed++;
      s.stat.error = code;
      log('err', 'log.dlFail', { name, err: '@err.' + code });
    }
    s.stat.tried++;
    job.done++;
    scheduleFlush();
  }, job);
  // Doğrudan kuralı alan adının tamamını kapsar (sekmeler dahil): indirme biter bitmez kaldırılır.
  if (directHosts.length) {
    if (S.active.enabled) await applyProxy(undefined, []);
    else directHosts = [];
  }
  const own = S.sources.filter((s) => s.mine && s.stat?.seen instanceof Set).map((s) => [s.id, s.stat.seen]);
  for (const s of S.sources) {
    if (!s.stat) continue;
    const st = s.stat;
    delete s.stat;
    // Durdurulduğu için listelerinin tümü indirilmemiş kaynağın son sonucu olduğu gibi kalır.
    if (st.tried < st.feeds) continue;
    // Benim proxy'lerim: eksiksiz inen listeden çıkanlar kaldırılır (favoriler, bağlı proxy ve başka listesinde duranlar
    // kalır). Öncekinin yarısından küçük liste o seferlik silmez; sonraki de böyleyse küçülme gerçek sayılır.
    let removed = 0;
    const whole = {};
    if (s.mine && !job.cancelled && !st.failed && !st.cut && st.seen instanceof Set) {
      const owned = [...S.proxies.values()].filter((p) => p.source === s.id && p.mine);
      const had = s.listCount > 0 ? s.listCount : owned.length;
      const trusted = owned.length < 4 || st.count * 2 >= had;
      const left = owned.filter((p) => !st.seen.has(p.id));
      for (const p of trusted ? left : []) {
        const to = own.find(([, seen]) => seen.has(p.id));
        if (to) touch(markMine(p, to[0]));
      }
      const gone = left.filter((p) => p.source === s.id && !p.fav && !(S.active.enabled && S.active.id === p.id)).map((p) => p.id);
      if (gone.length && trusted) removed = removeIds(gone);
      else if (gone.length) log('warn', 'log.mineShrunk', { name: s.name, n: st.count, had });
      // lastFull: listenin bu cihazda eksiksiz kabul edildiği an (senkron, bundan eski kaydı geri eklemez).
      Object.assign(whole, { listCount: st.count }, trusted && { lastFull: Date.now() });
    }
    Object.assign(s, { lastFetch: Date.now(), lastCount: st.count, lastNew: st.fresh, lastRemoved: removed, failed: st.failed, error: st.failed === st.feeds ? st.error : null }, whole);
    if (s.mine) log('info', 'log.mineSource', { name: s.name, n: st.count, fresh: st.fresh, removed });
  }
  await trySave('sources');
  for (const port of ports) port.postMessage({ type: 'sources', sources: S.sources });
  log('info', 'log.dlDone', { n: addedIds.length });
  scheduleSave();
  return addedIds;
}

// Gerçek IP yalnızca servisin kendi JSON yanıtından okunur (giriş sayfasındaki bir adres değil) ve proxy ayarı
// baştan sona bu eklentinin denetimindeyse sayılır: başka bir eklentinin rotasından gelen adres gerçek IP değildir.
let realAt = -Infinity; // S.realIp'nin doğrudan bir istekle son okunduğu an (performance.now())
const setRealIp = (ip) => ((realAt = performance.now()), (S.realIp = ip));

async function getRealIp(job) {
  const epoch = controlEpoch;
  for (const u of ['http://httpbin.org/ip', 'http://ip-api.com/json/?fields=query']) {
    try {
      const { res, text } = await fetchText(markDirect(S.token, u), 8000, { redirect: 'manual', max: 4096 }, job);
      const j = res.ok ? JSON.parse(text) : null;
      const m = String((j && (j.origin ?? j.query)) || '').match(IPV4);
      if (m && heldSince(epoch)) return setRealIp(m[0]);
    } catch {}
  }
  return null;
}

function classify(text, latency, job) {
  let ips = [];
  let proxyHeaders = false;
  let json = null;
  try {
    // 64 KB'yi aşan gövde test sunucusunun yanıtı olamaz: ayrıştırılmadan "değiştirilmiş" sayılır.
    if (text.length <= 65536) json = JSON.parse(text);
  } catch {}
  if (json && typeof json === 'object' && typeof json.origin === 'string') {
    ips = json.origin.split(',').map((x) => x.trim()).filter(Boolean);
    proxyHeaders = Object.keys(json.headers || {}).some((h) => PROXY_HEADER_RE.test(h));
  } else if (text.length < 4000 && !/<html|<script/i.test(text)) {
    ips = text.match(IPV4) || [];
    proxyHeaders = PROXY_ENV_RE.test(text);
  } else {
    return { ok: false, error: 'modified' };
  }
  if (!ips.length) return { ok: false, error: 'invalid' };
  const real = S.realIp;
  if (real && ips.length === 1 && ips[0] === real && !proxyHeaders) return { ok: false, error: 'direct' };
  const more = ips.length > 1; // çıkış adresinden başka bir adres de iletiliyor
  const anon = real && text.includes(real) ? 'transparent' : proxyHeaders || more ? 'anonymous' : 'elite';
  const exit = ips[ips.length - 1];
  return { ok: true, latency, anon, more, sure: realKnown(job), exitIp: isIp(exit) ? exit : undefined };
}

// Kayıtlı gerçek IP eskimiş olabilir (başka bir ağ, sağlayıcının verdiği yeni adres). Az önce okunmadıysa etiket
// iyileşmez; iletildiği yeni görülen yabancı adres de kullanıcınınki olabilir.
const realKnown = (job) => realAt >= (job ? job.started : performance.now() - 60000);
const LEVELS = ['transparent', 'anonymous', 'elite'];

function anonOf(p, r) {
  if (r.sure) return r.anon;
  if (r.more && p.anon !== 'anonymous') return 'transparent';
  return LEVELS.find((a) => a === p.anon || a === r.anon);
}

// httpbin, /get'in yanıtını /anything/<herhangi bir ad> adresinde de verir: her denemenin adresi ayrı olunca Chromium'un
// adres başına sınırı (bkz. lib/throttle.js) hiç dolmaz. Kümedekiler, bunu yaptığı bilinen test adresleridir.
const ownPaths = new Set([DEFAULT_SETTINGS.judgeUrl]);

function judgeAddress(marker, own = ownPaths.has(S.settings.judgeUrl)) {
  const u = new URL(S.settings.judgeUrl);
  const path = own ? u.pathname.replace(/\/get$/, '/anything/' + rnd()) : u.pathname;
  return `${u.origin}${path}${u.search ? u.search + '&' : '?'}${marker}&_=${rnd()}`;
}

const judgeTurn = (job) => waitTurn(judgeAddress(''), 60000, job);

// job: testi yapan iş (varsa; canlılık kontrolü iş dışıdır). İşaret 60 sn geçerlidir: adres istekten hemen önce kurulur.
// at: isteğin gittiği an (sırasını beklemiş olabilir); düşen denemede kanıt bundan sonra gelmiş olmalıdır.
async function checkHttp(p, job) {
  let at;
  try {
    await judgeTurn(job);
    at = performance.now();
    const { res, text, ms } = await fetchText(judgeAddress(checkMarker(S.token, p, siteHostname(S.settings.judgeUrl))), S.settings.timeout, { redirect: 'manual', max: 1 << 17 }, job);
    const moved = res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400);
    if (moved || !res.ok) return { ok: false, error: moved ? 'redirect' : res.status === 407 ? 'auth' : 'http:' + res.status, at };
    return { ...classify(text, ms, job), at };
  } catch (e) {
    const error = errCode(e, job);
    return { ok: false, error, at, ...(error === 'held' && { unsure: true }) };
  }
}

// Dönüş: sonuç yazıldı mı. Şifresi burada olmayan proxy'nin düşmesi bir şey söylemez: önceki durumu kalır.
function applyResult(p, r) {
  if (!p.user && p.needsAuth !== undefined) {
    p.needsAuth = !r.ok && (p.needsAuth || r.error === 'auth');
    if (p.needsAuth) return touch(p), false;
  }
  p.lastCheck = later(p.lastCheck);
  if (r.ok) {
    if (p.status !== 'alive') p.ssl = null;
    Object.assign(p, { status: 'alive', anon: anonOf(p, r), latency: r.latency, exitIp: (p.ssl && p.exitIp) || r.exitIp, error: null, streak: 0 });
    p.ok = (p.ok || 0) + 1;
  } else {
    Object.assign(p, { status: 'dead', latency: null, error: r.error });
    p.fail = (p.fail || 0) + 1;
    p.streak = (p.streak || 0) + 1;
  }
  touch(p);
  return true;
}

// Test sunucusu isteklerin yalnız bir kısmına 5xx veriyor olabilir: bir testte üçten çok yeni proxy 5xx aldıysa sonrakiler
// de bir kez daha denenir. Ortak adrese giden denemeler hariç: her 5xx, Chrome'da bütün testi bekletir.
const judgeBusy = (r, job) => job && /^http:5/.test(r.error) && (IS_FIREFOX || ownPaths.has(S.settings.judgeUrl)) && (job.fives = (job.fives || 0) + 1) > 3;

// Çalışan bir proxy tek bir geçici hatayla (bağlantı, zaman aşımı, 5xx) ölü sayılmaz: test sunucusunun yanıt verdiği
// görülünce (up) bir kez daha denenir; kanıt yoksa sonuç belirsizdir (unsure).
async function checkTwice(p, job, up) {
  const r = await checkHttp(p, job);
  const retry = p.status === 'alive' ? /^(connect|timeout|http:5\d\d)$/.test(r.error) : judgeBusy(r, job);
  if (r.ok || !retry || job?.cancelled) return r;
  if (!(await up(performance.now()))) return { ...r, unsure: true };
  if (job?.cancelled) return r;
  // Kanıtı tanık proxy uydurmuş olabilir (düz HTTP): HTTPS'i yine taşıyan proxy çalışıyordur.
  const [again, https] = await Promise.all([checkHttp(p, job), p.ssl && IPV4_HOST.test(p.host) && traceVia(p, job)]);
  return again.ok || !https?.ok ? again : { ok: true, https: true, anon: p.anon, latency: https.ms, ms: https.ms, exitIp: https.ip };
}

// Test sunucusu az önce doğrudan isteğe de 5xx verdiyse proxy'den gelen 5xx onun yanıtı olabilir: proxy'ye yazılmaz.
const judgeFailing = (r) => /^http:5/.test(r.error) && performance.now() - judgeBadAt < 60000;

const judgeName = () => siteHost(S.settings.judgeUrl) || S.settings.judgeUrl;

// Test sunucusuna proxy'siz ulaşılabiliyor mu? Yanıt sunucunun kendi yanıtı olmalıdır: giriş sayfası gösteren ağ
// (otel, kafe) her isteğe 200 verir. own: bkz. ownPaths.
let judgeBadAt = -Infinity; // test sunucusunun doğrudan isteğe son 5xx verdiği an (performance.now())
async function judgeReachable(job, own) {
  const epoch = controlEpoch;
  try {
    await judgeTurn(job);
    const url = judgeAddress(directMarker(S.token, siteHostname(S.settings.judgeUrl)), own);
    const { res, text } = await fetchText(url, Math.min(S.settings.timeout, 8000), { redirect: 'manual', max: 1 << 17 }, job);
    if (res.status >= 500) judgeBadAt = performance.now();
    const c = res.ok ? classify(text, 0) : { error: 'http' };
    // Sunucunun gördüğü adres gerçek IP'dir: ağ test sürerken değişirse sonraki etiketler yeni adresle verilir.
    if (c.ok && !c.more && text.trimStart().startsWith('{') && isPublicIPv4(c.exitIp) && heldSince(epoch)) setRealIp(c.exitIp);
    else if (c.error === 'direct' && text.trimStart().startsWith('{') && heldSince(epoch)) setRealIp(S.realIp); // değişmemiş
    return !!c.ok || c.error === 'direct';
  } catch {
    return false;
  }
}

// İşin başındaki doğrudan yoklama; özel test adresinin de httpbin gibi yanıt verip vermediği burada öğrenilir.
async function firstProbe(job) {
  const judge = S.settings.judgeUrl;
  const learn = !ownPaths.has(judge) && /\/get$/.test(new URL(judge).pathname);
  const [ok, own] = await Promise.all([judgeReachable(job), learn && judgeReachable(job, true)]);
  if (own) ownPaths.add(judge);
  return ok || own;
}

const IPV4_HOST = /^\d{1,3}(\.\d{1,3}){3}$/;

// Tanık proxy'ler (kanıt için sorulanlar): bir iş ya da kontrol boyunca son yanıt verenler önce, yanıt vermeyenler en
// sonda, gerisi karışık sırada. Hep aynı üçü sorulsaydı, onlar öldüğünde kanıt bir daha bulunamazdı.
function witnesses(skip) {
  let seen = [];
  const silent = new Set();
  return {
    saw: (p) => (silent.delete(p), (seen = [p, ...seen.filter((x) => x !== p)].slice(0, 3))),
    missed: (p) => silent.add(p),
    pick() {
      const rest = pickBest(skip).map((p) => [Math.random(), p]).sort((a, b) => a[0] - b[0]);
      const all = [...new Set([...seen, ...rest.map(([, p]) => p)])];
      return [...all.filter((p) => !silent.has(p)), ...all.filter((p) => silent.has(p))].slice(0, 3);
    },
  };
}

// Ağ ve test sunucusu çalışıyor mu? Doğrudan yoklanır; 1,5 sn içinde olumlu yanıt yoksa (yalnızca doğrudan yol kapalı
// olabilir) üç tanık proxy'ye de sorulur. https: HTTPS'te de düşen proxy için tanığın HTTPS yanıtı da kanıttır.
function judgeAnswers(wit, job, https) {
  return new Promise((done) => {
    let left = 1;
    let asked = false;
    const end = (ok) => (ok ? done(true) : --left || done(false));
    const askWitnesses = () => {
      if (asked) return;
      asked = true;
      for (const w of wit.pick()) {
        const asks = [checkHttp(w, job)];
        if (https && IPV4_HOST.test(w.host)) asks.push(traceVia(w, job));
        left += asks.length;
        wit.missed(w); // yanıt verene dek
        for (const a of asks) a.then((r) => (r.ok && wit.saw(w), end(r.ok)));
      }
    };
    const timer = setTimeout(askWitnesses, 1500);
    judgeReachable(job).then((ok) => {
      clearTimeout(timer);
      if (!ok) askWitnesses();
      end(ok);
    });
  });
}

// Başarısız bir sonuç ancak ağın ve test sunucusunun o sırada çalıştığı biliniyorsa yazılır; yoksa kesinti her
// proxy'yi haksız yere ölü işaretlerdi. skip: yanıt vermeden tanık olamayacak (o an denenen) proxy'lerin kimlikleri.
function reachability(job, skip) {
  const wit = witnesses(skip);
  let okAt = -Infinity;
  let badAt = -Infinity;
  let askAt = -Infinity;
  let asking = null;
  let hit = null;
  // Saniyede en çok bir kez sorulur. Olumsuz karardan önce 2 sn beklenir: o arada yanıt veren bir proxy de kanıttır
  // (bkz. saw). Durdur beklemeyi keser.
  const ask = async () => {
    await pause(Math.max(0, askAt + 1000 - performance.now()), job);
    askAt = performance.now();
    const stop = new AbortController();
    job.ctrls.add(stop);
    try {
      return await new Promise((done) => {
        hit = done;
        stop.signal.addEventListener('abort', () => done(false));
        const grace = pause(2000, job);
        judgeAnswers(wit, job).then((ok) => (ok ? done(true) : grace.then(() => done(false))));
      });
    } finally {
      job.ctrls.delete(stop);
    }
  };
  return {
    saw(p) {
      okAt = performance.now();
      if (p) wit.saw(p);
      hit?.(true);
    },
    // since: kanıt bu andan sonra gelmiş olmalıdır. Olumsuz karar, yeni bir yanıt gelmedikçe 10 sn hatırlanır.
    async up(since) {
      if (okAt > since) return true;
      if (badAt > okAt && performance.now() - badAt < 10000) return false;
      asking ||= ask().then((ok) => {
        asking = hit = null;
        if (ok) okAt = performance.now();
        else (badAt = performance.now()), (okAt = -Infinity);
        return ok;
      });
      return asking;
    },
  };
}

// Kanıtsız kalan art arda bu kadar sonuçtan sonra test durur (kesinti sürerken liste boşuna taranmasın).
const UNSURE_MAX = 400;

// İşi kendiliğinden durdurur (süren isteklerini de keser); nedeni bir kez yazılır.
function abortJob(job, key, params) {
  if (job.cancelled) return;
  job.cancelled = true;
  for (const c of job.ctrls) c.abort();
  if (key) log('err', key, params);
}

// Ayarın denetimi iş sürerken bir an bile kaybedildiyse istekler denenen proxy'lerden geçmemiş olabilir: sonuç
// yazılmaz, iş durur.
function lostMidJob(job) {
  if (heldSince(job.epoch)) return false;
  abortJob(job, 'log.applyFail', { err: '@err.control' });
  return true;
}

async function testProxies(job, ids) {
  const list = ids.map((id) => S.proxies.get(id)).filter(Boolean);
  if (!list.length) return log('warn', 'log.noTarget');
  job.phase = 'prepare';
  // Test PAC'i ancak şimdi kurulur: yalnızca liste indiren bir iş sistemin proxy ayarını DIRECT ile ezmesin.
  job.noPac = false;
  job.epoch = controlEpoch;
  const ap = await applyProxy();
  // PAC yürürlükte değilse (yazılamadı ya da ayarın denetimi başka bir eklentide / kurum ilkesinde) istekler denenen
  // proxy'lerden geçmez: her sonuç yanlış olurdu.
  if (!ap.ok) return void (ap.error || log('err', 'log.applyFail', { err: '@err.control' }));
  await getRealIp(job);
  const judge = judgeName();
  const net = reachability(job, new Set(ids));
  // Doğrudan ulaşılamıyorsa test yine yapılır (yalnızca doğrudan yol kapalı olabilir); kanıt proxy'lerden beklenir.
  const direct = await firstProbe(job);
  if (job.cancelled || lostMidJob(job)) return;
  if (!direct) log('warn', 'log.judgeIndirect', { judge });
  if (!realKnown(job)) log('warn', 'log.noRealIp');
  else log('info', 'log.realIp', { ip: S.realIp, n: list.length });

  job.phase = 'http';
  job.total = list.length;
  job.done = job.alive = job.dead = 0;
  for (const p of list) { p.checking = true; touch(p); }
  // Sonraki aşamalar yalnızca bu turda yanıt verenlerle sürer (sonucu yazılmayanların eski durumu ölçü değildir).
  const alive = [];
  let unsure = 0;
  let run = 0;
  let locked = 0; // şifresi bu cihazda olmayanlar
  let why = 'log.judgeUnsure';
  await runPool(list, S.settings.concurrency, async (p) => {
    // Kanıt, deneme başladıktan sonra gelmiş olmalıdır; çalışan bir proxy'yi ölü işaretlemek pahalı olduğundan
    // onun için sonuçtan sonra gelen kanıt aranır.
    const wasAlive = p.status === 'alive';
    const t0 = performance.now();
    const r = await checkTwice(p, job, net.up);
    if (job.cancelled || lostMidJob(job)) return;
    if (r.ok) r.https || net.saw(p);
    else if (r.unsure || !(await net.up(wasAlive ? performance.now() : r.at ?? t0)) || judgeFailing(r)) {
      if (job.cancelled) return;
      // Kanıt yok: sonuç yazılmaz, proxy olduğu gibi kalır.
      p.checking = false;
      touch(p);
      job.done++;
      unsure++;
      if (r.error === 'held') why = 'log.judgeHeld';
      if (++run >= UNSURE_MAX) abortJob(job, r.error === 'held' ? why : 'log.judgeLost', { judge, n: unsure });
      return;
    }
    if (job.cancelled || lostMidJob(job)) return; // kanıt beklenirken de denetim kaybedilmiş olabilir
    run = 0;
    p.checking = false;
    const told = applyResult(p, r);
    job.done++;
    if (r.ok) {
      job.alive++;
      alive.push(p);
      log('ok', 'log.alive', { addr: fmt(p), type: p.type.toUpperCase(), anon: p.anon ? '@anon.' + p.anon : '—', ms: r.latency });
    } else if (told) {
      job.dead++;
    } else {
      locked++;
    }
    scheduleSave();
  }, job);
  if (unsure && !job.cancelled) log('warn', why, { judge, n: unsure });
  if (locked && !job.cancelled) log('warn', 'log.needsPassword', { n: locked });

  if (S.settings.sslTest && !job.cancelled) {
    if (alive.length) await sslPhase(job, alive, net);
  } else if (!S.settings.sslTest) {
    // Gerçek test kapalıysa SOCKS proxy'leri (her protokolü taşıdıkları için) HTTPS destekli say.
    for (const p of alive) if (p.type !== 'http' && p.ssl == null) (p.ssl = true), touch(p);
  }
  if (S.settings.siteTest && !job.cancelled) await sitesPhase(job, alive, net);
  if (S.settings.geo && !job.cancelled) await geoPhase(job, alive);
  // Sonuçta "çalışan" yalnızca gerçekten kullanılabilenlerdir; HTTPS testini geçemeyenler (yalnız HTTP) sayılmaz.
  job.alive = alive.filter((p) => p.ssl !== false).length;
  log('info', 'log.result', { alive: job.alive, dead: job.dead });
}

// Tek HTTPS isteği. Alan adı hangi proxy'den geçeceğini taşır (bkz. lib/pac.js); yanıt o proxy'nin çıkış IP'sini yazar.
async function trace(host, job) {
  try {
    const { res, text, ms } = await fetchText(`https://${host}/cdn-cgi/trace`, S.settings.sslTimeout, {}, job);
    if (!res.ok) return { ok: false, error: 'http:' + res.status };
    const ip = /^ip=/m.test(text) && exitIpOf(text);
    if (!ip) return { ok: false, error: 'invalid' };
    return ip === S.realIp ? { ok: false, error: 'direct' } : { ok: true, ip, ms };
  } catch (e) {
    return { ok: false, error: errCode(e, job) };
  }
}
const traceVia = (p, job) => trace(httpsCheckHost(S.token, p, randomHex(4)), job); // yalnızca IPv4 adresli proxy

// HTTPS testi: HTTP testini geçen her proxy üzerinden Cloudflare'e iki ayrı HTTPS bağlantısı açılır; ikisi de doğru
// çıkış IP'siyle dönmelidir. Ardından sayfa yükü testi gelir.
async function httpsCheck(p, job, line) {
  let r;
  for (let n = 0; n < 2; n++) if (!(r = await traceVia(p, job)).ok) return r;
  const load = await line((onData) => loadCheck(p, job, onData));
  return { ...(load.ok ? { ok: true, ms: r.ms, kbps: load.kbps } : load), ip: r.ip };
}

// Sayfa yükü testi: test adresindeki önbellekli büyük dosyanın ilk LOAD_BYTES baytı HTTPS zaman aşımı içinde
// inmelidir. Dosyanın adı sürümle değişir, ana sayfadan okunur; bulunamazsa adım atlanır.
const LOAD_BYTES = 256 * 1024;
let loadAsset = null;

// İndirmeler kullanıcının kendi hattını paylaşır. Aynı anda ancak hattın taşıdığı görülen kadarı başlar, süreleri de
// sıraları gelince işler: yoksa hattın yavaşlığı proxy'ye yazılırdı.
const LINE_MIN = 400; // bayt/ms (3,2 Mbit/sn): daha fazlası ölçülene dek varsayılan hız

function lineGate() {
  const share = (1.5 * LOAD_BYTES) / S.settings.sslTimeout; // bir indirmeye kalması gereken pay
  const queue = [];
  let running = 0;
  let bytes = 0;
  let best = LINE_MIN;
  const next = () => {
    while (queue.length && running < best / share) running++, queue.shift()();
  };
  return async (load) => {
    await new Promise((go) => (queue.push(go), next()));
    const [t0, b0] = [performance.now(), bytes];
    const r = await load((n) => (bytes += n));
    running--;
    best = Math.max(best, (bytes - b0) / Math.max(performance.now() - t0, 500));
    next();
    return r;
  };
}

async function loadCheck(p, job, onData) {
  const host = () => httpsCheckHost(S.token, p, randomHex(4));
  const at = performance.now(); // hattın sırası beklenmiş olabilir (bkz. checkHttp)
  try {
    if (!loadAsset) {
      const { res, text } = await fetchText(`https://${host()}/`, S.settings.sslTimeout, {}, job);
      const m = res.ok && /src="(\/assets\/[^"]+\.js)"/.exec(text);
      if (!m) return { ok: true, kbps: null };
      loadAsset = m[1];
    }
    // Sunucu Range'i yok sayıp dosyanın tamamını gönderse de ölçüm için LOAD_BYTES'ın iki katı yeter.
    const { res, text, ms } = await fetchText(`https://${host()}${loadAsset}`, S.settings.sslTimeout, { headers: { Range: `bytes=0-${LOAD_BYTES - 1}` }, max: 2 * LOAD_BYTES, onData }, job);
    if (res.status === 404) {
      loadAsset = null; // dosya adı değişmiş; bir sonraki proxy yeniden okur
      return { ok: true, kbps: null };
    }
    if (!res.ok || text.length < LOAD_BYTES * 0.9) return { ok: false, error: 'slow', at };
    return { ok: true, kbps: Math.round(text.length / 1024 / Math.max(ms / 1000, 0.001)) };
  } catch (e) {
    const code = errCode(e, job);
    return { ok: false, error: code === 'timeout' ? 'slow' : code, at };
  }
}

async function sslPhase(job, list, net) {
  job.phase = 'ssl';
  job.total = list.length;
  job.done = 0;
  log('info', 'log.sslStart', { n: list.length });
  const soft = (r) => !r.ok && /^(connect|timeout|slow)$/.test(r.error);
  const line = lineGate();
  const geo = await loadGeo();
  let unsure = 0;
  let run = 0;
  await runPool(list, S.settings.concurrency, async (p) => {
    if (!IPV4_HOST.test(p.host)) return void job.done++; // alan adlı proxy: HTTPS durumu bilinmiyor
    p.checking = true;
    touch(p);
    const wasOk = p.ssl === true;
    const t0 = performance.now();
    let r = await httpsCheck(p, job, line);
    // HTTPS'i çalışan proxy ağ hatasıyla düşerse, ağın çalıştığı görüldükten sonra bir kez daha denenir.
    if (wasOk && soft(r) && !job.cancelled && (await net.up(performance.now())) && !job.cancelled) r = await httpsCheck(p, job, line);
    if (job.cancelled || lostMidJob(job)) return;
    // Ağ hatası kanıtsızsa (kesinti olabilir) HTTPS durumu olduğu gibi kalır; böyle sonuçlar sürerse test durur.
    if (r.ok) net.saw();
    else if (soft(r) && !(await net.up(wasOk ? performance.now() : r.at ?? t0))) {
      if (job.cancelled) return;
      p.checking = false;
      job.done++;
      unsure++;
      if (++run >= UNSURE_MAX) abortJob(job, 'log.judgeLost', { judge: judgeName() });
      return void touch(p);
    }
    if (job.cancelled || lostMidJob(job)) return; // kanıt beklenirken de denetim kaybedilmiş olabilir
    run = 0;
    p.ssl = r.ok;
    p.sslError = r.ok ? null : r.error;
    p.sslMs = r.ok ? r.ms : null;
    p.kbps = r.ok ? r.kbps ?? null : null;
    p.lastCheck = later(p.lastCheck); // yoksa yarım sonucu almış cihaz bunu yeni saymaz
    setExit(geo, p, r.ip);
    delete p.speed;
    p.checking = false;
    job.done++;
    touch(p);
    if (r.ok) log('ok', 'log.sslOk', { addr: fmt(p), ms: r.ms });
  }, job);
  if (unsure && !job.cancelled) log('warn', 'log.judgeUnsure', { judge: judgeName(), n: unsure });
}

// Site testi: sitelerin alan adları (hostMap, portsuz) sırayla her proxy'ye yönlendirilir. Chromium'da harita tüm
// tarayıcıya, Firefox'ta yalnızca eklentinin isteklerine uygulanır. Açılmayan site hemen ve en sonda yeniden denenir.
const SITE_MAX = 30;
const SITE_TIMEOUT = 10000;
const SITE_RETRY_TIMEOUT = 15000;
const SITE_PATIENCE = 5000; // bkz. waitTurn
// Art arda bu kadar aday kanıtsız kalırsa aşama durur: kesinti sürerken site haritası PAC'te dakikalarca kalmasın.
const SITE_UNSURE_MAX = 2;
const siteUrls = () => (S.settings.sites || []).filter((u) => siteHost(u));

// Yanıt başlıkları gelince süre ölçülür ve gövde indirilmeden bağlantı kesilir. Yönlendirme izlenmez
// (başka alan adına gidip proxy'yi atlamasın); yönlendirme yanıtı da sitenin açıldığı anlamına gelir.
async function siteProbe(url, timeout, job, patience = SITE_PATIENCE) {
  const ctrl = new AbortController();
  let timer;
  let t0;
  try {
    await waitTurn(url, patience, job);
    if (jobOff(job)) return { ok: false, err: 'cancelled' };
    job?.ctrls.add(ctrl);
    timer = setTimeout(() => ctrl.abort(), timeout);
    t0 = performance.now();
    const res = await request(url, { redirect: 'manual', signal: ctrl.signal });
    const ms = Math.round(performance.now() - t0);
    if (res.type === 'opaqueredirect' || res.status < 400) return { ok: true, ms };
    return { ok: false, ms, err: 'http:' + res.status };
  } catch (e) {
    const err = errCode(e, job);
    // Anında düşen istek de gönderilmemiştir: çalışan yeniden başlarsa sayaç sıfırlanır, Chromium'daki sınır sürer.
    return { ok: false, err: err === 'connect' && !IS_FIREFOX && e.at - t0 < 5 ? 'held' : err };
  } finally {
    clearTimeout(timer);
    ctrl.abort();
    job?.ctrls.delete(ctrl);
  }
}

// Sonuçta yalnızca yanıtı ya da gerçek bir hatası olan siteler bulunur; tarayıcının göndermediği istek ('held') yoktur.
const siteFailed = (r) => !r.ok && r.err !== 'cancelled' && r.err !== 'held';
async function probeSites(urls, job) {
  const rs = await Promise.all(urls.map((u) => siteProbe(u, SITE_TIMEOUT, job)));
  const out = Object.fromEntries(urls.map((u, i) => [u, rs[i]]).filter(([, r]) => r.err !== 'held'));
  const again = urls.filter((u) => out[u] && siteFailed(out[u]));
  if (again.length && !job?.cancelled) {
    const rs2 = await Promise.all(again.map((u) => siteProbe(u, SITE_RETRY_TIMEOUT, job, 1500)));
    again.forEach((u, i) => {
      if (rs2[i].ok || siteFailed(rs2[i])) out[u] = rs2[i];
    });
  }
  return out;
}

// Bu turda sonucu alınmayan sitelerin eski sonuçları.
const keptSites = (p, skipped) => Object.fromEntries(skipped.filter((u) => p.sites?.[u]).map((u) => [u, p.sites[u]]));

// Bağlı proxy'nin site sonuçlarını tazeler: yalnızca rotası o proxy olan siteler yoklanır. Rota ya da ayarın denetimi
// bu sırada bir an bile değiştiyse (başka bağlantı, başlayan site testi, ayar) hiçbir sonuç yazılmaz.
async function refreshSites(p, epoch) {
  const all = siteUrls();
  const urls = all.filter((u) => viaProxy(p, u));
  if (!urls.length) return;
  const rev = routeRev;
  const probe = { ctrls: new Set(), get cancelled() { return routeRev !== rev || !heldSince(epoch); } };
  const sites = await probeSites(urls, probe);
  // Hiçbiri açılmadıysa ve ağın çalıştığı bilinmiyorsa (kesinti olabilir) eski sonuçlar yerinde kalır.
  const opened = Object.values(sites).some((x) => x.ok);
  if (!opened && !probe.cancelled && !(await judgeAnswers(witnesses(new Set([p.id]))))) return;
  if (probe.cancelled) return;
  Object.assign(p, { sites: { ...keptSites(p, all), ...sites }, sitesTs: Date.now() });
  touch(p);
  scheduleSave();
}

async function sitesPhase(job, list, net) {
  let urls = siteUrls();
  if (!urls.length) return;
  const rank = { elite: 0, anonymous: 1, transparent: 2 };
  const cands = list
    .filter((p) => p.status === 'alive' && p.ssl !== false)
    .sort((a, b) => (a.ssl === true ? 0 : 1) - (b.ssl === true ? 0 : 1) || (rank[a.anon] ?? 3) - (rank[b.anon] ?? 3) || (a.sslMs ?? 1e9) - (b.sslMs ?? 1e9))
    .slice(0, SITE_MAX);
  if (!cands.length) return;
  // Chrome'da harita tüm tarayıcı için geçerlidir (PAC isteği kimin yaptığını bilemez): o an bir sekmede açık olan
  // siteler bu turda denenmez, kullanıcının oturumu denenen proxy'lerden geçmesin; eski sonuçları yerinde kalır.
  let skip = [];
  if (!IS_FIREFOX) {
    const open = new Set();
    try {
      for (const tab of await chrome.tabs.query({})) open.add(siteHostname(tab.url || tab.pendingUrl || ''));
    } catch {}
    skip = urls.filter((u) => open.has(siteHostname(u)));
    if (skip.length) log('info', 'log.siteSkipOpen', { sites: skip.map((u) => siteInfo(u).name).join(', ') });
    urls = urls.filter((u) => !skip.includes(u));
    if (!urls.length) return;
  }
  job.phase = 'sites';
  job.total = cands.length;
  job.done = 0;
  log('info', 'log.sitesStart', { n: cands.length, s: urls.length });
  // Harita yürürlükte değilse (yazılamadı ya da ayarın denetimi kaybedildi) istekler denenen proxy'den geçmez: iş durur.
  const route = async (p, us) => {
    const ap = await applyProxy(Object.fromEntries(us.map((u) => [siteHostname(u), directiveFor(p)])));
    if (!ap.ok) abortJob(job, ap.error ? null : 'log.applyFail', { err: '@err.control' });
    return ap.ok;
  };
  try {
    const tested = []; // [proxy, sonucu alınamayan siteler]
    let run = 0;
    for (const p of cands) {
      if (job.cancelled || !(await route(p, urls))) break;
      p.checking = true;
      touch(p);
      const sites = await probeSites(urls, job);
      p.checking = false;
      if (job.cancelled || lostMidJob(job)) break;
      job.done++;
      touch(p);
      // Hiçbir site açılmadıysa ve ağın çalıştığı bilinmiyorsa (kesinti olabilir) eski sonuçlar yerinde kalır.
      if (Object.values(sites).every((x) => !x.ok) && !(await net.up(performance.now()))) {
        if (!job.cancelled && ++run >= SITE_UNSURE_MAX) abortJob(job, 'log.judgeLost', { judge: judgeName() });
        continue;
      }
      if (job.cancelled || lostMidJob(job)) break;
      run = 0;
      const missing = new Set(urls.filter((u) => !sites[u]));
      Object.assign(p, { sites: { ...keptSites(p, [...skip, ...missing]), ...sites }, sitesTs: Date.now() });
      tested.push([p, missing]);
      scheduleSave();
    }
    // İkinci tur: yalnızca açılmayan ya da sonucu alınamayan siteler, aradan zaman geçtikten sonra. Sonucu alınamayanlar
    // önce gelir: yanıtı 503 olan bir siteyi yeniden sormak, tarayıcının o siteye koyduğu süreyi uzatır.
    const open = ([p, missing]) => urls.filter((u) => missing.has(u) || !p.sites[u].ok);
    const again = job.cancelled ? [] : tested.filter((x) => open(x).length).sort((a, b) => b[1].size - a[1].size);
    job.total += again.length;
    for (const [p, missing] of again) {
      const fail = open([p, missing]);
      if (job.cancelled || !(await route(p, fail))) break;
      p.checking = true;
      touch(p);
      const rs = await Promise.all(fail.map((u) => siteProbe(u, SITE_RETRY_TIMEOUT, job)));
      p.checking = false;
      if (job.cancelled || lostMidJob(job)) break;
      // Sonucu olmayan site için sitenin kendi hata yanıtı da yazılır; bağlantı hatası kanıtsız olduğundan yazılmaz.
      const got = fail.map((u, i) => [u, rs[i]]).filter(([u, r]) => r.ok || (missing.has(u) && /^http:/.test(r.err)));
      p.sites = { ...p.sites, ...Object.fromEntries(got) };
      for (const [u] of got) missing.delete(u);
      job.done++;
      touch(p);
      scheduleSave();
    }
    const left = urls.map((u) => [u, tested.filter(([, missing]) => missing.has(u)).length]).filter(([, n]) => n);
    if (left.length && !job.cancelled) log('warn', 'log.siteHeld', { n: left.reduce((sum, [, n]) => sum + n, 0), sites: left.map(([u]) => siteInfo(u).name).join(', ') });
  } finally {
    await applyProxy({});
  }
}

const GEO_FIELDS = 'status,countryCode,country,city,isp,query';

function applyGeo(p, g) {
  // Yanıt düz HTTP ile gelir, türü de doğrulanır: dizi olarak gelen bir ülke kodu rozeti ve liste çizimini bozuyordu.
  if (typeof g.countryCode !== 'string' || !/^[A-Z]{2}$/.test(g.countryCode)) return;
  p.country = g.countryCode;
  p.countryName = String(g.country || '').slice(0, 80);
  p.city = String(g.city || '').slice(0, 80);
  p.isp = String(g.isp || '').slice(0, 120);
  touch(p);
}

async function geoPhase(job, list) {
  const need = list.filter((p) => p.status === 'alive' && (!p.country || p.city === undefined));
  if (!need.length) return;
  job.phase = 'geo';
  job.total = need.length;
  job.done = 0;
  for (let i = 0; i < need.length && !job.cancelled; i += 100) {
    const chunk = need.slice(i, i + 100);
    const ips = [...new Set(chunk.map((p) => p.exitIp || p.host))];
    try {
      const { text } = await fetchText(markDirect(S.token, `http://ip-api.com/batch?fields=${GEO_FIELDS}`), 15000, {
        method: 'POST',
        body: JSON.stringify(ips),
      }, job);
      const rows = JSON.parse(text);
      const map = new Map((Array.isArray(rows) ? rows : []).filter((x) => x && x.status === 'success').map((x) => [x.query, x]));
      for (const p of chunk) {
        const g = map.get(p.exitIp || p.host);
        if (g) applyGeo(p, g);
      }
    } catch (e) {
      if (!job.cancelled) log('warn', 'log.geoFail', { err: '@err.' + errCode(e, job) });
    }
    job.done += chunk.length;
    if (i + 100 < need.length) await pause(4200, job); // ip-api: dakikada 15 istek
  }
}

async function geoOne(ip) {
  try {
    const g = JSON.parse((await fetchText(markDirect(S.token, `http://ip-api.com/json/${ip}?fields=${GEO_FIELDS}`), 8000)).text);
    return g.status === 'success' ? g : null;
  } catch {
    return null;
  }
}

function idsFor(filter) {
  const all = [...S.proxies.values()];
  const pick = {
    all: () => all,
    new: () => all.filter((p) => p.status === 'new'),
    alive: () => all.filter((p) => p.status === 'alive'),
    dead: () => all.filter((p) => p.status === 'dead'),
  }[filter];
  return (pick ? pick() : []).map((p) => p.id);
}

// ---------------------------------------------------------------- bağlantı

// Otomatik seçim ve geçiş için en iyi adaylar: önce gerçek site testini geçenler (elit, sonra hızlı),
// hiç yoksa HTTPS durumu bilinmeyenler. Gerçek testte başarısız olanlar hiç seçilmez.
function pickBest(exclude = new Set()) {
  const rank = { elite: 0, anonymous: 1, transparent: 2 };
  const alive = [...S.proxies.values()].filter((p) => p.status === 'alive' && !needsPassword(p) && !exclude.has(p.id));
  const verified = alive.filter((p) => p.ssl === true);
  return (verified.length ? verified : alive.filter((p) => p.ssl == null)).sort(
    (a, b) => (rank[a.anon] ?? 3) - (rank[b.anon] ?? 3) || (a.sslMs ?? 1e9) - (b.sslMs ?? 1e9) || a.latency - b.latency,
  );
}

// Adresin isteği şu an bu (bağlı) proxy'den mi geçiyor? Atlama listesi, "yalnızca bu siteler" ya da süren bir site
// testi onu başka yoldan gönderebilir: yanıtı o zaman bağlı proxy hakkında bir şey söylemez.
const viaProxy = (p, u) => findProxy(routeCfg, u, siteHostname(u)) === directiveFor(p);
// Her durumda bağlı proxy'den geçen adres: yanıtı (Cloudflare trace) çıkış IP'sini yazar.
const traceUrl = () => `https://${activeCheckHost(S.token, randomHex(4))}/cdn-cgi/trace`;

// Bağlantıyı etkin rota üzerinden gerçek HTTPS istekleriyle doğrular: çıkış IP'si okunur ve sıradan bir site de
// açılmalıdır (bazı proxy'ler yalnızca birkaç adrese izin verir).
async function verifyRoute(p) {
  const one = (u) =>
    fetchText(`${u}?_=${rnd()}`, 12000).then((r) => {
      const ip = r.res.ok && exitIpOf(r.text);
      if (!ip) throw new Error('invalid');
      return { ip, ms: r.ms };
    });
  // 5xx, sitenin kendi sorunudur: yanıt HTTPS ile siteden gelmiştir, proxy onu taşımıştır. 'held' de sitenin az önce
  // art arda 5xx verdiğini gösterir (bkz. request).
  const site = (u) =>
    fetchText(`${u}?_=${rnd()}`, 12000).then(
      ({ res, text }) => {
        if (res.status < 500 && (!res.ok || text.length < 5000)) throw new Error('invalid');
      },
      (e) => {
        if (e?.message !== 'held') throw e;
      },
    );
  // Windows oturumu istediği için kapalı tutulan proxy bütün denetimlerin adresleriyle sorulur ve hepsi beklenir: yalnızca
  // bir kısmında ya da geç isteyen proxy, kalanları yanıtladı diye açılmasın.
  const all = S.active.hold && [checkHttp(p), trace(activeCheckHost(S.token, randomHex(4)))];
  // Bağlı proxy'den geçmeyen (ya da rotası bu sırada değişen) adresin yerine imzalı ad sorulur.
  let signed;
  const through = (u, ask) => {
    const r = route(u, ask);
    all && all.push(r);
    return r;
  };
  const route = async (u, ask) => {
    const r = viaProxy(p, u) && (await ask(u).then((v) => ({ v }), (e) => ({ e })));
    if (!r || !viaProxy(p, u)) return (signed ||= one(traceUrl()));
    if (r.e) throw r.e;
    return r.v;
  };
  try {
    // IPv6 yanıtı ancak IPv4 çıkışı yoksa sayılır: siteye gerçek (IPv4) adresi gösteren proxy, o önce gelse de fark edilir.
    const v4 = through('https://api.ipify.org/', one);
    const ip = Promise.any([v4, through('https://icanhazip.com/', one).then((x) => (x.ip.includes(':') ? v4.catch(() => x) : x))]);
    const [r] = await Promise.all([ip, through('https://www.wikipedia.org/', site)]);
    if (S.realIp && r.ip === S.realIp) return { ok: false, error: 'direct' };
    return { ok: true, ...r };
  } catch (e) {
    const errs = e.errors || [e];
    const auth = needsPassword(p) || errs.some((x) => x?.message === 'auth');
    return { ok: false, error: auth ? 'auth' : errs.some((x) => x?.message === 'invalid') ? 'invalid' : errs.some((x) => x?.name === 'AbortError') ? 'timeout' : 'connect' };
  } finally {
    if (all) await Promise.allSettled(all);
  }
}

let connectSeq = 0;

// Değerlendirme notu için: başarılı bağlantı sayısı ve ilk kullanım zamanı (yalnızca bu cihazda, hiçbir yere gönderilmez).
// Yönetici sayfası bunlara bakıp yeterince kullanıldıysa bir kez sönük bir not gösterir (bkz. manager.js rateNote).
async function countConnect() {
  try {
    const d = await chrome.storage.local.get(['rateConnects', 'rateFirst']);
    await chrome.storage.local.set({ rateConnects: (d.rateConnects || 0) + 1, rateFirst: d.rateFirst || Date.now() });
  } catch {}
}

// Proxy'ye bağlan: ayarı hemen uygula, ardından bağlantıyı doğrula (arayüz bu sürede "Bağlanıyor" gösterir).
async function connect(id) {
  const p = S.proxies.get(id);
  if (!p) throw new Error('e.notFound');
  const before = activeNow(); // kaydedilemeyen bağlanma buna döner
  const hold = S.active.id === id && !!S.active.hold; // Windows oturumu isteyen proxy doğrulanana dek kapalı kalır
  const seq = ++connectSeq;
  const gone = () => seq !== connectSeq; // bu sırada kapatıldı ya da başka bir proxy seçildi
  const awake = keepAwake();
  S.connecting = id;
  errWaits = false;
  flush();
  try {
    S.active = { ...S.active, enabled: true, id, since: Date.now(), failed: null, hold };
    for (const c of following) c.abort(); // yönlendirme bağlıyken izlenmez (bkz. downloadSources)
    // Yeni eklenmiş proxy de kayıtta olsun: tarayıcı hemen kapanırsa bağlantı proxy'siz kalırdı.
    if (unsaved.has('proxies')) await saveNow();
    if (gone()) return { ok: false, superseded: true };
    try {
      await save('active');
    } catch (e) {
      // Durum kaydedilemiyorsa bağlanılmaz: kullanıcının bağlanmadan önce gördüğü duruma (kayıt ve rotayla) dönülür.
      if (!gone()) {
        S.connecting = null;
        S.active = inList({ ...before, autoSwitch: S.active.autoSwitch });
        await commitActive();
      }
      if (gone()) return { ok: false, superseded: true };
      throw e;
    }
    if (gone()) return { ok: false, superseded: true };
    const epoch = controlEpoch;
    const ap = await applyProxy();
    if (gone()) return { ok: false, superseded: true };
    const base = { addr: fmt(p), type: p.type.toUpperCase() };
    // Ayar yazılamadıysa ya da denetimi başka bir eklentide / kurum ilkesindeyse trafik bu proxy'den geçmez; doğrulama
    // o başka rotadan geçip yanlışlıkla "bağlandı" diyebilirdi.
    if (!ap.ok) {
      const error = ap.error ? 'apply' : 'control';
      S.active = { ...S.active, failed: error };
      if (!ap.error) log('err', 'log.controlLost'); // yazılamadıysa kaydı applyProxy düştü
      await trySave('active');
      return gone() ? { ok: false, superseded: true } : { ok: false, error };
    }
    log('info', 'log.connecting', base);
    const t0 = performance.now();
    const { hold: held } = S.active;
    let r = await verifyRoute(p);
    // Konum, sonuç yazılmadan önce sorulur: bu bekleme sırasında kaybedilen denetim de görülsün.
    const db = await loadGeo();
    if (gone()) return { ...r, superseded: true };
    let geo = null;
    if (r.ok && heldSince(epoch) && (r.ip !== p.exitIp || !p.country || p.city === undefined)) {
      geo = await geoOne(r.ip);
      if (gone()) return { ...r, superseded: true };
    }
    let again = null; // bu arada yeniden yazılan rota
    if (held && askedSince(p, t0) === false && heldSince(epoch)) (S.active = { ...S.active, hold: false }), (again = await applyProxy());
    // Proxy oturumu, açan ayar yazılırken de istemiş olabilir: sawReply onu yeniden kapatır.
    if (askedSince(p, t0)) (r = { ok: false, error: 'auth' }), (again = await lastApply);
    if (again && gone()) return { ...r, superseded: true };
    if (again?.error) r = { ok: false, error: 'apply' };
    // Bu sırada denetim bir an bile kaybedildiyse sonuç bu proxy'ye ait değildir.
    if (!heldSince(epoch)) r = { ok: false, error: 'control' };
    S.active = { ...S.active, failed: r.ok ? null : r.error };
    S.connecting = null; // bundan sonraki kayıt "doğrulanmadı" değil, sonucu taşır
    trySave('active');
    if (r.ok) {
      if (needsPassword(p)) p.needsAuth = false;
      Object.assign(p, { latency: r.ms, sslMs: r.ms, lastCheck: later(p.lastCheck), status: 'alive', error: null, streak: 0 });
      p.ssl = true; // HTTPS üzerinden doğrulandı
      setExit(db, p, r.ip);
      if (geo) applyGeo(p, geo);
      touch(p);
      scheduleSave();
      log('ok', 'log.connected', { ...base, country: p.country || '', ms: r.ms });
      countConnect();
      if (S.settings.siteTest && !S.job) refreshSites(p, epoch);
    } else if (r.error === 'control') {
      log('err', 'log.controlLost');
    } else {
      log('err', 'log.connectedNoResp', { addr: base.addr, err: '@err.' + r.error });
    }
    return r;
  } finally {
    awake();
    if (!gone()) S.connecting = null;
    flush();
    recheckRoute();
    if (errWaits && !gone() && S.active.failed) checkSoon();
  }
}

async function setEnabled(enabled) {
  if (enabled && !S.proxies.has(S.active.id)) {
    const best = pickBest()[0];
    if (!best) throw new Error('e.noAlive');
    return connect(best.id);
  }
  if (enabled) return connect(S.active.id);
  connectSeq++;
  S.connecting = null;
  S.active = { ...S.active, enabled: false };
  // Kapatma, durum kaydedilemese de yürürlüğe girer; hata kullanıcıya bildirilir.
  const err = await commitActive();
  log('info', 'log.disabled');
  flush();
  if (err) throw err;
  return { ok: true };
}

// Rotası doğrulanmadan kalan bağlantıyı hemen doğrular: doğrulaması yarıda kalmış ('pending') ya da denetim bir
// bağlanma, yoklama veya iş sürerken gidip gelmiştir (dinleyici o sırada watchActive'i başlatmaz).
function recheckRoute() {
  const { enabled, failed } = S.active;
  if (enabled && (failed === 'pending' || (failed === 'control' && inControl()))) watchActive();
}

// Bağlı proxy'nin düzenli kontrolü: düz HTTP test sunucusu ve trafiğin çoğu olan HTTPS. HTTPS geçiyorsa proxy çalışıyordur;
// geçmiyorsa kararı bağlanırkenki doğrulama (verify) verir: tek bir hata ya da tek bir adresin kesintisi yetmez.
async function checkActive(p, up, verify) {
  const [http, tls] = await Promise.all([checkTwice(p, null, up), trace(activeCheckHost(S.token, randomHex(4)))]);
  const https = tls.ok ? tls : await verify();
  if (http.ok) return https.ok ? http : { ...https, http };
  return https.ok || http.error === 'held' ? { ...https, https: true } : http;
}

// Bağlı proxy'yi kontrol et; ölmüşse ve Otomatik Geçiş açıksa en iyi çalışana geç.
let watching = false;
let watchEnded = -Infinity; // performance.now()
let netDown = false; // ağ kesintisi, kesinti başına bir kez kaydedilir
let pacErr = null; // son yazılan PAC hatası (her istekte yinelenir; bir kez yazılır)
let pacErrAt = -Infinity;
async function watchActive() {
  if (watching || S.connecting || !S.active.enabled) return;
  const p = S.proxies.get(S.active.id);
  if (!p) return;
  watching = true;
  const awake = keepAwake();
  // Kontrol sürerken kullanıcı proxy'yi kapatmış ya da değiştirmiş olabilir: her beklemeden sonra durum aynı
  // değilse hiçbir şey yazılmaz. cur: etkin olması beklenen proxy (aday denenirken değişir).
  let seq = connectSeq;
  let cur = p;
  const t0 = performance.now();
  const epoch = controlEpoch;
  const same = () => seq === connectSeq && S.active.enabled && S.active.id === cur.id;
  const setFailed = (failed, hold = !!S.active.hold) => {
    const held = !!S.active.hold;
    if ((S.active.failed || null) === failed && held === hold) return;
    S.active = { ...S.active, failed, hold };
    trySave('active');
    if (held !== hold) applyProxy().then((ap) => ap.error && same() && !S.active.failed && setFailed('apply'));
    scheduleFlush();
  };
  try {
    // Kayıtlı bir hata varsa (ör. bağlanırken HTTPS doğrulaması geçemedi) önce ayar yeniden kurulur, sonra aynı
    // doğrulama yinelenir: daha zayıf olan düz HTTP kontrolü bozuk bir rotayı yeşile çeviremez.
    const bad = !!(S.active.failed || S.active.hold);
    if (bad) {
      const ap = await applyProxy();
      if (!same()) return;
      if (!ap.ok) return void setFailed(ap.error ? 'apply' : 'control');
    }
    // Kanıt: test sunucusu şu an doğrudan ya da denenmemiş bir proxy üzerinden yanıt veriyor mu?
    const tried = new Set([p.id]);
    const wit = witnesses(tried);
    const up = () => judgeAnswers(wit);
    const upHttps = () => judgeAnswers(wit, null, true);
    const netLost = () => void (same() && !netDown && ((netDown = true), log('warn', 'log.watchNetDown')));
    // Sessiz bir kesintiye gönderilen istek bir şey kanıtlamaz: önce ağın çalıştığı görülmediyse (sure) doğrulamanın
    // yalnızca başarısı sayılır.
    let sure = false;
    const verify = async () => ((sure = await upHttps()), verifyRoute(p));
    let r = bad ? await verify() : await checkActive(p, up, verify);
    // Kontrol sırasında PAC hata verdiyse sonuç proxy'ye ait değildir (kanıt da aranmaz).
    const pacFailed = !r.ok && pacErrAt >= t0;
    const noNet = !r.ok && !pacFailed && !(sure && (await upHttps()));
    const asked = askedSince(p, t0); // son beklemeden sonra bakılır: geç gelen yanıt da sayılsın
    if (asked) r = { ...r, ok: false, error: 'auth' };
    if (!same()) return;
    // Bu sırada denetim bir an bile kaybedildiyse sonuç bu proxy'ye ait değildir (dinleyicinin işareti silinmez).
    if (!heldSince(epoch)) return void setFailed('control');
    if (pacFailed) return void setFailed('pac');
    if (asked === false) setFailed(S.active.failed || null, false);
    // Windows oturumunu isteyen, proxy'nin kendisidir: test sunucusunun yanıtı aranmaz (bkz. sawReply).
    if (noNet && asked) return void setFailed('auth');
    // Test sunucusuna ne doğrudan ne başka bir proxy üzerinden ulaşılıyorsa sorun ağdadır: hiçbir şey işaretlenmez,
    // geçiş yapılmaz.
    if (noNet) return void netLost();
    netDown = false;
    const rev = rowsRev; // süren liste yenilemesinin değişikliği sayılmasın
    if (r.http) applyResult(p, r.http), Object.assign(p, { ssl: false, sslError: r.error });
    else if (!bad && !r.https) applyResult(p, r);
    else if (r.ok) Object.assign(p, { latency: r.ms, sslMs: r.ms, lastCheck: later(p.lastCheck), status: 'alive', ssl: true, error: null, streak: 0 }), touch(p);
    rowsRev = rev;
    setFailed(r.ok ? null : r.error);
    if (r.ok) return;
    const { hold } = S.active;
    log('err', 'log.watchFail', { addr: fmt(p), err: '@err.' + r.error });
    if (!S.active.autoSwitch) return;
    // stop: adayları denemeyi kesen neden ('net': ağ çalışmıyor; 'control' / 'apply': sorun proxy ayarında; 'off':
    // kullanıcı Otomatik geçişi kapattı).
    let stop = null;
    for (const c of pickBest(tried).slice(0, 8)) {
      tried.add(c.id);
      const rc = await checkTwice(c, null, up);
      // Test sunucusu kapalıysa adayın HTTPS'ine bakılır (alan adlı adayınkini ancak bağlantının kendi doğrulaması ölçer).
      const byName = !IPV4_HOST.test(c.host);
      const carries = async () => (byName ? rc.unsure && (await upHttps()) : (await traceVia(c)).ok);
      let works = rc.ok || (await carries());
      // Düz HTTP sonucu ancak test sunucusu yanıt veriyorsa yazılır (judged). Ağın çalıştığını HTTPS yanıtı da gösterir:
      // aday o zaman bir kez daha denenir, gerekirse sıradakine geçilir.
      const judged = works || (!rc.unsure && (await up()));
      let noNet = !judged && !(await upHttps());
      if (!judged && !noNet && !(works = await carries())) noNet = !(await upHttps());
      if (!same()) return;
      stop = !S.active.autoSwitch ? 'off' : !heldSince(epoch) ? 'control' : noNet ? 'net' : null;
      if (stop) break;
      // Aday bu sırada silinmiş olabilir (kullanıcı ya da saatlik liste yenilemesi).
      if (!S.proxies.has(c.id)) continue;
      if (rc.ok || (judged && !works)) applyResult(c, rc);
      else if (!works && !byName) Object.assign(c, { ssl: false, sslError: 'connect' }), touch(c);
      if (!works) continue;
      wit.saw(c);
      // Aday gerçek doğrulamayla bağlanır: düz HTTP yanıtı HTTPS'in de çalıştığını göstermez. Kaydı yazılamayan
      // geçiş hata fırlatır: aday denemek bırakılır, aşağıda kullanıcının proxy'si geri konur.
      const v = await connect(c.id).catch((e) => (e.unsaved ? { save: e } : Promise.reject(e)));
      if (v.save) {
        log('err', 'log.jobError', { label: 'active', err: errParam(v.save) });
        seq = connectSeq;
        stop = 'save';
        break;
      }
      if (v.superseded) return;
      if (v.ok) return void log('info', 'log.autoSwitch', { from: fmt(p), to: fmt(c) });
      seq = connectSeq;
      cur = c;
      if (v.error === 'control' || v.error === 'apply') stop = v.error; // sorun proxy'de değil
      else if (!S.active.autoSwitch) stop = 'off';
      // Doğrulama ağ kesildiği için de düşmüş olabilir: kanıt yoksa aday "yalnız HTTP" diye işaretlenmez.
      else if (!(await upHttps())) stop = 'net';
      if (stop) break;
      if (!same()) return;
      Object.assign(c, { ssl: false, sslError: v.error });
      touch(c);
    }
    // Hiçbir aday doğrulanamadı: son denenen değil, kullanıcının proxy'si (hatasıyla) etkin kalır.
    const back = heldBack(p, t0, hold, r.error);
    const failed = stop === 'control' || stop === 'apply' ? stop : back.failed;
    if (cur !== p && same() && S.proxies.has(p.id)) {
      cur = p;
      S.active = { ...S.active, id: p.id, since: Date.now(), hold: back.hold, failed };
      const err = await commitActive();
      if (err) log('err', 'log.jobError', { label: 'active', err: errParam(err) });
    } else if (cur === p && same()) setFailed(failed);
    if (stop === 'net') netLost();
    else if (!stop) log('err', 'log.autoSwitchNone');
  } finally {
    watching = false;
    awake();
    watchEnded = performance.now();
    scheduleSave();
    scheduleFlush();
    // Bu sırada denetim gidip geldiyse ya da kaydedilemeyen bir bağlanma eski bağlantıya döndüyse rota şimdi doğrulanır.
    if (controlEpoch !== epoch || seq !== connectSeq) recheckRoute();
    if (authAgain) retryAuth();
  }
}

// Proxy hatası: 5 sn sonra bağlı proxy'yi kontrol et. Kontrolün kendi başarısız isteği de bu olayı üretir: kontrol
// sürerken ve bitişinden sonraki 60 sn içinde gelenler yok sayılır (yoksa ölü proxy 5 saniyede bir yoklanır).
let errDebounce = null;
let errWaits = false; // hata bağlanırken geldi: bağlanma başarısız biterse bakılır
function checkSoon() {
  if (S.connecting) errWaits = true;
  if (S.job || S.connecting || !S.active.enabled || errDebounce || watching || performance.now() - watchEnded < 60000) return;
  errDebounce = setTimeout(() => {
    errDebounce = null;
    watchActive();
  }, 5000);
}
// Bağlı proxy'nin şifresi değişti: "kimlik doğrulama istiyor" görünen bağlantı bir sonraki denetimi beklemez. Süren
// denetim eski şifreyle başlamış olabilir: bitince yeniden bakılır.
let authAgain = false;
function retryAuth() {
  authAgain = watching;
  if (S.active.failed === 'auth') watchActive();
}

chrome.proxy[IS_FIREFOX ? 'onError' : 'onProxyError'].addListener(async (details) => {
  await ready;
  // Chrome: PAC betiği hata verdi. Bağlıyken PAC zorunludur (istekler doğrudan çıkmaz, başarısız olur).
  if (details?.error === 'net::ERR_PAC_SCRIPT_FAILED') {
    pacErrAt = performance.now();
    const err = String(details.details || '').slice(0, 300);
    const mark = S.active.enabled && S.proxies.has(S.active.id) && S.active.failed !== 'pac';
    if (err === pacErr && !mark) return;
    if (err !== pacErr) log('err', 'log.pacError', { err: (pacErr = err) });
    if (mark) (S.active = { ...S.active, failed: 'pac' }), trySave('active');
    return flush();
  }
  checkSoon();
});

// Alarm yalnızca yoksa, aralığı değiştiyse ya da bir aralıktan uzağa kurulu kaldıysa (saat geri alınmış) kurulur:
// var olanı yeniden kurmak geri sayımı baştan başlatır, sık yeniden başlayan çalışanda alarm hiç çalmazdı.
async function ensureAlarm(name, periodInMinutes, delayInMinutes) {
  const a = await chrome.alarms.get(name);
  const stuck = a?.scheduledTime > Date.now() + (periodInMinutes + 1) * 60000;
  if (a?.periodInMinutes !== periodInMinutes || stuck) await chrome.alarms.create(name, delayInMinutes ? { delayInMinutes, periodInMinutes } : { periodInMinutes });
}

async function setupAlarms() {
  await ensureAlarm('syncPull', 15);
  await ensureAlarm('watch', Math.max(1, +S.settings.watchMinutes || 2));
  if (+S.settings.recheckMinutes > 0) await ensureAlarm('recheck', Math.max(5, +S.settings.recheckMinutes));
  else await chrome.alarms.clear('recheck');
  // Benim proxy'lerim kaynakları saatte bir kendiliğinden yenilenir.
  await ensureAlarm('mineRefresh', 60, 1);
}

// Açık "Benim proxy'lerim" kaynaklarını (ya da verilenleri) indirir. user: kullanıcı ekledi/açtı (normal iş); saatlik
// yenileme proxy ayarına dokunmaz, yenileri yalnızca proxy açıksa test eder. Süren iş varsa kaynak sıraya alınır.
const mineQueue = new Map(); // kaynak kimliği → kullanıcı mı istedi
function refreshMineSources(ids = S.sources.filter((s) => s.mine && s.enabled).map((s) => s.id), { user = false } = {}) {
  if (!ids.length) return;
  if (S.job) return void ids.forEach((id) => mineQueue.set(id, user || !!mineQueue.get(id)));
  const bg = !user && !S.active.enabled;
  startJob('job.mineRefresh', async (job) => {
    const added = await downloadSources(job, ids);
    if (added.length && S.settings.autoTestAfterDownload && !job.cancelled && !bg) await testProxies(job, added);
  });
}

chrome.alarms.onAlarm.addListener(async (a) => {
  await ready;
  if (a.name === 'watch') {
    watchActive();
    checkUpdate();
  }
  if (a.name === 'syncPush') {
    if (!waiting().length) markDue(); // alarmı kuran sürüm işaret tutmuyordu
    syncPushAll();
  }
  if (a.name === 'syncPull') {
    resumeWipes();
    if (pullDue(5)) syncPullAll(); // açılış alması az önce yaptıysa yinelenmez
  }
  if (a.name === 'mineRefresh') refreshMineSources();
  if (a.name === 'recheck' && !S.job) {
    const ids = idsFor('alive');
    if (ids.length) startJob('job.recheck', (job) => testProxies(job, ids));
  }
});

// ---------------------------------------------------------------- senkronizasyon

// Özet (lib/sync.js) chrome.storage.sync'e ve/veya Google Drive appDataFolder'a yazılır: değişiklikten 1 dk sonra,
// en çok 2 dk'da bir; önce uzaktaki daha yeni veri alınıp birleştirilir (bkz. docs/DEVELOPMENT.md).

const PUSH_DELAY = 60 * 1000;
const PUSH_MIN_GAP = 2 * 60 * 1000;
// Düşen gönderim: ağ hatasında 10 dakika arayla üst üste üç kez, sonra (ve diğer hatalarda) en çok saatte bir denenir.
const RETRY_SOON = 10 * 60 * 1000;
const RETRY_LATE = 3600 * 1000;
const SOON_TRIES = 3;
const DRIVE_MAX_PROXIES = 5000;
const HEAL_GAP = 6 * 3600 * 1000; // okunamayan kopyanın üzerine kendiliğinden yazma aralığı
const SEEN_MAX = 16; // hedef başına hatırlanan özet kimliği

function syncView() {
  // Gönderilemeyen değişikliğin hatası gönderilene dek görünür: araya giren başarılı bir alma onu silmez.
  const view = ({ pushError, ...st }) => ({ ...st, error: st.error || pushError || null });
  return {
    chrome: { ...view(S.sync.chrome), enabled: !!S.settings.syncChrome && HAS_BROWSER_SYNC, available: HAS_BROWSER_SYNC },
    drive: { ...view(S.sync.drive), configured: !!driveClientId(), builtin: !!BUILTIN_CLIENT_ID, available: HAS_WEB_AUTH },
    redirectUri: authRedirectUrl(),
    extensionId: chrome.runtime.id,
  };
}

function syncTargets() {
  return { chrome: !!S.settings.syncChrome && HAS_BROWSER_SYNC, drive: !!S.sync.drive.connected };
}

// Açık bir hedefin son yoklaması (başarısız deneme dahil) min dakikadan eski mi?
const pullDue = (min) => ['chrome', 'drive'].some((k) => syncTargets()[k] && Date.now() - (S.sync[k].lastCheck || 0) > min * 60000);

// Hedefin durumunda due, ona henüz ulaşmamış bir değişiklik olduğunu söyler; ancak başarılı bir gönderim siler. Kalıcıdır:
// alarmı yitse de (tarayıcı kapanışı, tükenen denemeler) unutulmaz. failedAt / tries: düşen son gönderim ve sırası.
const wanted = { chrome: 0, drive: 0 }; // istek sayaçları: özet kurulduktan sonra gelen istek sonraki gönderimi bekler
const waiting = () => Object.keys(wanted).filter((k) => syncTargets()[k] && S.sync[k].due).map((k) => S.sync[k]);

// Değişikliği açık hedefler (ya da yalnızca biri) için işaretler; dönüş: kaydedilecek yeni bir işaret var mı. from: onu öteki
// hedeften getiren kopyanın kimliği; başka bekleyen yoksa due odur, taşıyacak yeni bir şey kalmayınca da silinir.
function markDue(only, from) {
  let fresh = false;
  for (const k of Object.keys(wanted)) {
    if (!syncTargets()[k] || (only && only !== k)) continue;
    const st = S.sync[k];
    wanted[k]++;
    const due = from && (!st.due || st.due === from) ? from : true;
    fresh ||= st.due !== due || !!st.failedAt;
    Object.assign(st, { due, failedAt: 0 });
  }
  return fresh;
}

// Gönderim alarmını bekleyen hedeflerin en erkenine kurar, bekleyen yoksa kaldırır. late: sık denemeleri tükenmiş
// hedefler de sayılır (yalnızca başarılı bir almadan sonra ve açılışta: ağ yokken alarm kurulup durmasın).
function armPush(late = false) {
  const tired = (st) => !!st.failedAt && st.tries > SOON_TRIES;
  const at = waiting()
    .filter((st) => late ? !st.error : !tired(st))
    .map((st) => (st.failedAt ? st.failedAt + (tired(st) ? RETRY_LATE : RETRY_SOON) : 0));
  if (!at.length) return chrome.alarms.clear('syncPush');
  const last = Math.max(S.sync.chrome.lastPush || 0, S.sync.drive.lastPush || 0);
  return chrome.alarms.create('syncPush', { when: Math.max(Date.now() + PUSH_DELAY, last + PUSH_MIN_GAP, Math.min(...at)) });
}

function scheduleSyncPush(only) {
  if (markDue(only)) trySave('sync');
  armPush();
}

// Bekleyen gönderimin alarmı yittiyse yeniden kurulur (açılışta ve başarılı her almadan sonra).
const resumePush = async () => void (waiting().length && !(await chrome.alarms.get('syncPush')) && armPush(true));

// Kullanıcı adı/şifreler ve "Benim proxy'lerim" liste adresleri özete yalnızca kullanıcı ayarlardan açtıysa ve
// (Firefox'ta) "kimlik doğrulama bilgisi" veri iznini verdiyse yazılır.
const sharesCreds = async () => !!S.settings.syncCreds && (await credsSyncAllowed());

const localSyncState = async (key) => ({
  proxies: [...S.proxies.values()],
  settings: S.settings,
  settingsTs: S.settingsTs,
  sources: S.sources,
  sourcesTs: S.sourcesTs,
  keyTs: S.keyTs,
  srcTs: S.srcTs,
  srcDel: S.srcDel,
  acks: S.acks,
  whole: S.whole,
  pairs: S.pairs,
  seen: S.sync[key].seen,
  creds: await sharesCreds(),
  device: S.deviceId,
});

// Kaynağı listede olmayan (silinmiş) Benim proxy'lerim kayıtları kalır; kaynakları "Elle eklendi" olur. fromList: listesi
// gibi, şifre senkronu kapalıyken onlar da gönderilmez. pulled: kopyadan yeni gelenler (zaten hesapta). Dönüş: değişen var mı.
function adoptOrphans(pulled = new Set()) {
  const ids = new Set(S.sources.map((s) => s.id));
  const rows = [...S.proxies.values()].filter((p) => p.mine && typeof p.source === 'string' && p.source.startsWith('custom-') && !ids.has(p.source));
  for (const p of rows) Object.assign(p, { source: 'manual' }, !pulled.has(p.id) && { fromList: true }), touch(p);
  return rows.length > 0;
}

// Saat ilerideyken yazılmış yerel damgaları düzeltir (bkz. lib/sync.js clampLocalStamps). Dönüş: değişen oldu mu
// (çağıran senkron durumunu kaydeder).
function healStamps() {
  const local = { proxies: S.proxies, keyTs: S.keyTs, srcTs: S.srcTs, srcDel: S.srcDel, acks: S.acks, whole: S.whole, settingsTs: S.settingsTs, sourcesTs: S.sourcesTs, status: [S.sync.chrome, S.sync.drive] };
  const h = clampLocalStamps(local);
  Object.assign(S, { settingsTs: local.settingsTs, sourcesTs: local.sourcesTs });
  for (const id of h.ids) touch(S.proxies.get(id));
  if (h.ids.length) scheduleSave();
  return h.meta || h.ids.length > 0;
}

// Başka cihazın özetini birleştirir (id: özetin kimliği). pushing: zaten gönderim sürüyor, birleşik durum yazılacak.
async function takeRemote(key, snap, id, pushing) {
  const st = S.sync[key];
  const geo = await loadGeo();
  // Kopyayı yazan cihaz bu cihazın son gönderimini almamış (biri diğerinin üzerine düşmüş) ya da şifreler / liste
  // adresleri onda eksikse birleşik durum yeniden gönderilir: üçüncü bir cihaz eksikleri bu kopyadan alamazdı.
  const sharing = lacksSecrets(snap, S.deviceId, st.sent) && (await sharesCreds());
  const marks = { deviceId: S.deviceId, acks: S.acks, whole: S.whole, chrome: marksOf(S.sync.chrome), drive: marksOf(S.sync.drive) };
  // Kendi kimliğini taşıyan ama tanınmayan kopya: profil kopyalanmış ya da yedekten dönmüş. Bu cihaz yeni kimlik alır.
  const clone = snap.device === S.deviceId;
  if (clone) S.deviceId = randomHex(8);
  const behind = clone || lacksPush(snap, S.deviceId, st.sent);
  const held = typeof st.due === 'string' && holdsCopy(snap, st.due);
  const stamps = () => JSON.stringify([S.keyTs, S.srcTs, S.srcDel]);
  const before = { settings: S.settings, stamps: stamps() };
  const local = { proxies: S.proxies, settings: S.settings, settingsTs: S.settingsTs, sources: S.sources, sourcesTs: S.sourcesTs, keyTs: S.keyTs, srcTs: S.srcTs, srcDel: S.srcDel, acks: S.acks, whole: S.whole, pairs: S.pairs };
  const r = mergeSnapshot(local, snap, { maxProxies: MAX_PROXIES, device: S.deviceId });
  // Damgalar, değerler değişmese de ilerleyebilir: her durumda geri alınır ve saklanır. Buradan kayda dek beklenmez:
  // araya giren bir kullanıcı kaydı (saveSettings) eski hâlin üzerine yazılmasın.
  Object.assign(S, { settingsTs: local.settingsTs, sourcesTs: local.sourcesTs, keyTs: local.keyTs, srcTs: local.srcTs, srcDel: local.srcDel, acks: local.acks, whole: local.whole, pairs: local.pairs });
  if (r.settings) S.settings = local.settings;
  if (r.sources) S.sources = local.sources;
  const rev = rowsRev;
  const rows = [...r.added, ...r.updated].map((x) => S.proxies.get(x));
  for (const p of rows) if (!p.country) geoFill(geo, p);
  for (const p of [...rows, ...r.healed.map((x) => S.proxies.get(x))]) touch(p);
  // Uzaktan silinen ya da (şifre senkronu kapalı olduğu için) hiç gelmeyen bir kaynağın proxy'leri sahipsiz kalmasın.
  if (r.sources || rows.length) adoptOrphans(new Set(r.added));
  Object.assign(st, { seen: seenWith(st, id), seenTs: snap.ts, lastPull: Date.now(), bad: null });
  const lacks = behind || r.differs || (sharing && (S.sources.some((s) => s.mine) || [...S.proxies.values()].some((p) => p.user)));
  const again = lacks && !pushing;
  if (lacks) markDue(key);
  if (held && !lacks) Object.assign(st, { due: false, pushError: null, failedAt: 0, tries: 0 }); // taşınacak değişiklik burada da var
  // Alınan değişikliği yalnızca öteki hedefi kullanan cihazlar buradan öğrenir.
  const other = key === 'chrome' ? 'drive' : 'chrome';
  const news = syncTargets()[other] && (rows.length > 0 || r.settings || r.sources || stamps() !== before.stamps);
  if (news) markDue(other, id);
  if (rowsRev !== rev) unmerged = [...unmerged, marks];
  // Alınanlar, damgaları ve "alındı" işareti tek yazmadır: arada sonlanan çalışan eski değeri yeni damgayla bırakırdı.
  const saved = trySave('sync', ...(rowsRev !== rev ? ['proxies'] : []), ...(r.settings ? ['settings'] : []), ...(r.sources ? ['sources'] : []));
  if (r.settings) setLang(resolveLang(S.settings.lang));
  // Hangi sitenin proxy'den geçtiğini ve hangi proxy'nin çalışıyor sayılacağını belirleyen ayarlar sessizce değişmez.
  const target = key === 'chrome' ? BROWSER_SYNC : 'Google Drive';
  const differs = (k) => JSON.stringify(S.settings[k]) !== JSON.stringify(before.settings[k]);
  if (['bypass', 'routeOnly', 'onlySites'].some(differs)) log('warn', 'log.syncRouting', { target });
  if (differs('judgeUrl')) log('warn', 'log.syncJudge', { target, url: S.settings.judgeUrl });
  // Açık sayfa kaydı beklemez: kaynak listesini bütün hâlinde geri gönderir, eskisiyle yapılan seçim geleni silerdi.
  if (rows.length || r.settings || r.sources) {
    log('ok', 'log.syncPulled', { target, added: r.added.length, updated: r.updated.length });
    broadcastFull();
  }
  // Firefox: gelen SOCKS5 kimlik bilgileri isteklere eklenebilsin (bkz. proxy.onRequest).
  if (r.settings || (IS_FIREFOX && rows.length)) await applyProxy();
  if (rows.some((p) => p.user && p.id === S.active.id)) retryAuth();
  if (r.settings) await setupAlarms();
  await saved;
  if (again || news || held) armPush(); // bekleyen kalmadıysa alarm da kalkar
  return true;
}

// --- Chrome senkronu (Firefox'ta Firefox Sync; aynı chrome.storage.sync API'si)

const BROWSER_SYNC = IS_FIREFOX ? 'Firefox' : 'Chrome';

// Aynı özet ikinci kez işlenmez. Özet kimliğiyle tanınır, anıyla sıralanmaz: saati geride bir cihazın hiç alınmamış
// özeti "eski" sayılıp atlanmasın. Liste yoksa (eski sürümün kaydı) o sürümün aldığı ya da yazdığı özetin anı geçerlidir.
const isSeen = (st, o) => (o.device === S.deviceId && o.ts === st.sent) || (Array.isArray(st.seen) ? st.seen.includes(snapshotId(o)) : o.ts === st.seenTs || (!st.seenTs && o.device === S.deviceId));
// Tanınan özet listenin başına geçer: düşen gönderimlerin hiç yazılmamış özetleri hesapta duranı unutturmasın.
const wasSeen = (st, o) => isSeen(st, o) && !!(st.seen = seenWith(st, snapshotId(o)));
const seenWith = (st, id) => [id, ...(Array.isArray(st.seen) ? st.seen : []).filter((x) => x !== id)].filter(Boolean).slice(0, SEEN_MAX);

// Yazılacak özet önceden tanınır: sonucu kaydedilemeden kapanan cihaz kendi özetini başkasınınki sanmasın.
function rememberOwn(key, ts) {
  S.sync[key].seen = seenWith(S.sync[key], `${S.deviceId}@${ts}`);
  return trySave('sync');
}

// Bildiği kopya artık yoksa (senkronu kapatan başka bir cihaz silmiş) bu cihaz kendi kopyasını yazar: yoksa sonraki
// değişikliğe dek diğer cihazlar hiçbir şey alamazdı.
function missingCopy(key, pushing) {
  const st = S.sync[key];
  if (!pushing && !st.due && (st.sent || st.seenTs || st.lastPush || st.seen?.length)) scheduleSyncPush(key);
  return false;
}

// Okunamayan kopya (bozuk, karışmış, çok büyük, özet olmayan) hata sayılmaz ve birleştirilmez: gönderim onun üzerine
// yazar. Alma sırasında görülürse bu cihaz kendi kopyasını yazar (HEAL_GAP'te bir: okuyamayan cihaz yazıp durmasın).
function unreadableCopy(key, target, id, pushing) {
  const st = S.sync[key];
  if (st.bad !== id) log('warn', 'log.syncUnreadable', { target });
  st.bad = id;
  if (!pushing && Date.now() - (st.healAt || 0) > HEAL_GAP) (st.healAt = Date.now()), scheduleSyncPush(key);
  return false;
}

async function chromePull(pushing = false) {
  healStamps();
  const st = S.sync.chrome;
  st.lastCheck = Date.now(); // deneme anı: başarısız yoklama da her uyanışta yinelenmesin
  const all = await chrome.storage.sync.get(null);
  const meta = all[SYNC_PREFIX + 'meta'];
  if (!meta) return missingCopy('chrome', pushing);
  if (wasSeen(st, meta)) return false;
  let snap;
  try {
    snap = await unpackFromChromeSync(all);
  } catch {
    return unreadableCopy('chrome', BROWSER_SYNC, snapshotId(meta) || 'meta', pushing);
  }
  if (snap) return takeRemote('chrome', snap, snapshotId(meta), pushing);
  // Parçası eksik: yazım sürüyor olabilir. Dakikalar sonra da eksikse iki cihazın yazdığı birbirine karışmıştır.
  const id = snapshotId(meta) || 'meta';
  if (st.torn?.id !== id) st.torn = { id, at: Date.now() };
  return Date.now() - st.torn.at > 4 * 60000 && unreadableCopy('chrome', BROWSER_SYNC, id, pushing);
}

// Öteki hedeften taşınacak değişiklik: bu cihazın buraya son yazdığı da aynısını söylüyorsa yazılmaz. Satırları diske
// sığmayan cihaz aynı kopyayı her uyanışta yeniden alır.
function repeats(st, says) {
  const same = typeof st.due === 'string' && st.said === says;
  if (same) st.due = false;
  return same;
}

async function chromePush() {
  await chromePull(true);
  if (!S.sync.chrome.due) return; // öteki hedeften alınan değişiklik bu hesaptaki kopyada da varmış
  const asked = wanted.chrome;
  const state = await localSyncState('chrome');
  const { items, count, bytes, ts, says } = await packForChromeSync(state);
  if (repeats(S.sync.chrome, says)) return;
  const stale = Object.keys(await chrome.storage.sync.get(null)).filter((k) => k.startsWith(SYNC_PREFIX) && !(k in items));
  await rememberOwn('chrome', ts);
  await chrome.storage.sync.set(items); // tek yazma işlemi
  if (stale.length) await chrome.storage.sync.remove(stale);
  Object.assign(S.sync.chrome, { lastPush: Date.now(), seenTs: ts, sent: ts, said: says, count, bytes, creds: state.creds, bad: null, torn: null, due: asked !== wanted.chrome });
  log('ok', 'log.syncPushed', { target: BROWSER_SYNC, n: count });
}

// Tarayıcı senkronu kapatılınca hesapta duran kopya da silinir: özet (açıksa şifrelerle birlikte) senkron kapalıyken
// orada kalmasın ve diğer cihazlara dağıtılmaya devam etmesin. Senkron bu arada yeniden açıldıysa kopya kalır.
async function clearBrowserSync() {
  if (!S.sync.chrome.wipe) return;
  try {
    const area = chrome.storage.sync; // Opera'da yok
    const keys = Object.keys((await area?.get(null)) || {}).filter((k) => k.startsWith(SYNC_PREFIX));
    if (keys.length) await area.remove(keys);
    S.sync.chrome = S.settings.syncChrome ? { due: true } : {};
    if (area) log('info', 'log.syncRemoved', { target: BROWSER_SYNC });
  } catch (e) {
    S.sync.chrome.lastCheck = Date.now(); // sonraki deneme: bkz. resumeWipes
    log('err', 'log.syncFail', { target: BROWSER_SYNC, err: errParam(e) });
  }
  await trySave('sync');
  flush();
}

// Yarıda kalmış ya da düşmüş kopya silmeleri (wipe işareti kayıtlıdır) açılışta ve 15 dakikalık yoklamada sürdürülür.
function resumeWipes() {
  const due = (st) => st.wipe && Date.now() - (st.lastCheck || 0) > 5 * 60000;
  if (due(S.sync.chrome)) chainSync(clearBrowserSync);
  if (!linking && due(S.sync.drive)) wiping = chainSync(() => wipeDrive(true));
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync' || !changes[SYNC_PREFIX + 'meta']) return;
  await ready;
  const meta = changes[SYNC_PREFIX + 'meta'].newValue;
  if (!S.settings.syncChrome || (meta && wasSeen(S.sync.chrome, meta))) return;
  // Süren senkron işiyle iç içe girmesin diye aynı sıraya alınır (iki birleştirme birbirinin sonucunu ezebilirdi).
  chainSync(() => doSync('pull', 'chrome'));
});

// --- Google Drive senkronu

let driveToken = null;

// Kullanıcının kendi istemcisi (Ayarlar → Gelişmiş) yoksa eklentiye gömülü olan kullanılır.
const driveClientId = () => (S.settings.driveClientId || '').trim() || BUILTIN_CLIENT_ID;

const AUTH_MS = 20000; // sessiz yenilemede giriş sayfasının süresi (Drive adımının sınırından kısa)
// Geçici ağ / sunucu hataları. Firefox yüklenemeyen sayfayı da "Requires user interaction" diye bildirir; kullanıcının
// girişi gerçekten gerekiyorsa Google bunu yönlendirmedeki hata koduyla söyler.
const AUTH_NET = /could not be loaded|timed out|requires user interaction|server_error|temporarily_unavailable/i;

async function getDriveToken(force = false, interactive = false) {
  if (!force && driveToken?.exp > Date.now() + 60000) return driveToken.token;
  if (!force && !driveToken) {
    const { driveToken: saved } = await chrome.storage.session.get('driveToken');
    if (saved?.exp > Date.now() + 60000) return (driveToken = saved).token;
  }
  // Bağlı değilken sessiz yetkilendirme başlatılmaz: bağlantı kaldırıldıktan sonra sırada kalmış bir istek hesabı
  // kendiliğinden yeniden açmasın (kaldırılan bağlantının kopyası silinene kadar açılır).
  if (!interactive && !S.sync.drive.connected && !S.sync.drive.wipe) throw new Error('e.driveReauth');
  const clientId = driveClientId();
  if (!clientId) throw new Error('e.driveNoClient');
  let got;
  try {
    const url = authUrl({ clientId, redirectUri: authRedirectUrl(), interactive, loginHint: S.sync.drive.email });
    // Yanıt vermeyen sayfa gizlice açık kalıp çalışanı ayakta tutmasın. Firefox tanımadığı seçeneği reddeder.
    const limit = !interactive && !IS_FIREFOX && { timeoutMsForNonInteractive: AUTH_MS };
    got = parseAuthRedirect(await chrome.identity.launchWebAuthFlow({ url, interactive, ...limit }));
  } catch (e) {
    if (e?.message === 'e.driveScopeMissing') throw e; // Drive kutusu işaretlenmemiş
    if (interactive) throw new Error('e.driveAuthFailed');
    // Giriş sayfası hiç yüklenemediyse oturum düşmüş sayılmaz: ağ hatasıdır.
    throw navigator.onLine === false || AUTH_NET.test(e?.message) ? new TypeError('err.connect') : new Error('e.driveReauth');
  }
  driveToken = got;
  await chrome.storage.session.set({ driveToken });
  return driveToken.token;
}

const drive = createDriveClient({ getToken: (force) => getDriveToken(force) });

async function drivePull(pushing = false) {
  healStamps();
  const st = S.sync.drive;
  st.lastCheck = Date.now(); // deneme anı: başarısız yoklama da her uyanışta yinelenmesin
  let f;
  try {
    f = await drive.read();
  } catch (e) {
    if (!e.unreadable) throw e;
    st.fileId = e.fileId; // gönderim aynı dosyanın üzerine yazar
    return unreadableCopy('drive', 'Google Drive', `${e.fileId}@${e.modifiedTime}`, pushing);
  }
  if (!f) {
    st.fileId = null; // dosya uzaktan silinmiş: eski kimlik bir daha kullanılmasın
    return missingCopy('drive', pushing);
  }
  st.fileId = f.id;
  const snap = f.data;
  if (!isSnapshot(snap)) return unreadableCopy('drive', 'Google Drive', `${f.id}@${f.modifiedTime}`, pushing);
  if (wasSeen(st, snap)) return false;
  return takeRemote('drive', snap, snapshotId(snap), pushing);
}

async function drivePush() {
  await drivePull(true);
  if (!S.sync.drive.due) return;
  const asked = wanted.drive;
  const state = await localSyncState('drive');
  const snap = buildSnapshot(state, DRIVE_MAX_PROXIES);
  const says = saying(snap);
  if (repeats(S.sync.drive, says)) return;
  await rememberOwn('drive', snap.ts);
  S.sync.drive.fileId = await drive.write(snap, S.sync.drive.fileId);
  Object.assign(S.sync.drive, { lastPush: Date.now(), seenTs: snap.ts, sent: snap.ts, said: says, count: snap.proxies.length, creds: state.creds, bad: null, due: asked !== wanted.drive });
  log('ok', 'log.syncPushed', { target: 'Google Drive', n: snap.proxies.length });
}

// "Bağlantıyı kaldır": Drive'daki kopya silinir (anahtar hâlâ geçerliyken), sonra anahtar geri alınır; ikisi de elden
// geldiğince. resumed: yarıda kalmış kaldırma sürdürülüyor; ağ yoksa işaret kalır ve sonra yeniden denenir.
let wiping = null;
async function wipeDrive(resumed) {
  const st = S.sync.drive;
  // Aynı adla birden çok dosya oluşmuş olabilir: bilinen dosyadan sonra kalanlar da aranıp silinir.
  const wipe = async () => {
    for (let i = 0, id = st.fileId; i < 5 && S.sync.drive === st && (id ||= (await drive.find())?.id); i++, id = null) await drive.remove(id);
    return true;
  };
  const late = () => sleep(15000).then(() => Promise.reject(Object.assign(new Error('err.timeout'), { name: 'AbortError' })));
  let wiped = false;
  try {
    wiped = !!st.wipe && (await Promise.race([wipe(), late()]));
  } catch (e) {
    if (resumed && netError(e)) return (st.lastCheck = Date.now()), void (await trySave('sync'));
    // Silinemediyse bu da kayda geçer: kullanıcı kopyanın Drive'da kaldığını bilsin.
    if (resumed) log('warn', 'log.driveLeft', { email: st.email || '?' });
    else log('err', 'log.syncFail', { target: 'Google Drive', err: errParam(e) });
  }
  const tok = driveToken?.token || (await chrome.storage.session.get('driveToken').catch(() => ({}))).driveToken?.token;
  driveToken = null;
  await chrome.storage.session.remove('driveToken').catch(() => {});
  if (tok) await tryFor(fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(tok), { method: 'POST' }), 10000);
  S.sync.drive = {};
  await trySave('sync');
  await armPush(); // yalnızca Drive'ı bekleyen gönderimin alarmı kalmasın
  if (wiped) log('info', 'log.syncRemoved', { target: 'Google Drive' });
  log('info', 'log.driveDisconnected');
  flush();
}

// Süren bağlanmalar: giriş penceresi açıkken yarıda kalmış eski kaldırma sürdürülmez, yeni verilen izni de geri alırdı.
let linking = 0;
async function linkDrive() {
  await wiping?.catch(() => {}); // süren "Bağlantıyı kaldır" bitsin: yeni verilecek izni de geri alırdı
  const linked = !!S.sync.drive.connected;
  let token;
  try {
    token = await getDriveToken(true, true);
  } catch (e) {
    // Drive izni verilmeden geçildiyse bağlı sayma; kullanıcı yeniden bağlanıp kutuyu işaretlemeli. Kapatılan
    // pencere (ya da başka bir hata) çalışan bağlantıyı düşürmez.
    if (S.sync.drive.connected && e.message !== 'e.driveScopeMissing') throw e;
    Object.assign(S.sync.drive, { connected: false, error: e.message });
    await trySave('sync');
    flush();
    throw e;
  }
  const email = (await tryFor(fetchEmail(token), 10000)) || '';
  if (linked && !S.sync.drive.connected && !S.sync.drive.error) return syncView(); // bu sırada bağlantı kaldırıldı
  // Başka bir Google hesabına geçildiyse önceki hesabın dosya kimliği ve zamanları bu hesap için geçersizdir. Okunamayan
  // adres hesabın değiştiğini göstermez.
  const { wipe, ...was } = S.sync.drive;
  const other = !!email && !!was.email && email !== was.email;
  if (wipe && other) log('warn', 'log.driveLeft', { email: was.email });
  S.sync.drive = { ...(other ? {} : was), connected: true, email, error: null, pushError: null };
  markDue('drive');
  await trySave('sync');
  log('ok', 'log.driveConnected', { email: email || '?' });
  await syncPushAll(); // önce uzaktakini alır, sonra birleşik listeyi yazar
  return syncView();
}

// --- ortak

// Senkron işleri tek sırada, birbiri ardına çalışır; istek düşürülmez (eskiden biri sürerken gelen istek sessizce
// atılıyordu: uyanan servis çalışanının açılış alması, alarmın istediği gönderimi yutuyordu).
let syncChain = Promise.resolve();
const chainSync = (fn) => {
  const run = syncChain.then(fn);
  syncChain = run.catch(() => {});
  return run;
};

// Henüz başlamamış aynı türden istek varsa ona katılınır: sırada en çok bir gönderme ve bir alma bekler.
const syncQueued = {};
function runSync(kind) {
  syncQueued[kind] ||= chainSync(() => {
    syncQueued[kind] = null;
    return doSync(kind);
  });
  return syncQueued[kind];
}

// Ağ türü hata: istek tamamlanamadı ya da sunucu geçici hata verdi. Yetki hataları (e.drive*) böyle değildir.
const netError = (e) => e instanceof TypeError || e?.name === 'AbortError' || /^drive:http_(5\d\d|429)$/.test(e?.message || '');

// only: yalnızca bu hedef. Gönderim yalnızca bekleyen değişikliği olan hedefe yapılır: düşen bir hedefin yinelenmesi
// diğerine yeniden yazdırmasın.
async function doSync(kind, only) {
  const push = kind === 'push';
  const steps = [
    ['chrome', push ? chromePush : chromePull, BROWSER_SYNC],
    ['drive', push ? drivePush : drivePull, 'Google Drive'],
  ];
  let err = null;
  const awake = keepAwake();
  try {
    for (const [key, fn, label] of steps) {
      // Sırada beklerken hedef kapatılmış ya da bekleyen değişikliği gönderilmiş olabilir.
      if ((only && only !== key) || !syncTargets()[key] || (push && !S.sync[key].due)) continue;
      const st = S.sync[key];
      try {
        await fn();
        // Düşen bir almanın ardından başarılı alma: engel kalkmıştır, bekleyen gönderim saatini beklemez.
        if (push || st.error) st.failedAt = 0;
        st.error = null;
        // Bağlanırken okunamamış hesap adresi: birden çok hesapta sessiz yenileme hangi hesabı seçeceğini ondan bilir.
        if (key === 'drive' && !st.email) st.email = (await tryFor(getDriveToken().then((x) => fetchEmail(x)), 10000)) || '';
        if (push) Object.assign(st, { pushError: null, tries: 0 });
      } catch (e) {
        log('err', 'log.syncFail', { target: label, err: errParam(e) });
        if (push) Object.assign(st, { pushError: e.message, failedAt: Date.now(), tries: netError(e) ? (st.tries || 0) + 1 : SOON_TRIES + 1 });
        else st.error = e.message;
      }
    }
    err = await trySave('sync');
  } finally {
    awake();
    flush();
  }
  await (push ? armPush() : resumePush());
  if (err) throw err;
}

const syncPushAll = () => runSync('push');
const syncPullAll = () => runSync('pull');

// ---------------------------------------------------------------- komutlar

function removeIds(ids) {
  let n = 0;
  for (const id of ids) {
    if (S.proxies.delete(id)) {
      removed.push(id);
      rowsRev++;
      n++;
    }
    if (id === S.active.id) {
      // Çağıranlar bağlı proxy'yi atlar; yine de buraya gelirse bağlantının kesildiği kayıtta görünsün.
      if (S.active.enabled) connectSeq++, (S.connecting = null), log('info', 'log.disabled');
      S.active = { ...S.active, enabled: false, id: null };
    }
  }
  trySave('active');
  applyProxy();
  scheduleSave(true);
  scheduleFlush();
  return n;
}

// Kaynağın cihazda kalan alanları: indirme istatistikleri ve süren indirmenin geçici sayaçları (stat).
const SOURCE_STATS = ['lastFetch', 'lastCount', 'lastNew', 'lastRemoved', 'lastFull', 'listCount', 'error', 'failed', 'stat'];
// Elden geldiğince yapılan ağ adımı (bağlantı kaldırılırken): en çok ms kadar beklenir, hatası yok sayılır.
const tryFor = (p, ms) => Promise.race([p.catch(() => {}), sleep(ms)]);

const handlers = {
  state: () => fullState(),

  download: ({ ids, test }) =>
    startJob('job.download', async (job) => {
      const added = await downloadSources(job, ids);
      const autoTest = test ?? S.settings.autoTestAfterDownload;
      if (autoTest && !job.cancelled) {
        job.label = 'job.downloadTest';
        await testProxies(job, idsFor('new'));
      } else if (!added.length) log('info', 'log.noNew');
    }),

  test: ({ ids, filter }) => {
    const list = ids || idsFor(filter || 'all');
    const label = { new: 'job.testNew', alive: 'job.testAlive', dead: 'job.testDead' }[filter] || 'job.test';
    return startJob(label, (job) => testProxies(job, list));
  },

  stop: () => {
    if (!S.job) return;
    S.job.cancelled = true;
    for (const c of S.job.ctrls) c.abort();
    log('warn', 'log.stopping');
  },

  // Seçilen proxy doğrulamada yanıt vermezse ve Otomatik geçiş açıksa sıradaki en iyi adaylar denenir.
  connect: async ({ id }) => {
    const t0 = performance.now();
    const r = await connect(id);
    const { hold } = S.active;
    if (r.ok || r.superseded || !S.active.autoSwitch) return r;
    // Sorun proxy'de değil tarayıcının proxy ayarındaysa başka proxy denemek bir şey değiştirmez.
    if (r.error === 'control' || r.error === 'apply') return r;
    const tried = new Set([id]);
    for (const c of pickBest(tried).slice(0, 4)) {
      tried.add(c.id);
      if (!S.active.autoSwitch) break; // önceki aday denenirken kapatılmış
      if (!S.proxies.has(c.id)) continue; // önceki aday denenirken silinmiş
      // Kaydı yazılamayan geçiş hata fırlatır: aday denemek bırakılır, kullanıcının seçtiği proxy geri konur.
      const rc = await connect(c.id).catch((e) => (e.unsaved ? { save: e } : Promise.reject(e)));
      if (rc.save) {
        log('err', 'log.jobError', { label: 'active', err: errParam(rc.save) });
        break;
      }
      if (rc.superseded) return rc;
      if (rc.ok) {
        log('info', 'log.autoSwitch', { from: fmt(S.proxies.get(id) || { host: '?', port: '' }), to: fmt(c) });
        return { ...rc, switchedTo: c.id };
      }
    }
    // Adayların hiçbiri yanıt vermedi: son denenen aday değil, kullanıcının seçtiği proxy (hatasıyla) etkin kalır.
    if (S.active.id !== id && S.proxies.has(id)) {
      S.active = { ...S.active, enabled: true, id, since: Date.now(), ...heldBack(S.proxies.get(id), t0, hold, r.error) };
      const err = await commitActive();
      if (err) log('err', 'log.jobError', { label: 'active', err: errParam(err) });
      flush();
    }
    return r;
  },
  setEnabled: ({ enabled }) => setEnabled(enabled),
  setAutoSwitch: async ({ value }) => {
    S.active = { ...S.active, autoSwitch: !!value };
    const err = await trySave('active');
    log('info', value ? 'log.autoSwitchOn' : 'log.autoSwitchOff');
    flush();
    if (err) throw err;
  },

  // Bağlı proxy silinmez: silinseydi bağlantı sessizce kapanır, trafik doğrudan çıkmaya başlardı. Önce kapatılmalı.
  delete: ({ ids }) => {
    const keep = S.active.enabled ? S.active.id : null;
    if (keep && ids.includes(keep)) log('warn', 'log.activeKept');
    return removeIds(ids.filter((id) => id !== keep));
  },
  purge: ({ mode }) => {
    // Toplu silme favorilere ve kullanıcının kendi eklediklerine dokunmaz: onlar ancak seçilip silinebilir.
    // Bağlı proxy de korunur ("ölü" işaretlenmiş olsa bile).
    const ids = [...S.proxies.values()]
      .filter((p) => !p.fav && !p.mine && (mode === 'all' ? p.id !== S.active.id : p.status === 'dead' && !(S.active.enabled && S.active.id === p.id)))
      .map((p) => p.id);
    const n = removeIds(ids);
    log('info', 'log.deleted', { n });
    broadcastFull();
    return n;
  },

  // Kullanıcı bir proxy'yi elle "Ölüler"e taşır (ör. sitesinde çalışmıyor). Bağlı olunan proxy taşınmaz.
  markDead: ({ ids }) => {
    let n = 0;
    for (const id of ids) {
      const p = S.proxies.get(id);
      if (!p || p.status === 'dead' || (id === S.active.id && S.active.enabled)) continue;
      Object.assign(p, { status: 'dead', latency: null, error: 'manual', lastCheck: later(p.lastCheck) });
      touch(p);
      n++;
    }
    scheduleSave(true);
    scheduleSyncPush();
    if (n) log('info', 'log.markedDead', { n });
    return n;
  },

  fav: ({ ids, value }) => {
    for (const id of ids) {
      const p = S.proxies.get(id);
      if (p) touch(markFav(p, !!value));
    }
    scheduleSave(true);
    scheduleSyncPush();
  },

  import: async ({ text, type, test }) => {
    const list = parseManualList(text, type);
    const geo = await loadGeo();
    const ids = [];
    let creds = false;
    let full = false;
    for (const p of list) {
      const id = proxyId(p.type, p.host, p.port);
      const old = S.proxies.get(id);
      if (old) {
        if (p.user && (p.user !== old.user || (p.pass || '') !== (old.pass || ''))) setCreds(old, p), (creds = true);
        if (!p.user && old.needsAuth) old.needsAuth = false; // kullanıcı şifresiz ekledi
        delete old.fromList;
        touch(markMine(old));
      } else if (S.proxies.size >= MAX_PROXIES) {
        if (!full) (full = true), log('warn', 'log.listFull', { max: MAX_PROXIES });
        continue;
      } else {
        const np = { id, ...p, status: 'new', source: 'manual', mine: true, flagTs: Date.now(), added: Date.now(), ok: 0, fail: 0, streak: 0 };
        if (p.user) (np.credTs = Date.now()), (creds = true);
        geoFill(geo, np);
        S.proxies.set(id, np);
        touch(np);
      }
      ids.push(id);
    }
    // Firefox: SOCKS5 kimlik bilgileri isteklere proxy.onRequest'te eklenir; harita yeni bilgilerle kurulsun.
    if (IS_FIREFOX && creds) await applyProxy();
    if (creds) retryAuth();
    scheduleSave(true);
    scheduleSyncPush();
    log('info', 'log.imported', { n: ids.length });
    if (test && ids.length && !S.job) startJob('job.import', (job) => testProxies(job, ids));
    return ids.length;
  },

  saveSettings: async ({ settings }) => {
    const prev = S.settings;
    const now = Date.now();
    S.settings = sanitizeSettings({ ...prev, ...settings });
    // Yalnızca değeri değişen ayarlar damgalanır (cihaza özgü olanlar hiç): eskiden her kayıt bütün ayarların ortak
    // damgasını yeniliyor, senkronda diğer cihazların ayarlarını eziyordu.
    const st = stampSettings(prev, S.settings, S.keyTs, now);
    S.keyTs = st.keyTs;
    if (st.changed) S.settingsTs = now;
    setLang(resolveLang(S.settings.lang));
    // Yönlendirmeyi değiştiren ayar (atlama listesi, yalnızca bu siteler) ne kaydı ne senkron sırasını bekler.
    // Kaydedilemese de yürürlüğe girer (sayfada görünen ile uygulanan rota ayrışmasın); hata bildirilir.
    markDue(); // değişiklikle birlikte kaydedilir
    const off = prev.syncChrome && !S.settings.syncChrome;
    if (off) Object.assign(S.sync.chrome, { wipe: true, due: false, lastCheck: 0 }); // tarayıcı kapansa da silinecek
    else if (S.settings.syncChrome) delete S.sync.chrome.wipe;
    const [err] = await Promise.all([trySave('settings', 'sync'), applyProxy()]);
    broadcastFull();
    await setupAlarms();
    armPush();
    if (off) await chainSync(clearBrowserSync); // süren bir gönderim varsa o bittikten sonra
    if (err) throw err;
  },

  saveSources: async ({ sources }) => {
    // Sayfadan gelen liste olduğu gibi alınmaz: kullanıcı kaynakları doğrulanır, hazır kaynaklar yerleşik listeden
    // kurulur (sayfadan yalnızca seçimleri alınır); indirme istatistikleri yereldeki kayıttan korunur.
    const prev = S.sources;
    const now = Date.now();
    const cur = new Map(prev.map((x) => [x.id, x]));
    const defs = new Map(DEFAULT_SOURCES.map((x) => [x.id, x]));
    const next = new Map();
    for (const x of Array.isArray(sources) ? sources : []) {
      const d = defs.get(x?.id);
      const c = cleanSource(d ? { id: x.id, enabled: x.enabled, types: x.types } : { ...x, custom: true });
      if (!c) {
        // Eski sürümden kalmış, doğrulamayı geçemeyen kullanıcı kaynağı (ör. http(s) olmayan adres) sessizce silinmez:
        // olduğu gibi kalır (senkrona yazılmaz). Yeni eklenen geçersiz kaynak alınmaz; formu sayfa da doğrular.
        const old = !d && cur.get(x?.id);
        if (old?.custom && !next.has(old.id)) next.set(old.id, { ...old, enabled: !!x.enabled });
        continue;
      }
      if (next.has(c.id)) continue;
      const s = d ? { ...d, enabled: c.enabled } : c;
      if (d && c.types) s.types = c.types;
      else if (d) delete s.types;
      const old = cur.get(c.id);
      if (old) for (const k of SOURCE_STATS) if (old[k] !== undefined) s[k] = old[k];
      next.set(c.id, s);
    }
    for (const [id, d] of defs) if (!next.has(id)) next.set(id, cur.get(id) || { ...d }); // hazır kaynak listeden çıkmaz
    sources = [...next.values()];
    // Yeni "Benim proxy'lerim" kaynağı eklendiyse ya da bir kaynak bu seçeneğe geçtiyse hemen indir.
    const wasMine = new Set(prev.filter((s) => s.mine && s.enabled).map((s) => s.id));
    const newMine = sources.filter((s) => s.mine && s.enabled && !wasMine.has(s.id)).map((s) => s.id);
    // Yalnızca değişen kaynaklar damgalanır; silinen kullanıcı kaynağı için silme kaydı tutulur (bkz. lib/sync.js).
    const st = stampSources(prev, sources, S.srcTs, S.srcDel, now);
    Object.assign(S, { sources, srcTs: st.srcTs, srcDel: st.srcDel });
    if (st.changed) S.sourcesTs = now;
    markDue();
    const saved = Promise.all([trySave('sources', 'sync'), adoptOrphans() && trySave('proxies')]); // sığmayan liste kararı geri çevirtmez
    if (newMine.length) refreshMineSources(newMine, { user: true });
    const [err] = await saved;
    armPush();
    broadcastFull();
    if (err) throw err;
  },

  resetSources: async () => {
    const prev = S.sources;
    const now = Date.now();
    S.sources = DEFAULT_SOURCES.map((s) => ({ ...s }));
    // Silinen kullanıcı kaynakları için silme kaydı tutulur: başka bir cihazın özeti onları geri getirmesin.
    const st = stampSources(prev, S.sources, S.srcTs, S.srcDel, now);
    Object.assign(S, { srcTs: st.srcTs, srcDel: st.srcDel });
    if (st.changed) S.sourcesTs = now;
    markDue();
    const [err] = await Promise.all([trySave('sources', 'sync'), adoptOrphans() && trySave('proxies')]);
    armPush();
    broadcastFull();
    if (err) throw err;
  },

  // Senkronizasyon komutları
  syncNow: async () => {
    scheduleSyncPush();
    await syncPushAll();
    return syncView();
  },
  driveConnect: () => {
    linking++;
    return linkDrive().finally(() => linking--);
  },
  // Karar hemen kaydedilir: tarayıcı Google yanıtlamadan kapansa da bağlantı geri gelmez. Kopya, süren senkron işi
  // bittikten sonra silinir (devam eden bir gönderim, silinen dosyayı yeniden yazmasın).
  driveDisconnect: async () => {
    const st = S.sync.drive;
    if (st.connected) Object.assign(st, { connected: false, wipe: true, due: false, lastCheck: 0 });
    wiping = chainSync(() => wipeDrive());
    const saved = trySave('sync');
    flush();
    await wiping;
    const err = await saved;
    if (err) throw err;
    return syncView();
  },

  // Şu anki çıkış IP'sini (aktif proxy üzerinden) ve konumunu göster.
  checkIp: async ({ real } = {}) => {
    let ip, ms;
    // "Yalnızca bu siteler" açık ve proxy bağlıysa listedeki giriş sayısı (arayüz, geri kalan sitelerin gerçek IP'yi
    // gördüğünü söyler); değilse 0.
    const act = S.active.enabled && S.proxies.get(S.active.id);
    const only = (act && onlyList()) || [];
    // Bağlı proxy'den geçmeyen servis sorulmaz: gerçek IP'yi çıkış IP'si diye gösterirdi.
    const urls = ['https://api.ipify.org/', 'https://icanhazip.com/', 'http://httpbin.org/ip', 'https://ifconfig.me/ip'].filter((u) => !act || viaProxy(act, u));
    if (act && urls.length < 4) urls.unshift(traceUrl());
    for (const u of urls) {
      try {
        const r = await fetchText(`${u}?_=${rnd()}`, 10000);
        ip = r.res.ok && exitIpOf(r.text);
        ms = r.ms;
        if (ip) break;
      } catch {}
    }
    if (!ip) throw new Error('e.ipFailed');
    // Gerçek IP de (proxy'yi atlayarak) sorulur: gizlilik kontrolü çıkış IP'siyle ve WebRTC'nin gösterdiğiyle karşılaştırır.
    if (real) await getRealIp();
    const { realIp } = S;
    // Konum yanıtı düz HTTP ile gelir: olduğu gibi sonuca katılmaz (ölçülen ip / ms / realIp'yi ezebiliyordu),
    // yalnızca türü doğrulanmış alanları alınır.
    const g = (await geoOne(ip)) || {};
    const str = (v) => (typeof v === 'string' ? v.slice(0, 80) : undefined);
    const countryCode = typeof g.countryCode === 'string' && /^[A-Z]{2}$/.test(g.countryCode) ? g.countryCode : undefined;
    return { ip, ms, realIp, countryCode, country: str(g.country), city: str(g.city), only: only.length };
  },
};

// İzinler tarayıcının eklenti sayfasından da değişir. "privacy" geri verilince WebRTC ayarı baştan uygulanır; Firefox'un
// veri izni değişince kopya yeniden yazılır (geri alınan izinle gönderilmiş şifreler hesapta kalmasın).
const permChanged = async (what) => {
  await ready;
  if (what?.permissions?.includes('privacy')) (webrtcOn = null), applyWebrtc(!!(S.active.enabled && S.settings.webrtcProtect));
  if (what?.data_collection?.includes('authenticationInfo') && S.settings.syncCreds) scheduleSyncPush();
};
for (const ev of [chrome.permissions?.onAdded, chrome.permissions?.onRemoved]) ev?.addListener(permChanged);
// Eklenti kapalıyken değişen iznin olayı gelmez: açılışta son gönderilen kopyayla karşılaştırılır.
ready.then(async () => {
  const creds = await sharesCreds();
  for (const k of Object.keys(wanted)) if (!S.sync[k].due && S.sync[k].creds === !creds) scheduleSyncPush(k);
}).catch(() => {});

// Klavye kısayolu (varsayılan Alt+Shift+P; tarayıcının kısayol ayarlarından değiştirilebilir): proxy'yi aç/kapat.
// Açarken son bağlanılan proxy, o yoksa en iyi çalışan seçilir (setEnabled).
chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-proxy') return;
  await ready;
  try {
    await setEnabled(!S.active.enabled);
  } catch (e) {
    log('err', 'log.shortcutFail', { err: errParam(e) });
    flush();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    await ready;
    const h = handlers[msg?.cmd];
    if (!h) throw new Error('e.unknownCmd');
    return h(msg);
  })().then(
    (data) => sendResponse({ ok: true, data }),
    (e) => sendResponse({ ok: false, error: e.message || String(e) }),
  );
  return true;
});
