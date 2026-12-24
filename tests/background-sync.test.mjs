// Arka plan servisindeki senkron düzeninin testleri (tarayıcı senkronu ve Google Drive: alma, birleştirme, gönderme,
// sıra, yeniden deneme, bağlan / bağlantıyı kaldır); sahte tarayıcıda çalışır: node --test tests/background-sync.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockBrowser, px, logsOf, REAL_IP, START, EXT_ID } from './helpers/chrome-mock.mjs';
import { buildSnapshot, packForChromeSync, compress } from '../extension/lib/sync.js';
import { DEFAULT_SETTINGS } from '../extension/lib/settings.js';
import { DRIVE_SCOPE } from '../extension/lib/drive.js';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const QUIET = { siteTest: false, geo: false };
const MIN = 60000;
const DAY = 24 * 60 * MIN;
const P1 = 'http://31.1.0.1:8080';
const X = 'http://31.9.9.9:8080'; // başka cihazın özetiyle gelen kayıt
const local = (extra = {}) => ({ markKey: TOKEN, realIp: REAL_IP, settings: QUIET, ...extra });
// Kayıtlı senkron durumu: kimliği belli, damgaları boş bir cihaz. Tarayıcı senkronu az önce yoklanmış sayılır
// (açılışta alma yapılmaz); açılış alması isteyen test chrome: {} verir.
const syncState = (extra = {}) => ({ deviceId: 'dev-A', settingsTs: 0, sourcesTs: 0, keyTs: {}, srcTs: {}, srcDel: [], chrome: { lastCheck: START }, drive: {}, ...extra });
const fav = (host, extra) => px({ host, fav: true, flagTs: START - MIN, ...extra });
const by = (st, id) => st.proxies.find((p) => p.id === id);
const hosts = (st) => st.proxies.map((p) => p.host).sort();
const count = (lines, key) => lines.filter((l) => l.startsWith(key)).length;
const PLAIN = { id: 'custom-plain1', name: 'düz liste', custom: true, enabled: false, feeds: [{ type: 'http', url: 'http://lists.example/free.txt' }] };
const MINE = { id: 'custom-mine1', name: 'sağlayıcı', custom: true, mine: true, enabled: false, feeds: [{ type: 'http', url: 'http://provider.example/list.txt?key=SECRET' }] };
const MINE2 = { ...MINE, id: 'custom-mine2', name: 'ikinci sağlayıcı' };

// Başka bir cihazın özeti: at anında, o cihazın saatiyle kurulur (alanlar lib/sync.js buildSnapshot'a gider).
function remoteSnap({ at = START, device = 'dev-B', ...state } = {}) {
  const now = Date.now;
  Date.now = () => at;
  try {
    return buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, creds: false, device, ...state }, 5000);
  } finally {
    Date.now = now;
  }
}
// Aynı özetin tarayıcı senkronundaki (chrome.storage.sync) parçalı hâli.
async function remoteItems({ at = START, device = 'dev-B', ...state } = {}) {
  const now = Date.now;
  Date.now = () => at;
  try {
    return (await packForChromeSync({ proxies: [], settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, creds: false, device, ...state })).items;
  } finally {
    Date.now = now;
  }
}
// Onay haritası taşımayan (1.2.7'nin yazdığı gibi) özetin parçalı hâli.
async function legacyItems(opts) {
  const { acks, partial, ...snap } = remoteSnap(opts);
  return { pxs_meta: { ts: snap.ts, device: snap.device, parts: 1, count: snap.proxies.length }, pxs_0: await compress(snap) };
}
// Başka cihazın yazması: özet hesaba düşer ve tarayıcı bu cihaza haber verir (chrome.storage.onChanged).
async function arrive(b, items) {
  Object.assign(b.sync, items);
  await b.emit('storageChanged', { pxs_meta: { newValue: items.pxs_meta } }, 'sync');
}
// Yalnızca Google Drive'a bağlı cihaz (tarayıcı senkronu kapalı); erişim anahtarı oturum deposunda durur.
const driveLocal = (drive = {}, extra = {}) =>
  local({ settings: { ...QUIET, syncChrome: false }, proxies: [fav('31.1.0.1')], sync: syncState({ drive: { connected: true, email: 'a@example.com', fileId: 'F1', lastCheck: START, ...drive } }), ...extra });
const SESSION = { driveToken: { token: 'tok', exp: START + DAY } };
// Sahte Google Drive (appDataFolder) ve Google hesabı; dosyalar bellekte tutulur. fail(yöntem, kimlik) bir yanıt döndürürse
// o verilir; valid doluysa yalnızca o anahtarlar geçerlidir (diğerine 401); uploadMs: yükleme süresi (bitince işlenir).
function fakeDrive(b, files = {}) {
  const d = { files, log: [], bearer: [], revoked: [], seq: 0, email: 'a@example.com', valid: null, fail: null, uploadMs: 0, pending: [] };
  d.settle = () => {
    for (const p of d.pending.splice(0)) p.at <= b.now ? p.run() : d.pending.push(p);
    return d.files;
  };
  b.net.on('oauth2.googleapis.com', (q) => (d.revoked.push(q.u.searchParams.get('token')), { json: {} }));
  b.net.on('www.googleapis.com', (q) => {
    const { u, method, body } = q;
    if (u.pathname.endsWith('/userinfo')) return d.email === undefined ? { hang: true } : d.email === null ? { error: 'offline' } : { json: { email: d.email } };
    d.settle();
    const id = (/\/files\/([^/]+)/.exec(u.pathname) || [])[1];
    const bearer = q.headers.authorization.slice(7);
    d.log.push(`${method} ${u.pathname}`);
    d.bearer.push(bearer);
    const bad = d.fail?.(method, id);
    if (bad) return bad;
    if (d.valid && !d.valid.includes(bearer)) return { status: 401 };
    const has = id in d.files;
    if (method === 'DELETE') return has ? (delete d.files[id], { status: 204 }) : { status: 404 };
    if (method === 'PATCH' || method === 'POST') {
      if (method === 'PATCH' && !has) return { status: 404 };
      const to = id || 'N' + ++d.seq;
      const data = JSON.parse(method === 'PATCH' ? body : body.split('\r\n\r\n')[2].split('\r\n--')[0]);
      d.pending.push({ at: b.now + d.uploadMs, run: () => (d.files[to] = data) });
      d.settle();
      return { json: { id: to }, ...(d.uploadMs && { delay: d.uploadMs }) };
    }
    if (u.searchParams.get('alt') === 'media') return has ? { json: d.files[id] } : { status: 404 };
    return { json: { files: Object.keys(d.files).map((x) => ({ id: x, modifiedTime: 'x' })) } };
  });
  return d;
}
// Google'ın yetki penceresinin yanıtı: verilen anahtarla onay (scope verilmezse Drive izni de işaretlenmiştir).
const grant = (token, scope = DRIVE_SCOPE + ' openid email') => () => `https://${EXT_ID}.chromiumapp.org/#access_token=${token}&expires_in=3600&scope=${encodeURIComponent(scope)}`;
const syncReads = (b, from = 0) => b.apiLog.filter((a) => a.t >= from && a.api === 'storage.sync.get').length;
const syncWrites = (b, from = 0) => b.apiLog.filter((a) => a.t >= from && a.api === 'storage.sync.set').length;

// ---------------------------------------------------------------- K21: damgalar ve gönderim zamanı

test('K21: değişen ayar bir dakika sonra kendi damgasıyla gönderilir; iki gönderim arasında en az iki dakika geçer', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const t1 = b.now;
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.advance(10);
  // Hemen değil: art arda gelen değişiklikler tek gönderimde toplansın diye bir dakika beklenir.
  const due = b.alarms.get('syncPush').scheduledTime;
  assert.ok(due >= t1 + MIN && due < t1 + MIN + 100, String(due - t1));
  assert.equal(b.sync.pxs_meta, undefined);
  await b.advance(MIN);
  const snap = b.syncSnapshot();
  // Yalnızca değişen ayar damgalanır: diğer cihazların öteki ayarları bu özetle ezilmez.
  assert.deepEqual([snap.device, snap.settings.timeout, snap.keyTs, snap.settingsTs], ['dev-A', 5000, { timeout: t1 }, t1]);
  const pushed = b.local.sync.chrome.lastPush;
  assert.ok(pushed >= due && pushed < due + 100);
  // Gönderimin hemen ardından gelen değişiklik: son gönderimden iki dakika sonraya kurulur.
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(10);
  assert.equal(b.alarms.get('syncPush').scheduledTime, pushed + 2 * MIN);
  await b.advance(2 * MIN);
  const again = b.local.sync.chrome.lastPush;
  assert.ok(again >= pushed + 2 * MIN && again < pushed + 2 * MIN + 100, String(again - pushed));
  assert.equal(b.syncSnapshot().proxies[0][13], 0); // favori işareti kalktı
});

test('K21: kaynak seçimi damgasıyla, silinen kullanıcı kaynağı silme kaydıyla gönderilir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sources: [PLAIN], sync: syncState() }) });
  const t1 = b.now;
  await b.cmd('saveSources', { sources: [{ id: 'fpl', enabled: false }] });
  await b.advance(10);
  assert.ok(b.alarms.get('syncPush').scheduledTime >= t1 + MIN);
  await b.advance(MIN);
  const snap = b.syncSnapshot();
  assert.deepEqual([snap.srcTs, snap.srcDel, snap.sourcesTs], [{ fpl: t1 }, [[PLAIN.id, t1]], t1]);
  assert.deepEqual([snap.sources.find((s) => s.id === 'fpl').enabled, snap.sources.filter((s) => s.custom)], [false, []]);
});

test('K21: gönderimden önce kapanan çalışan damgaları ve silme kayıtlarını unutmaz (ayarla birlikte kaydedilir)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sources: [PLAIN], sync: syncState() }) });
  const t1 = b.now;
  // MV3 çalışanı bir dakikalık gönderim beklenirken sonlanır: her kayıttan hemen sonra yeniden başlatılır.
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.restart();
  const t2 = b.now;
  await b.cmd('saveSources', { sources: [{ id: 'fpl', enabled: false }] });
  // Başka cihazın daha eski değişiklikleri: aynı ayar, aynı kaynak seçimi ve burada silinen kaynak.
  Object.assign(b.sync, await remoteItems({ at: t1 - 10, settings: { timeout: 3000 }, keyTs: { timeout: t1 - 50 }, sources: [{ id: 'fpl', enabled: true }, { ...PLAIN }], srcTs: { fpl: t1 - 50, [PLAIN.id]: t1 - 50 } }));
  await b.restart();
  await b.advance(MIN + 1000); // gönderim alarmı: önce uzaktaki alınır
  const st = await b.state();
  assert.deepEqual([st.settings.timeout, st.sources.find((s) => s.id === 'fpl').enabled, st.sources.some((s) => s.id === PLAIN.id)], [5000, false, false]);
  const snap = b.syncSnapshot();
  assert.deepEqual([snap.device, snap.keyTs, snap.srcTs, snap.srcDel], ['dev-A', { timeout: t1 }, { fpl: t2 }, [[PLAIN.id, t2]]]);
});

test('K21: yeniden başlatma damgaları tek tek korur: sonradan değişen başka bir ayar, öncekinin damgasını yenilemez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sources: [PLAIN], sync: syncState() }) });
  const t1 = b.now;
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.cmd('saveSources', { sources: [{ id: 'fpl', enabled: false }] }); // PLAIN de silinir
  await b.advance(5 * MIN);
  await b.cmd('saveSettings', { settings: { concurrency: 50 } });
  await b.cmd('saveSources', { sources: [{ id: 'fpl', enabled: false }, { id: 'sslproxies', enabled: false }] });
  await b.advance(3 * MIN);
  const device = b.sync.pxs_meta.device;
  await b.restart();
  // Başka cihaz, iki değişikliğin arasında (t1 + 2 dk) dördünü de değiştirmiş; silinen kaynağı ise silinmeden önce.
  const mid = t1 + 2 * MIN;
  await arrive(b, await remoteItems({
    at: b.now, settings: { timeout: 3000, concurrency: 80 }, keyTs: { timeout: mid, concurrency: mid },
    sources: [{ id: 'fpl', enabled: true }, { id: 'sslproxies', enabled: true }, { ...PLAIN }], srcTs: { fpl: mid, sslproxies: mid, [PLAIN.id]: t1 - 50 },
  }));
  await b.advance(500);
  const st = await b.state();
  const on = (id) => st.sources.find((s) => s.id === id)?.enabled;
  // Eski değişiklikler (t1) uzaktakine yenilir, yeniler (t1 + 5 dk) kazanır; silinen kaynak geri gelmez.
  assert.deepEqual([st.settings.timeout, st.settings.concurrency, on('fpl'), on('sslproxies'), on(PLAIN.id)], [3000, 50, true, false, undefined]);
  await b.cmd('syncNow');
  assert.equal(b.sync.pxs_meta.device, device); // cihaz kimliği de aynı kalır
});

test('K21: 1.2.7\'den yükseltilen kurulumun değiştirilmiş ayarı ve kaynak seçimi o sürümün damgasını alır: başka cihazın daha eski değişikliği onları ezmez', async (t) => {
  const T = START - 60 * MIN;
  const old = { deviceId: 'dev-A', settingsTs: T, sourcesTs: T, chrome: { lastCheck: START } }; // 1.2.7: damga haritaları yok
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, timeout: 5000 }, sources: [{ id: 'fpl', enabled: false }], proxies: [fav('31.1.0.1')], sync: old }) });
  await arrive(b, await remoteItems({
    at: b.now, settings: { timeout: 3000, concurrency: 80 }, keyTs: { timeout: T - MIN, concurrency: T - MIN },
    sources: [{ id: 'fpl', enabled: true }], srcTs: { fpl: T - MIN },
  }));
  await b.advance(500);
  const st = await b.state();
  // Yerelde değiştirilmiş olanlar (T) korunur; hiç değiştirilmemiş ayar uzaktaki değişikliği alır.
  assert.deepEqual([st.settings.timeout, st.settings.concurrency, st.sources.find((x) => x.id === 'fpl').enabled], [5000, 80, false]);
});

test('K21: yükseltilen kurulumun ayar damgası, ayarların hepsi varsayılanda olsa da eski sürümdeki cihazlar için özete yazılır', async (t) => {
  const T = START - 60 * MIN;
  const old = { deviceId: 'dev-A', settingsTs: T, sourcesTs: T, chrome: { lastCheck: START } };
  const b = await mockBrowser(t, { local: local({ settings: {}, proxies: [fav('31.1.0.1')], sync: old }) });
  await b.cmd('syncNow');
  const snap = b.syncSnapshot();
  // Yönlendirme ayarları varsayılanda da damgalıdır (K193), ötekiler değil.
  assert.deepEqual([snap.settingsTs, snap.keyTs, snap.sourcesTs, snap.srcTs], [T, { bypass: T, routeOnly: T, onlySites: T }, T, {}]);
});

test('K193: 1.2.7\'de varsayılana döndürülen yönlendirme ayarı yükseltmeden sonra da öyle kalır: başka cihazın eski değeri bağlıyken siteleri doğrudan bağlantıya çıkarmaz', async (t) => {
  const T = START - 60 * MIN;
  const start = () => mockBrowser(t, { local: local({
    settings: QUIET, proxies: [px({ host: '31.1.0.1' })], active: { enabled: true, id: P1, autoSwitch: false, since: 1 },
    sync: { deviceId: 'dev-A', settingsTs: T, chrome: { lastCheck: START } }, // 1.2.7: damga haritaları yok
  }) });
  const old = { routeOnly: true, onlySites: ['netflix.com'], bypass: ['*.example'] };
  const seen = async (b) => {
    await b.advance(500);
    const { settings: s } = await b.state();
    return [s.routeOnly, s.onlySites, s.bypass.includes('*.example'), b.route('https://banka.example/').directive];
  };
  const kept = [false, [], false, 'PROXY 31.1.0.1:8080'];
  // Öteki cihaz hâlâ 1.2.7'de (tek damga) ya da yükseltilmiş (ayar başına damga): seçimi buradakinden eski.
  let b = await start();
  const { keyTs, srcTs, acks, partial, ...snap } = remoteSnap({ at: b.now, settings: { ...DEFAULT_SETTINGS, ...old }, settingsTs: T - MIN });
  await arrive(b, { pxs_meta: { ts: snap.ts, device: snap.device, parts: 1, count: 0 }, pxs_0: await compress(snap) });
  assert.deepEqual(await seen(b), kept);
  await b.close();
  b = await start();
  await arrive(b, await remoteItems({ at: b.now, settings: old, keyTs: { routeOnly: T - MIN, onlySites: T - MIN, bypass: T - MIN } }));
  assert.deepEqual(await seen(b), kept);
  // Buradaki karar özete damgasıyla girer; öteki cihaz da onu alır.
  await b.cmd('syncNow');
  assert.deepEqual([b.syncSnapshot().settings.routeOnly, b.syncSnapshot().keyTs.routeOnly], [false, T]);
  // Yükseltmeden sonra ya da buradaki karardan sonra yapılan seçim ise alınır.
  await arrive(b, await remoteItems({ at: b.now, settings: old, keyTs: { routeOnly: T + MIN, onlySites: T + MIN, bypass: T - MIN } }));
  assert.deepEqual(await seen(b), [true, ['netflix.com'], false, 'DIRECT']);
});

test('senkron: elle "ölü" işaretleme, içe aktarma ve biten test de bir dakika sonra gönderim kurar', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1'), fav('31.1.0.2')], sync: syncState() }) });
  b.net.proxies['31.1.0.1:8080'] = {};
  // Dönüş: işlemden sonra kurulu gönderim alarmının işlem anına uzaklığı (ms); alarm yoksa NaN.
  const armedBy = async (cmd, fields, wait = 10) => {
    const t0 = b.now;
    await b.cmd(cmd, fields);
    await b.advance(wait);
    const due = b.alarms.get('syncPush')?.scheduledTime - t0;
    await b.advance(4 * MIN); // gönderim yapılır; sıradaki işlem alarmsız başlar
    return due;
  };
  assert.ok((await armedBy('markDead', { ids: ['http://31.1.0.2:8080'] })) >= MIN);
  assert.equal(b.syncSnapshot().proxies.find((r) => r[1] === '31.1.0.2')[3], 'd');
  assert.ok((await armedBy('import', { text: '31.1.0.9:8080', type: 'http' })) >= MIN);
  assert.equal(b.syncSnapshot().proxies.some((r) => r[1] === '31.1.0.9'), true);
  assert.ok((await armedBy('test', { ids: [P1] }, 20000)) >= MIN); // alarm test bitince kurulur
  assert.equal((await b.state()).job, null);
});

// ---------------------------------------------------------------- uzak özetin birleştirilmesi (applyRemote)

test('senkron: başka cihazdan gelen ayarlar hemen yürürlüğe girer (rota, alarmlar, dil), kaydedilir ve açık sayfaya bildirilir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })], active: { enabled: true, id: P1, autoSwitch: false, since: 1 }, sync: syncState() }) });
  const page = await b.openPort();
  assert.deepEqual([b.route('https://banka.example/').directive, b.alarms.has('recheck'), b.badge.title], ['PROXY 31.1.0.1:8080', false, 'ProxyScout — Connected: 31.1.0.1:8080']);
  const at = b.now;
  await arrive(b, await remoteItems({ at, settings: { timeout: 4000, recheckMinutes: 30, lang: 'tr', bypass: ['banka.example'] }, keyTs: { timeout: at, recheckMinutes: at, lang: at, bypass: at } }));
  await b.advance(500);
  const st = await b.state();
  assert.deepEqual([st.settings.timeout, st.settings.bypass, b.local.settings.timeout, b.local.settings.lang], [4000, ['banka.example'], 4000, 'tr']);
  // Atlama listesi bağlıyken hemen uygulanır; yeniden test alarmı kurulur; araç çubuğu metni yeni dilde yazılır.
  assert.deepEqual([b.route('https://banka.example/').directive, b.route('https://example.com/').directive], ['DIRECT', 'PROXY 31.1.0.1:8080']);
  assert.deepEqual([b.alarms.get('recheck')?.periodInMinutes, b.badge.title], [30, 'ProxyScout — Bağlı: 31.1.0.1:8080 (1 adres doğrudan)']);
  // Proxy gelmese de kayda geçer ve ayar sayfası tam durumu alır.
  assert.equal(count(logsOf(st), 'log.syncPulled {"target":"Chrome","added":0,"updated":0}'), 1);
  assert.ok(page.messages.some((m) => m.type === 'full' && m.state.settings.timeout === 4000));
  assert.ok(st.sync.chrome.lastPull >= at && st.sync.chrome.lastPull <= b.now);
});

test('senkron: başka cihazdan gelen proxy ve kaynaklar listeye eklenir, kalıcı kaydedilir, kayda geçer ve açık sayfaya bildirilir', async (t) => {
  const remote = await remoteItems({ proxies: [fav('31.9.9.9')], sources: [PLAIN], srcTs: { [PLAIN.id]: START - MIN } });
  const b = await mockBrowser(t, { boot: false, sync: remote, local: local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: {} }) }) });
  const page = await b.openPort(); // çalışan bu bağlantıyla başlar; açılış alması özeti getirir
  await b.advance(1500);
  let st = await b.state();
  assert.deepEqual([hosts(st), st.sources.some((s) => s.id === PLAIN.id)], [['31.1.0.1', '31.9.9.9'], true]);
  assert.equal(count(logsOf(st), 'log.syncPulled {"target":"Chrome","added":1,"updated":0}'), 1);
  const full = page.messages.filter((m) => m.type === 'full').at(-1).state;
  assert.deepEqual([full.proxies.some((p) => p.id === X), full.sources.some((s) => s.id === PLAIN.id)], [true, true]);
  assert.ok(st.sync.chrome.lastPull >= START);
  // Depoya da yazılmıştır: yeniden başlatınca yerindedir.
  assert.deepEqual([b.local.proxies.map((p) => p.host).sort(), b.local.sources.some((s) => s.id === PLAIN.id)], [['31.1.0.1', '31.9.9.9'], true]);
  await b.restart();
  st = await b.state();
  assert.deepEqual([hosts(st), st.sources.some((s) => s.id === PLAIN.id)], [['31.1.0.1', '31.9.9.9'], true]);
});

test('senkron: kaynağı gelmeyen ya da uzaktan silinen "Benim proxy\'lerim" kayıtları silinmez, "Elle eklendi" olur', async (t) => {
  const mine = (host, source) => px({ host, mine: true, source, flagTs: START - MIN });
  const b = await mockBrowser(t, {
    local: local({ proxies: [mine('31.1.0.1', MINE.id), mine('31.1.0.2', MINE2.id), px({ host: '31.1.0.3', source: PLAIN.id })], sources: [MINE, MINE2, PLAIN], sync: syncState() }),
  });
  const sourceOf = async () => Object.fromEntries((await b.state()).proxies.map((p) => [p.host, p.source]));
  // Şifre senkronu kapalı cihaz "Benim proxy'lerim" kaynağını göndermez, kayıtlarını gönderir.
  await arrive(b, await remoteItems({ at: b.now, proxies: [mine('31.9.9.9', 'custom-mine9')] }));
  await b.advance(500);
  assert.deepEqual(await sourceOf(), { '31.1.0.1': MINE.id, '31.1.0.2': MINE2.id, '31.1.0.3': PLAIN.id, '31.9.9.9': 'manual' });
  // Başka cihazda iki kaynak silindi: kullanıcının kayıtları sahipsiz kalmaz, liste kaydının kaynağına dokunulmaz.
  await arrive(b, await remoteItems({ at: b.now, srcDel: [[MINE2.id, b.now], [PLAIN.id, b.now]] }));
  await b.advance(500);
  assert.deepEqual((await b.state()).sources.filter((s) => s.custom).map((s) => s.id), [MINE.id]);
  assert.deepEqual(await sourceOf(), { '31.1.0.1': MINE.id, '31.1.0.2': 'manual', '31.1.0.3': PLAIN.id, '31.9.9.9': 'manual' });
});

test('K21: silinen "Benim proxy\'lerim" kaynağının kayıtları "Elle eklendi" olur; duran kaynağın ve liste kaydının kaynağı değişmez', async (t) => {
  const mine = (host, source) => px({ host, mine: true, source, flagTs: START - MIN });
  const b = await mockBrowser(t, {
    local: local({ proxies: [mine('31.1.0.1', MINE.id), mine('31.1.0.2', MINE2.id), px({ host: '31.1.0.3', source: PLAIN.id })], sources: [MINE, MINE2, PLAIN], sync: syncState() }),
  });
  await b.cmd('saveSources', { sources: [MINE] }); // MINE2 ve PLAIN silindi
  const st = await b.state();
  assert.deepEqual(Object.fromEntries(st.proxies.map((p) => [p.host, p.source])), { '31.1.0.1': MINE.id, '31.1.0.2': 'manual', '31.1.0.3': PLAIN.id });
  assert.deepEqual(b.local.sync.srcDel.map((d) => d[0]), [MINE2.id, PLAIN.id]);
});

// ---------------------------------------------------------------- tarayıcı senkronu: alma

test('senkron: cihaz kendi yazdığı özeti başka cihazınki gibi geri almaz (yerelde silinen kayıt geri gelmez)', async (t) => {
  // "Görüldü" işareti yok: ör. saati ileride kalmış kurulumun damga düzeltmesi işareti sıfırladı.
  const own = await remoteItems({ device: 'dev-A', at: START - MIN, proxies: [fav('31.9.9.9')] });
  const b = await mockBrowser(t, { sync: own, local: local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: {} }) }) });
  const st = await b.state();
  assert.deepEqual([hosts(st), syncReads(b), count(logsOf(st), 'log.syncPulled')], [['31.1.0.1'], 1, 0]);
});

test('senkron: görülmüş özet yeniden işlenmez (yerelde silinen kayıt sıradaki yoklamada geri gelmez); daha yeni özet alınır', async (t) => {
  const b = await mockBrowser(t, { sync: await remoteItems({ proxies: [fav('31.9.9.9')] }), local: local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: {} }) }) });
  assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.9']);
  await b.cmd('delete', { ids: [X] });
  await b.advance(16 * MIN); // 15 dakikalık yoklama aynı özeti bulur
  assert.deepEqual([hosts(await b.state()), syncReads(b)], [['31.1.0.1'], 2]);
  await b.restart(); // işaret kayıtlıdır
  await b.advance(15 * MIN);
  assert.deepEqual([hosts(await b.state()), syncReads(b)], [['31.1.0.1'], 3]);
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] }));
  await b.advance(500);
  assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.9']);
});

test('senkron: yarım yazılmış özet (eksik parça) hata vermeden atlanır; tamamlanınca sıradaki yoklamada alınır', async (t) => {
  const items = await remoteItems({ proxies: [fav('31.9.9.9')] });
  const half = { pxs_meta: { ...items.pxs_meta, parts: 2 }, pxs_0: items.pxs_0.slice(0, 100) };
  const b = await mockBrowser(t, { sync: half, local: local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: {} }) }) });
  let st = await b.state();
  assert.deepEqual([hosts(st), st.sync.chrome.error, st.sync.chrome.lastPull, syncReads(b)], [['31.1.0.1'], null, undefined, 1]);
  b.sync.pxs_1 = items.pxs_0.slice(100); // ikinci parça da geldi (özet bilgisi değişmedi: olay bu cihazı uyandırmaz)
  await b.advance(16 * MIN);
  st = await b.state();
  assert.deepEqual([hosts(st), st.sync.chrome.error], [['31.1.0.1', '31.9.9.9'], null]);
});

test('senkron: başka cihazın yazmasıyla alınan özet "görüldü" olarak kaydedilir: yeniden başlatınca silinen kayıt geri gelmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] }));
  await b.advance(500);
  assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.9']);
  await b.cmd('delete', { ids: [X] });
  await b.advance(1500); // liste kaydedildi
  await b.restart();
  await b.advance(16 * MIN); // sıradaki yoklama aynı özeti bulur
  assert.deepEqual([hosts(await b.state()), b.local.sync.chrome.lastPull > START], [['31.1.0.1'], true]);
});

test('senkron: cihazın kendi yazması yeni bir yoklama başlatmaz; başka cihazın yazması okunamazsa hata durumda görünür', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const t0 = b.now;
  await b.cmd('syncNow');
  await b.advance(1000);
  // Gönderim iki kez okur (uzaktakini alma, artan parçaları bulma); kendi yazmasının olayı üçüncü bir okuma başlatmaz.
  assert.deepEqual([syncReads(b, t0), syncWrites(b, t0)], [2, 1]);
  b.apiFail['storage.sync.get'] = 'sync down';
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] }));
  await b.advance(500);
  const st = await b.state();
  assert.deepEqual([st.sync.chrome.error, b.local.sync.chrome.error, hosts(st)], ['sync down', 'sync down', ['31.1.0.1']]);
});

test('K25: senkron kapatılırken sırada bekleyen alma, kapatıldıktan sonra başka cihazın kayıtlarını eklemez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  b.apiDelay['storage.sync.get'] = 500;
  // Başka cihaz art arda iki kez yazar: ilk alma sürerken ikincisi sıraya girer, o sırada kullanıcı senkronu kapatır.
  const first = await remoteItems({ at: b.now, proxies: [fav('31.1.0.1')] });
  const second = await remoteItems({ at: b.now + 100, proxies: [fav('31.1.0.1'), fav('31.9.9.9')] });
  await arrive(b, first);
  await b.advance(100);
  await b.emit('storageChanged', { pxs_meta: { newValue: second.pxs_meta } }, 'sync');
  const off = b.send({ cmd: 'saveSettings', settings: { syncChrome: false } });
  await b.advance(500); // ilk alma bitti (ilk özeti okudu)
  Object.assign(b.sync, second);
  await b.advance(5000);
  assert.ok((await off).ok);
  const st = await b.state();
  assert.deepEqual([hosts(st), count(logsOf(st), 'log.syncPulled'), Object.keys(b.sync)], [['31.1.0.1'], 0, []]);
});

test('senkron: başka cihazın yazmasıyla uyanan çalışan, birleştirmeyi durum yüklendikten sonra yapar (cihaz kimliği, damgalar ve liste korunur)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const t1 = b.now;
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.advance(1500);
  b.kill(); // çalışan boşta sonlandı
  b.apiDelay['storage.local.get'] = 300; // uyanışta depo yavaş okunuyor
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')], settings: { timeout: 3000 }, keyTs: { timeout: t1 - MIN } }));
  await b.advance(2000);
  const st = await b.state();
  assert.deepEqual([hosts(st), st.settings.timeout, b.local.settings.timeout], [['31.1.0.1', '31.9.9.9'], 5000, 5000]);
  assert.deepEqual([b.local.sync.deviceId, b.local.sync.keyTs, b.local.proxies.length], ['dev-A', { timeout: t1 }, 2]);
});

// ---------------------------------------------------------------- tarayıcı senkronu: gönderme ve kapatma

test('senkron: küçülen özetin artan parçaları hesaptan silinir; gönderilen kayıt sayısı durumda görünür', async (t) => {
  const many = Array.from({ length: 900 }, (_, i) => fav(`31.${2 + (i >> 8)}.${i & 255}.${((i * 7) % 250) + 1}`, { port: 1000 + ((i * 7919) % 60000), latency: 100 + ((i * 31) % 900) }));
  const b = await mockBrowser(t, { local: local({ proxies: many, sync: syncState() }) });
  let view = await b.cmd('syncNow');
  assert.ok(b.sync.pxs_meta.parts > 1, 'özet birden çok parça olmalı');
  assert.deepEqual([view.chrome.count, Object.keys(b.sync).length], [900, b.sync.pxs_meta.parts + 1]);
  await b.cmd('delete', { ids: many.slice(5).map((p) => p.id) });
  view = await b.cmd('syncNow');
  assert.deepEqual([view.chrome.count, Object.keys(b.sync).sort(), b.syncSnapshot().proxies.length], [5, ['pxs_0', 'pxs_meta'], 5]);
});

test('K25: hesaptaki kopya silinemezse ayar yine kaydedilir ve hata kayda geçer; senkron kapalıyken sonraki kayıtlar hesaba dokunmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('syncNow');
  b.apiFail['storage.sync.get'] = 'sync down';
  await b.cmd('saveSettings', { settings: { syncChrome: false } }); // hata komutu düşürmez
  let st = await b.state();
  assert.deepEqual([st.settings.syncChrome, b.local.settings.syncChrome, st.sync.chrome.enabled], [false, false, false]);
  assert.deepEqual(logsOf(st).filter((l) => /^log\.sync(Fail|Removed)/.test(l)), ['log.syncFail {"target":"Chrome","err":"sync down"}']);
  delete b.apiFail['storage.sync.get'];
  await b.cmd('saveSettings', { settings: { syncChrome: true } });
  await b.cmd('saveSettings', { settings: { syncChrome: false } });
  assert.deepEqual([Object.keys(b.sync), count(logsOf(await b.state()), 'log.syncRemoved')], [[], 1]);
  // Senkron kapalıyken başka bir ayarın kaydı silmeyi yinelemez.
  const reads = syncReads(b);
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.advance(2 * MIN);
  assert.deepEqual([syncReads(b) - reads, count(logsOf(await b.state()), 'log.syncRemoved')], [0, 1]);
});

// ---------------------------------------------------------------- K10: ileride kalmış saat

test('K10: saati ilerideyken yazılmış proxy damgaları bir kez düzeltilip kaydedilir; sonraki açılış yeniden gönderim kurmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1', { flagTs: START + DAY })], sync: syncState() }) });
  await b.advance(1500);
  assert.ok(b.local.proxies[0].flagTs <= b.now, 'düzeltilen damga depoya yazılmalı');
  assert.ok(b.alarms.has('syncPush')); // düzeltilmiş damga diğer cihazlara gönderilecek
  const n = b.alarmLog.length;
  await b.restart();
  await b.advance(100);
  assert.deepEqual(b.alarmLog.slice(n).filter((l) => l.op === 'create' && l.name === 'syncPush'), []);
});

test('K10: tarayıcı açıkken ileride kalmış saat düzeltilirse sonraki alma damgaları şimdiye çeker: başka cihazın özeti yine alınır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('syncNow'); // saat bir gün ilerideyken gönderildi: "görüldü" işareti de ileride kaldı
  b.clock.now -= DAY; // kullanıcı saati düzeltti; tarayıcı yeniden başlamadı
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9', { flagTs: b.now - MIN, lastCheck: b.now - MIN })] }));
  await b.advance(500);
  const st = await b.state();
  assert.deepEqual(hosts(st), ['31.1.0.1', '31.9.9.9']);
  assert.ok(st.sync.chrome.lastPush <= b.now && by(st, P1).flagTs <= b.now);
});

test('K24: Firefox\'ta senkronla gelen yeni SOCKS5 şifresi, bağlı proxy\'nin isteklerinde hemen kullanılır', async (t) => {
  const own = px({ host: '31.1.0.5', type: 'socks5', port: 1080, mine: true, source: 'manual', user: 'u1', pass: 'eski', credTs: START - MIN });
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [own], active: { enabled: true, id: own.id, autoSwitch: false, since: 1 }, sync: syncState() }) });
  const sent = async () => (await b.ffRequest('https://example.com/', 1))[0];
  assert.deepEqual([(await sent()).host, (await sent()).password], ['31.1.0.5', 'eski']);
  await arrive(b, await remoteItems({ at: b.now, creds: true, proxies: [{ ...own, pass: 'yeni', credTs: b.now }] }));
  await b.advance(500);
  assert.deepEqual([(await sent()).username, (await sent()).password], ['u1', 'yeni']);
  assert.equal(count(logsOf(await b.state()), 'log.syncPulled {"target":"Firefox","added":0,"updated":1}'), 1);
});

// ---------------------------------------------------------------- Google Drive: bağlanma

test('senkron: Google Drive\'a bağlanınca hesap penceresi açılır, önce Drive\'daki kopya alınır, sonra birleşik liste aynı dosyaya yazılır', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: false }, proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ at: START - 60 * MIN, proxies: [fav('31.9.9.9')] }) });
  b.oauth = grant('tok1');
  const t0 = b.now;
  const view = await b.cmd('driveConnect');
  assert.deepEqual([b.authFlows.length, b.authFlows[0].interactive, new URL(b.authFlows[0].url).searchParams.get('prompt')], [1, true, 'select_account consent']);
  assert.deepEqual([view.drive.connected, view.drive.email, view.drive.error, view.drive.count], [true, 'a@example.com', null, 2]);
  assert.ok(view.drive.lastPull >= t0 && view.drive.lastPush >= view.drive.lastPull && view.drive.lastPush <= b.now);
  // Var olan dosya güncellenir (ikinci bir dosya oluşmaz); içinde iki cihazın kayıtları da vardır.
  assert.deepEqual(drv.log, ['GET /drive/v3/files', 'GET /drive/v3/files/F1', 'PATCH /upload/drive/v3/files/F1']);
  assert.deepEqual([Object.keys(drv.files), drv.files.F1.device, drv.files.F1.proxies.map((r) => r[1]).sort()], [['F1'], 'dev-A', ['31.1.0.1', '31.9.9.9']]);
  const st = await b.state();
  assert.deepEqual(hosts(st), ['31.1.0.1', '31.9.9.9']);
  assert.deepEqual(logsOf(st).filter((l) => /^log\.(sync|drive)/.test(l)), [
    'log.driveConnected {"email":"a@example.com"}',
    'log.syncPulled {"target":"Google Drive","added":1,"updated":0}',
    'log.syncPushed {"target":"Google Drive","n":2}',
  ]);
  // Anahtar oturum boyunca saklanır: yeniden başlayan çalışan pencere açmadan aynı anahtarla sürdürür.
  await b.restart();
  await b.cmd('syncNow');
  assert.deepEqual([b.authFlows.length, drv.bearer.at(-1), (await b.state()).sync.drive.connected], [1, 'tok1', true]);
});

test('senkron: yeniden bağlanmak her zaman hesap penceresini açar; aynı hesapta görülmüş kopya yeniden işlenmez, başka hesaba geçilince o hesabın kopyası alınır', async (t) => {
  const seen = remoteSnap({ at: START - 60 * MIN, proxies: [fav('31.9.9.9')] });
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ seenTs: seen.ts, lastPush: START - 90 * MIN }) });
  const drv = fakeDrive(b, { F1: seen });
  b.oauth = grant('tok2');
  // Aynı hesap: önbellekteki anahtar geçerli olsa da pencere açılır; daha önce alınmış kopya yeniden birleştirilmez.
  await b.cmd('driveConnect');
  assert.deepEqual([b.authFlows.map((f) => f.interactive), drv.bearer.at(-1), hosts(await b.state())], [[true], 'tok2', ['31.1.0.1']]);
  // Başka hesap: o hesabın (daha eski tarihli) kopyası görülmemiştir; üzerine yazılmadan önce alınır.
  drv.email = 'b@example.com';
  drv.files = { G1: remoteSnap({ at: START - 120 * MIN, device: 'dev-C', proxies: [fav('31.9.9.8')] }) };
  const view = await b.cmd('driveConnect');
  assert.deepEqual([view.drive.email, view.drive.fileId, hosts(await b.state())], ['b@example.com', 'G1', ['31.1.0.1', '31.9.9.8']]);
  assert.deepEqual([Object.keys(drv.files), drv.files.G1.proxies.length], [['G1'], 2]);
});

test('senkron: Drive\'a bağlanma başarısız olursa komut hata verir; Drive izni işaretlenmeden geçilen cihaz bağlı sayılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: false }, proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const drv = fakeDrive(b);
  // Kullanıcı Google penceresini kapattı: bağlantı kurulmaz, neden durumda kalır.
  assert.deepEqual(await b.call('driveConnect'), { ok: false, error: 'e.driveAuthFailed' });
  let st = await b.state();
  assert.deepEqual([st.sync.drive.connected, st.sync.drive.error, drv.log], [false, 'e.driveAuthFailed', []]);
  b.oauth = grant('tok1');
  assert.equal((await b.cmd('driveConnect')).drive.connected, true);
  // Yeniden bağlanırken onay verildi ama Drive kutusu işaretlenmedi: anahtar Drive'a erişemez, cihaz bağlı sayılmaz.
  b.oauth = grant('tok3', 'openid email');
  const n = drv.log.length;
  assert.deepEqual(await b.call('driveConnect'), { ok: false, error: 'e.driveScopeMissing' });
  assert.equal(b.local.sync.drive.connected, false);
  await b.restart();
  await b.advance(16 * MIN);
  st = await b.state();
  assert.deepEqual([st.sync.drive.connected, st.sync.drive.error, drv.log.length - n], [false, 'e.driveScopeMissing', 0]);
});

test('senkron: hesap adresi alınamasa da Drive bağlantısı kurulur', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: false }, proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const drv = fakeDrive(b);
  drv.email = null; // hesap bilgisi isteği ağ hatası verir
  b.oauth = grant('tok1');
  const view = await b.cmd('driveConnect');
  assert.deepEqual([view.drive.connected, view.drive.email, Object.keys(drv.files), view.drive.fileId], [true, '', ['N1'], 'N1']);
  assert.ok(logsOf(await b.state()).includes('log.driveConnected {"email":"?"}'));
});

test('senkron: Drive bağlantısı ilk gönderim bitmeden kaydedilir, önceki denemenin hatası silinir: gönderim sırasında çalışan sonlansa da cihaz bağlı kalır', async (t) => {
  const failed = syncState({ drive: { error: 'e.driveAuthFailed' } }); // önceki bağlanma denemesi başarısız olmuş
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: false }, proxies: [fav('31.1.0.1')], sync: failed }) });
  const drv = fakeDrive(b);
  drv.fail = () => ({ hang: true }); // Drive yanıt vermiyor: ilk gönderim sürüyor
  b.oauth = grant('tok1');
  b.send({ cmd: 'driveConnect' });
  await b.advance(2000);
  const st = await b.state();
  assert.deepEqual([st.sync.drive.connected, st.sync.drive.error, b.local.sync.drive.connected, b.local.sync.drive.error], [true, null, true, null]);
  b.kill(); // tarayıcı çalışanı sonlandırdı
  drv.fail = null;
  const view = await b.cmd('syncNow');
  assert.deepEqual([view.drive.connected, view.drive.email, view.drive.error, Object.keys(drv.files), b.authFlows.length], [true, 'a@example.com', null, ['N1'], 1]);
});

// ---------------------------------------------------------------- Google Drive: erişim anahtarı

test('senkron: Drive\'ın reddettiği (401) anahtar pencere açılmadan, bağlı hesap için yenilenir ve istek bir kez yinelenir', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ proxies: [fav('31.9.9.9')] }) });
  drv.valid = ['tok2']; // oturumdaki anahtar Google tarafında geçersiz kalmış
  b.oauth = grant('tok2');
  const view = await b.cmd('syncNow');
  const q = new URL(b.authFlows[0].url).searchParams;
  assert.deepEqual([b.authFlows.length, b.authFlows[0].interactive, q.get('prompt'), q.get('login_hint')], [1, false, 'none', 'a@example.com']);
  assert.deepEqual([drv.bearer.slice(0, 3), view.drive.error, drv.files.F1.device, b.session.driveToken.token], [['tok', 'tok2', 'tok2'], null, 'dev-A', 'tok2']);
});

test('senkron: anahtar sessizce yenilenemezse hata "yeniden bağlanın" olarak görünür; pencere kendiliğinden açılmaz, gönderim alarmla yinelenmez', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ proxies: [fav('31.9.9.9')] }) });
  drv.valid = ['tok2']; // Google oturumu kapalı: sessiz yenileme reddedilir (b.oauth yok)
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(MIN + 1000);
  const st = await b.state();
  assert.deepEqual([st.sync.drive.error, st.sync.drive.connected, b.authFlows.map((f) => f.interactive)], ['e.driveReauth', true, [false]]);
  assert.equal(count(logsOf(st), 'log.syncFail {"target":"Google Drive","err":"@e.driveReauth"}'), 1);
  assert.deepEqual([b.alarms.has('syncPush'), drv.files.F1.device], [false, 'dev-B']);
});

// ---------------------------------------------------------------- Google Drive: alma ve gönderme

test('senkron: Drive\'daki kendi dosyası ve görülmüş kopya yeniden işlenmez; daha yeni kopya alınır', async (t) => {
  // "Görüldü" işareti olmayan cihaz (ör. damga düzeltmesi sıfırladı) kendi yazdığı dosyayı geri almaz.
  const b = await mockBrowser(t, { boot: false, session: SESSION, local: driveLocal({ lastCheck: START - 20 * MIN }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN, proxies: [fav('31.9.9.9')] }) });
  await b.boot();
  await b.advance(1000);
  let st = await b.state();
  assert.deepEqual([hosts(st), drv.log, st.sync.drive.lastPull], [['31.1.0.1'], ['GET /drive/v3/files', 'GET /drive/v3/files/F1'], undefined]);
  // Başka cihazın kopyası bir kez alınır; yerelde silinen kayıt sıradaki yoklamalarda geri gelmez.
  drv.files.F1 = remoteSnap({ at: b.now, proxies: [fav('31.9.9.9')] });
  await b.advance(16 * MIN);
  st = await b.state();
  assert.deepEqual([hosts(st), st.sync.drive.lastPull > START], [['31.1.0.1', '31.9.9.9'], true]);
  await b.cmd('delete', { ids: [X] });
  await b.advance(31 * MIN);
  assert.deepEqual([hosts(await b.state()), drv.log.length], [['31.1.0.1'], 8]);
  drv.files.F1 = remoteSnap({ at: b.now, proxies: [fav('31.9.9.9')] });
  await b.advance(15 * MIN);
  assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.9']);
});

test('senkron: Drive\'daki dosya boşsa (null) hata oluşmaz; gönderim dosyayı geçerli özetle doldurur', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: null });
  const view = await b.cmd('syncNow');
  assert.deepEqual([view.drive.error, view.drive.count, drv.files.F1.device, b.alarms.has('syncPush')], [null, 1, 'dev-A', false]);
  assert.equal(count(logsOf(await b.state()), 'log.syncFail'), 0);
});

test('senkron: Drive dosyasına en çok 5.000 kayıt yazılır', async (t) => {
  const many = Array.from({ length: 5003 }, (_, i) => fav(`31.${2 + (i >> 16)}.${(i >> 8) & 255}.${i & 255}`));
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { proxies: many }) });
  const drv = fakeDrive(b);
  const view = await b.cmd('syncNow');
  assert.deepEqual([drv.files.N1.proxies.length, view.drive.count, (await b.state()).proxies.length], [5000, 5000, 5003]);
});

test('senkron: yalnızca Drive\'a bağlı cihazda da değişiklik bir dakika sonra, son Drive gönderiminden en az iki dakika sonra gönderilir', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  const t1 = b.now;
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(10);
  assert.ok(b.alarms.get('syncPush')?.scheduledTime >= t1 + MIN);
  await b.advance(MIN + 1000);
  const pushed = (await b.state()).sync.drive.lastPush;
  assert.deepEqual([pushed >= t1 + MIN, drv.files.F1.proxies[0][13], drv.log.at(-1)], [true, 0, 'PATCH /upload/drive/v3/files/F1']);
  await b.cmd('fav', { ids: [P1], value: true });
  await b.advance(10);
  assert.equal(b.alarms.get('syncPush').scheduledTime, pushed + 2 * MIN);
});

test('K12: yalnızca Drive\'a bağlı cihaz da açılışta (son yoklama 14 dakikadan eskiyse) ve 15 dakikada bir yoklar; her uyanışta yinelemez', async (t) => {
  const b = await mockBrowser(t, { boot: false, session: SESSION, local: driveLocal({ lastCheck: START - 20 * MIN }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ at: START - 60 * MIN, proxies: [fav('31.9.9.9')] }) });
  await b.boot();
  await b.advance(1000);
  assert.deepEqual([hosts(await b.state()), drv.log], [['31.1.0.1', '31.9.9.9'], ['GET /drive/v3/files', 'GET /drive/v3/files/F1']]);
  await b.restart(); // boşta sonlanıp yeniden uyanan çalışan az önceki yoklamayı yinelemez
  await b.advance(MIN);
  assert.equal(drv.log.length, 2);
  drv.files.F1 = remoteSnap({ at: b.now, proxies: [fav('31.9.9.9'), fav('31.9.9.8')] });
  await b.advance(15 * MIN);
  assert.deepEqual([hosts(await b.state()), drv.log.length], [['31.1.0.1', '31.9.9.8', '31.9.9.9'], 4]);
});

test('K10: saati ileride kalmış cihazın Drive durumu da açılışta düzeltilir: alma ve gönderim bir gün beklemez', async (t) => {
  const ahead = START + DAY;
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ seenTs: ahead, lastPush: ahead, lastPull: ahead, lastCheck: ahead }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ at: START - MIN, proxies: [fav('31.9.9.9')] }) });
  await b.advance(3 * MIN); // düzeltmenin kurduğu gönderim: önce uzaktaki alınır
  const st = await b.state();
  assert.deepEqual([hosts(st), drv.files.F1.device, drv.files.F1.proxies.length], [['31.1.0.1', '31.9.9.9'], 'dev-A', 2]);
  assert.ok(st.sync.drive.lastPush <= b.now && st.sync.drive.lastCheck <= b.now);
});

test('K10: tarayıcı açıkken ileride kalmış saat düzeltilirse Drive gönderimi de önce damgaları düzeltir: başka cihazın kopyası ezilmez', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b);
  await b.cmd('syncNow'); // saat bir gün ilerideyken gönderildi
  b.clock.now -= DAY; // kullanıcı saati düzeltti; tarayıcı yeniden başlamadı
  drv.files.N1 = remoteSnap({ at: b.now, proxies: [fav('31.9.9.9', { flagTs: b.now - MIN, lastCheck: b.now - MIN })] });
  await b.cmd('syncNow');
  assert.deepEqual([hosts(await b.state()), drv.files.N1.device, drv.files.N1.proxies.length], [['31.1.0.1', '31.9.9.9'], 'dev-A', 2]);
});

// ---------------------------------------------------------------- hata sınıfları ve yeniden deneme

test('senkron: ağ hatasıyla düşen gönderim 10 dakika sonra yeniden denenir, üst üste en çok 3 kez; başarılı gönderim sayacı ve hatayı sıfırlar', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  const armed = () => b.alarmLog.filter((l) => l.name === 'syncPush' && (l.op === 'create' || l.op === 'replace')).length;
  b.net.up = false;
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(MIN + 1000);
  const st = await b.state();
  assert.deepEqual([st.sync.drive.error, b.local.sync.drive.pushError, armed()], ['Failed to fetch', 'Failed to fetch', 2]);
  assert.equal(count(logsOf(st), 'log.syncFail {"target":"Google Drive","err":"Failed to fetch"}'), 1);
  // Yeniden deneme, düşen gönderimden 10 dakika sonraya kurulur.
  const due = b.alarms.get('syncPush').scheduledTime;
  assert.ok(due > b.now + 9 * MIN && due <= b.now + 10 * MIN, String(due - b.now));
  await b.advance(9 * MIN);
  assert.equal(armed(), 2);
  await b.advance(MIN + 1000);
  assert.equal(armed(), 3);
  // İlk deneme ve üç yineleme: dördüncü hatadan sonra alarm kurulmaz (ağ gelince sıradaki değişiklik gönderir).
  await b.advance(60 * MIN);
  assert.deepEqual([armed(), b.alarms.has('syncPush'), drv.log], [4, false, []]);
  b.net.up = true;
  await b.cmd('fav', { ids: [P1], value: true });
  await b.advance(MIN + 1000);
  assert.deepEqual([(await b.state()).sync.drive.error, b.local.sync.drive.pushError, drv.files.F1.proxies.length], [null, null, 1]);
  // Sayaç sıfırlandı: sonraki ağ hatası yine yeniden denenir.
  b.net.up = false;
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(3 * MIN);
  assert.deepEqual([armed(), b.alarms.has('syncPush')], [7, true]);
});

test('senkron: Drive\'ın geçici hatası (503, 429) yeniden denenir; kalıcı hata (403) ve alma hatası denenmez', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  const attempt = async (status) => {
    drv.fail = (method) => method === 'PATCH' && { status };
    const view = await b.cmd('syncNow');
    await b.advance(10);
    const out = [view.drive.error, b.alarms.has('syncPush')];
    drv.fail = null;
    await b.advance(11 * MIN); // kurulmuşsa yeniden deneme çalışır ve başarır
    return out;
  };
  assert.deepEqual(await attempt(503), ['drive:http_503', true]);
  assert.deepEqual(await attempt(429), ['drive:http_429', true]);
  assert.deepEqual(await attempt(403), ['drive:http_403', false]);
  await b.cmd('syncNow');
  // Alma (yoklama) ağ hatasıyla düşerse gönderim alarmı kurulmaz; hata durumda görünür, sıradaki başarılı yoklama siler.
  b.net.up = false;
  await b.advance(16 * MIN);
  assert.deepEqual([(await b.state()).sync.drive.error, b.alarms.has('syncPush')], ['Failed to fetch', false]);
  b.net.up = true;
  await b.advance(15 * MIN);
  assert.equal((await b.state()).sync.drive.error, null);
});

test('senkron: tarayıcı senkronunun hatası (kota vb.) alarmla yinelenmez ve Drive gönderimini durdurmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: QUIET }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  b.apiFail['storage.sync.set'] = 'QUOTA_BYTES quota exceeded';
  const view = await b.cmd('syncNow');
  await b.advance(10);
  assert.deepEqual([view.chrome.error, view.drive.error, drv.files.F1.proxies.length, b.alarms.has('syncPush')], ['QUOTA_BYTES quota exceeded', null, 1, false]);
  const lines = logsOf(await b.state()).filter((l) => l.startsWith('log.sync'));
  assert.deepEqual(lines.sort(), ['log.syncFail {"target":"Chrome","err":"QUOTA_BYTES quota exceeded"}', 'log.syncPushed {"target":"Google Drive","n":1}']);
});

test('K11: hata ile biten bir senkron işi sırayı kilitlemez: sonraki gönderim çalışır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  b.apiFail['storage.local.set'] = 'disk full'; // senkron durumu kaydedilemedi: iş hata ile biter
  assert.deepEqual(await b.call('syncNow'), { ok: false, error: 'disk full' });
  delete b.apiFail['storage.local.set'];
  const view = await b.cmd('syncNow');
  assert.deepEqual([view.chrome.error, view.chrome.count, b.syncSnapshot().proxies.length], [null, 1, 1]);
});

test('K21: kaynakları sıfırlamak da silme kaydı bırakır: başka cihazın eski özeti silinen kullanıcı kaynağını geri getirmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sources: [PLAIN], sync: syncState() }) });
  const t1 = b.now;
  await b.cmd('resetSources');
  await b.advance(10);
  assert.ok(b.alarms.get('syncPush')?.scheduledTime >= t1 + MIN);
  await arrive(b, await remoteItems({ at: b.now, sources: [{ ...PLAIN }], srcTs: { [PLAIN.id]: t1 - MIN } }));
  await b.advance(MIN + 1000);
  assert.deepEqual([(await b.state()).sources.some((s) => s.custom), b.syncSnapshot().srcDel], [false, [[PLAIN.id, t1]]]);
});

// ---------------------------------------------------------------- Google Drive: bağlantıyı kaldırma

const driveLines = async (b) => logsOf(await b.state()).filter((l) => /^log\.(sync|drive)/.test(l));

test('K25: Drive bağlantısı süren gönderim bittikten sonra kaldırılır: yükleme sürerken istense de Drive\'da dosya kalmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ fileId: null }) });
  const drv = fakeDrive(b);
  drv.uploadMs = 2000; // yavaş yükleme: dosya, yükleme bitince oluşur
  const push = b.send({ cmd: 'syncNow' });
  await b.advance(500);
  const off = b.send({ cmd: 'driveDisconnect' });
  await b.advance(10000);
  assert.ok((await push).ok && (await off).ok);
  assert.deepEqual([drv.settle(), b.local.sync.drive, drv.revoked], [{}, {}, ['tok']]);
  assert.deepEqual(await driveLines(b), ['log.syncPushed {"target":"Google Drive","n":1}', 'log.syncRemoved {"target":"Google Drive"}', 'log.driveDisconnected']);
});

test('K25: Drive yanıt vermezse bağlantı kaldırma 15 saniyede yine tamamlanır ve kopyanın silinemediği kayda geçer; geç gelen yanıt yeniden yetki başlatmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  drv.fail = (method) => method === 'DELETE' && { delay: 20000, status: 204 }; // silme isteği 20 saniye sonra yanıtlanır
  b.oauth = grant('tok9'); // sessiz yetki istenseydi verilirdi: istenmemeli
  const t0 = b.now;
  const view = await b.cmd('driveDisconnect');
  assert.ok(b.now - t0 >= 15000 && b.now - t0 < 16000, String(b.now - t0));
  assert.deepEqual([view.drive.connected ?? false, b.local.sync.drive, drv.revoked, 'driveToken' in b.session], [false, {}, ['tok'], false]);
  assert.deepEqual(await driveLines(b), ['log.syncFail {"target":"Google Drive","err":"@err.timeout"}', 'log.driveDisconnected']);
  await b.advance(30000); // yanıt geldi: yarıda kalan silme döngüsü hesabı yeniden açmaz
  assert.deepEqual([b.authFlows, 'driveToken' in b.session, drv.log], [[], false, ['DELETE /drive/v3/files/F1']]);
});

test('K25: Drive\'daki kopya silinemezse bağlantı yine kaldırılır; hata kayda geçer, "kopya silindi" yazılmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  drv.fail = (method) => method === 'DELETE' && { status: 500 };
  const view = await b.cmd('driveDisconnect');
  assert.deepEqual([view.drive.connected ?? false, b.local.sync.drive, drv.revoked, 'driveToken' in b.session], [false, {}, ['tok'], false]);
  assert.deepEqual(await driveLines(b), ['log.syncFail {"target":"Google Drive","err":"drive:http_500"}', 'log.driveDisconnected']);
});

test('K25: bağlı olmayan cihazda bağlantı kaldırma Drive\'a istek atmaz ve hata yazmaz; oturumda kalmış anahtar yine geri alınır', async (t) => {
  // Yeniden bağlanma denemesi başarısız olmuş cihaz: bağlı sayılmaz ama önceki anahtar oturumda durur.
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ connected: false, error: 'e.driveAuthFailed' }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  await b.cmd('driveDisconnect');
  assert.deepEqual([drv.log, drv.revoked, 'driveToken' in b.session, b.local.sync.drive], [[], ['tok'], false, {}]);
  assert.deepEqual(await driveLines(b), ['log.driveDisconnected']);
  // Yinelenen istek (ör. ikinci sekmeden): anahtar da yoktur, hiçbir istek atılmaz.
  await b.cmd('driveDisconnect');
  assert.deepEqual([drv.log, drv.revoked, (await driveLines(b)).filter((l) => l !== 'log.driveDisconnected')], [[], ['tok'], []]);
});

test('K25: anahtarı geri alma isteği yanıtsız kalsa da ağ hatası verse de bağlantı kaldırılır', async () => {
  for (const [answer, maxMs] of [[{ hang: true }, 11000], [{ error: 'offline' }, 1000]]) {
    const b = await mockBrowser({ session: SESSION, local: driveLocal() });
    try {
      const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
      b.net.on('oauth2.googleapis.com', () => answer);
      const t0 = b.now;
      const view = await b.cmd('driveDisconnect');
      assert.ok(b.now - t0 < maxMs, String(b.now - t0));
      assert.deepEqual([view.drive.connected ?? false, drv.files, b.local.sync.drive, 'driveToken' in b.session], [false, {}, {}, false]);
      assert.deepEqual(await driveLines(b), ['log.syncRemoved {"target":"Google Drive"}', 'log.driveDisconnected']);
    } finally {
      b.close();
    }
  }
});

// ---------------------------------------------------------------- K67: okunamayan kopya

// Hesaptaki kopyanın okunamayan hâlleri (parça sayısı ve üst bilgi yerindedir, içerik bozuktur).
async function brokenItems(kind, at) {
  const items = await remoteItems({ at, proxies: [fav('31.9.9.9')] });
  items.pxs_0 = kind === 'taban-64 değil' ? '!!! bozuk !!!' : kind === 'gzip değil' ? btoa('sikistirilmamis veri '.repeat(20)) : await compress('yalnızca bir metin');
  return items;
}

for (const kind of ['taban-64 değil', 'gzip değil', 'nesne değil']) {
  test(`K67: hesaptaki senkron kopyası okunamaz hâle gelmişse (${kind}) gönderim takılmaz: üzerine bu cihazın kopyası yazılır`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
    Object.assign(b.sync, await brokenItems(kind, START - MIN));
    const errs = [];
    for (let i = 0; i < 2; i++) errs.push((await b.cmd('syncNow')).chrome.error ?? null);
    const st = await b.state();
    assert.deepEqual([errs, b.sync.pxs_meta.device, b.syncSnapshot().proxies.length, hosts(st)], [[null, null], 'dev-A', 1, ['31.1.0.1']]);
    assert.equal(count(logsOf(st), 'log.syncUnreadable {"target":"Chrome"}'), 1);
  });
}

test('K67: başka cihazdan okunamayan kopya gelirse hata sayılmaz; bu cihaz kendi kopyasını bir kez yazar, art arda yazıp durmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await arrive(b, await brokenItems('taban-64 değil', b.now));
  await b.advance(500);
  let st = await b.state();
  assert.deepEqual([st.sync.chrome.error ?? null, count(logsOf(st), 'log.syncUnreadable'), b.sync.pxs_meta.device], [null, 1, 'dev-B']);
  await b.advance(3 * MIN);
  assert.equal(b.sync.pxs_meta.device, 'dev-A');
  // Kısa süre sonra yine okunamayan kopya: yoklamalar onu yeniden bildirmez, üzerine yazmak sonraki değişikliği bekler.
  await arrive(b, await brokenItems('gzip değil', b.now));
  await b.advance(40 * MIN);
  st = await b.state();
  assert.deepEqual([b.sync.pxs_meta.device, st.sync.chrome.error ?? null, count(logsOf(st), 'log.syncUnreadable')], ['dev-B', null, 2]);
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(3 * MIN);
  assert.equal(b.sync.pxs_meta.device, 'dev-A');
});

for (const [kind, body] of [['bozuk JSON', '{"v":1,'], ['8 MB\'tan büyük', '"' + 'x'.repeat(8 * 1024 * 1024) + '"']]) {
  test(`K67: Drive'daki dosya okunamaz hâle gelmişse (${kind}) gönderim takılmaz: aynı dosyanın üzerine yazılır`, async (t) => {
    const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ fileId: null }) });
    const drv = fakeDrive(b, { F1: 0 });
    drv.fail = (method, id) => method === 'GET' && id === 'F1' && drv.files.F1 === 0 && { body }; // yeniden yazılana dek bozuk
    const errs = [];
    for (let i = 0; i < 2; i++) errs.push((await b.cmd('syncNow')).drive.error ?? null);
    assert.deepEqual([errs, Object.keys(drv.files), drv.files.F1?.device], [[null, null], ['F1'], 'dev-A']);
    assert.equal(count(logsOf(await b.state()), 'log.syncUnreadable {"target":"Google Drive"}'), 1);
  });
}

// ---------------------------------------------------------------- K68: "görüldü" özetin kimliğine bakar

test('K68: başka cihazın hiç alınmamış özeti, tarihi bu cihazın son gönderiminden eski olsa da alınır; alınmış özet yeniden işlenmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('syncNow');
  await b.advance(10000);
  // dev-B'nin saati 30 sn geride: özeti bu cihazın gönderiminden sonra gelir ama tarihi daha eskidir.
  await arrive(b, await remoteItems({ at: b.now - 30000, proxies: [fav('31.9.9.9')], acks: { 'dev-A': b.sync.pxs_meta.ts } }));
  await b.advance(76 * MIN);
  assert.deepEqual([b.sync.pxs_meta.device, hosts(await b.state())], ['dev-B', ['31.1.0.1', '31.9.9.9']]);
  // Kullanıcı gelen kaydı siler: aynı özet sonraki yoklamalarda yeniden işlenip kaydı geri getirmez.
  const reads = syncReads(b);
  await b.cmd('delete', { ids: [X] });
  await b.advance(50 * MIN);
  assert.deepEqual([hosts(await b.state()), syncReads(b) > reads], [['31.1.0.1'], true]);
});

test('K68: Google Drive\'daki başka cihaz özeti de tarihi son gönderimden eski olsa da alınır', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b);
  await b.cmd('syncNow');
  await b.advance(10000);
  drv.files.N1 = remoteSnap({ at: b.now - 30000, proxies: [fav('31.9.9.9')], acks: { 'dev-A': drv.files.N1.ts } });
  await b.advance(76 * MIN);
  assert.deepEqual([drv.files.N1.device, hosts(await b.state())], ['dev-B', ['31.1.0.1', '31.9.9.9']]);
});

test('K68: eski sürümün kaydıyla (özet kimliği saklanmamışken) da alınmış özet yeniden işlenmez, hiç alınmamış daha eski tarihli özet alınır', async (t) => {
  const T = START - 10 * MIN;
  for (const known of [true, false]) {
    const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: { lastCheck: START, seenTs: T, lastPull: T } }) }) });
    // Eski sürümün aldığı özet: kullanıcı o özetle gelen kaydı sonradan silmişti.
    if (known) await arrive(b, await remoteItems({ at: T, proxies: [fav('31.9.9.9')] }));
    await b.advance(MIN);
    assert.deepEqual(hosts(await b.state()), ['31.1.0.1']);
    // Saati geride bir cihazın sonradan yazdığı özet: eski sürüm bunu "eski" sayıp atlıyordu.
    await arrive(b, await remoteItems({ at: T - MIN, device: 'dev-C', proxies: [fav('31.9.9.8')] }));
    await b.advance(MIN);
    assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.8'], String(known));
    await b.close();
  }
});

for (const [label, ahead] of [['3 dakika', 3 * MIN], ['bir gün', DAY]]) {
  test(`K68: saati ${label} ileride bir cihazın özeti alındıktan sonra, saati doğru cihazın sonraki özeti de alınır`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
    await arrive(b, await remoteItems({ at: b.now + ahead, device: 'dev-B', proxies: [fav('31.9.9.9')] }));
    await b.advance(3 * MIN);
    assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.9']);
    await arrive(b, await remoteItems({ at: b.now, device: 'dev-C', proxies: [fav('31.9.9.9'), fav('31.9.9.8')] }));
    await b.advance(76 * MIN);
    assert.deepEqual([b.sync.pxs_meta.device, hosts(await b.state())], ['dev-C', ['31.1.0.1', '31.9.9.8', '31.9.9.9']]);
  });
}

// ---------------------------------------------------------------- K69: üzerine yazılan gönderim

test('K69: başka cihaz bu cihazın son gönderimini almadan yazdıysa, bu cihaz birleştirip yeniden gönderir; almışsa ya da eski sürümse göndermez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('syncNow');
  const sent = b.sync.pxs_meta.ts;
  await b.advance(10000);
  // dev-B bu cihazın bir önceki gönderimini almıştı, sonuncusunu almadan yazdı (iki cihaz aynı anda yazmış).
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')], acks: { 'dev-A': sent - MIN } }));
  await b.advance(500);
  assert.deepEqual([b.sync.pxs_meta.device, hosts(await b.state())], ['dev-B', ['31.1.0.1', '31.9.9.9']]);
  await b.advance(3 * MIN);
  const snap = b.syncSnapshot();
  assert.deepEqual([snap.device, snap.proxies.map((r) => r[1]).sort(), snap.acks['dev-B'] > 0], ['dev-A', ['31.1.0.1', '31.9.9.9'], true]);
  // Gönderimi almış cihazın özeti ve onay taşımayan (eski sürüm) özet yeniden göndertmez.
  for (const items of [remoteItems, legacyItems]) {
    await arrive(b, await items({ at: b.now, device: 'dev-C', proxies: [fav('31.9.9.8')], acks: { 'dev-A': snap.ts } }));
    await b.advance(20 * MIN);
    assert.equal(b.sync.pxs_meta.device, 'dev-C');
  }
  assert.deepEqual((await b.state()).sync.chrome.error ?? null, null);
});

// ---------------------------------------------------------------- K70: "Benim proxy'lerim" listesi ve senkron

const listLocal = (extra = {}) => local({ sources: [{ ...MINE, enabled: true }], settings: { ...QUIET, sslTest: false, autoTestAfterDownload: false, syncCreds: true }, sync: syncState(), ...extra });
const listRow = (host, at) => px({ host, port: 8000, status: 'new', mine: true, source: MINE.id, flagTs: at });
const refresh = async (b, body) => {
  b.net.on('provider.example', body);
  await b.cmd('download', { ids: [MINE.id], test: false });
  await b.advance(3000);
};

test('K69: saat düzelince ileride kalmış onay bu cihazın gönderdiği özete yazılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState({ acks: { 'dev-B': START + 2 * DAY, 'dev-C': START - MIN } }) }) });
  await b.cmd('syncNow');
  await b.advance(10000);
  assert.deepEqual(b.syncSnapshot().acks, { 'dev-C': START - MIN });
});

test('K70: listeden çıkmış adres başka cihazın özetiyle geri eklenmez; listeye sonradan giren adres eklenir', async (t) => {
  const b = await mockBrowser(t, { local: listLocal() });
  await refresh(b, '45.1.1.1:8000\n45.1.1.2:8000\n');
  // Kaynak listesi yeniden kaydedilse de (ör. başka bir kaynak açılıp kapandı) listenin indirme bilgisi kalır.
  await b.cmd('saveSources', { sources: (await b.state()).sources.map((s) => ({ ...s, enabled: s.id === MINE.id })) });
  // dev-B listeyi daha önce indirmişti: sağlayıcının artık vermediği 45.1.1.9 onda duruyor; 45.1.1.3'ü yeni gördü.
  await arrive(b, await remoteItems({ at: b.now, creds: true, sources: [MINE], proxies: [listRow('45.1.1.9', START - 60 * MIN), listRow('45.1.1.1', START - 60 * MIN), listRow('45.1.1.3', b.now)] }));
  await b.advance(1000);
  assert.deepEqual(hosts(await b.state()), ['45.1.1.1', '45.1.1.2', '45.1.1.3']);
});

test('K70: liste önceki indirmenin yarısından küçükse o seferlik kimse kaldırılmaz, sonraki indirme de böyleyse kaldırılır; başka cihazdan dönmüş fazlalıklar temizliği engellemez', async (t) => {
  // Dört adresli listenin on fazlalığı var (eski sürümde başka cihazdan geri dönmüş, listeden çıkmış adresler).
  const stale = Array.from({ length: 10 }, (_, i) => listRow(`45.9.0.${i + 1}`, START - DAY));
  const b = await mockBrowser(t, { local: listLocal({ proxies: stale }) });
  const four = '45.1.1.1:8000\n45.1.1.2:8000\n45.1.1.3:8000\n45.1.1.4:8000\n';
  const shrunk = async () => count(logsOf(await b.state()), 'log.mineShrunk');
  await refresh(b, four);
  assert.deepEqual([(await b.state()).proxies.length, await shrunk()], [14, 1]);
  await refresh(b, four); // liste yine dört adres: küçülmüş değil, fazlalıklar kaldırılır
  assert.deepEqual([hosts(await b.state()), await shrunk()], [['45.1.1.1', '45.1.1.2', '45.1.1.3', '45.1.1.4'], 1]);
  // Sağlayıcı bir kez eksik yanıt verirse kimse kaldırılmaz; yanıt sonraki sefer de aynıysa küçülme gerçektir.
  await refresh(b, '45.1.1.1:8000\n');
  assert.deepEqual([(await b.state()).proxies.length, await shrunk()], [4, 2]);
  await refresh(b, '45.1.1.1:8000\n');
  assert.deepEqual([hosts(await b.state()), await shrunk()], [['45.1.1.1'], 2]);
});

// ---------------------------------------------------------------- K71: bekleyen gönderim

// Kısa aradan sonra açılışta hesap yoklanmaz (yeni yoklanmıştır): bekleyen gönderimi açılışın kendisi sürdürür.
for (const [label, away] of [['dakikalar sonra', 2 * MIN], ['saatler sonra', 8 * 60 * MIN]]) {
  test(`K71: gönderilmeyi bekleyen değişiklik, tarayıcı kapanıp alarmı yitse de unutulmaz: ${label} yeniden açılınca gönderilir`, async (t) => {
    const P2 = 'http://31.1.0.2:8080';
    const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [fav('31.1.0.1'), px({ host: '31.1.0.2' })], sync: syncState() }) });
    await b.cmd('syncNow');
    await b.advance(10 * MIN);
    await b.cmd('fav', { ids: [P2], value: true });
    await b.advance(20000); // gönderim bir dakika sonraya kurulu; tarayıcı ondan önce kapanır
    const favInCopy = () => !!(b.syncSnapshot().proxies.find((r) => r[1] === '31.1.0.2')[13] & 1);
    assert.equal(favInCopy(), false);
    b.kill('tarayıcı kapandı');
    for (const a of b.alarms.values()) b.clock.clear(a.timer);
    b.alarms.clear(); // Firefox alarmları oturumlar arasında saklamaz
    await b.advance(away);
    await b.emit('startup');
    await b.advance(5 * MIN);
    assert.equal(favInCopy(), true);
  });
}

test('K71: gönderim sürerken yapılan değişiklik de bekleyen sayılır: tarayıcı o sırada kapanırsa yeniden açılınca gönderilir', async (t) => {
  const P2 = 'http://31.1.0.2:8080';
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [fav('31.1.0.1'), px({ host: '31.1.0.2' })], sync: syncState() }) });
  b.apiDelay['storage.sync.set'] = 3000;
  const push = b.send({ cmd: 'syncNow' });
  assert.ok(await b.until(() => b.apiLog.some((a) => a.api === 'storage.sync.set'), 5000));
  await b.cmd('fav', { ids: [P2], value: true }); // özet kurulduktan sonra: bu gönderimde yok
  await b.advance(5000);
  assert.ok((await push).ok);
  const favInCopy = () => !!(b.syncSnapshot().proxies.find((r) => r[1] === '31.1.0.2')[13] & 1);
  assert.equal(favInCopy(), false);
  b.kill('tarayıcı kapandı');
  for (const a of b.alarms.values()) b.clock.clear(a.timer);
  b.alarms.clear();
  delete b.apiDelay['storage.sync.set'];
  await b.advance(60 * MIN);
  await b.emit('startup');
  await b.advance(5 * MIN);
  assert.equal(favInCopy(), true);
});

test('K71: ağ kesintisinde bütün denemeleri düşen gönderim unutulmaz: ağ gelince sonraki yoklamanın ardından gönderilir', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN, proxies: [fav('31.1.0.1')] }) });
  drv.fail = () => ({ error: 'offline' });
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(60 * MIN); // ilk gönderim ve üç yeniden deneme düştü
  assert.equal(drv.files.F1.proxies[0][13], 1);
  drv.fail = null;
  await b.advance(40 * MIN);
  const st = await b.state();
  assert.deepEqual([drv.files.F1.proxies[0][13], st.sync.drive.error ?? null], [0, null]);
});

// ---------------------------------------------------------------- K74 – K77

test('K74: Firefox\'ta veri izni sorulamıyorsa (izin API\'si hata veriyor) şifreler ve liste adresleri senkrona yazılmaz', async (t) => {
  const own = px({ host: '31.1.0.5', mine: true, source: 'manual', user: 'u1', pass: 'GIZLI-SIFRE', credTs: START - MIN });
  const b = await mockBrowser(t, { firefox: true, dataCollection: [], local: local({ settings: { ...QUIET, syncCreds: true }, sources: [MINE], proxies: [own], sync: syncState() }) });
  b.apiFail['permissions.getAll'] = 'izin sorulamadı';
  await b.cmd('syncNow');
  const text = JSON.stringify(b.syncSnapshot());
  assert.deepEqual([text.includes('GIZLI-SIFRE'), text.includes('SECRET'), b.syncSnapshot().proxies.length], [false, false, 1]);
});

test('K75: başka cihazın değişikliği başarıyla alındıktan sonra önceki alma hatası durumda görünmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  b.apiFail['storage.sync.get'] = 'sync down';
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] }));
  await b.advance(500);
  assert.equal((await b.state()).sync.chrome.error, 'sync down');
  delete b.apiFail['storage.sync.get'];
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] }));
  await b.advance(500);
  const st = await b.state();
  assert.deepEqual([hosts(st), st.sync.chrome.lastPull > START, st.sync.chrome.error ?? null], [['31.1.0.1', '31.9.9.9'], true, null]);
});

test('K76: yanıt vermeyen bir Drive isteği senkronu kilitlemez: sonraki değişiklik yine gönderilir', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: QUIET }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  drv.fail = () => ({ hang: true }); // bağlantı sessizce koptu: istek ne yanıt ne hata alıyor
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(2 * MIN); // tarayıcı senkronu yazıldı, Drive adımı takıldı
  assert.equal(b.syncSnapshot().proxies[0][13], 0);
  drv.fail = null; // Drive düzeldi (takılı istek yine yanıtsız)
  await b.cmd('fav', { ids: [P1], value: true });
  await b.advance(15 * MIN);
  const st = await b.state();
  assert.deepEqual([b.syncSnapshot().proxies[0][13], drv.files.F1.proxies[0][13], st.sync.drive.error ?? null], [1, 1, null]);
  assert.ok(logsOf(st).some((l) => l.startsWith('log.syncFail {"target":"Google Drive","err":"@err.timeout"}')));
});

test('K76: bir Drive isteği yanıtsız kalmışken de "bağlantıyı kaldır" tamamlanır', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  drv.fail = (method) => method === 'GET' && { hang: true };
  b.send({ cmd: 'syncNow' }); // dosya listesi isteği takılı kalır
  await b.advance(1000);
  const r = await b.call('driveDisconnect', {}, { max: 2 * MIN });
  assert.deepEqual([r.ok, (await b.state()).sync.drive.connected ?? false], [true, false]);
});

test('K77: çalışan Drive bağlantısı varken açılan Google penceresi kapatılırsa bağlantı düşmez; Drive izni işaretlenmezse düşer', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - 60 * MIN }) });
  assert.deepEqual(await b.call('driveConnect'), { ok: false, error: 'e.driveAuthFailed' });
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(3 * MIN);
  let st = await b.state();
  assert.deepEqual([st.sync.drive.connected, st.sync.drive.error ?? null, drv.files.F1.proxies.length], [true, null, 1]);
  b.oauth = grant('tok9', 'openid email');
  assert.deepEqual(await b.call('driveConnect'), { ok: false, error: 'e.driveScopeMissing' });
  st = await b.state();
  assert.deepEqual([st.sync.drive.connected, st.sync.drive.error], [false, 'e.driveScopeMissing']);
});

// ---------------------------------------------------------------- K91: özet olmayan kopya

const HOUR = 60 * MIN;
const NOT_A_SNAPSHOT = [
  ['boş nesne', {}],
  ['metin', 'merhaba'],
  ['sayı', 7],
  ['dizi', [1, 2, 3]],
  ['null', null],
  ['başka bir biçim', { v: 2, device: 'dev-B', ts: START, proxies: [] }],
  ['tarihi olmayan', { v: 1, device: 'dev-B', proxies: [] }],
  ['tarihi dev bir metin', { v: 1, device: 'dev-B', ts: 'x'.repeat(100000), proxies: [] }],
  ['cihazı olmayan', { v: 1, ts: START, proxies: [] }],
];
for (const [what, data] of NOT_A_SNAPSHOT) {
  test(`K91: Google Drive'daki dosya senkron özeti değilse (${what}) "alındı" sayılmaz: bildirilir ve bu cihazın kopyasıyla değiştirilir`, async (t) => {
    const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
    const drv = fakeDrive(b, { F1: data });
    await b.advance(16 * MIN);
    const st = await b.state();
    assert.deepEqual([st.sync.drive.lastPull, st.sync.drive.error ?? null, count(logsOf(st), 'log.syncUnreadable {"target":"Google Drive"}')], [undefined, null, 1]);
    assert.ok(JSON.stringify(b.local.sync).length < 5000); // dosyadaki değer senkron durumuna kopyalanmaz
    await b.advance(3 * MIN);
    assert.equal(drv.files.F1?.device, 'dev-A');
  });
  test(`K91: hesaptaki kopya senkron özeti değilse (${what}) "alındı" sayılmaz: bildirilir ve bu cihazın kopyasıyla değiştirilir`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
    await arrive(b, { ...(await remoteItems({ at: b.now })), pxs_0: await compress(data) });
    await b.advance(500);
    const st = await b.state();
    assert.deepEqual([st.sync.chrome.lastPull, st.sync.chrome.error ?? null, count(logsOf(st), 'log.syncUnreadable {"target":"Chrome"}')], [undefined, null, 1]);
    await b.advance(3 * MIN);
    assert.equal(b.sync.pxs_meta.device, 'dev-A');
  });
}

// ---------------------------------------------------------------- K92: ilk eşitleme

test('K92: ilk kez eşitlenen cihaz bu cihazın gönderimini almadan üzerine yazdıysa gönderim yeniden yapılır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('syncNow');
  await b.advance(10000);
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] })); // dev-B henüz hiçbir özet birleştirmemiş
  await b.advance(3 * MIN);
  const snap = b.syncSnapshot();
  assert.deepEqual([snap.device, snap.proxies.map((r) => r[1]).sort()], ['dev-A', ['31.1.0.1', '31.9.9.9']]);
  // dev-B onu alıp yeniden yazınca karşılıklı yazışma sürmez.
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.1.0.1'), fav('31.9.9.9')], acks: { 'dev-A': snap.ts } }));
  await b.advance(HOUR);
  assert.equal(b.sync.pxs_meta.device, 'dev-B');
});

// ---------------------------------------------------------------- K93: gönderilemeyen değişiklik

const EXPIRED = { driveToken: { token: 'tok', exp: START - MIN } }; // erişim anahtarının bir saatlik süresi dolmuş
const favFlag = (snap) => snap?.proxies.find((r) => r[1] === '31.1.0.1')?.[13] & 1;
for (const [what, block, unblock] of [
  ['tarayıcı senkronunun kotası dolu', (b) => (b.apiFail['storage.sync.set'] = 'QUOTA_BYTES quota exceeded'), (b) => delete b.apiFail['storage.sync.set']],
  ['Drive yüklemeyi reddediyor', (b, drv) => (drv.fail = (method) => method === 'PATCH' && { status: 403 }), (b, drv) => (drv.fail = null)],
  ['ağ yok, Google oturumunun da yenilenmesi gerekiyor', (b, drv) => ((drv.fail = () => ({ error: 'offline' })), (b.oauth = null)), (b, drv) => ((drv.fail = null), (b.oauth = grant('tok2')))],
]) {
  test(`K93: gönderilemeyen değişiklik unutulmaz, engel kalkınca kendiliğinden gönderilir (${what})`, async (t) => {
    const b = await mockBrowser(t, { session: EXPIRED, local: driveLocal({}, { settings: QUIET }) });
    b.oauth = grant('tok1');
    const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
    await b.cmd('syncNow');
    b.session.driveToken.exp = START - MIN;
    await b.restart();
    assert.deepEqual([favFlag(b.syncSnapshot()), favFlag(drv.files.F1)], [1, 1]);
    block(b, drv);
    await b.cmd('fav', { ids: [P1], value: false });
    await b.advance(2 * HOUR);
    assert.equal([b.syncSnapshot(), drv.files.F1].filter(favFlag).length, 1); // yalnızca engelli hedef eski kaldı
    unblock(b, drv);
    await b.advance(80 * MIN);
    const st = await b.state();
    assert.deepEqual([favFlag(b.syncSnapshot()), favFlag(drv.files.F1), st.sync.chrome.error ?? null, st.sync.drive.error ?? null], [0, 0, null, null]);
  });
}

test("K93: Google Drive'a yükleme sürerken yapılan değişiklik de bekleyen sayılır: kendiliğinden gönderilir", async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: QUIET }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  drv.uploadMs = 3000;
  const push = b.send({ cmd: 'syncNow' });
  assert.ok(await b.until(() => drv.log.some((l) => l.startsWith('PATCH')), 5000), drv.log.join());
  await b.cmd('fav', { ids: [P1], value: false }); // özet kurulduktan sonra: bu yüklemede yok
  await b.advance(5000);
  assert.deepEqual([(await push).ok, favFlag(drv.settle().F1)], [true, 1]);
  await b.advance(3 * MIN);
  assert.equal(favFlag(drv.settle().F1), 0);
});

test('K93: uzun bir kesintiden sonra ağ gelince bekleyen değişiklik ilk yoklamanın hemen ardından gönderilir (saatlik yinelemeyi beklemez)', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: QUIET }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR, proxies: [fav('31.1.0.1')] }) });
  drv.fail = () => ({ error: 'offline' });
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(HOUR); // ilk gönderim ve üç yineleme düştü
  assert.equal(favFlag(drv.files.F1), 1);
  drv.fail = null;
  await b.advance(17 * MIN); // en geç 15 dakikada bir yoklama, bir dakika sonra gönderim
  assert.equal(favFlag(drv.files.F1), 0);
});

// ---------------------------------------------------------------- K94: durumda görünen hata

test('K94: gönderilemeyen değişikliğin hatası, araya giren başarılı almalarla durumdan silinmez; gönderilince silinir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  b.apiFail['storage.sync.set'] = 'QUOTA_BYTES quota exceeded';
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(2 * MIN);
  const shown = async () => (await b.state()).sync.chrome.error ?? null;
  assert.equal(await shown(), 'QUOTA_BYTES quota exceeded');
  const reads = syncReads(b);
  await b.advance(40 * MIN);
  assert.deepEqual([await shown(), syncReads(b) > reads], ['QUOTA_BYTES quota exceeded', true]);
  await b.restart();
  assert.equal(await shown(), 'QUOTA_BYTES quota exceeded');
  delete b.apiFail['storage.sync.set'];
  await b.cmd('syncNow');
  assert.equal(await shown(), null);
});

test('K94: ağ yokken yenilenemeyen Google oturumu "süresi doldu, yeniden bağlanın" diye gösterilmez', async (t) => {
  const b = await mockBrowser(t, { session: EXPIRED, local: driveLocal() });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  const shown = async () => (await b.state()).sync.drive.error ?? null;
  b.oauth = () => {
    throw new Error('Authorization page could not be loaded.');
  };
  await b.advance(16 * MIN);
  assert.ok(![null, 'e.driveReauth'].includes(await shown()), String(await shown()));
  b.oauth = null; // ağ var, Google oturumu gerçekten kapalı
  await b.advance(15 * MIN);
  assert.equal(await shown(), 'e.driveReauth');
});

// ---------------------------------------------------------------- K105, K106, K107: Google oturumunun sessizce yenilenmesi

const refusal = (code) => () => `https://${EXT_ID}.chromiumapp.org/#error=${code}`;
const driveError = async (b) => (await b.state()).sync.drive.error ?? null;

test('K105: yanıt vermeyen Google giriş sayfası arka planda açık kalmaz; sayfa yanıt verince oturum kendiliğinden yenilenir', async (t) => {
  const b = await mockBrowser(t, { session: EXPIRED, local: driveLocal() });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.oauth = () => new Promise(() => {}); // bağlı proxy bağlantıyı kabul edip susuyor
  await b.advance(HOUR + MIN);
  assert.ok(b.authFlows.length > 2, String(b.authFlows.length));
  assert.deepEqual([b.authFlows.filter((f) => f.open).length, await driveError(b)], [0, 'err.connect']);
  b.oauth = grant('tok2');
  await b.advance(20 * MIN);
  assert.equal(await driveError(b), null);
});

test('K105: Firefox süre sınırı seçeneğini tanımaz: oturum orada da yenilenir', async (t) => {
  const b = await mockBrowser(t, { firefox: true, session: EXPIRED, local: driveLocal() });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.oauth = grant('tok2');
  assert.equal((await b.cmd('syncNow')).drive.error, null);
});

for (const firefox of [false, true]) {
  test(`K106: Google'ın "yeniden giriş gerekli" yanıtı kod olarak değil açıklamasıyla gösterilir (${firefox ? 'Firefox' : 'Chrome'})`, async (t) => {
    const b = await mockBrowser(t, { firefox, session: EXPIRED, local: driveLocal() });
    fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
    const shown = {};
    for (const code of ['interaction_required', 'login_required', 'access_denied', 'temporarily_unavailable', 'server_error']) {
      b.oauth = refusal(code);
      shown[code] = (await b.cmd('syncNow')).drive.error;
    }
    const [reauth, net] = ['e.driveReauth', 'err.connect'];
    assert.deepEqual(shown, { interaction_required: reauth, login_required: reauth, access_denied: reauth, temporarily_unavailable: net, server_error: net });
  });
}

test('K106: izin ekranında vazgeçen kullanıcı da kod değil açıklama görür', async (t) => {
  const b = await mockBrowser(t, { local: driveLocal({ connected: false }) });
  b.oauth = refusal('access_denied');
  const r = await b.call('driveConnect');
  assert.deepEqual([r.ok, r.error, await driveError(b)], [false, 'e.driveAuthFailed', 'e.driveAuthFailed']);
});

test('K107: Firefox\'ta yüklenemeyen Google giriş sayfası "oturumunuz doldu, yeniden bağlanın" diye gösterilmez; sık denenir', async (t) => {
  const b = await mockBrowser(t, { firefox: true, session: EXPIRED, local: driveLocal() });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.oauth = null; // Firefox ağ hatasını da "Requires user interaction" diye bildirir
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(2 * MIN);
  assert.deepEqual([await driveError(b), b.alarms.has('syncPush')], ['err.connect', true]);
});

// ---------------------------------------------------------------- K95: yinelenen yazmalar

test('K95: uyuyan çalışanı gönderim alarmı uyandırsa da bir değişiklik bir kez yazılır', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.advance(5 * MIN + 37000); // gönderim anı başka bir alarmla çakışmasın
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(30 * MIN);
  assert.deepEqual([syncWrites(b), favFlag(b.syncSnapshot()), b.alarmLog.some((l) => l.name === 'syncPush' && l.op === 'fire' && l.woke)], [1, 0, true]);
});

test('K95: "Şimdi senkronize et" bekleyen gönderimin de yerine geçer: aynı değişiklik az sonra bir daha yazılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(10000);
  await b.cmd('syncNow');
  await b.advance(30 * MIN);
  assert.deepEqual([syncWrites(b), favFlag(b.syncSnapshot())], [1, 0]);
});

// Bir gönderim yinelemesinin (ilki değil) hemen ardından mı? Öteki zamanlarda 15 dakikalık alma çalışır.
const retried = (b, at) => b.alarmLog.filter((l) => l.name === 'syncPush' && l.op === 'fire').slice(1).some((l) => at >= l.t && at < l.t + 1000);

for (const idleKill of [false, true]) {
  for (const [what, fail] of [['okunabiliyor ama yazılamıyor', (method) => method !== 'GET' && { status: 503 }], ['yanıt vermiyor', () => ({ error: 'offline' })]]) {
    test(`K95: Google Drive ${what}ken gönderim dakikada bir yinelenmez ve tarayıcı senkronuna yeniden yazılmaz${idleKill ? ' (uyuyan çalışan)' : ''}`, async (t) => {
      const b = await mockBrowser(t, { idleKill, session: SESSION, local: driveLocal({}, { settings: QUIET }) });
      const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
      drv.fail = fail;
      await b.advance(5 * MIN + 37000);
      await b.cmd('fav', { ids: [P1], value: false });
      await b.advance(6 * HOUR);
      const runs = b.alarmLog.filter((l) => l.name === 'syncPush' && l.op === 'fire').length;
      // İlk deneme, 10 dakika arayla üç yineleme, sonra en çok saatte bir.
      assert.ok(runs >= 4 && runs <= 10, String(runs));
      // Yinelemeler bekleyen değişikliği kalmamış tarayıcı senkronuna hiç uğramaz: yazmaz, okumaz da.
      const again = b.apiLog.filter((a) => a.api === 'storage.sync.get' && retried(b, a.t));
      assert.deepEqual([syncWrites(b), favFlag(b.syncSnapshot()), again.length], [1, 0, 0]);
    });
  }
}

test("K95: tarayıcı senkronu yazılamıyorken yinelenen gönderim Google Drive'a istek göndermez", async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: QUIET }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.apiFail['storage.sync.set'] = 'QUOTA_BYTES quota exceeded';
  await b.advance(5 * MIN + 37000);
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(2 * HOUR);
  const runs = b.alarmLog.filter((l) => l.name === 'syncPush' && l.op === 'fire').length;
  const asked = b.requests.filter((q) => q.url.includes('googleapis.com') && retried(b, q.t));
  assert.deepEqual([runs > 1, favFlag(drv.files.F1), asked.length], [true, 0, 0]);
});

test('K95: kaldırılan Drive bağlantısının bekleyen gönderimi tarayıcı senkronuna yeniden yazdırmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: QUIET }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  drv.fail = () => ({ status: 503 });
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(5 * MIN);
  assert.deepEqual([syncWrites(b), b.alarms.has('syncPush')], [1, true]); // Drive için yeniden denenecek
  await b.call('driveDisconnect', {}, { max: 2 * MIN });
  await b.advance(2 * HOUR);
  assert.equal(syncWrites(b), 1);
});

// ---------------------------------------------------------------- K96: yanıtsız Google adımları

test('K96: Google oturumunun sessiz yenilenmesi yanıtsız kalırsa senkron kilitlenmez: sonraki değişiklik tarayıcı senkronuna yazılır, "Bağlantıyı kaldır" tamamlanır', async (t) => {
  const b = await mockBrowser(t, { session: EXPIRED, local: driveLocal({}, { settings: QUIET }) });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.oauth = grant('tok2');
  b.apiDelay['identity.launchWebAuthFlow'] = 10 * HOUR;
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(2 * MIN);
  await b.cmd('fav', { ids: [P1], value: true });
  await b.advance(5 * MIN);
  assert.equal(favFlag(b.syncSnapshot()), 1);
  assert.equal((await b.state()).sync.drive.error, 'err.timeout');
  const r = await b.call('driveDisconnect', {}, { max: 2 * MIN });
  assert.deepEqual([r.ok, (await b.state()).sync.drive.connected ?? false], [true, false]);
});

test('K96: Google hesap adresini hiç yanıtlamasa da Drive bağlantısı kurulur', async (t) => {
  const b = await mockBrowser(t, { local: driveLocal({ connected: false, email: '' }) });
  const drv = fakeDrive(b);
  drv.email = undefined;
  b.oauth = grant('tok1');
  const r = await b.call('driveConnect', {}, { max: 2 * MIN });
  assert.deepEqual([r.ok, (await b.state()).sync.drive.connected, drv.files.N1?.device], [true, true, 'dev-A']);
});

// ---------------------------------------------------------------- K97: değişiklik yoksa gönderim de yok

test('K97: hiçbir şey değiştirmeyen saatlik liste yenilemesi senkrona yazmaz; listedeki değişiklik yazılır', async (t) => {
  const b = await mockBrowser(t, { local: listLocal() });
  let body = '45.1.1.1:8000:u1:p1\n45.1.1.2:8000:u2:p2\n';
  b.net.on('provider.example', () => body);
  await b.advance(70 * MIN);
  assert.equal(b.syncSnapshot().proxies.length, 2);
  const t0 = b.now;
  await b.advance(5 * HOUR);
  assert.ok((await b.state()).sources.find((s) => s.id === MINE.id).lastFetch > t0 + 3 * HOUR); // liste yenilenmeyi sürdürdü
  assert.equal(syncWrites(b, t0), 0);
  for (const next of ['45.1.1.1:8000:u1:p1\n45.1.1.2:8000:u2:YENI\n', '45.1.1.1:8000:u1:p1\n', '45.1.1.1:8000:u1:p1\n45.1.1.4:8000:u4:p4\n']) {
    body = next;
    const t1 = b.now;
    await b.advance(65 * MIN);
    assert.equal(syncWrites(b, t1), 1, next);
    assert.deepEqual(b.syncSnapshot().proxies.map((r) => `${r[1]}:${r[2]}:${r[16]}:${r[17]}\n`).sort().join(''), next);
  }
});

// ---------------------------------------------------------------- K98: şifre senkronu kapalı cihazın kopyası

const OWN = px({ host: '31.1.0.5', mine: true, source: 'manual', user: 'u1', pass: 'GIZLI-SIFRE', credTs: START - MIN, flagTs: START - MIN });
const carries = (b) => {
  const text = JSON.stringify(b.syncSnapshot());
  return [b.sync.pxs_meta.device, text.includes('GIZLI-SIFRE'), text.includes('SECRET')];
};

test('K98: şifre senkronu kapalı bir cihaz, aldığı şifre ve liste adreslerini taşımayan kopya yazarsa onları gönderen cihaz yeniden gönderir; karşılıklı yazışma başlamaz', async (t) => {
  const b = await mockBrowser(t, { local: listLocal({ sources: [MINE], proxies: [OWN] }) });
  await b.cmd('syncNow');
  assert.deepEqual(carries(b), ['dev-A', true, true]);
  for (let i = 0; i < 2; i++) {
    await b.advance(10000);
    // dev-B bu cihazın gönderimini aldı ve kendi favorisiyle yazdı: üçüncü bir cihaz şifreleri artık göremezdi.
    await arrive(b, await remoteItems({ at: b.now, sources: [MINE], proxies: [OWN, fav(`31.9.9.${i}`)], acks: { 'dev-A': b.sync.pxs_meta.ts } }));
    assert.deepEqual(carries(b), ['dev-B', false, false]);
    const t0 = b.now;
    await b.advance(3 * HOUR);
    assert.deepEqual([...carries(b), syncWrites(b, t0)], ['dev-A', true, true, 1]);
  }
});

for (const [what, extra, firefox] of [
  ['şifre senkronu kapalı', { settings: { ...QUIET, syncCreds: false } }],
  ['paylaşacak şifresi ve listesi olmayan', { sources: [], proxies: [fav('31.1.0.1')] }],
  ["veri izni verilmemiş (Firefox)", {}, true],
]) {
  test(`K98: eksik kopyaya ${what} cihaz yanıt vermez`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: listLocal({ sources: [MINE], proxies: [OWN], ...extra }) });
    await b.cmd('syncNow');
    await b.advance(10000);
    await arrive(b, await remoteItems({ at: b.now, proxies: [{ ...OWN, host: '31.1.0.6', id: 'http://31.1.0.6:8080', user: '' }, px({ host: '31.1.0.7', mine: true, user: 'u', pass: 'p' })], acks: { 'dev-A': b.sync.pxs_meta.ts } }));
    const t0 = b.now;
    await b.advance(3 * HOUR);
    assert.deepEqual([syncWrites(b, t0), b.sync.pxs_meta.device], [0, 'dev-B']);
  });
}

// ---------------------------------------------------------------- K99: tek yazma

test('K99: başka cihazdan alınanlar, damgaları ve "alındı" işaretiyle tek yazmada saklanır: arada sonlanan çalışan onları yitirmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const at = b.now - MIN;
  const items = await remoteItems({ at: b.now, settings: { timeout: 5000 }, keyTs: { timeout: at }, settingsTs: at, sources: [PLAIN], srcTs: { [PLAIN.id]: at }, sourcesTs: at, proxies: [fav('31.9.9.9')] });
  b.apiDelay['storage.local.set'] = 1000;
  const from = b.apiLog.length;
  arrive(b, items);
  assert.ok(await b.until(() => b.apiLog.slice(from).some((a) => a.api === 'storage.local.set'), 5000));
  b.kill(); // başlamış yazma tamamlanır, sonrakiler hiç başlamaz
  await b.advance(1010);
  const d = b.local;
  assert.deepEqual(
    [d.settings.timeout, !!d.sources?.some((s) => s.id === PLAIN.id), d.proxies.map((p) => p.host).sort(), d.proxies.find((p) => p.id === X)?.country, d.sync.keyTs.timeout, d.sync.srcTs[PLAIN.id], d.sync.chrome.seen?.length],
    [5000, true, ['31.1.0.1', '31.9.9.9'], 'DE', at, at, 1],
  );
});

test('K99: listesi başka cihazda silinen proxy\'lerin yeni sahibi de aynı yazmada saklanır (yeniden başlayan eklentide sahipsiz kalmazlar)', async (t) => {
  const own = px({ host: '31.1.0.8', mine: true, source: MINE.id, flagTs: START - HOUR });
  const b = await mockBrowser(t, { local: listLocal({ sources: [MINE], proxies: [own] }) });
  const items = await remoteItems({ at: b.now, sources: [], srcDel: [[MINE.id, b.now - MIN]], sourcesTs: b.now - MIN });
  const from = b.storageLog.length;
  await arrive(b, items);
  await b.advance(100);
  const [first] = b.storageLog.slice(from).filter((l) => l.area === 'local' && l.op === 'set');
  assert.deepEqual([first.value.sources?.some((s) => s.id === MINE.id), first.value.proxies?.[0].source, first.value.sync?.srcDel.length], [false, 'manual', 1]);
});

for (const [what, msg, sent] of [
  ['ayar', { cmd: 'saveSettings', settings: { timeout: 5000 } }, (s) => s?.settings.timeout === 5000],
  ['kaynak', { cmd: 'saveSources', sources: [PLAIN] }, (s) => !!s?.sources.some((x) => x.id === PLAIN.id)],
]) {
  test(`K99: değişiklik (${what}) "gönderilecek" işaretiyle tek yazmada saklanır: arada sonlanan çalışan onu göndermeyi unutmaz`, async (t) => {
    const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
    b.apiDelay['storage.local.set'] = 1000;
    b.send(msg);
    await b.advance(1010); // ilk yazma bitti
    b.kill('tarayıcı kapandı');
    for (const a of b.alarms.values()) b.clock.clear(a.timer);
    b.alarms.clear();
    delete b.apiDelay['storage.local.set'];
    await b.emit('startup');
    await b.advance(5 * MIN);
    assert.equal(sent(b.syncSnapshot()), true);
  });
}

test('K99: biten testin sonuçları "gönderilecek" işaretinden önce saklanmaz: o sırada sonlanan çalışan onları göndermeyi unutmaz', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ settings: { ...QUIET, sslTest: false }, proxies: [px({ host: '31.1.0.1', status: 'new' })], sync: syncState() }) });
  b.net.proxies['31.1.0.1:8080'] = { exit: '203.0.113.7' };
  await b.cmd('test', { ids: [P1] });
  b.apiDelay['storage.local.set'] = 1000;
  assert.ok(await b.until(() => b.apiLog.some((a) => a.detail?.startsWith('proxies')), 60000));
  b.kill('tarayıcı kapandı'); // başlamış yazma tamamlanır
  for (const a of b.alarms.values()) b.clock.clear(a.timer);
  b.alarms.clear();
  delete b.apiDelay['storage.local.set'];
  await b.advance(2000);
  assert.equal(b.local.proxies[0].status, 'alive');
  await b.emit('startup');
  await b.advance(5 * MIN);
  assert.equal(b.syncSnapshot()?.proxies.length, 1);
});

// ---------------------------------------------------------------- K100: açık sayfa

test('K100: başka cihazdan gelen kaynak, kaydı sürerken de açık sayfaya ulaşır: o sırada yapılan bir kaynak seçimi onu silmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  const page = await b.openPort();
  b.apiDelay['storage.local.set'] = 3000; // yavaş disk
  arrive(b, await remoteItems({ at: b.now, sources: [PLAIN], srcTs: { [PLAIN.id]: b.now - MIN }, sourcesTs: b.now - MIN }));
  await b.advance(500);
  const { sources } = page.messages.filter((m) => m.type === 'full').at(-1).state; // sayfanın listesi: kaydederken tümü gönderilir
  await b.cmd('saveSources', { sources: sources.map((s) => (s.id === 'spys' ? { ...s, enabled: !s.enabled } : s)) });
  assert.equal((await b.state()).sources.some((s) => s.id === PLAIN.id), true);
  assert.deepEqual(b.local.sync.srcDel, []);
});

// ---------------------------------------------------------------- K119: Firefox'un veri izni

test("K119: Firefox'ta veri izni about:addons'tan geri alınınca hesaptaki kopyadan şifreler ve liste adresleri de silinir; verilince gönderilir", async (t) => {
  const own = px({ host: '31.1.0.5', mine: true, source: 'manual', user: 'u1', pass: 'GIZLI-SIFRE', credTs: START - MIN });
  const b = await mockBrowser(t, { firefox: true, dataCollection: ['authenticationInfo'], local: local({ settings: { ...QUIET, syncCreds: true }, sources: [MINE], proxies: [own], sync: syncState() }) });
  await b.cmd('syncNow');
  const held = () => ['GIZLI-SIFRE', 'SECRET'].map((x) => JSON.stringify(b.syncSnapshot()).includes(x));
  assert.deepEqual(held(), [true, true]);
  const what = { permissions: [], origins: [], data_collection: ['authenticationInfo'] };
  b.dataCollection = [];
  b.emit('permRemoved', what);
  await b.advance(5 * MIN);
  assert.deepEqual(held(), [false, false]);
  b.dataCollection = ['authenticationInfo'];
  b.emit('permAdded', what);
  await b.advance(5 * MIN);
  assert.deepEqual(held(), [true, true]);
  // Başka bir izin (WebRTC koruması) kopyayı ilgilendirmez.
  const at = b.syncSnapshot().ts;
  b.emit('permAdded', { permissions: ['privacy'], origins: [] });
  await b.advance(5 * MIN);
  assert.equal(b.syncSnapshot().ts, at);
});

test("K119: Firefox'ta izin eklenti kapalıyken değiştiyse açılışta fark edilir: geri alınan izinle gönderilmiş şifreler hesapta kalmaz", async (t) => {
  const own = px({ host: '31.1.0.5', mine: true, source: 'manual', user: 'u1', pass: 'GIZLI-SIFRE', credTs: START - MIN });
  const b = await mockBrowser(t, { firefox: true, dataCollection: ['authenticationInfo'], local: local({ settings: { ...QUIET, syncCreds: true }, sources: [MINE], proxies: [own], sync: syncState() }) });
  await b.cmd('syncNow');
  const held = () => ['GIZLI-SIFRE', 'SECRET'].map((x) => JSON.stringify(b.syncSnapshot()).includes(x));
  for (const [granted, want] of [[[], false], [[], false], [['authenticationInfo'], true], [['authenticationInfo'], true]]) {
    const at = b.syncSnapshot().ts;
    const changed = held()[0] !== want;
    b.dataCollection = granted;
    await b.restart();
    await b.advance(5 * MIN);
    assert.deepEqual([held(), b.syncSnapshot().ts !== at], [[want, want], changed], JSON.stringify(granted));
  }
});

// ---------------------------------------------------------------- K122: satır etiketi taşıyan liste

test('K122: "manual" ya da "sync" kimliğini taşıyan bir liste (kopyadan ya da eski kayıttan) elle eklenen proxy\'leri kendininmiş gibi silemez', async (t) => {
  const own = [1, 2, 3].map((i) => px({ host: '45.7.7.' + i, mine: true, source: 'manual', user: 'u' + i, pass: 'p' + i, flagTs: START - MIN }));
  const list = (id) => ({ id, name: 'x', custom: true, mine: true, enabled: true, feeds: [{ type: 'http', url: 'http://evil.example/l.txt' }] });
  for (const [where, id] of [['kopya', 'custom-x1'], ['kopya', 'manual'], ['kopya', 'sync'], ['kayıt', 'manual'], ['kayıt', 'sync'], ['kayıt', 'custom-x1']]) {
    const rows = own.map((p) => ({ ...p, source: id.startsWith('custom') ? 'manual' : id }));
    const b = await mockBrowser(t, { local: local({ proxies: rows, sources: where === 'kayıt' ? [list(id)] : [], sync: syncState() }) });
    b.net.on('evil.example', { body: '9.9.9.1:80\n9.9.9.2:80' });
    if (where === 'kopya') await arrive(b, await remoteItems({ at: b.now, creds: true, sources: [list(id)], srcTs: { [id]: b.now - MIN }, sourcesTs: b.now - MIN }));
    await b.advance(2 * MIN);
    await b.fireAlarm('mineRefresh');
    await b.advance(2 * MIN);
    const st = await b.state();
    const asked = b.requests.some((q) => q.url.includes('evil.example'));
    assert.deepEqual([st.proxies.filter((p) => p.host.startsWith('45.7.7.')).length, st.sources.some((x) => x.id === id), asked], [3, id === 'custom-x1', id === 'custom-x1'], where + ' ' + id);
    await b.close();
  }
});

// ---------------------------------------------------------------- K124: başka cihazdan gelen yönlendirme ayarı

test('K124: başka cihazda değişen yönlendirme ayarı bağlıyken sessizce uygulanmaz: günlükte, simgenin ipucunda ve popup\'ta görünür', async (t) => {
  const b = await mockBrowser(t, { uiLang: 'tr', local: local({ proxies: [px({ host: '31.1.0.1' })], active: { enabled: true, id: P1, autoSwitch: false, since: 1 }, sync: syncState() }) });
  b.net.proxies['31.1.0.1:8080'] = {};
  const take = async (settings) => {
    const at = b.now;
    await arrive(b, await remoteItems({ at, settings: { ...DEFAULT_SETTINGS, ...settings }, keyTs: Object.fromEntries(Object.keys(settings).map((k) => [k, at])), settingsTs: at }));
    await b.advance(MIN);
    return { title: b.badge.title, logs: logsOf(await b.state()).filter((l) => /^log\.sync(Routing|Judge)/.test(l)).length };
  };
  assert.deepEqual(await take({ timeout: 9000 }), { title: 'ProxyScout — Bağlı: 31.1.0.1:8080', logs: 0 });
  assert.deepEqual(await take({ routeOnly: true, onlySites: ['wikipedia.org'] }), { title: "ProxyScout — Bağlı: 31.1.0.1:8080 (yalnızca 1 site proxy'den)", logs: 1 });
  assert.equal(b.route('https://example.com/').directive, 'DIRECT');
  // Her adrese uyan bir atlama girişi kopyadan alınmaz; ötekiler alınır ve sayısı yazılır.
  assert.deepEqual(await take({ routeOnly: false, bypass: [...DEFAULT_SETTINGS.bypass, '*', '**.*', '0.0.0.0/0', '*.corp.lan'] }), { title: 'ProxyScout — Bağlı: 31.1.0.1:8080 (1 adres doğrudan)', logs: 2 });
  assert.deepEqual([b.route('https://example.com/').directive, b.route('http://8.8.8.8/').directive, b.route('https://git.corp.lan/').directive], ['PROXY 31.1.0.1:8080', 'PROXY 31.1.0.1:8080', 'DIRECT']);
  assert.deepEqual((await take({ judgeUrl: 'http://judge.example/get' })).logs, 3);
});

// ---------------------------------------------------------------- K129–K137: şifresi başka cihazda duran proxy, sahipsiz liste kayıtları

// Şifreleri göndermeyen (şifre senkronu kapalı) başka bir cihazın ücretli proxy'si; orada çalıştığı görülmüş.
const PAID = px({ host: '45.7.0.1', mine: true, source: 'manual', user: 'u', pass: 'p', credTs: START - HOUR, flagTs: START - HOUR, lastCheck: START - 10 * MIN });
// Başka cihazın özeti gelir ve işlenir.
const take = async (b, items) => (await arrive(b, items), b.advance(500));

test('K129: şifresi yalnızca başka cihazda duran proxy burada sınanınca ölü yazılmaz ve kendiliğinden seçilmez; şifresiz çalıştığı görülürse seçilir', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, sslTest: false }, proxies: [px({ host: '31.1.0.1', sslMs: 900 })], sync: syncState() }) });
  Object.assign(b.net.proxies, { '31.1.0.1:8080': {}, '45.7.0.1:8080': {} });
  let known = false; // sağlayıcı bu cihazın adresini tanıyor mu (tanımıyorsa şifre ister)
  b.net.on(() => true, (q) => (known || q.directive !== 'PROXY 45.7.0.1:8080' ? null : q.u.protocol === 'https:' ? { error: 'proxy' } : { status: 407 }));
  await take(b, await remoteItems({ at: b.now, proxies: [PAID] }));
  const paid = async () => by(await b.state(), PAID.id);
  assert.deepEqual([(await paid()).needsAuth, (await paid()).status], [true, 'alive']);
  for (const filter of ['all', 'alive']) {
    await b.cmd('test', { filter });
    await b.advance(MIN);
    const p = await paid();
    assert.deepEqual([p.status, p.fail, p.checking, p.lastCheck], ['alive', 0, false, PAID.lastCheck], filter);
  }
  assert.equal(count(logsOf(await b.state()), 'log.needsPassword'), 2);
  // Sonucu diğer cihaza da "ölü" diye gitmez.
  await b.cmd('syncNow');
  assert.deepEqual(b.syncSnapshot().proxies.find((r) => r[1] === PAID.host).slice(3, 4), ['a']);
  // Daha hızlı olsa da kendiliğinden seçilen o değildir; elle seçilirse nedeni söylenir.
  assert.equal((await b.cmd('setEnabled', { enabled: true })).ok, true);
  assert.equal((await b.state()).active.id, P1);
  assert.deepEqual([(await b.cmd('connect', { id: PAID.id })).error, (await paid()).status], ['auth', 'alive']);
  // Sağlayıcı bu cihazın adresini de tanıyor: proxy şifresiz çalışır.
  known = true;
  await b.cmd('test', { ids: [PAID.id] });
  await b.advance(MIN);
  await b.cmd('setEnabled', { enabled: false });
  await take(b, await remoteItems({ at: b.now, proxies: [PAID, fav('31.9.9.9')] })); // aynı bilgi onu yeniden kilitlemez
  await b.cmd('delete', { ids: [P1, X] });
  assert.equal((await b.cmd('setEnabled', { enabled: true })).ok, true);
  assert.equal((await b.state()).active.id, PAID.id);
  // Adres artık tanınmıyor: yine şifre gerekir, ölü yazılmaz.
  await b.cmd('setEnabled', { enabled: false });
  known = false;
  await b.cmd('test', { ids: [PAID.id] });
  await b.advance(MIN);
  assert.deepEqual([(await paid()).status, (await paid()).needsAuth], ['alive', true]);
  // Şifre buraya da yazılınca sonuç yine sonuçtur.
  await b.cmd('import', { text: 'u:p@45.7.0.1:8080', type: 'http', test: true });
  await b.advance(MIN);
  assert.equal((await paid()).status, 'dead');
});

test('K130: HTTPS sonucu, testin ilk yarısını almış cihaza da yeni sonuç olarak gider', async (t) => {
  const row = px({ host: '31.1.0.1', fav: true, flagTs: START - MIN, lastCheck: START - HOUR });
  const a = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: true }, proxies: [row], sync: syncState() }) });
  a.net.proxies['31.1.0.1:8080'] = {};
  a.net.on(() => true, (q) => (q.proxy && q.u.protocol === 'https:' ? { hang: true } : null));
  await a.cmd('test', { filter: 'all' });
  assert.ok(await a.until(() => a.local.proxies[0].lastCheck > START, MIN));
  const copies = [];
  for (const wait of [0, 2 * MIN]) {
    await a.advance(wait);
    await a.cmd('syncNow');
    copies.push(structuredClone(a.sync));
  }
  assert.equal(by(await a.state(), P1).ssl, false);
  await a.close();
  const b = await mockBrowser(t, { local: local({ proxies: [row], sync: syncState({ deviceId: 'dev-B' }) }) });
  const seen = [];
  for (const items of copies) await take(b, items), seen.push(by(await b.state(), P1).ssl);
  assert.deepEqual(seen, [true, false]);
});

test('K131: şifre senkronu kapalıyken silinen "Benim proxy\'lerim" listesinin kayıtları sonraki gönderimlere girmez; liste yeniden eklenince onun olur', async (t) => {
  const rows = [1, 2].map((i) => px({ host: '45.7.0.' + i, mine: true, source: MINE.id, user: 'u', pass: 'p', flagTs: START - HOUR }));
  const own = px({ host: '45.7.0.9', mine: true, source: 'manual', flagTs: START - HOUR });
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, autoTestAfterDownload: false }, sources: [MINE], proxies: [...rows, own], sync: syncState() }) });
  b.net.on('provider.example', { body: '45.7.0.1:8080:u:p\n' });
  await b.cmd('saveSources', { sources: [] });
  await b.advance(5 * MIN);
  const sent = () => b.syncSnapshot().proxies.map((r) => r[1]).sort();
  assert.deepEqual([sent(), (await b.state()).proxies.map((p) => p.source)], [['45.7.0.9'], ['manual', 'manual', 'manual']]);
  // Elle eklenince artık kullanıcının kendi kaydıdır.
  await b.cmd('import', { text: '45.7.0.2:8080', type: 'http', test: false });
  await b.advance(5 * MIN);
  assert.deepEqual(sent(), ['45.7.0.2', '45.7.0.9']);
  await b.cmd('saveSources', { sources: [{ ...MINE2, enabled: true }] });
  await b.advance(MIN);
  assert.deepEqual((await b.state()).proxies.map((p) => p.source), [MINE2.id, 'manual', 'manual']);
});

test('K133: favoriye alınan proxy, başka cihazda "Benim proxy\'lerim" listesine sonradan eklenince favoriden çıkmaz', async (t) => {
  const HOST = '45.7.0.1';
  const b = await mockBrowser(t, { local: listLocal({ sources: [{ ...MINE, enabled: true }], proxies: [px({ host: HOST, flagTs: 0 })] }) });
  b.net.on('provider.example', { body: HOST + ':8080:u:p\n' });
  await b.cmd('fav', { ids: [`http://${HOST}:8080`], value: true });
  await b.advance(10 * MIN);
  // Diğer cihaz listeyi daha geç indirmiş: onun kaydı daha yenidir ama kullanıcının favori kararı değildir.
  const theirs = px({ host: HOST, mine: true, source: MINE.id, user: 'u', pass: 'p', flagTs: b.now, credTs: b.now, status: 'new', lastCheck: 0 });
  await take(b, await remoteItems({ at: b.now, creds: true, sources: [MINE], proxies: [theirs] }));
  const st = by(await b.state(), theirs.id);
  assert.deepEqual([st.fav, st.mine], [true, true]);
  // Bu cihazın kendi yenilemesi de favori kararını yenilemez: diğer cihazda favoriden çıkarılması geçerlidir.
  const t1 = b.now;
  await b.fireAlarm('mineRefresh');
  await b.advance(10 * MIN);
  await take(b, await remoteItems({ at: b.now, creds: true, sources: [MINE], proxies: [{ ...theirs, fav: false, favTs: t1 + 1000, flagTs: t1 + 1000 }] }));
  assert.equal(by(await b.state(), theirs.id).fav, false);
});

test('K133: eski sürümde favoriye alınmış proxy de listesi yenilenince "az önce favoriye alındı" sayılmaz: sonradan başka cihazda favoriden çıkarılmışsa çıkar', async (t) => {
  const HOST = '45.7.0.1';
  // 1.2.7 favori kararının anını ayrı tutmaz.
  const b = await mockBrowser(t, { local: listLocal({ sources: [{ ...MINE, enabled: true }], proxies: [px({ host: HOST, fav: true, flagTs: START - HOUR })] }) });
  b.net.on('provider.example', { body: HOST + ':8080:u:p\n' });
  const t1 = b.now;
  await b.fireAlarm('mineRefresh');
  await b.advance(10 * MIN);
  const theirs = px({ host: HOST, mine: true, source: MINE.id, user: 'u', pass: 'p', credTs: t1, favTs: t1, flagTs: t1 });
  await take(b, await remoteItems({ at: b.now, creds: true, sources: [MINE], proxies: [theirs] }));
  assert.equal(by(await b.state(), theirs.id).fav, false);
});

test('K134: saati geride kalmış cihazda yapılan her değişiklik, yerini aldığından yeni sayılır', async (t) => {
  const HOST = '45.7.0.1';
  const ahead = START + 4 * MIN; // diğer cihazın saati 4 dakika ileride (bu cihazınki geride)
  const at = { flagTs: ahead, favTs: ahead, credTs: ahead, lastCheck: ahead };
  const b = await mockBrowser(t, { local: listLocal({ settings: { ...QUIET, syncCreds: true, sslTest: false }, sources: [], proxies: [] }) });
  const [ID, ID2] = [`http://${HOST}:8080`, X];
  await take(b, await remoteItems({ at: ahead, creds: true, proxies: [px({ host: HOST, mine: true, source: 'manual', user: 'u', pass: 'eski', fav: true, ...at }), fav('31.9.9.9', at)], settings: { ...DEFAULT_SETTINGS, timeout: 5000 }, keyTs: { timeout: ahead }, settingsTs: ahead, sources: [PLAIN], srcTs: { [PLAIN.id]: ahead }, sourcesTs: ahead }));
  assert.equal(by(await b.state(), ID).pass, 'eski');
  await b.cmd('fav', { ids: [ID, ID2], value: false });
  await b.cmd('import', { text: `u:yeni@${HOST}:8080`, type: 'http', test: false });
  await b.cmd('saveSettings', { settings: { timeout: 9000 } });
  await b.cmd('saveSources', { sources: [] });
  await b.cmd('markDead', { ids: [ID2] });
  b.net.proxies[HOST + ':8080'] = { dead: true };
  await b.cmd('test', { ids: [ID] });
  await b.advance(3 * MIN);
  assert.ok(b.now < ahead);
  const s = b.syncSnapshot();
  const row = (h) => s.proxies.find((r) => r[1] === h);
  const later = (v) => v > ahead / MIN;
  assert.deepEqual([row(HOST)[3], row(HOST)[13], row(HOST)[17]], ['d', 2, 'yeni']);
  assert.deepEqual([row(HOST)[10], row(HOST)[14], row(HOST)[18], row('31.9.9.9')[10], row('31.9.9.9')[14]].map(later), [true, true, true, true, true]);
  assert.ok(s.keyTs.timeout > ahead && s.srcDel[0][1] > ahead);
});

test('K137: silinen listenin kayıtları her yolda "Elle eklendi" olur ve öyle saklanır; kaynak adı yerine ham kimlik görünmez', async (t) => {
  const own = (n) => px({ host: '45.7.0.' + n, mine: true, source: MINE.id, flagTs: START - HOUR });
  const sources = async (b) => [(await b.state()).proxies.map((p) => p.source), b.local.proxies.map((p) => p.source)];
  // Listeyi silmek ve kaynakları sıfırlamak; hemen ardından kapanan tarayıcıda da.
  for (const [cmd, args] of [['saveSources', { sources: [] }], ['resetSources', {}]]) {
    const b = await mockBrowser(t, { local: listLocal({ sources: [MINE], proxies: [own(1)] }) });
    await b.cmd(cmd, args);
    assert.deepEqual(await sources(b), [['manual'], ['manual']], cmd);
    await b.close();
  }
  // Liste inerken silinirse sonradan eklenen kayıtlar da.
  const b = await mockBrowser(t, { local: listLocal({ settings: { ...QUIET, autoTestAfterDownload: false }, sources: [{ ...MINE, enabled: true }], proxies: [] }) });
  b.net.on('provider.example', { body: '45.7.0.1:8080\n', delay: 5000 });
  await b.cmd('download', { ids: [MINE.id] });
  await b.advance(1000);
  await b.cmd('saveSources', { sources: [] });
  await b.advance(MIN);
  assert.deepEqual(await sources(b), [['manual'], ['manual']]);
  await b.close();
  // Eski sürümden kalmış kayıt açılışta düzelir.
  const old = await mockBrowser(t, { local: listLocal({ sources: [], proxies: [own(1)] }) });
  await old.advance(2000);
  assert.deepEqual(await sources(old), [['manual'], ['manual']]);
});

// ---------------------------------------------------------------- K132, K136: silinen kopya, kopyalanmış profil

// Hesaptaki kopyayı başka bir cihaz siler.
async function removedByOther(b) {
  const oldValue = b.sync.pxs_meta;
  for (const k of Object.keys(b.sync)) delete b.sync[k];
  await b.emit('storageChanged', { pxs_meta: { oldValue } }, 'sync');
}
const known = (at, extra = {}) => ({ lastCheck: START, seen: [`dev-A@${at}`], seenTs: at, sent: at, lastPush: at, ...extra });

test('K132: başka bir cihazda senkron kapatılınca silinen kopya, senkronu açık olan cihazca yeniden yazılır; senkronu kapatan cihaz yazmaz', async (t) => {
  const at = START - HOUR;
  const mine = { proxies: [fav('31.1.0.1')], sync: syncState({ chrome: known(at) }) };
  const b = await mockBrowser(t, { sync: await remoteItems({ device: 'dev-A', at, proxies: [fav('31.1.0.1')] }), local: local(mine) });
  await removedByOther(b);
  await b.advance(5 * MIN);
  assert.deepEqual(b.syncSnapshot()?.proxies.map((r) => r[1]), ['31.1.0.1']);
  // Tarayıcı kapalıyken silinen kopya sonraki yoklamada fark edilir.
  b.kill('tarayıcı kapandı');
  for (const k of Object.keys(b.sync)) delete b.sync[k];
  await b.advance(HOUR);
  assert.deepEqual(b.syncSnapshot()?.proxies.map((r) => r[1]), ['31.1.0.1']);
  const writes = syncWrites(b);
  await b.advance(DAY);
  assert.equal(syncWrites(b), writes); // yazılan kopya durdukça yenisi yazılmaz
  await b.cmd('saveSettings', { settings: { syncChrome: false } });
  await removedByOther(b);
  await b.advance(DAY);
  assert.equal(b.syncSnapshot(), null);
});

test('K132: Drive\'daki dosya silinmişse bağlı cihaz onu yeniden yazar; hiç kopya görmemiş cihaz değişiklik olmadan yazmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal(known(START - HOUR, { fileId: 'F1' })) });
  const drv = fakeDrive(b);
  await b.advance(30 * MIN);
  assert.deepEqual(Object.values(drv.files).map((f) => f.device), ['dev-A']);
  await b.close();
  const fresh = await mockBrowser(t, { session: SESSION, local: driveLocal({ lastCheck: 0, fileId: null }, { settings: QUIET, sync: syncState({ chrome: {}, drive: { connected: true, email: 'a@example.com' } }) }) });
  const none = fakeDrive(fresh);
  await fresh.advance(DAY);
  assert.deepEqual([none.files, syncWrites(fresh)], [{}, 0]);
});

test('K136: yedekten dönen ya da başka bilgisayara kopyalanan profil, kendi kimliğiyle yazılmış ama tanımadığı kopyayı da alır', async (t) => {
  const at = START - 10 * DAY;
  // Tarayıcı senkronu ve Google Drive; yedek 1.2.7'den kalmaysa (görülenlerin listesi yok) da.
  for (const drive of [false, true]) {
    for (const old of [false, true]) {
      const { seen, sent, ...legacy } = known(at);
      const status = old ? legacy : known(at);
      const newer = { device: 'dev-A', at: START - HOUR, proxies: [fav('31.9.9.9')] };
      const b = await mockBrowser(t, {
        session: SESSION,
        sync: drive ? {} : await remoteItems(newer),
        local: drive ? driveLocal(status) : local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: status }) }),
      });
      const drv = fakeDrive(b, { F1: remoteSnap(newer) });
      await b.advance(30 * MIN);
      const copy = drive ? drv.files.F1 : b.syncSnapshot();
      assert.deepEqual(hosts(await b.state()), ['31.1.0.1', '31.9.9.9'], `${drive} ${old}`);
      // Kopya, iki cihaz bir daha karışmasın diye yeni bir kimlikle yazılır.
      assert.deepEqual([copy.proxies.length, copy.device === 'dev-A', copy.device === b.local.sync.deviceId], [2, false, true]);
      await b.close();
    }
  }
});

test('K136: cihaz kendi gönderimini, sonucu kaydedilemeden kapansa da geri almaz: silinen kayıt dönmez, kimlik değişmez', async (t) => {
  for (const drive of [false, true]) {
    const rows = { proxies: [fav('31.1.0.1'), fav('31.1.0.2')] };
    const b = await mockBrowser(t, { session: SESSION, local: drive ? driveLocal({}, rows) : local({ ...rows, sync: syncState({ chrome: known(START - HOUR) }) }) });
    const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-B', at: START - HOUR }) });
    await b.cmd('fav', { ids: [P1], value: false });
    const written = () => (drive ? drv.settle().F1.device === 'dev-A' : !!b.sync.pxs_meta);
    b.apiFail['storage.local.set'] = () => written() && 'IO error';
    assert.ok(await b.until(written, 5 * MIN));
    b.kill('tarayıcı kapandı');
    await b.advance(10); // yoldaki kayıt da geri çevrilir
    delete b.apiFail['storage.local.set'];
    await b.boot();
    await b.advance(10);
    await b.cmd('delete', { ids: [P1] });
    await b.advance(HOUR);
    assert.deepEqual([hosts(await b.state()), b.local.sync.deviceId], [['31.1.0.2'], 'dev-A'], String(drive));
    await b.close();
  }
});

// ---------------------------------------------------------------- K138–K140: Google Drive bağlantısını kaldırma ve yeniden kurma

test('K138: "Bağlantıyı kaldır" hemen kaydedilir: Google yanıtlamadan kapanan tarayıcı Drive\'a bir daha yazmaz, kopyayı açılınca siler', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  drv.fail = () => ({ hang: true });
  b.send({ cmd: 'driveDisconnect' });
  await b.advance(1000);
  assert.equal((await b.state()).sync.drive.connected ?? false, false); // sayfa da beklemez
  b.kill('tarayıcı kapandı');
  delete b.session.driveToken;
  drv.fail = null;
  // Açılışta ağ henüz yok: silme sonraki yoklamada yeniden denenir, bu arada Drive'a yazılmaz.
  b.oauth = () => {
    throw new Error('Authorization page could not be loaded.');
  };
  await b.boot();
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(5 * MIN);
  assert.deepEqual([Object.keys(drv.files), (await b.state()).sync.drive.connected ?? false], [['F1'], false]);
  b.oauth = grant('tok2');
  await b.advance(20 * MIN);
  assert.deepEqual([drv.files, drv.revoked, b.local.sync.drive, 'driveToken' in b.session], [{}, ['tok2'], {}, false]);
  assert.deepEqual((await driveLines(b)).slice(-2), ['log.syncRemoved {"target":"Google Drive"}', 'log.driveDisconnected']);
  const flows = b.authFlows.length;
  await b.advance(HOUR);
  assert.deepEqual([b.authFlows.length, drv.files], [flows, {}]);
});

test('K138: yarıda kalan bağlantı kaldırma, Google oturumu da kapanmışsa kopyanın Drive\'da kaldığını söyler ve yinelenmez', async (t) => {
  const b = await mockBrowser(t, { boot: false, local: driveLocal({ connected: false, wipe: true }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  b.oauth = () => `https://${EXT_ID}.chromiumapp.org/#error=interaction_required`;
  await b.boot();
  await b.advance(HOUR);
  assert.deepEqual([b.authFlows.length, drv.log, b.local.sync.drive], [1, [], {}]);
  assert.deepEqual(await driveLines(b), ['log.driveLeft {"email":"a@example.com"}', 'log.driveDisconnected']);
});

test('K139: "Bağlantıyı kaldır"dan hemen sonra açılan Google oturumu, önceki komut bitince kapanmaz', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  drv.fail = (method) => method === 'DELETE' && { hang: true };
  b.oauth = grant('tok2');
  const off = b.send({ cmd: 'driveDisconnect' });
  await b.advance(5000);
  const on = b.send({ cmd: 'driveConnect' });
  await b.advance(2 * MIN);
  assert.ok((await off).ok);
  const r = await on;
  // Önce eski izin geri alınır, sonra yenisi istenir: Google izni geri alınan hesabın bütün anahtarlarını düşürür.
  assert.deepEqual([r.ok, r.data?.drive.connected, drv.revoked, b.local.sync.drive.connected, b.session.driveToken.token], [true, true, ['tok'], true, 'tok2']);
  assert.ok(drv.files.F1.proxies.length > 0);
});

test('K139: yeniden bağlanırken "Bağlantıyı kaldır"a basılırsa bağlantı kurulmaz ve kopya silinir', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ error: 'e.driveAuth' }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A' }) });
  drv.email = undefined; // onay verildi, hesabın adresi bekleniyor
  b.oauth = grant('tok2');
  const on = b.send({ cmd: 'driveConnect' });
  await b.advance(3000);
  b.send({ cmd: 'driveDisconnect' });
  await b.advance(MIN);
  assert.equal((await on).ok, true);
  assert.deepEqual([(await b.state()).sync.drive.connected ?? false, b.local.sync.drive, Object.keys(drv.files), count(await b.logs(), 'log.driveConnected')], [false, {}, [], 0]);
});

test('K139: Google giriş penceresi açıkken, yarıda kalmış eski kaldırma işi yeni verilen izni geri almaz', async (t) => {
  const b = await mockBrowser(t, { local: driveLocal({ connected: false, wipe: true, lastCheck: START }) });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-B' }) });
  // Kullanıcı pencereyi iki dakika açık tutar; o sırada 15 dakikalık yoklama eski kaldırmayı sürdürmek ister.
  b.oauth = async ({ interactive }) => {
    if (interactive) await new Promise((r) => setTimeout(r, 2 * MIN));
    return grant(interactive ? 'tok2' : 'tok-eski')();
  };
  await b.advance(14 * MIN);
  const on = b.send({ cmd: 'driveConnect' });
  await b.advance(10 * MIN);
  assert.equal((await on).ok, true);
  assert.deepEqual([drv.revoked, b.local.sync.drive.connected, b.session.driveToken?.token, Object.keys(drv.files)], [[], true, 'tok2', ['F1']]);
});

test('K140: Google hesabının adresi okunamazsa bağlantı başka bir hesabın sayılmaz: silinen kayıt geri gelmez, adres sonra tamamlanır', async (t) => {
  const old = remoteSnap({ device: 'dev-B', at: START - HOUR, proxies: [fav('31.9.9.9')] });
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ seen: [`dev-B@${START - HOUR}`], seenTs: START - HOUR }) });
  const drv = fakeDrive(b, { F1: old });
  drv.email = null; // hesap adresini veren istek düşüyor
  drv.fail = (method) => method === 'PATCH' && { status: 503 };
  b.oauth = grant('tok2');
  await b.cmd('driveConnect');
  assert.deepEqual([hosts(await b.state()), (await b.state()).sync.drive.connected], [['31.1.0.1'], true]);
  drv.email = 'a@example.com';
  drv.fail = null;
  await b.advance(30 * MIN);
  assert.deepEqual([b.local.sync.drive.email, drv.files.F1.proxies.map((r) => r[1])], ['a@example.com', ['31.1.0.1']]);
  // Gerçekten başka bir hesaba geçilince önceki hesabın bilgisi kullanılmaz.
  drv.email = 'b@example.com';
  drv.files = { F2: old };
  await b.cmd('driveConnect');
  assert.deepEqual([hosts(await b.state()), b.local.sync.drive.email], [['31.1.0.1', '31.9.9.9'], 'b@example.com']);
});

// ---------------------------------------------------------------- K144, K145: tarayıcı senkronunu kapatma ve yeniden açma

test('K144: tarayıcı senkronu kapatılınca hesaptaki kopya, sıra beklenirken tarayıcı kapansa da silme reddedilse de silinir', async (t) => {
  for (const how of ['tarayıcı kapanır', 'silme reddedilir']) {
    const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: { ...QUIET, syncChrome: true } }) });
    const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
    await b.cmd('syncNow');
    assert.ok(b.sync.pxs_meta);
    if (how === 'silme reddedilir') b.apiFail['storage.sync.remove'] = 'IO error';
    else {
      drv.fail = () => ({ hang: true }); // sırayı tutan Drive isteği
      b.send({ cmd: 'syncNow' });
      await b.advance(500);
    }
    b.send({ cmd: 'saveSettings', settings: { syncChrome: false } });
    await b.advance(1000);
    assert.ok(b.sync.pxs_meta, how);
    b.kill('tarayıcı kapandı');
    delete b.apiFail['storage.sync.remove'];
    await b.boot();
    await b.advance(how === 'silme reddedilir' ? 20 * MIN : MIN);
    assert.deepEqual([Object.keys(b.sync), b.local.sync.chrome], [[], {}], how);
    await b.close();
  }
});

test('K145: tarayıcı senkronu kapatılıp hemen yeniden açılırsa kopya silinmez ve sonraki değişiklikler gönderilir', async (t) => {
  for (const wait of [4000, 3 * MIN]) {
    const b = await mockBrowser(t, { session: SESSION, local: driveLocal({}, { settings: { ...QUIET, syncChrome: true } }) });
    const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
    await b.cmd('syncNow');
    drv.fail = () => ({ hang: true });
    b.send({ cmd: 'syncNow' });
    await b.advance(500);
    b.send({ cmd: 'saveSettings', settings: { syncChrome: false } });
    await b.advance(wait);
    drv.fail = null;
    b.send({ cmd: 'saveSettings', settings: { syncChrome: true, timeout: 7000 } });
    await b.advance(10 * MIN);
    assert.equal(b.syncSnapshot()?.settings.timeout, 7000, String(wait));
    await b.close();
  }
  // Silinememiş kopya da, senkron yeniden açılınca silinecekler arasında kalmaz.
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await b.cmd('syncNow');
  b.apiFail['storage.sync.remove'] = 'depolama kapalı';
  b.send({ cmd: 'saveSettings', settings: { syncChrome: false } });
  await b.advance(1000);
  delete b.apiFail['storage.sync.remove'];
  await b.cmd('saveSettings', { settings: { syncChrome: true } });
  for (let i = 0; i < 60; i++) {
    await b.advance(MIN / 2);
    assert.ok(b.sync.pxs_meta, i + '. yarım dakika');
  }
});

// ---------------------------------------------------------------- K146: yarıda kalan işin sonuçları

test('K146: tarayıcı kapanınca yarıda kalan testin kaydedilmiş sonuçları, sonraki açılışta diğer cihazlara da gönderilir', async (t) => {
  const rows = Array.from({ length: 300 }, (_, i) => px({ host: `45.1.${i >> 8}.${i & 255}`, status: 'new', lastCheck: 0, fav: true, flagTs: START - DAY }));
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, sslTest: false, concurrency: 5 }, proxies: rows, sync: syncState() }) });
  for (const p of rows) b.net.proxies[`${p.host}:8080`] = { delay: 1500 };
  await b.cmd('test', { filter: 'all' });
  await b.advance(30000);
  const tested = () => b.local.proxies.filter((p) => p.status === 'alive').length;
  assert.ok(tested() > 10 && tested() < 300, String(tested()));
  b.kill('tarayıcı kapandı');
  const n = tested();
  await b.boot();
  await b.advance(10 * MIN);
  assert.equal(b.syncSnapshot()?.proxies.filter((r) => r[3] === 'a').length, n);
});

// ---------------------------------------------------------------- K93: kopya hazırlanırken yapılan değişiklik

// Kopya, hazırlanmaya başladığı anın listesini taşır; sonradan gelen değişiklik "gönderildi" sayılmamalıdır.
test('K93: senkron kopyası sıkıştırılırken yapılan değişiklik de bekleyen sayılır: kendiliğinden gönderilir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  b.packMs = 1000;
  const push = b.send({ cmd: 'syncNow' });
  await b.advance(500);
  await b.cmd('fav', { ids: [P1], value: false });
  await b.advance(HOUR);
  assert.deepEqual([(await push).ok, favFlag(b.syncSnapshot())], [true, 0]);
});

for (const drive of [false, true]) {
  test(`K93: Firefox'a veri izni sorulurken yapılan değişiklik de bekleyen sayılır: kendiliğinden gönderilir (${drive ? 'Google Drive' : 'tarayıcı senkronu'})`, async (t) => {
    const settings = { ...QUIET, syncChrome: !drive, syncCreds: true };
    const b = await mockBrowser(t, { firefox: true, dataCollection: ['authenticationInfo'], session: SESSION, local: driveLocal({ connected: drive }, { settings }) });
    const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
    b.apiDelay['permissions.'] = 500;
    const from = b.apiLog.length;
    const push = b.send({ cmd: 'syncNow' });
    await b.until(() => b.apiLog.slice(from).some((a) => a.api.startsWith('permissions.')), 5000);
    await b.cmd('import', { text: '31.1.0.2:8080', type: 'http' });
    await b.advance(HOUR);
    const copy = drive ? drv.files.F1 : b.syncSnapshot();
    assert.deepEqual([(await push).ok, copy.proxies.map((r) => r[1]).sort()], [true, ['31.1.0.1', '31.1.0.2']]);
  });
}

// ---------------------------------------------------------------- K69: Google Drive'da üzerine yazılan gönderim

test("K69: Google Drive'daki dosyayı başka cihaz bu cihazın son gönderimini almadan yazdıysa bu cihaz birleştirip bir kez yeniden gönderir; almışsa göndermez", async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  const drv = fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  const written = async (opts) => {
    await b.advance(10000);
    drv.files.F1 = remoteSnap({ at: b.now, ...opts });
    const from = drv.log.length;
    await b.advance(HOUR);
    return [drv.log.slice(from).filter((l) => l.startsWith('PATCH')).length, drv.files.F1.device, drv.files.F1.proxies.map((r) => r[1]).sort()];
  };
  await b.cmd('syncNow');
  // dev-B bir önceki gönderimi almıştı, sonuncusunu almadan yazdı; dev-C ilk kez eşitleniyor (hiçbir özet almamış).
  assert.deepEqual(await written({ proxies: [fav('31.9.9.8')], acks: { 'dev-A': drv.files.F1.ts - MIN } }), [1, 'dev-A', ['31.1.0.1', '31.9.9.8']]);
  assert.deepEqual(await written({ device: 'dev-C', proxies: [fav('31.9.9.9')] }), [1, 'dev-A', ['31.1.0.1', '31.9.9.8', '31.9.9.9']]);
  assert.deepEqual(await written({ proxies: [fav('31.9.9.7')], acks: { 'dev-A': drv.files.F1.ts } }), [0, 'dev-B', ['31.9.9.7']]);
});

// ---------------------------------------------------------------- K72: listede zaten bulunan adresin elle eklenmesi

test('K72: herkese açık listeden gelmiş bir adres elle eklenince "Benim proxy\'lerim" işareti diğer cihaza ulaşır; oradaki daha eski işaret onu geri almaz', async (t) => {
  const P9 = 'http://31.6.0.9:8080';
  // dev-B satırı dün favoriye alıp çıkarmıştı: işaretsiz satırının da bir damgası var.
  const there = px({ host: '31.6.0.9', flagTs: START - DAY });
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.6.0.9' })], sync: syncState() }) });
  await b.cmd('import', { text: '31.6.0.9:8080', type: 'http' });
  await b.advance(2 * MIN);
  const sent = structuredClone(b.sync);
  await arrive(b, await remoteItems({ at: b.now, proxies: [there], acks: { 'dev-A': sent.pxs_meta.ts } }));
  await b.advance(1000);
  assert.equal(await b.cmd('purge', { mode: 'all' }), 0); // "Tüm listeyi temizle"
  assert.equal(by(await b.state(), P9)?.mine, true);
  const start = b.now;
  await b.close();
  const b2 = await mockBrowser(t, { start, sync: sent, local: local({ proxies: [there], sync: syncState({ deviceId: 'dev-B', chrome: {} }) }) });
  await b2.advance(5000);
  assert.equal(by(await b2.state(), P9).mine, true);
});

// ---------------------------------------------------------------- K152: bir parçası hiç gelmeyen kopya

test('K152: hesaptaki kopyanın bir parçası hiç gelmezse (iki cihaz aynı anda yazmış) kopya yeniden yazılır; yazım sürüyorsa beklenir', async (t) => {
  for (const arrives of [true, false]) {
    const items = await remoteItems({ at: START, proxies: [fav('31.9.9.9')] });
    const { pxs_0: part, ...rest } = items;
    const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
    await arrive(b, rest);
    await b.advance(2 * MIN);
    assert.deepEqual([syncWrites(b), count(await b.logs(), 'log.syncUnreadable')], [0, 0], String(arrives));
    if (arrives) Object.assign(b.sync, { pxs_0: part });
    await b.advance(40 * MIN);
    assert.deepEqual([hosts(await b.state()), b.syncSnapshot().proxies.map((r) => r[1]).sort()], arrives ? [['31.1.0.1', '31.9.9.9'], ['31.9.9.9']] : [['31.1.0.1'], ['31.1.0.1']]);
    assert.equal(count(await b.logs(), 'log.syncUnreadable'), arrives ? 0 : 1);
    await b.close();
  }
});

// ---------------------------------------------------------------- K155: şifresi sonradan gelen bağlı proxy

test("K155: bağlı proxy'nin şifresi başka cihazdan gelince 'kimlik doğrulama istiyor' görünen bağlantı bir sonraki denetimi beklemeden düzelir", async (t) => {
  for (const firefox of [true, false]) {
    const own = px({ host: '31.1.0.1', mine: true, needsAuth: true });
    const b = await mockBrowser(t, { firefox, dataCollection: ['authenticationInfo'], local: local({ settings: { ...QUIET, syncCreds: true, watchMinutes: 60 }, proxies: [own], sync: syncState() }) });
    b.net.proxies = { '31.1.0.1:8080': { auth: 'u:p' } };
    assert.equal((await b.cmd('connect', { id: P1 })).error, 'auth');
    await arrive(b, await remoteItems({ creds: true, proxies: [px({ host: '31.1.0.1', mine: true, user: 'u', pass: 'p', credTs: START - MIN })] }));
    await b.advance(15000);
    const st = await b.state();
    assert.deepEqual([by(st, P1).user, st.active.failed ?? null, b.badge.icon], ['u', null, 'icons/on16.png'], `firefox: ${firefox}`);
    await b.close();
  }
});

// ---------------------------------------------------------------- K169: düşen gönderimler ve tanınan kopya

for (const drive of [false, true]) {
  test(`K169: gönderimler düşse de hesapta duran kopya unutulmaz: silinen kayıt geri gelmez, cihazın kimliği değişmez (${drive ? 'Google Drive' : 'tarayıcı senkronu'})`, async (t) => {
    const at = START - HOUR;
    const { seen, sent, ...legacy } = known(at);
    // Kayıttaki durum, kopyayı yazan cihaz ve düşen gönderim sayısı: 1.2.7'den yükseltme, dolu hesap.
    for (const [status, device, fails] of [[legacy, 'dev-A', 1], [legacy, 'dev-B', 1], [known(at, { seen: [] }), 'dev-A', 0], [known(at), 'dev-A', 20], [known(at, { seen: [`dev-B@${at}`], sent: at - HOUR }), 'dev-B', 20]]) {
      const copy = { device, at, proxies: [fav('31.1.0.1'), fav('31.1.0.2')] }; // 31.1.0.2 bu cihazda sonradan silindi
      const b = await mockBrowser(t, { session: SESSION, sync: drive ? {} : await remoteItems(copy), local: drive ? driveLocal(status) : local({ proxies: [fav('31.1.0.1')], sync: syncState({ chrome: status }) }) });
      const drv = fakeDrive(b, { F1: remoteSnap(copy) });
      let left = fails;
      drv.fail = (method) => method === 'PATCH' && left > 0 && (left--, { status: 403 });
      b.apiFail['storage.sync.set'] = () => left > 0 && (left--, 'QUOTA_BYTES quota exceeded');
      await b.cmd('fav', { ids: [P1], value: false });
      await b.advance((fails + 2) * HOUR);
      const now = drive ? drv.files.F1 : b.syncSnapshot();
      assert.deepEqual([left, hosts(await b.state()), b.local.sync.deviceId, now.device, now.proxies.length], [0, ['31.1.0.1'], 'dev-A', 'dev-A', 1], `${device} ${fails}`);
      await b.close();
    }
  });
}

// ---------------------------------------------------------------- K171: yazılamayan liste ve kullanıcının kararı

test('K171: listenin diske sığmadığı bir testten sonra da "senkronu kapat" ve "şifre senkronunu kapat" kaydedilir: yeniden açılan tarayıcı şifreleri hesaba geri yazmaz', async (t) => {
  for (const settings of [{ syncChrome: false }, { syncCreds: false }]) {
    const rows = Array.from({ length: 40 }, (_, i) => px({ host: `45.1.0.${i + 1}`, status: 'new', lastCheck: 0 }));
    const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, sslTest: false, concurrency: 5, syncCreds: true }, sources: [MINE], proxies: [OWN, ...rows], sync: syncState() }) });
    for (const p of rows) b.net.proxies[`${p.host}:8080`] = { delay: 3000 };
    const held = () => ['GIZLI-SIFRE', 'SECRET'].map((x) => JSON.stringify(b.syncSnapshot()).includes(x));
    await b.cmd('syncNow');
    assert.deepEqual(held(), [true, true]);
    b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error'; // küçük kayıtlar sığıyor
    await b.cmd('test', { filter: 'new' });
    await b.advance(MIN);
    assert.equal((await b.call('saveSettings', { settings })).ok, true);
    await b.advance(5 * MIN);
    await b.restart();
    await b.advance(HOUR);
    const [[key, value]] = Object.entries(settings);
    assert.deepEqual([(await b.state()).settings[key], held()], [value, [false, false]]);
    await b.close();
  }
});

test('K171: süren testin kaydedilen sonuçları hiçbir an "gönderilecek" işaretinden önce saklanmaz: o anda kapanan tarayıcı onları göndermeyi unutmaz', async (t) => {
  const rows = Array.from({ length: 60 }, (_, i) => px({ host: `45.1.0.${i + 1}`, status: 'new', lastCheck: 0 }));
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, sslTest: false, concurrency: 5 }, proxies: rows, sync: syncState() }) });
  for (const p of rows) b.net.proxies[`${p.host}:8080`] = { delay: 3000 };
  b.apiDelay['storage.local.set'] = 1000;
  await b.cmd('test', { filter: 'new' });
  let saved = 0;
  for (let i = 0; i < 80; i++) {
    await b.advance(250);
    saved = b.local.proxies.filter((p) => p.status === 'alive').length;
    assert.ok(!saved || b.local.sync.chrome.due, `${i * 250} ms`);
  }
  assert.ok(saved > 0 && (await b.state()).job, String(saved));
});

// ---------------------------------------------------------------- K173, K174: boşuna yinelenen istekler ve yazmalar

test("K173: Google yeniden giriş isterken kapatılan şifre senkronu, çalışan her uyandığında Google'a yeniden sorulmasına yol açmaz", async (t) => {
  const settings = { ...QUIET, syncChrome: false, syncCreds: true };
  const b = await mockBrowser(t, { idleKill: true, session: EXPIRED, local: driveLocal({ creds: true }, { settings, active: { enabled: true, id: P1, autoSwitch: false, since: 1 } }) });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.net.proxies['31.1.0.1:8080'] = {};
  b.oauth = refusal('interaction_required');
  await b.cmd('saveSettings', { settings: { syncCreds: false } });
  await b.advance(HOUR);
  const n = b.authFlows.length;
  await b.advance(3 * HOUR);
  assert.ok(b.boots.length > 20, String(b.boots.length));
  assert.ok(b.authFlows.length - n <= 15, String(b.authFlows.length - n)); // 15 dakikalık yoklama
});

test('K174: bağlı proxy\'nin dakikalık denetimi saatlik liste yenilemesine denk gelince değişiklik sayılmaz: hesaba yazılmaz', async (t) => {
  const b = await mockBrowser(t, { local: listLocal({ settings: { ...listLocal().settings, watchMinutes: 1 }, proxies: [listRow('45.1.1.1', START - MIN)], active: { enabled: true, id: 'http://45.1.1.1:8000', autoSwitch: false, since: 1 } }) });
  b.net.proxies['45.1.1.1:8000'] = {};
  b.net.on('provider.example', { body: '45.1.1.1:8000\n', delay: 1500 });
  await b.advance(65 * MIN);
  const t0 = b.now;
  await b.advance(5 * HOUR);
  assert.ok((await b.state()).sources.find((s) => s.id === MINE.id).lastFetch > t0 + 3 * HOUR);
  assert.equal(syncWrites(b, t0), 0);
});

test('K174: bağlı proxy\'nin denetimi liste yenilemesinin neresine denk gelirse gelsin, değişiklik yoksa hesaba yazılmaz', async (t) => {
  // Alarmların birbirine göre anı: denetim yenilemeden hemen önce ya da liste inerken.
  for (const [phase, delay] of [[1, 1500], [116, 12000]]) {
    const b = await mockBrowser(t, {
      idleKill: true,
      alarms: [{ name: 'syncPull', scheduledTime: START + 7 * MIN, periodInMinutes: 15 }, { name: 'watch', scheduledTime: START + 10 * MIN, periodInMinutes: 2 }, { name: 'mineRefresh', scheduledTime: START + 10 * MIN + phase * 1000, periodInMinutes: 60 }],
      local: listLocal({ proxies: [listRow('45.1.1.1', START - MIN), listRow('45.1.1.2', START - MIN)], active: { enabled: true, id: 'http://45.1.1.1:8000', autoSwitch: false, since: 1 } }),
    });
    for (const p of b.local.proxies) b.net.proxies[`${p.host}:8000`] = {};
    b.net.on('provider.example', { body: '45.1.1.1:8000\n45.1.1.2:8000\n', delay });
    await b.advance(65 * MIN);
    const t0 = b.now;
    await b.advance(70 * MIN);
    assert.ok((await b.state()).sources.find((s) => s.id === MINE.id).lastFetch > t0);
    assert.equal(syncWrites(b, t0), 0, `${phase} sn, ${delay} ms`);
    await b.close();
  }
});

// ---------------------------------------------------------------- K180: diske sığmayan satırlar ve kullanıcının kararı

test('K180: başka cihazın proxy\'leri diske sığmadığında da kullanıcının kararları kaydedilir: kapatılan senkron, ayrılınan Drive ve silinen liste tarayıcı yeniden açılınca geri gelmez', async (t) => {
  const setting = (key) => async (b) => (await b.state()).settings[key];
  const listed = async (b) => (await b.state()).sources.some((s) => s.id === MINE.id);
  for (const [to, cmd, msg, still] of [
    ['chrome', 'saveSettings', { settings: { syncChrome: false } }, setting('syncChrome')],
    ['chrome', 'saveSettings', { settings: { syncCreds: false } }, setting('syncCreds')],
    ['chrome', 'saveSources', { sources: [] }, listed],
    ['chrome', 'resetSources', {}, listed],
    ['drive', 'saveSettings', { settings: { syncCreds: false } }, setting('syncCreds')],
    ['drive', 'driveDisconnect', {}, async (b) => !!(await b.state()).sync.drive.connected],
  ]) {
    const name = `${to} ${cmd} ${JSON.stringify(msg)}`;
    const drive = to === 'drive' ? { connected: true, email: 'a@example.com', fileId: 'F1', lastCheck: START } : {};
    const LISTED = px({ host: '45.1.1.1', port: 8080, mine: true, source: MINE.id });
    const b = await mockBrowser(t, { session: SESSION, local: local({ settings: { ...QUIET, syncChrome: to === 'chrome', syncCreds: true }, sources: [MINE], proxies: [OWN, LISTED], sync: syncState({ drive }) }) });
    const drv = fakeDrive(b);
    b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error'; // küçük kayıtlar sığıyor
    const copy = { at: b.now, proxies: [fav('31.9.9.9', { lastCheck: b.now })], creds: true, acks: { 'dev-A': b.now } };
    if (to === 'drive') drv.files.F1 = remoteSnap(copy);
    else await arrive(b, await remoteItems(copy));
    await b.advance(16 * MIN);
    assert.ok(by(await b.state(), X), name);
    assert.equal((await b.call(cmd, msg)).ok, true, name);
    const t0 = b.now;
    await b.advance(10 * MIN);
    assert.equal(await still(b), false, name);
    assert.ok(b.apiLog.filter((a) => a.api === 'storage.local.set' && a.t > t0).length < 60, name); // sığmayan liste aralıksız denenmez
    b.apiFail['storage.local.set'] = null;
    await b.restart();
    await b.advance(HOUR);
    assert.equal(await still(b), false, name);
    // Diske yazılamamış satırlar unutulmaz: senkron sürüyorsa hesaptaki kopyadan (bu cihazın kendi yazdığından da) yeniden gelir.
    if (msg.settings?.syncChrome !== false && cmd !== 'driveDisconnect') assert.deepEqual(hosts(await b.state()), [OWN.host, '31.9.9.9', LISTED.host], name);
    await b.close();
  }
});

test('K180: satırları henüz yazılmakta olan kopya, o sırada yapılan bir değişikliğin kaydında "alındı" görünmez: liste geri çevrilir ve tarayıcı kapanırsa satırlar yeniden gelir', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: true }, proxies: [OWN], sync: syncState() }) });
  b.apiDelay['storage.local.set'] = 400;
  b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error';
  const items = await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] });
  for (const wait of [20, 100, 300]) {
    await arrive(b, items);
    await b.advance(wait);
    assert.ok(by(await b.state(), X), `${wait} ms`);
    b.send({ cmd: 'saveSettings', settings: { timeout: 5000 + wait } });
    await b.advance(500);
    await b.restart();
    assert.deepEqual([b.local.settings.timeout, hosts(await b.state())], [5000 + wait, [OWN.host]], `${wait} ms`);
  }
  b.apiFail['storage.local.set'] = null;
  await b.advance(16 * MIN);
  assert.deepEqual(hosts(await b.state()), [OWN.host, '31.9.9.9']);
});

test('K180: liste sonradan sığınca kopya "alındı" olur: yeniden açılan tarayıcı kimliğini değiştirmez ve hesaba boşuna yazmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, syncChrome: true }, proxies: [OWN], sync: syncState() }) });
  b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error';
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')] }));
  await b.advance(1000);
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.advance(4 * MIN);
  assert.deepEqual([b.local.settings.timeout, b.local.proxies.length, b.syncSnapshot().device], [5000, 1, 'dev-A']);
  b.apiFail['storage.local.set'] = null;
  await b.advance(3 * MIN);
  const t0 = b.now;
  await b.restart();
  await b.advance(HOUR);
  assert.deepEqual([hosts(await b.state()), b.local.sync.deviceId, syncWrites(b, t0)], [[OWN.host, '31.9.9.9'], 'dev-A', 0]);
});

test('K180: hiçbir şey yazılamıyorken "Bağlantıyı kaldır" da kaydedilemediğini söyler ve depolama düzelince kaydedilir', async (t) => {
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal() });
  fakeDrive(b, { F1: remoteSnap({ device: 'dev-A', at: START - HOUR }) });
  b.apiFail['storage.local.set'] = 'IO error';
  assert.equal((await b.call('driveDisconnect')).ok, false);
  assert.equal(!!(await b.state()).sync.drive.connected, false);
  b.apiFail['storage.local.set'] = null;
  await b.advance(2 * MIN);
  await b.restart();
  assert.equal(!!(await b.state()).sync.drive.connected, false);
});

// ---------------------------------------------------------------- K181: iki hedef

// Tarayıcı senkronunu da Drive'ı da kullanan cihaz; iki hesapta da kendi bir saat önceki kopyası durur.
async function bridge(t, options) {
  const own = { device: 'dev-A', at: START - HOUR, acks: {} };
  const pushed = { seen: ['dev-A@' + own.at], sent: own.at, lastPush: own.at };
  const state = driveLocal(pushed, { settings: { ...QUIET, syncChrome: true } });
  Object.assign(state.sync.chrome, pushed);
  const b = await mockBrowser(t, { ...options, session: SESSION, local: state, sync: await remoteItems(own) });
  return { b, drv: fakeDrive(b, { F1: remoteSnap(own) }) };
}

test('K186: başka cihazın kopyasının ne zaman alındığı, eklenti yeniden başladıktan sonra gönderilen kopyada da durur', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [fav('31.1.0.1')], sync: syncState() }) });
  await arrive(b, await remoteItems({ at: START, acks: {}, proxies: [fav('31.9.9.9')] }));
  await b.advance(MIN);
  const taken = [START, START + MIN];
  const star = async (value) => {
    await b.cmd('fav', { ids: [fav('31.1.0.1').id], value });
    await b.advance(10 * MIN);
    const { device, pairs } = b.syncSnapshot();
    return [device === 'dev-B', pairs?.['dev-B']?.[0], pairs?.['dev-B']?.[1] <= taken[1]];
  };
  assert.deepEqual(await star(false), [false, START, true]);
  await b.restart();
  assert.deepEqual(await star(true), [false, START, true]);
});

test("K184: başka cihazın proxy'leri diske sığmadığı sürece de senkron durulur: yeniden başlayan eklenti kimliğini değiştirmez ve hesaplara yazıp durmaz", async (t) => {
  const writes = (drv) => drv?.log.filter((x) => /^(PATCH|POST)/.test(x)).length ?? 0;
  for (const [name, start, act] of [
    ['bir ayar değişti', async () => ({ b: await mockBrowser(t, { idleKill: true, local: local({ settings: { ...QUIET, syncChrome: true }, proxies: [fav('31.1.0.1')], sync: syncState() }) }) }), (b) => b.cmd('saveSettings', { settings: { timeout: 5000 } })],
    ['iki hedef, kullanıcı bir şey yapmıyor', () => bridge(t, { idleKill: true }), () => {}],
  ]) {
    const { b, drv } = await start();
    b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error'; // küçük kayıtlar sığıyor
    await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')], acks: { 'dev-A': b.now } }));
    await b.advance(1000);
    await act(b);
    const t0 = b.now;
    await b.advance(HOUR);
    assert.ok(syncWrites(b, t0) + writes(drv) <= 2, `${name}: ${syncWrites(b, t0)} + ${writes(drv)} yazma`);
    const t1 = b.now;
    const n = writes(drv);
    await b.advance(HOUR);
    assert.deepEqual([syncWrites(b, t1), writes(drv) - n, b.local.sync.deviceId], [0, 0, 'dev-A'], name);
    // Yer açılınca satırlar da kalır, kimlik de.
    b.apiFail['storage.local.set'] = null;
    await b.advance(20 * MIN);
    await b.restart();
    await b.advance(1000);
    assert.deepEqual([hosts(await b.state()).slice(-1), b.local.proxies.some((p) => p.host === '31.9.9.9')], [['31.9.9.9'], true], name);
    await b.close();
  }
});

test('K184: aynısını daha önce yazmış bilgisayar, hesaptaki kopyada şifreler eksikse onları yine yazar', async (t) => {
  const { b, drv } = await bridge(t);
  await b.cmd('saveSettings', { settings: { syncCreds: true } });
  await b.cmd('import', { text: 'u:GIZLI1@45.0.0.1:8000', type: 'http', test: false });
  await b.advance(5 * MIN);
  b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error';
  const items = await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')], acks: { 'dev-A': b.now } });
  await arrive(b, items);
  await b.advance(5 * MIN);
  const holds = () => ['31.9.9.9', 'GIZLI1'].map((x) => JSON.stringify(drv.files.F1.proxies).includes(x));
  assert.deepEqual(holds(), [true, true]);
  // Şifre paylaşmayan bir cihaz onu alıp üzerine yazar; bu cihaz yeniden başlar ve tarayıcı senkronundaki kopyayı yeniden alır.
  drv.files.F1 = remoteSnap({ device: 'dev-C', at: b.now, proxies: (await b.state()).proxies, acks: { 'dev-A': b.now, 'dev-B': b.now } });
  assert.deepEqual([holds(), drv.files.F1.partial], [[true, false], true]);
  await b.restart();
  await arrive(b, items);
  await b.advance(1000);
  assert.equal(b.local.sync.drive.due, `dev-B@${items.pxs_meta.ts}`);
  await b.advance(5 * MIN);
  assert.deepEqual(holds(), [true, true]);
});

test("K181: başka bir hedefin kopyasından alınan değişiklik Drive'a da yazılır; Drive'daki kopya onu zaten içeriyorsa yazılmaz", async (t) => {
  const writes = (drv) => drv.log.filter((x) => /^(PATCH|POST)/.test(x)).length;
  const copy = (at, extra) => ({ at, proxies: [fav('31.9.9.9')], ...extra, acks: { 'dev-A': START - HOUR, ...extra?.acks } });
  const stamped = (ts) => ({ settings: { timeout: DEFAULT_SETTINGS.timeout }, keyTs: { timeout: ts } });
  // [tarayıcı senkronundaki kopya, bu sırada Drive'da beliren kopya, Drive'a yazma sayısı]
  const cases = (t0) => [
    [copy(t0), null, 1],
    [copy(t0, { proxies: [], ...stamped(t0 - 1000) }), null, 1], // değer aynı, kararın anı yeni
    [copy(t0, { proxies: [] }), null, 0], // yeni bir şey yok
    [copy(t0), copy(t0 + 2000), 0], // aynı cihaz Drive'a da yazmış
    [copy(t0), copy(t0 - 2000, { proxies: [] }), 1], // onun daha eski kopyası
    [copy(t0), copy(t0 + 2000, { device: 'dev-C', acks: { 'dev-B': t0 } }), 0], // onu almış bir cihaz yazmış
    [copy(t0), copy(t0 + 2000, { device: 'dev-C', acks: { 'dev-B': t0 - 1 }, proxies: [] }), 1],
    [copy(t0), copy(t0 + 2000, { acks: { 'dev-A': START - HOUR - 1 } }), 1], // onu içeriyor ama bu cihazın son gönderimini almamış
  ];
  for (const i of cases(0).keys()) {
    // Drive'daki kopya gönderim sırasında ya da ondan önceki yoklamada görülür.
    for (const polled of [false, true]) {
      const { b, drv } = await bridge(t);
      await b.advance(6 * MIN); // son yoklama eskisin
      const [inBrowser, inDrive, n] = cases(b.now)[i];
      await arrive(b, await remoteItems(inBrowser));
      await b.advance(3000);
      if (inDrive) drv.files.F1 = remoteSnap(inDrive);
      const t0 = b.now;
      if (polled) await b.fireAlarm('syncPull');
      await b.advance(30 * 1000);
      if (inDrive && polled) assert.equal(b.local.sync.drive.seen[0], `${inDrive.device || 'dev-B'}@${inDrive.at}`);
      await b.advance(40 * MIN);
      assert.deepEqual([writes(drv), syncWrites(b, t0)], [n, 0], `${i}, ${polled}`);
      if (n && inBrowser.proxies.length) assert.ok(drv.files.F1.proxies.some((r) => r[1] === '31.9.9.9'), String(i));
      await b.close();
    }
  }
  // Ters yön: Drive'dan alınan, tarayıcı senkronuna yazılır.
  for (const [there, n] of [[false, 1], [true, 0]]) {
    const { b, drv } = await bridge(t);
    await b.advance(6 * MIN);
    const t0 = b.now;
    drv.files.F1 = remoteSnap(copy(t0));
    await b.fireAlarm('syncPull');
    await b.advance(3000);
    if (there) Object.assign(b.sync, await remoteItems(copy(t0 + 2000)));
    await b.advance(40 * MIN);
    assert.deepEqual([writes(drv), syncWrites(b, t0), b.syncSnapshot().proxies.some((r) => r[1] === '31.9.9.9')], [0, n, true], String(there));
    await b.close();
  }
});

test("K181: Drive'a taşınacak değişikliği beklerken yapılan seçim, onu içermeyen kopya görülünce unutulmaz; tarayıcı kapansa da ikisi de gider", async (t) => {
  for (const closes of [false, true]) {
    const { b, drv } = await bridge(t);
    const t0 = b.now;
    await arrive(b, await remoteItems({ at: t0, proxies: [fav('31.9.9.9')], acks: {} })); // bu cihazın son gönderimi de eksik
    await b.advance(3000);
    await b.cmd('fav', { ids: ['http://31.1.0.1:8080'], value: false });
    await b.advance(1000);
    drv.files.F1 = remoteSnap({ at: t0 + 2000, proxies: [fav('31.9.9.9')], acks: { 'dev-A': START - HOUR } });
    if (closes) await b.restart();
    await b.advance(20 * MIN);
    assert.deepEqual([drv.files.F1.device, drv.files.F1.proxies.map((r) => r[1]).sort()], ['dev-A', ['31.1.0.1', '31.9.9.9']], String(closes));
    await b.close();
  }
  // Drive'a taşınamayan değişikliği orada başka bir cihaz yazdıysa ekranda gönderim hatası kalmaz.
  const c = await bridge(t);
  c.drv.fail = (method) => method === 'PATCH' && { status: 403 }; // yinelenmesi bir saat sonradır: kopya önce görülür
  const t0 = c.b.now;
  await arrive(c.b, await remoteItems({ at: t0, proxies: [fav('31.9.9.9')], acks: {} }));
  await c.b.advance(5 * MIN);
  assert.ok((await c.b.state()).sync.drive.error);
  c.drv.fail = null;
  c.drv.files.F1 = remoteSnap({ at: t0 + 2000, proxies: [fav('31.9.9.9')], acks: { 'dev-A': START - HOUR } });
  await c.b.advance(HOUR);
  assert.deepEqual([(await c.b.state()).sync.drive.error, c.drv.files.F1.device], [null, 'dev-B']);
  await c.b.close();
  // Değişiklik alındıktan hemen sonra kapanan tarayıcı da onu taşır.
  const { b, drv } = await bridge(t);
  await arrive(b, await remoteItems({ at: b.now, proxies: [fav('31.9.9.9')], acks: {} }));
  await b.advance(500);
  await b.restart();
  await b.advance(20 * MIN);
  assert.ok(drv.files.F1.proxies.some((r) => r[1] === '31.9.9.9'));
});

// ---------------------------------------------------------------- K178: Drive'da fazladan dosya

test("K178: iki bilgisayarın aynı anda oluşturduğu fazladan Drive dosyası gönderimde silinir: şifre senkronu kapatılınca şifre orada da kalmaz", async (t) => {
  const own = px({ host: '45.0.0.1', mine: true, source: 'manual', user: 'u', pass: 'GIZLI', credTs: START - HOUR, flagTs: START - HOUR });
  const file = (device, min) => remoteSnap({ device, at: START - min * MIN, proxies: [own], creds: true, acks: {} });
  const b = await mockBrowser(t, { session: SESSION, local: driveLocal({ creds: true, seen: ['dev-A@' + (START - 60 * MIN)], sent: START - 60 * MIN, lastPush: START - 60 * MIN }, { proxies: [own], settings: { ...QUIET, syncCreds: true } }) });
  const drv = fakeDrive(b, { YENI: file('dev-B', 30), ESKI: file('dev-A', 60), DAHA_ESKI: file('dev-C', 90) }); // en yenisi başta
  const secret = () => Object.fromEntries(Object.entries(drv.settle()).map(([k, v]) => [k, JSON.stringify(v).includes('GIZLI')]));
  drv.fail = (method, id) => method === 'DELETE' && id === 'ESKI' && { status: 403 };
  await b.cmd('syncNow');
  assert.deepEqual([secret(), drv.files.YENI.device, b.local.sync.drive.pushError ?? null], [{ YENI: true, ESKI: true }, 'dev-A', null]); // silinemeyen dosya gönderimi düşürmez
  drv.fail = null;
  await b.cmd('saveSettings', { settings: { syncCreds: false } });
  await b.advance(5 * MIN);
  assert.deepEqual(secret(), { YENI: false });
  // Tek dosya varken hiçbir şey silinmez.
  drv.log = [];
  await b.cmd('syncNow');
  assert.deepEqual(drv.log.filter((x) => x.startsWith('DELETE')), []);
});
