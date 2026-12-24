// Sahte tarayıcı: gerçek background.js'i sahte chrome.* API'si, sahte ağ ve sanal saatle Node'da çalıştırır.

// Seçenekler, b nesnesinin üyeleri ve modelin sınırları: docs/DEVELOPMENT.md, "The mock browser".
import vm from 'node:vm';
import zlib from 'node:zlib';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXT_URL = new URL('../../extension/', import.meta.url).href;
const REAL_BG = EXT_URL + 'background.js';
export const START = Date.UTC(2026, 10, 21, 9, 0, 0); // sanal saatin başlangıcı
export const REAL_IP = '198.51.100.23'; // sahte ağda kullanıcının gerçek IP'si
export const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
// Firefox, arka plan sayfasının isteklerinde originUrl / documentUrl olarak bu adresi bildirir.
const OWN_BG = `moz-extension://${EXT_ID}/_generated_background_page.html`;

// Her başlatma taze bir modül ağacı ister (lib dosyaları durum tutar): background.js "?psmock=N" ile içe aktarılır
// ve bu kanca aynı eki onun içe aktardığı her dosyaya taşır.
const TAG = /[?&]psmock=(\d+)/;
const sharedLibs = new Set(); // yalnızca background.js'i yeniden yüklenen örnekler (opts.sharedLibs)
const sources = new Map();
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL || '';
    const tag = TAG.exec(specifier) || TAG.exec(parent);
    if (!tag) return nextResolve(specifier, context);
    // Kopya arka plan dosyasının göreli içe aktarmaları gerçek extension/ klasöründen çözülür.
    const moved = TAG.test(parent) && !parent.startsWith(EXT_URL) && /^\.{1,2}\//.test(specifier);
    const r = nextResolve(moved ? new URL(specifier, REAL_BG).href : specifier, context);
    if (!r.url.startsWith('file:') || (sharedLibs.has(tag[1]) && !TAG.test(specifier))) return r;
    return { ...r, url: TAG.test(r.url) ? r.url : r.url + (r.url.includes('?') ? '&' : '?') + 'psmock=' + tag[1], format: 'module' };
  },
  // Örnekler kaynak metnin tek kopyasını paylaşır: Node yüklediği modülü hiç bırakmaz, uzun koşularda bellek dolardı.
  load(url, context, nextLoad) {
    if (!TAG.test(url)) return nextLoad(url, context);
    const file = url.split('?')[0];
    if (!sources.has(file)) sources.set(file, readFileSync(new URL(file), 'utf8'));
    return { format: 'module', source: sources.get(file), shortCircuit: true };
  },
});

const REAL = { setImmediate, setTimeout, hrtime: process.hrtime.bigint };
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))); // depolar ve iletiler JSON olarak taşınır
const abortError = () => new DOMException('The user aborted a request.', 'AbortError');
let active = null;
let instance = 0;

// Kayıtlı bir proxy (eklentinin sakladığı biçimde): çalışan, elit, HTTPS'i doğrulanmış bir HTTP proxy'si; o ile değiştirilir.
export const px = (o) => ({
  type: 'http', port: 8080, status: 'alive', anon: 'elite', ssl: true, sslMs: 300, latency: 200, lastCheck: START - 60000,
  ok: 1, fail: 0, streak: 0, source: 'fpl', added: START - 1e6, country: 'DE', city: 'Berlin',
  ...o,
  id: `${o.type || 'http'}://${o.host}:${o.port || 8080}`,
});

// Durumdaki kayıt satırları: "log.anahtar" ya da 'log.anahtar {"parametre":…}'.
export const logsOf = (state) => state.logs.map((l) => l.key + (l.params && Object.keys(l.params).length ? ' ' + JSON.stringify(l.params) : ''));

// ---------------------------------------------------------------- sanal saat

function makeClock(start, onError) {
  const c = { now: start, start, seq: 0, timers: new Map(), busy: 0 };
  c.add = (fn, ms, { every = false, owner = 'world' } = {}) => {
    const id = ++c.seq;
    const d = Math.max(0, +ms || 0);
    c.timers.set(id, { id, time: c.now + d, fn, every: every ? Math.max(1, d) : 0, owner, order: id });
    return id;
  };
  c.clear = (id) => void c.timers.delete(id);
  c.dropOwner = (owner) => {
    for (const [id, t] of c.timers) if (t.owner === owner) c.timers.delete(id);
  };
  const next = (limit) => {
    let best = null;
    for (const t of c.timers.values()) if (t.time <= limit && (!best || t.time < best.time || (t.time === best.time && t.order < best.order))) best = t;
    return best;
  };
  const tick = () => new Promise((r) => REAL.setImmediate(r));
  // Bekleyen her mikro görevi (söz zincirleri, Response gövdesi okuma) bitirir. busy: sanal saatle sıralanamayan gerçek
  // işler (modül yükleme, sıkıştırma akışı) sürerken sanal süre ilerlemez.
  c.flush = async () => {
    await tick();
    await tick();
    if (!c.busy) return;
    const t0 = REAL.hrtime();
    for (let i = 0; c.busy; i++) {
      if (REAL.hrtime() - t0 > 60e9) throw new Error('chrome-mock: bekleyen iş (modül yükleme / sıkıştırma) bitmedi');
      await (i < 200 ? tick() : new Promise((r) => REAL.setTimeout(r, 1)));
    }
    for (let i = 0; i < 3; i++) await tick();
  };
  // Sanal süreyi ms kadar (ya da stop() doğru olana dek) ilerletir; sırası gelen zamanlayıcılar tek tek çalışır.
  c.run = async (stop, ms) => {
    const end = c.now + ms;
    const t0 = REAL.hrtime();
    for (let same = 0; ; ) {
      await c.flush();
      if (stop && stop()) return true;
      const t = next(end);
      if (!t) break;
      // Emniyet: kod sıfır gecikmeli zamanlayıcıyı durmadan yeniden kuruyorsa sanal süre ilerlemez, test asılı kalırdı.
      same = t.time > c.now ? 0 : same + 1;
      if (same > 100000 || REAL.hrtime() - t0 > 120e9) throw new Error('chrome-mock: sanal saat ilerlemiyor (zamanlayıcı döngüsü)');
      c.now = Math.max(c.now, t.time);
      if (t.every) (t.time = c.now + t.every), (t.order = ++c.seq);
      else c.timers.delete(t.id);
      try {
        t.fn();
      } catch (e) {
        onError(e);
      }
    }
    c.now = end;
    await c.flush();
    return stop ? !!stop() : true;
  };
  return c;
}

// Tohumlu rastgele sayı üreteci (mulberry32): 0 ≤ x < 1.
function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// CompressionStream / DecompressionStream'in eşzamanlı sürümü (yalnızca gzip): veri akış kapanınca tek seferde işlenir.
// ms(): işin aldığı sanal süre (setTimeout: çalışanla birlikte biter); beklerken saat ilerlesin diye busy bırakılır.
function syncStream(clock, fn, ms = () => 0) {
  return class {
    constructor(format) {
      if (format !== 'gzip') throw new TypeError('chrome-mock: yalnızca gzip');
      const parts = [];
      let open = false;
      const begin = () => ((open = true), clock.busy++);
      const end = () => open && ((open = false), clock.busy--);
      begin();
      const ts = new TransformStream({
        transform: (chunk) => void parts.push(Buffer.from(chunk)),
        flush(c) {
          const work = () => {
            try {
              c.enqueue(new Uint8Array(fn(Buffer.concat(parts))));
            } finally {
              end();
            }
          };
          if (!ms()) return work();
          end();
          return new Promise((r) => setTimeout(r, ms())).then(() => (begin(), work()));
        },
        cancel: end,
      });
      this.readable = ts.readable;
      this.writable = ts.writable;
    }
  };
}

// ---------------------------------------------------------------- tarayıcı

export async function mockBrowser(t, opts = {}) {
  if (t && typeof t.after !== 'function') [t, opts] = [null, t];
  if (active) throw new Error('chrome-mock: önceki sahte tarayıcı kapatılmadı (b.close())');
  const b = createBrowser(opts);
  t?.after(() => b.close());
  if (opts.boot !== false) {
    await b.boot('start');
    await b.advance(b.settle);
  }
  return b;
}

function createBrowser(opts) {
  const errors = [];
  const clock = makeClock(opts.start ?? START, (e) => errors.push(e));
  const env = process.env.PROXYSCOUT_BG;
  const file = opts.background || env;
  const b = {
    clock,
    errors,
    background: !file ? REAL_BG : /^file:/.test(file) ? file : pathToFileURL(path.resolve(file)).href,
    firefox: !!opts.firefox,
    ipcMs: opts.ipcMs ?? 1,
    settle: opts.settle ?? 100,
    local: clone(opts.local || {}),
    sync: clone(opts.sync || {}),
    session: clone(opts.session || {}),
    alarms: new Map(), // ad → { name, scheduledTime, periodInMinutes }
    proxy: { value: null, other: null, policy: null, system: null, pacBreak: null, levelOf: null },
    tabs: clone(opts.tabs || []),
    incognito: opts.incognito ?? true,
    uiLang: opts.uiLang || 'en',
    dataCollection: opts.dataCollection === undefined ? [] : opts.dataCollection, // Firefox: verilmiş veri izinleri; null: eski sürüm
    privacy: !!opts.privacy, // isteğe bağlı "privacy" izni verildi mi (test sürerken de değişebilir)
    webrtc: null, // eklentinin yazdığı WebRTC ilkesi (webRTCIPHandlingPolicy); null: ayar tarayıcının. Çalışan durunca kalır
    oauth: null, // (istek) → yönlendirme adresi; yoksa launchWebAuthFlow reddeder
    apiFail: {},
    apiDelay: {},
    packMs: 0, // senkron özetinin sıkıştırılması bu kadar sürer (ms)
    badge: {},
    requests: [],
    unsent: [],
    knownAuth: {}, // tarayıcının hatırladığı proxy şifreleri, 'ip:port' → 'ad:şifre'
    fileMs: 0, // eklentinin kendi dosyalarının (ülke veritabanı) okunma süresi
    chromium: opts.chromium ?? 159, // Chromium sürümü; 116–121 başlık koşulunu tanımaz, 122–127 kabul edip yok sayar
    rules: clone(opts.rules || []), // dinamik declarativeNetRequest kuralları: çalışan ve tarayıcı kapanınca da kalır
    signedIn: [], // tarayıcının kendiliğinden Windows oturumu açtığı proxy'ler (b.net.proxies[…].signIn: istediği yöntem)
    proxyLog: [],
    alarmLog: [],
    apiLog: [],
    storageLog: [],
    authFlows: [],
    createdTabs: [],
    boots: [],
    kills: [],
    reloads: [],
    version: '0.0.0',
    clockShift: 0, // sistem saati değiştirildi (ms): Date.now() kayar, süreler ve performance.now() kaymaz
    messageLimit: 64 << 20, // sayfaya giden bir iletinin en büyük boyu (Chromium'daki sınır)
    pendingUpdate: null,
    reloadMs: opts.reloadMs ?? 20,
    gen: 0,
    alive: false,
  };
  Object.defineProperty(b, 'now', { get: () => clock.now });
  const wall = () => clock.now + b.clockShift;
  let ev = null; // yaşayan çalışanın olay dinleyicileri
  let lastActivity = clock.now;
  let reqSeq = 0;
  const ports = new Set();
  const backoff = new Map(); // adres → { n: 5xx sayacı, until } (bkz. doFetch)
  const hit = (map, label) => {
    for (const k of Object.keys(map)) if (label.startsWith(k)) return map[k];
  };
  const later = (fn, ms = 0) => clock.add(fn, ms);

  // ---- genel nesneler (close() geri alır)
  const patches = [];
  const patch = (obj, key, value) => {
    patches.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]);
    Object.defineProperty(obj, key, { value, configurable: true, writable: true, enumerable: true });
  };
  const owner = () => 'w' + b.gen;
  const random = prng(opts.seed ?? 20261121);
  patch(globalThis, 'setTimeout', (fn, ms, ...a) => clock.add(() => fn(...a), ms, { owner: owner() }));
  patch(globalThis, 'setInterval', (fn, ms, ...a) => clock.add(() => fn(...a), ms, { owner: owner(), every: true }));
  patch(globalThis, 'clearTimeout', clock.clear);
  patch(globalThis, 'clearInterval', clock.clear);
  patch(Date, 'now', wall);
  patch(performance, 'now', () => clock.now - clock.start);
  patch(Math, 'random', random);
  patch(crypto, 'getRandomValues', (a) => {
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
    return a;
  });
  patch(globalThis, 'CompressionStream', syncStream(clock, (buf) => zlib.gzipSync(buf), () => b.packMs));
  patch(globalThis, 'DecompressionStream', syncStream(clock, (buf) => zlib.gunzipSync(buf)));
  patch(globalThis, 'fetch', (input, init) => doFetch(String(input?.url ?? input), init || {}, { gen: b.gen, tabId: -1 }));
  patch(navigator, 'userAgent', b.firefox ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0' : `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${b.chromium}.0.0.0 Safari/537.36`);
  patch(globalThis, 'chrome', undefined);
  patch(globalThis, 'browser', undefined);
  active = b;

  // ---- olaylar ve API çağrıları
  const EVENTS = ['installed', 'startup', 'updateAvailable', 'connect', 'message', 'alarm', 'proxyError', 'proxyChange', 'proxyRequest', 'authRequired', 'headersReceived', 'errorOccurred', 'storageChanged', 'command', 'permAdded', 'permRemoved'];
  const makeEvent = () => {
    const ls = [];
    return { ls, addListener: (f) => void ls.push(f), removeListener: (f) => void (ls.includes(f) && ls.splice(ls.indexOf(f), 1)), hasListener: (f) => ls.includes(f), hasListeners: () => ls.length > 0 };
  };
  // Dinleyicileri çağırır; fırlattıkları (ya da döndürdükleri sözün reddi) b.errors'a yazılır.
  const fire = (name, args) =>
    (ev ? ev[name].ls : []).map((l) => {
      try {
        const r = l(...args);
        if (r && typeof r.then === 'function') r.then(null, (e) => errors.push(e));
        return r;
      } catch (e) {
        errors.push(e);
      }
    });
  // Bir API çağrısı = tarayıcı sürecine bir gidiş dönüş (ipcMs). Etkisi çalışan o arada ölse de gerçekleşir; yanıtı
  // yalnızca yaşayan çalışan görür. Her çağrı çalışanın boşta kalma sayacını sıfırlar.
  const ipc = (label, effect, detail) => {
    const gen = b.gen;
    if (b.alive) lastActivity = clock.now;
    b.apiLog.push({ t: clock.now, gen, api: label, ...(detail !== undefined && { detail }) });
    return new Promise((resolve, reject) => {
      later(() => {
        let out, err;
        try {
          // Hata metni ya da çağrının ayrıntısına bakan işlev (storage.*.set için yazılan anahtarlar).
          const f = hit(b.apiFail, label);
          const msg = typeof f === 'function' ? f(detail) : f;
          if (msg) throw new Error(msg);
          out = effect();
        } catch (e) {
          err = e;
        }
        if (!(b.alive && b.gen === gen)) return;
        err ? reject(err) : resolve(out);
      }, hit(b.apiDelay, label) ?? b.ipcMs);
    });
  };

  // ---- depolar
  const QUOTA = { sync: { item: 8192, total: 102400 } };
  const area = (name) => {
    const notify = (changes) => Object.keys(changes).length && later(() => b.alive && fire('storageChanged', [clone(changes), name]));
    const store = () => {
      if (!b[name] || typeof b[name] !== 'object') throw new Error(`storage.${name} okunamıyor`);
      return b[name];
    };
    return {
      get: (keys) =>
        ipc(`storage.${name}.get`, () => {
          const s = store();
          if (keys == null) return clone(s);
          const defs = typeof keys === 'object' && !Array.isArray(keys) ? keys : null;
          const out = {};
          for (const k of defs ? Object.keys(defs) : [].concat(keys)) {
            if (k in s) out[k] = clone(s[k]);
            else if (defs && defs[k] !== undefined) out[k] = clone(defs[k]);
          }
          return out;
        }),
      set: (items) => {
        const snap = clone(items); // çağrı anında serileştirilir
        return ipc(`storage.${name}.set`, () => {
          const s = store();
          const q = QUOTA[name];
          if (q) {
            const size = (k, v) => k.length + JSON.stringify(v).length;
            for (const [k, v] of Object.entries(snap)) if (size(k, v) > q.item) throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
            if (Object.entries({ ...s, ...snap }).reduce((n, [k, v]) => n + size(k, v), 0) > q.total) throw new Error('QUOTA_BYTES quota exceeded');
          }
          const changes = {};
          for (const [k, v] of Object.entries(snap)) {
            changes[k] = { oldValue: s[k], newValue: v };
            s[k] = v;
          }
          b.storageLog.push({ t: clock.now, gen: b.gen, area: name, op: 'set', keys: Object.keys(snap), value: snap });
          notify(changes);
        }, Object.keys(snap).join(','));
      },
      remove: (keys) =>
        ipc(`storage.${name}.remove`, () => {
          const s = store();
          const changes = {};
          for (const k of [].concat(keys)) if (k in s) (changes[k] = { oldValue: s[k] }), delete s[k];
          b.storageLog.push({ t: clock.now, gen: b.gen, area: name, op: 'remove', keys: Object.keys(changes) });
          notify(changes);
        }, [].concat(keys).join(',')),
      clear: () =>
        ipc(`storage.${name}.clear`, () => {
          const s = store();
          const changes = Object.fromEntries(Object.keys(s).map((k) => [k, { oldValue: s[k] }]));
          for (const k of Object.keys(s)) delete s[k];
          b.storageLog.push({ t: clock.now, gen: b.gen, area: name, op: 'clear', keys: Object.keys(changes) });
          notify(changes);
        }),
    };
  };

  // ---- alarmlar (aynı adla kurulan alarm eskisinin yerini alır ve geri sayımı baştan başlar)
  const alarmFire = (name) => {
    const a = b.alarms.get(name);
    if (!a) return;
    if (a.periodInMinutes) {
      a.scheduledTime += a.periodInMinutes * 60000;
      a.timer = later(() => alarmFire(name), a.scheduledTime - wall());
    } else b.alarms.delete(name);
    b.alarmLog.push({ t: clock.now, op: 'fire', name, woke: !b.alive });
    b.emit('alarm', { name, scheduledTime: clock.now, periodInMinutes: a.periodInMinutes }).catch((e) => errors.push(e));
  };
  const alarmCreate = (name, info) => {
    const when = info.when != null ? info.when : wall() + (info.delayInMinutes ?? info.periodInMinutes) * 60000;
    if (!Number.isFinite(when)) throw new Error('alarms.create: when, delayInMinutes ya da periodInMinutes gerekli');
    const old = b.alarms.get(name);
    if (old) clock.clear(old.timer);
    const a = { name, scheduledTime: when, periodInMinutes: info.periodInMinutes };
    a.timer = later(() => alarmFire(name), when - wall());
    b.alarms.set(name, a);
    b.alarmLog.push({ t: clock.now, op: old ? 'replace' : 'create', name, at: when, gen: b.gen });
  };
  for (const a of opts.alarms || []) b.alarms.set(a.name, { ...a, timer: later(() => alarmFire(a.name), a.scheduledTime - clock.now) });
  const alarmView = (a) => a && { name: a.name, scheduledTime: a.scheduledTime, ...(a.periodInMinutes && { periodInMinutes: a.periodInMinutes }) };

  // ---- proxy ayarı ve yönlendirme
  const level = () => {
    const p = b.proxy;
    const l = p.policy ? 'not_controllable' : p.other ? 'controlled_by_other_extensions' : p.value ? 'controlled_by_this_extension' : 'controllable_by_this_extension';
    return p.levelOf ? p.levelOf(l) : l;
  };
  const effective = () => ({ value: clone(b.proxy.value) || { mode: 'system' }, levelOfControl: level() });
  const proxyChanged = () => later(() => b.alive && ev.proxyChange && fire('proxyChange', [effective()]));
  const pacConfig = (value) => {
    const m = /\nvar CFG=(.*);\nfunction FindProxyForURL/.exec(value?.pacScript?.data || '');
    return m ? JSON.parse(m[1]) : null;
  };
  // PAC çıplak bir ortamda çalışır (hazır shExpMatch, dnsResolve… yok); saati sanal saattir.
  const pacCache = new Map();
  const pacFn = (data) => {
    let f = pacCache.get(data);
    if (!f) {
      const ctx = { Date: { now: wall } };
      vm.runInNewContext(data, ctx);
      f = ctx.FindProxyForURL;
      if (typeof f !== 'function') throw new Error('FindProxyForURL is not defined');
      if (pacCache.size > 200) pacCache.clear();
      pacCache.set(data, f);
    }
    return f;
  };
  // Adresin rotası: kurum ilkesi > başka eklenti > bu eklentinin ayarı (PAC) > tarayıcının kendi (sistem) ayarı.
  // Chrome PAC'e https / wss adreslerinde yalnızca "şema://alan-adı[:port]/" verir; alan adı köşeli parantezsizdir.
  b.route = (url) => {
    const u = new URL(url);
    const p = b.proxy;
    if (p.policy) return { via: 'policy', directive: p.policy(url) };
    if (p.other) return { via: 'other-extension', directive: p.other(url) };
    if (!p.value) return { via: 'system', directive: p.system ? p.system(url) : 'DIRECT' };
    if (p.value.mode !== 'pac_script') return { via: p.value.mode, directive: 'DIRECT' };
    const mandatory = !!p.value.pacScript.mandatory;
    try {
      if (p.pacBreak) throw new Error(p.pacBreak);
      const seen = /^(https|wss):$/.test(u.protocol) ? `${u.protocol}//${u.host}/` : url.replace(/#.*$/, '');
      const d = String(pacFn(p.value.pacScript.data)(seen, u.hostname.replace(/^\[|\]$/g, ''))).split(';')[0].trim();
      return { via: 'pac', directive: d, mandatory };
    } catch (e) {
      // Hata veren PAC: zorunluysa (mandatory) istek başarısız olur, değilse doğrudan çıkar; onProxyError tetiklenir.
      return { via: 'pac', directive: mandatory ? 'FAIL' : 'DIRECT', mandatory, pacError: 'line: 1: ' + (e?.message || e) };
    }
  };
  b.pac = () => pacConfig(b.proxy.value);
  b.otherExtension = (fn) => ((b.proxy.other = fn), proxyChanged());
  b.policy = (fn) => ((b.proxy.policy = fn), proxyChanged());

  // ---- chrome.*
  const makeChrome = () => {
    const act = (label, effect) => (o) => {
      if (b.alive) lastActivity = clock.now;
      b.apiLog.push({ t: clock.now, gen: b.gen, api: label });
      const f = hit(b.apiFail, label);
      if (f) throw new Error(f);
      effect(o || {});
      return Promise.resolve();
    };
    const button = {
      // Chrome gibi: metin olmayan bir değer çağrı hatasıdır ve hemen fırlatılır.
      setBadgeText: act('action.setBadgeText', (o) => {
        if (o.text != null && typeof o.text !== 'string') throw new TypeError("Error in invocation of action.setBadgeText: Error at property 'text': Invalid type: expected string, found " + (Array.isArray(o.text) ? 'array' : typeof o.text) + '.');
        b.badge.text = o.text ?? '';
      }),
      setBadgeBackgroundColor: act('action.setBadgeBackgroundColor', (o) => (b.badge.color = o.color)),
      setTitle: act('action.setTitle', (o) => {
        if (typeof o.title !== 'string') throw new TypeError("Error in invocation of action.setTitle: Error at property 'title': Invalid type: expected string.");
        b.badge.title = o.title;
      }),
      setIcon: act('action.setIcon', (o) => (b.badge.icon = o.path?.[16] ?? o.path)),
    };
    const chrome = {
      storage: { local: area('local'), session: area('session'), onChanged: ev.storageChanged },
      runtime: {
        id: EXT_ID,
        getURL: (p = '') => `${b.firefox ? 'moz' : 'chrome'}-extension://${EXT_ID}/${String(p).replace(/^\//, '')}`,
        getManifest: () => ({ manifest_version: b.firefox ? 2 : 3, name: 'ProxyScout', version: b.version }),
        reload: () => void later(() => reloadNow('reload')),
        getPlatformInfo: () => ipc('runtime.getPlatformInfo', () => ({ os: 'win', arch: 'x86-64' })),
        onInstalled: ev.installed,
        onStartup: ev.startup,
        onUpdateAvailable: ev.updateAvailable,
        onConnect: ev.connect,
        onMessage: ev.message,
      },
      alarms: {
        create: (name, info) => ipc('alarms.create', () => alarmCreate(name, clone(info)), name),
        get: (name) => ipc('alarms.get', () => alarmView(b.alarms.get(name)), name),
        getAll: () => ipc('alarms.getAll', () => [...b.alarms.values()].map(alarmView)),
        clear: (name) =>
          ipc('alarms.clear', () => {
            const a = b.alarms.get(name);
            if (!a) return false;
            clock.clear(a.timer);
            b.alarms.delete(name);
            b.alarmLog.push({ t: clock.now, op: 'clear', name, gen: b.gen });
            return true;
          }, name),
        onAlarm: ev.alarm,
      },
      proxy: {
        settings: {
          get: () => ipc('proxy.settings.get', effective),
          set: ({ value } = {}) => {
            const v = clone(value);
            return ipc('proxy.settings.set', () => {
              if (v?.mode === 'pac_script' && /[^\x00-\x7f]/.test(v.pacScript?.data || '')) throw new Error("'pacScript.data' supports only ASCII code (encode URLs in Punycode format).");
              const same = JSON.stringify(b.proxy.value) === JSON.stringify(v); // aynı değeri yeniden yazmak olay üretmez
              b.proxy.value = v;
              const cfg = pacConfig(v);
              b.proxyLog.push({ t: clock.now, gen: b.gen, op: 'set', mandatory: v?.pacScript?.mandatory, active: cfg?.active ?? null, hold: !!cfg?.hold, hostMap: cfg?.hostMap, direct: cfg?.direct, only: cfg?.only, bypass: cfg?.bypass });
              if (!same && !b.proxy.other && !b.proxy.policy) proxyChanged();
            }, v);
          },
          clear: () =>
            ipc('proxy.settings.clear', () => {
              const had = !!b.proxy.value;
              b.proxy.value = null;
              b.proxyLog.push({ t: clock.now, gen: b.gen, op: 'clear' });
              if (had && !b.proxy.other && !b.proxy.policy) proxyChanged();
            }),
          ...(opts.onChange === false ? {} : { onChange: ev.proxyChange }),
        },
        ...(b.firefox ? { onRequest: ev.proxyRequest, onError: ev.proxyError } : { onProxyError: ev.proxyError }),
      },
      webRequest: {
        // Firefox: yalnızca engelleyen bir onHeadersReceived dinleyicisi sürerken yanıt verir.
        ...(b.firefox && { getSecurityInfo: async (id) => (tls.has(id) ? { state: tls.get(id) } : Promise.reject(new Error('getSecurityInfo: unknown request'))) }),
        onAuthRequired: ev.authRequired,
        onHeadersReceived: filtered(ev.headersReceived, (d, extra) => {
          if (!b.firefox && extra.includes('blocking')) throw new Error("You do not have permission to use blocking webRequest listeners. Be sure to declare the webRequestBlocking permission in your manifest.");
          return extra.includes('responseHeaders') ? d : { ...d, responseHeaders: undefined };
        }),
        onErrorOccurred: filtered(ev.errorOccurred),
      },
      [b.firefox ? 'browserAction' : 'action']: button,
      tabs: {
        query: () => ipc('tabs.query', () => clone(b.tabs)),
        create: (o) => ipc('tabs.create', () => (b.createdTabs.push(clone(o)), { id: 1000 + b.createdTabs.length, ...clone(o) })),
      },
      commands: { onCommand: ev.command },
      identity: {
        getRedirectURL: (p = '') => `https://${EXT_ID}.chromiumapp.org/${p}`,
        launchWebAuthFlow: (o) =>
          ipc('identity.launchWebAuthFlow', () => {
            // Firefox tanımadığı seçeneği reddeder, yüklenemeyen sayfayı da "kullanıcı girişi gerekli" diye bildirir.
            const limit = o?.timeoutMsForNonInteractive;
            if (b.firefox && limit !== undefined) throw new Error('Type error for parameter details (Unexpected property "timeoutMsForNonInteractive") for identity.launchWebAuthFlow.');
            const flow = clone(o);
            b.authFlows.push(flow);
            if (!b.oauth) throw new Error(o?.interactive ? 'The user did not approve access.' : b.firefox ? 'Requires user interaction' : 'User interaction required.');
            const page = Promise.resolve(b.oauth(o));
            flow.open = true;
            const late = new Promise((_, no) => limit && !o.interactive && later(() => no(new Error('Authorization page load timed out.')), limit));
            return Promise.race([page, late]).finally(() => (flow.open = false));
          }),
      },
      extension: { isAllowedIncognitoAccess: () => Promise.resolve(b.incognito) },
      permissions: {
        getAll: () => ipc('permissions.getAll', () => ({ permissions: [], origins: [], ...(b.firefox && b.dataCollection && { data_collection: [...b.dataCollection] }) })),
        contains: (p) => ipc('permissions.contains', () => !p?.permissions?.length && !p?.origins?.length && (p?.data_collection || []).every((x) => b.dataCollection?.includes(x))),
        request: () => ipc('permissions.request', () => false),
        onAdded: ev.permAdded,
        onRemoved: ev.permRemoved,
      },
      i18n: { getUILanguage: () => b.uiLang, getMessage: () => '' },
    };
    const webRTCIPHandlingPolicy = {
      get: () => ipc('privacy.webrtc.get', () => ({ value: b.webrtc ?? 'default' })),
      set: ({ value }) => ipc('privacy.webrtc.set', () => {
        if (value === 'proxy_only' && !b.firefox) throw new Error("Value must be one of default, default_public_and_private_interfaces, default_public_interface_only, disable_non_proxied_udp.");
        b.webrtc = value;
      }),
      clear: () => ipc('privacy.webrtc.clear', () => void (b.webrtc = null)),
    };
    Object.defineProperty(chrome, 'privacy', { get: () => (b.privacy ? { network: { webRTCIPHandlingPolicy } } : undefined) });
    if (!b.firefox) chrome.declarativeNetRequest = dnr;
    if (opts.browserSync !== false) chrome.storage.sync = area('sync');
    if (b.firefox) chrome.runtime.getBrowserInfo = () => Promise.resolve({ name: 'Firefox', vendor: 'Mozilla', version: '145.0' });
    return chrome;
  };

  // Süzgeç: '<all_urls>' ya da '*://alan-adı/*', '*://*.alan-adı/*'.
  const inFilter = (urls, url) => urls.some((f) => {
    const host = f === '<all_urls>' ? null : /^\*:\/\/([^/]+)\/\*$/.exec(f)?.[1];
    if (host === undefined) throw new Error(`'${f}' is not a valid URL pattern.`);
    const h = new URL(url).hostname;
    return host === null || (host.startsWith('*.') ? h === host.slice(2) || h.endsWith(host.slice(1)) : h === host);
  });
  const filtered = (e, shape = (d) => d) => {
    const own = new Map();
    return {
      ...e,
      addListener: (f, filter, extra = []) => {
        if (own.has(f)) return;
        const g = (d) => (inFilter(filter.urls, d.url) ? f(shape(d, extra)) : undefined);
        own.set(f, g), e.addListener(g);
      },
      removeListener: (f) => (e.removeListener(own.get(f)), own.delete(f)),
      hasListener: (f) => own.has(f),
    };
  };
  // Bildirimsel kurallar (Chrome): yalnızca block; koşul resourceTypes ve responseHeaders (değerde * ve ?).
  const RESOURCES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];
  const glob = (v) => new RegExp('^' + v.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
  const dnr = {
    ResourceType: Object.fromEntries(RESOURCES.map((r) => [r.toUpperCase(), r])),
    getDynamicRules: () => ipc('declarativeNetRequest.getDynamicRules', () => clone(b.rules)),
    updateDynamicRules: ({ removeRuleIds = [], addRules = [] } = {}) => {
      if (b.chromium < 122 && addRules.some((r) => r.condition.responseHeaders)) throw new TypeError("Error at property 'condition': Unexpected property: 'responseHeaders'.");
      return ipc('declarativeNetRequest.updateDynamicRules', () => {
        const kept = b.rules.filter((r) => !removeRuleIds.includes(r.id));
        if (addRules.some((r) => kept.some((k) => k.id === r.id))) throw new Error('Rule with id 1 does not have a unique ID.');
        b.rules = [...kept, ...clone(addRules)];
        b.proxyLog.push({ t: clock.now, gen: b.gen, op: b.rules.length ? 'rule' : 'no rule' });
      });
    },
  };
  // Kural isteği keser mi? values: proxy'nin (ya da sitenin) istediği yöntemler; null: istek henüz gönderilmedi.
  // Görünmeyen istek (who.unseen: başka eklentinin, tarayıcının kendisinin) hiçbir kurala takılmaz.
  const blocked = (who, values) => !b.firefox && !who.unseen && b.rules.some(({ condition: c }) =>
    c.resourceTypes?.includes(who.page ? 'main_frame' : 'xmlhttprequest') &&
    (b.chromium < 128 ? values === null : !!values && c.responseHeaders.some((h) => h.header === 'proxy-authenticate' && h.values.some((v) => values.some((x) => glob(v).test(x))))));

  // ---- çalışan
  // Betiği çalıştırır: dönüşte üst düzey kod bitmiş, dinleyiciler kaydedilmiş, init() ilk depo okumasında beklemektedir.
  b.boot = async (reason = 'manual') => {
    if (active !== b) throw new Error('chrome-mock: tarayıcı kapatılmış');
    if (b.alive) throw new Error('chrome-mock: çalışan zaten ayakta');
    b.gen++;
    b.alive = true;
    lastActivity = clock.now;
    ev = Object.fromEntries(EVENTS.map((n) => [n, makeEvent()]));
    const chrome = makeChrome();
    globalThis.chrome = chrome;
    globalThis.browser = b.firefox ? chrome : undefined;
    b.boots.push({ gen: b.gen, t: clock.now, reason });
    clock.busy++;
    try {
      if (opts.sharedLibs) sharedLibs.add(String(instance + 1));
      await import(`${b.background}?psmock=${++instance}`);
    } finally {
      clock.busy--;
    }
  };
  // Çalışanı sonlandırır: zamanlayıcıları silinir, bekleyen API ve ağ yanıtlarını bir daha göremez.
  b.kill = (reason = 'manual') => {
    if (!b.alive) return;
    b.alive = false;
    clock.dropOwner('w' + b.gen);
    b.kills.push({ gen: b.gen, t: clock.now, reason });
    if (!ports.size) backoff.clear(); // açık sayfa yoksa eklentinin süreci de biter
    for (const p of ports) p.open = false;
    ports.clear();
    ev = null;
  };
  b.restart = async (reason = 'restart') => {
    b.kill(reason);
    await b.boot(reason);
    await b.advance(b.settle);
  };
  // Eklentinin yeniden başlaması (runtime.reload ya da güncelleme): reloadMs boyunca arka plan sayfası yoktur;
  // bekleyen güncelleme o sırada kurulur.
  const reloadNow = (reason) => {
    if (!b.alive) return;
    b.reloads.push({ t: clock.now, gen: b.gen, reason });
    b.kill(reason);
    const previousVersion = b.pendingUpdate && b.version;
    if (b.pendingUpdate) (b.version = b.pendingUpdate), (b.pendingUpdate = null);
    const started = () => previousVersion && fire('installed', [{ reason: 'update', previousVersion }]);
    later(() => active === b && !b.alive && b.boot(reason).then(started, (e) => errors.push(e)), b.reloadMs);
  };
  // Firefox'a yeni sürüm gelmesi: dinleyen varsa runtime.onUpdateAvailable çalışır ve güncelleme eklenti yeniden
  // başlayana dek bekler; yoksa eklenti hemen yeniden başlatılır.
  b.update = async (version = '9.9.9') => {
    if (!b.firefox) throw new Error('chrome-mock: b.update yalnızca Firefox modelinde tanımlı');
    if (!b.alive) await b.boot('event:update');
    b.pendingUpdate = version;
    if (ev.updateAvailable.ls.length) fire('updateAvailable', [{ version }]);
    else reloadNow('update');
  };
  if (opts.idleKill) clock.add(() => b.alive && clock.now - lastActivity >= 30000 && b.kill('idle'), 1000, { every: true });

  b.emit = async (name, ...args) => {
    if (!b.alive) await b.boot('event:' + name);
    lastActivity = clock.now;
    return fire(name, args);
  };
  b.fireAlarm = (name) => b.emit('alarm', { name, scheduledTime: clock.now });
  b.send = async (msg) => {
    if (!b.alive) await b.boot('message:' + msg?.cmd);
    lastActivity = clock.now;
    const gen = b.gen;
    return new Promise((resolve) => fire('message', [clone(msg), { id: EXT_ID }, (resp) => b.gen === gen && resolve(clone(resp))]));
  };
  b.call = async (cmd, fields = {}, { max = 120000 } = {}) => {
    let done = false;
    let resp;
    b.send({ ...fields, cmd }).then((r) => ((done = true), (resp = r)));
    if (!(await clock.run(() => done, max))) throw new Error(`chrome-mock: "${cmd}" komutu ${max} ms içinde yanıtlanmadı`);
    return resp;
  };
  b.cmd = async (cmd, fields, o) => {
    const r = await b.call(cmd, fields, o);
    if (!r?.ok) throw new Error(r?.error || 'yanıt yok');
    return r.data;
  };
  b.state = () => b.cmd('state');
  b.logs = async () => logsOf(await b.state());
  b.advance = (ms) => clock.run(null, ms);
  b.until = (cond, max = 120000) => clock.run(cond, max);

  // Proxy kimlik doğrulama isteği. Chrome: yanıt geri çağırmayla (asyncBlocking); Firefox: dinleyicinin döndürdüğü sözle.
  b.auth = async ({ host, port, ...d }) => {
    if (!b.alive) await b.boot('event:authRequired');
    lastActivity = clock.now;
    const details = { requestId: 'r' + ++reqSeq, url: 'https://example.com/', method: 'GET', statusCode: 407, scheme: 'basic', isProxy: true, ...d, challenger: { host, port } };
    return new Promise((resolve) => {
      for (const r of fire('authRequired', [details, resolve])) if (r && typeof r.then === 'function') r.then(resolve, () => {});
    });
  };
  b.authAnswer = async (d, max = 10000) => {
    let done = false;
    let answer;
    b.auth(d).then((r) => ((done = true), (answer = r)));
    if (!(await clock.run(() => done, max))) throw new Error('chrome-mock: kimlik doğrulama isteği yanıtlanmadı');
    return answer;
  };
  b.headers = (d) => (tls.set(d.requestId, 'insecure'), fire('headersReceived', [{ url: 'https://example.com/', ...d }]));
  // Firefox'ta şifre isteyen bir proxy'den geçen istek; proxy 407'den sonra bağlantıyı kapatır. Firefox o zaman
  // önbelleğindeki şifreyi (b.authCache) eklentiye sormadan yineler. Dönen: sonuç ve proxy'ye giden istek sayısı.
  b.ffSignIn = async ({ host, port, pass, requestId = 'r' + ++reqSeq, max = 50 }) => {
    for (let sent = 1; sent <= max; sent++) {
      const ok = b.authCache === pass;
      const cancel = b.headers({ requestId, statusCode: ok ? 200 : 407 }).some((r) => r?.cancel);
      if (ok || cancel) return { end: cancel ? 'cancel' : 'ok', sent };
      if (b.authCache !== undefined) continue;
      const a = await b.authAnswer({ host, port, requestId });
      if (a.cancel) return { end: 'cancel', sent };
      b.authCache = a.authCredentials?.password;
    }
    return { end: 'loop', sent: max };
  };
  // Arka plan sayfası yokken (eklenti yeniden başlarken) dinleyici de yoktur: Firefox isteği doğrudan gönderir.
  b.ffRequest = (url, tabId = -1) =>
    Promise.resolve().then(() => (b.alive ? ev.proxyRequest.ls[0](typeof url === 'object' ? url : { url, tabId, ...(tabId === -1 && { originUrl: OWN_BG, documentUrl: OWN_BG }) }) : { type: 'direct' }));
  b.openPort = async (name = 'ui') => {
    if (!b.alive) await b.boot('event:connect');
    lastActivity = clock.now;
    const side = () => ({ ...makeEvent(), fireAll(...a) { for (const l of [...this.ls]) l(...a); } });
    const page = { name, open: true, messages: [] };
    const port = { name, sender: { id: EXT_ID }, onMessage: side(), onDisconnect: side() };
    port.postMessage = (m) => {
      if (!page.open) throw new Error('Attempting to use a disconnected port object');
      if (JSON.stringify(m).length > b.messageLimit) throw new Error('Message length exceeded maximum allowed length.');
      page.messages.push(clone(m));
    };
    port.disconnect = () => ((page.open = false), ports.delete(page));
    page.postMessage = (m) => page.open && port.onMessage.fireAll(clone(m), port);
    page.disconnect = () => page.open && ((page.open = false), ports.delete(page), port.onDisconnect.fireAll(port));
    ports.add(page);
    fire('connect', [port]);
    return page;
  };

  // ---- sahte ağ
  const matcher = (m) => (typeof m === 'function' ? m : m instanceof RegExp ? (url) => m.test(url) : (url, u) => u.hostname === m || u.hostname.endsWith('.' + m) || url.startsWith(m));
  b.net = {
    up: true,
    realIp: REAL_IP,
    latency: 40,
    proxies: {},
    routes: [],
    on(match, answer) {
      this.routes.unshift([matcher(match), answer]);
      return this;
    },
  };
  const KIND = { PROXY: 'http', SOCKS: 'socks4', SOCKS5: 'socks5' };
  // Hazır sunucular. req.src: sunucunun gördüğü IP (proxy'nin çıkış IP'si ya da kullanıcının gerçek IP'si).
  const builtin = ({ u, src, proxy, body, url }) => {
    const h = u.hostname;
    const geo = (q) => ({ status: 'success', countryCode: 'DE', country: 'Germany', city: 'Berlin', isp: 'Example ISP', query: q });
    if (h === 'httpbin.org') {
      if (u.pathname === '/ip') return { json: { origin: src } };
      const anon = proxy?.anon || 'elite';
      const headers = { Accept: '*/*', Host: 'httpbin.org', ...(anon === 'anonymous' && { Via: '1.1 squid' }) };
      return { json: { args: {}, headers, origin: anon === 'transparent' ? `${b.net.realIp}, ${src}` : src, url } };
    }
    if (h === 'ip-api.com') return { json: u.pathname.startsWith('/batch') ? JSON.parse(body).map(geo) : geo(u.pathname.split('/')[2] || src) };
    if (h === 'api.ipify.org' || h === 'icanhazip.com' || h === 'ifconfig.me') return src + '\n';
    if (h.endsWith('.cloudflareaccess.com')) return u.pathname === '/cdn-cgi/trace' ? `fl=1\nh=${h}\nip=${src}\nts=1\nvisit_scheme=https\nuag=Mozilla/5.0 Chrome/142.0.0.0\n` : '<html><body>no asset here</body></html>';
    if (h === 'www.wikipedia.org') return 'w'.repeat(6000);
    return 'ok';
  };
  const norm = (r) => (typeof r === 'string' ? { body: r } : r instanceof Response ? { response: r } : r);
  // İsteğin akıbeti: { delay, error } | { hang } | { delay, status, headers, body … }.
  const plan = (e, directive, init) => {
    const net = b.net;
    if (directive === 'FAIL') return { delay: 1, error: 'pac' };
    if (!net.up) return { delay: 5, error: 'offline' };
    const u = new URL(e.url);
    let src = net.realIp;
    let delay = net.latency;
    let proxy = null;
    if (directive !== 'DIRECT') {
      const [kind, hp] = directive.split(/\s+/);
      proxy = net.proxies[hp];
      if (!proxy || proxy.dead || (proxy.type && proxy.type !== KIND[kind])) return { delay: 30, error: 'proxy' };
      if (proxy.failNext > 0) return proxy.failNext--, { delay: 30, error: 'proxy' };
      if (proxy.hang) return { hang: true };
      if (u.protocol === 'https:' && proxy.https === false) return { delay: 60, error: 'proxy' };
      delay += proxy.delay ?? 100;
      src = proxy.exit ?? hp.replace(/:\d+$/, '');
    }
    const req = { url: e.url, u, method: e.method, headers: e.headers, body: e.body, directive, via: e.via, proxy, src, signal: init.signal, entry: e };
    for (const [match, answer] of net.routes) {
      if (!match(e.url, u)) continue;
      const r = norm(typeof answer === 'function' ? answer(req) : answer);
      if (r != null) return { delay, ...r };
    }
    return { delay, ...norm(builtin(req)) };
  };
  // Parça parça gelen gövde: yalnızca okundukça üretilir (entry.bodyBytes: okuyucuya verilen bayt). hang: parçalar
  // bitince akış kapanmaz (yalnızca iptal ya da isteğin iptaliyle sonlanır).
  const chunkStream = (p, signal, e) => {
    const it = (typeof p.chunks === 'function' ? p.chunks() : p.chunks)[Symbol.iterator]();
    const enc = new TextEncoder();
    e.bodyBytes = 0;
    return new ReadableStream(
      {
        start: (c) => void signal?.addEventListener('abort', () => c.error(abortError())),
        pull(c) {
          const n = it.next();
          if (n.done) return p.hang ? new Promise(() => {}) : c.close();
          const v = typeof n.value === 'string' ? enc.encode(n.value) : n.value;
          e.bodyBytes += v.length;
          c.enqueue(v);
        },
        cancel: () => void (e.bodyCancelled = true),
      },
      { highWaterMark: 0 },
    );
  };
  const respond = (p, init, e) => {
    if (p.response) return p.response;
    if (p.redirect && init.redirect === 'manual') {
      // Yönlendirme izlenmiyor: içi görünmeyen yanıt (type "opaqueredirect", status 0).
      const r = new Response(null);
      for (const [k, v] of Object.entries({ type: 'opaqueredirect', status: 0, ok: false })) Object.defineProperty(r, k, { value: v });
      return r;
    }
    const status = p.status ?? 200;
    const nobody = status === 204 || status === 205 || status === 304;
    const body = nobody ? null : p.sealed ? new ReadableStream({ start: (c) => c.error(new TypeError('network error')) }) : p.chunks ? chunkStream(p, init.signal, e) : p.json !== undefined ? JSON.stringify(p.json) : (p.body ?? '');
    return new Response(body, { status, headers: p.headers });
  };
  const proxyError = (details) => later(() => b.emit('proxyError', details).catch((e) => errors.push(e)));
  const ffDirective = (v) => {
    const i = (Array.isArray(v) ? v[0] : v) || { type: 'direct' }; // liste dönerse ilk öğe (yedekleme modellenmez)
    return i.type === 'direct' ? 'DIRECT' : `${i.type === 'http' || i.type === 'https' ? 'PROXY' : i.type === 'socks4' ? 'SOCKS' : 'SOCKS5'} ${i.host}:${i.port}`;
  };
  // Chromium, eklentinin bir adrese (sorgusuz) isteklerini 500/503/509 yanıtlarından sonra bir süre hiç göndermez
  // (extension_throttle_entry.cc, backoff_entry.cc); b.unsent: gönderilmeyen istekler.
  const throttled = (url) => (backoff.get(url.replace(/[?#].*$/, '').toLowerCase())?.until || 0) > clock.now;
  const answered = (url, status) => {
    const key = url.replace(/[?#].*$/, '').toLowerCase();
    const s = backoff.get(key) || { n: 0, until: 0 };
    s.n = [500, 503, 509].includes(status) ? s.n + 1 : Math.max(0, s.n - 1);
    if ([500, 503, 509].includes(status) && s.n > 2) s.until = Math.max(s.until, clock.now + Math.min(900000, 700 * 1.4 ** (s.n - 3) * (1 - 0.4 * Math.random())));
    backoff.set(key, s);
  };
  // Firefox'un yanıt olayı: dinleyicilerden biri isteği kesti mi? (söz de döndürebilirler). state: yanıtı verenle kurulan
  // TLS; tüneli kurmayan proxy'nin yanıtında 'insecure'.
  const tls = new Map(); // istek kimliği → state (olay sürerken)
  const headers = (d, state) => {
    tls.set(d.requestId, state);
    const rs = fire('headersReceived', [d]);
    if (!rs.some((r) => typeof r?.then === 'function')) return tls.delete(d.requestId), rs.some((r) => r?.cancel);
    return Promise.all(rs.map((r) => Promise.resolve(r).catch(() => null))).then((a) => (tls.delete(d.requestId), a.some((r) => r?.cancel)));
  };
  // Şifre isteyen proxy (b.net.proxies[…].auth: 'ad:şifre'): tarayıcı kabul edilmiş olanı hatırlar, yoksa eklentiye sorar.
  const signInTo = async (hp, about) => {
    const need = b.net.proxies[hp].auth;
    const at = { host: hp.replace(/:\d+$/, ''), port: +hp.replace(/^.*:/, '') };
    for (let i = 0; b.knownAuth[hp] !== need; i++) {
      const asked = { ...about, statusCode: 407, responseHeaders: [{ name: 'Proxy-Authenticate', value: 'Basic realm="x"' }], proxyInfo: { ...at, type: 'http' } };
      if (i > 9 || (b.firefox && (await headers(asked, 'insecure')))) return false;
      const a = await b.auth({ ...about, ...at });
      if (!a?.authCredentials) return false;
      b.knownAuth[hp] = a.authCredentials.username + ':' + a.authCredentials.password;
    }
    return true;
  };
  function doFetch(url, init, who) {
    if (!who.page && !b.firefox && throttled(url)) {
      b.unsent.push({ t: clock.now, url });
      return new Promise((_, reject) => later(() => reject(init.signal?.aborted ? abortError() : new TypeError('Failed to fetch')), 1));
    }
    const e = {
      t: clock.now, url, method: String(init.method || 'GET').toUpperCase(), headers: Object.fromEntries(new Headers(init.headers || {})),
      body: init.body == null ? null : typeof init.body === 'string' ? init.body : '[binary]', credentials: init.credentials ?? 'same-origin',
      gen: who.gen, tabId: who.tabId, via: null, directive: null, done: null,
    };
    b.requests.push(e);
    // Eklentinin kendi dosyaları (ülke veritabanı) bu ortamda yoktur.
    if (/^(chrome|moz)-extension:/.test(url)) return (e.via = 'extension'), (e.done = 'neterror'), new Promise((_, no) => (b.fileMs ? later(() => no(new TypeError('Failed to fetch')), b.fileMs) : no(new TypeError('Failed to fetch'))));
    return new Promise((resolve, reject) => {
      const heard = () => who.page || (b.alive && b.gen === who.gen); // ölü çalışan yanıtı göremez
      let timer = null;
      const finish = (how, fn) => {
        if (e.done) return;
        if (timer) clock.clear(timer);
        e.done = how;
        e.tDone = clock.now;
        if (heard()) fn();
      };
      const onAbort = () => finish('aborted', () => reject(init.signal.reason));
      if (init.signal?.aborted) return onAbort();
      init.signal?.addEventListener('abort', onAbort);
      const from = who.page ? who.originUrl && { originUrl: who.originUrl } : b.firefox ? { originUrl: OWN_BG, documentUrl: OWN_BG } : { initiator: 'chrome-extension://' + EXT_ID };
      // Chrome, kendi isteğinin neden düştüğünü eklentiye fetch() hatasından birkaç ms sonra olaylarla bildirir (ölçüldü).
      const fail = (error, asked) => {
        if (!b.firefox && heard() && !who.page) {
          if (asked) later(() => heard() && fire('headersReceived', [{ ...about, statusCode: 407, responseHeaders: asked.map((value) => ({ name: 'Proxy-Authenticate', value })) }]), 2);
          later(() => heard() && fire('errorOccurred', [{ ...about, error }]), 3);
        }
        finish('neterror', () => reject(new TypeError('Failed to fetch')));
      };
      const about = { url, tabId: who.tabId, method: e.method, requestId: 'q' + ++reqSeq, ...from };
      const go = async (r) => {
        if (e.done) return;
        e.via = r.via;
        e.directive = r.directive;
        if (r.pacError) proxyError({ fatal: false, error: 'net::ERR_PAC_SCRIPT_FAILED', details: r.pacError });
        if (blocked(who, null)) return fail('net::ERR_BLOCKED_BY_CLIENT');
        const hp = /^PROXY (\S+)$/.exec(r.directive)?.[1];
        // Eklenti vazgeçerse Chrome eklentiye 407 yanıtını verir, reddedilen tünelde gövdesi okunamaz (ölçüldü); sayfa ve
        // Firefox ağ hatası alır.
        const shut = b.net.up && hp && b.net.proxies[hp]?.auth && !(await signInTo(hp, about));
        if (e.done) return;
        const p = shut ? { delay: 20, ...(b.firefox || (who.page && /^https:/.test(url)) ? { error: 'auth' } : { status: 407, sealed: /^https:/.test(url) }) } : plan(e, r.directive, init);
        if (p.hang && !p.chunks) return;
        timer = later(async () => {
          timer = null;
          if (p.error) {
            // Chrome, proxy'ye bağlanılamayınca (ağ kesikken de) onProxyError olayını üretir.
            if ((p.error === 'proxy' || (p.error === 'offline' && r.directive !== 'DIRECT')) && !b.firefox) proxyError({ fatal: true, error: 'net::ERR_PROXY_CONNECTION_FAILED', details: '' });
            return fail('net::ERR_PROXY_CONNECTION_FAILED');
          }
          const follow = p.redirect && !p.response && init.redirect !== 'manual';
          // Windows oturumu isteyen proxy: eklenti yanıtı kesmezse tarayıcı oturum bilgisini sormadan gönderir. Sitenin
          // kendisi de 407 ile isteyebilir (plan: status 407 ve başlığı): düz HTTP'de tarayıcı onu proxy'nin sanır.
          const wants = hp && b.net.proxies[hp]?.signIn;
          const asks = typeof wants === 'function' ? wants(url) : wants;
          const site = !asks && hp && p.status === 407 && p.headers?.['Proxy-Authenticate'];
          if (b.firefox) {
            const cut = headers({ ...about, statusCode: asks ? 407 : (p.status ?? 200), responseHeaders: asks || site ? [{ name: 'Proxy-Authenticate', value: asks || site }] : [], proxyInfo: hp ? { host: hp.replace(/:\d+$/, ''), port: +hp.replace(/^.*:/, ''), type: 'http' } : null }, !asks && /^https:/.test(url) ? 'secure' : 'insecure');
            if (cut && (cut === true || (await cut))) return finish('cancelled', () => reject(new TypeError('NetworkError')));
            if (e.done) return;
          }
          const asked = String(asks || (/^https:/.test(url) ? '' : site) || '').split('\n').filter(Boolean);
          if (blocked(who, asked)) return fail('net::ERR_BLOCKED_BY_CLIENT', asked);
          if (asks || (site && !/^https:/.test(url))) {
            b.signedIn.push(hp);
            // Gönderilen oturumu da reddeden proxy: Chrome başlığı bildirir, sonra şifreyi eklentiye sorar (ölçüldü).
            if (!b.firefox && !who.page && b.net.proxies[hp].refuses) {
              fire('headersReceived', [{ ...about, statusCode: 407, responseHeaders: asked.map((value) => ({ name: 'Proxy-Authenticate', value })) }]);
              await b.auth({ ...about, host: hp.replace(/:\d+$/, ''), port: +hp.replace(/^.*:/, '') });
            }
            return finish('neterror', () => reject(new TypeError('Failed to fetch')));
          }
          e.status = p.response ? p.response.status : follow ? (p.status ?? 302) : p.redirect ? 0 : (p.status ?? 200);
          if (!who.page) answered(url, e.status);
          // İzlenen yönlendirmenin hedefi ayrı bir istektir: kendi rotasından geçer ve b.requests'e ayrıca yazılır.
          if (follow && init.redirect === 'error') return finish('neterror', () => reject(new TypeError('Failed to fetch')));
          if (follow) return finish('redirect', () => doFetch(new URL(p.redirect, url).href, init, who).then(resolve, reject));
          finish('ok', () => resolve(respond(p, init, e)));
        }, p.delay);
      };
      // Firefox'ta PAC yoktur: her isteğin rotasını proxy.onRequest dinleyicisi verir (hata verirse tarayıcının kendi rotası).
      if (b.firefox && ev?.proxyRequest.ls[0]) {
        Promise.resolve()
          .then(() => ev.proxyRequest.ls[0](about))
          .then((v) => go({ via: 'onRequest', directive: ffDirective(v) }), () => go({ via: 'firefox-default', directive: 'DIRECT' }));
      } else go(b.route(url));
    });
  }
  // unseen: başka bir eklentinin ya da tarayıcının kendi isteği (Chrome'da eklentiye ve kurallarına görünmez).
  b.pageFetch = (url, { tabId = 1, originUrl, unseen, ...init } = {}) => doFetch(String(url), init, { page: true, gen: 0, tabId, originUrl, unseen });
  // Bir site WebRTC ile gerçek IP'yi görebilir mi? from: proxy'den açılmış 'page', içindeki boş 'frame', bağlanmadan önce
  // açılmış 'early' sekme. Firefox'un 'disable_non_proxied_udp' değeri yalnızca ilkini kapsar (gerçek tarayıcılarda ölçüldü).
  b.rtcShows = (from) => !(b.webrtc === 'proxy_only' || (b.webrtc === 'disable_non_proxied_udp' && (!b.firefox || from === 'page')));

  // Eklentinin chrome.storage.sync'e yazdığı özet (lib/sync.js: pxs_meta + pxs_0…; gzip + base64).
  b.syncSnapshot = () => {
    const meta = b.sync.pxs_meta;
    if (!meta) return null;
    let data = '';
    for (let i = 0; i < meta.parts; i++) data += b.sync['pxs_' + i];
    return JSON.parse(zlib.gunzipSync(Buffer.from(data, 'base64')).toString('utf8'));
  };

  b.close = () => {
    if (active !== b) return;
    b.kill('close');
    clock.timers.clear();
    for (const [obj, key, d] of patches.reverse()) d ? Object.defineProperty(obj, key, d) : delete obj[key];
    active = null;
    if (errors.length) throw new AggregateError(errors, 'chrome-mock: arka plan kodu hata fırlattı: ' + errors.map((e) => e?.stack || String(e)).join('\n'));
  };
  return b;
}
