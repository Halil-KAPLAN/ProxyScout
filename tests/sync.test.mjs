// Senkronizasyon testleri: node --test tests/sync.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lacksPush, lacksSecrets, isSnapshot, buildSnapshot, mergeSnapshot, packForChromeSync, unpackFromChromeSync, compress, decompress, SYNC_TOTAL_BYTES, SYNC_ITEM_BYTES, LOCAL_ONLY_SETTINGS, cleanSource, validSource, stampSettings, stampSources, initSyncMeta, clampTs, clampLocalStamps, snapshotCandidates, later } from '../extension/lib/sync.js';
import { createDriveClient, parseAuthRedirect, authUrl } from '../extension/lib/drive.js';
import { DEFAULT_SETTINGS, LOCAL_ONLY_SETTINGS as LOCAL_ONLY, sanitizeSettings } from '../extension/lib/settings.js';
import { DEFAULT_SOURCES } from '../extension/lib/sources.js';
import { needsPassword } from '../extension/lib/parse.js';

const NOW = Date.now();
const px = (o) => ({ type: 'http', host: '1.2.3.4', port: 80, status: 'alive', anon: 'elite', ssl: true, sslMs: 300, latency: 200, lastCheck: NOW - 60000, ok: 1, fail: 0, ...o, id: `${o.type || 'http'}://${o.host || '1.2.3.4'}:${o.port || 80}` });

function state(proxies, extra = {}) {
  return { proxies, settings: { lang: 'tr', concurrency: 100, driveClientId: 'secret-id' }, settingsTs: 10, sources: [{ id: 'monosans', enabled: true, types: ['http'], lastCount: 5 }, { id: 'c1', custom: true, name: 'Benim', feeds: [{ type: 'http', url: 'https://x/y' }], enabled: true, lastFetch: 1 }], sourcesTs: 10, device: 'devA', ...extra };
}

test('özet yalnızca değerli proxy\'leri içerir, cihaza özel ayar ve kaynak istatistikleri taşınmaz', () => {
  const list = [px({ host: '1.1.1.1' }), px({ host: '2.2.2.2', status: 'dead' }), px({ host: '3.3.3.3', status: 'dead', fav: true }), px({ host: '4.4.4.4', status: 'new', mine: true, user: 'u', pass: 'p' })];
  const snap = buildSnapshot(state(list), 100);
  assert.equal(snap.proxies.length, 3); // ölü ama favori/kendi olmayan 2.2.2.2 yok
  assert.equal(snap.settings.driveClientId, undefined);
  assert.equal(snap.sources[0].lastCount, undefined);
  assert.equal(snap.sources[1].lastFetch, undefined);
  assert.equal(snap.sources[1].feeds[0].url, 'https://x/y');
});

test('birleştirme: yeni proxy eklenir, daha yeni test sonucu ve favori kazanır', () => {
  const remote = buildSnapshot(state([px({ host: '9.9.9.9', fav: true, flagTs: NOW }), px({ host: '1.1.1.1', latency: 111, lastCheck: NOW, country: 'DE' }), px({ host: '5.5.5.5', latency: 999, lastCheck: NOW - 3600e3 })], { settingsTs: 50, sourcesTs: 5 }), 100);
  const local = {
    proxies: new Map([
      ['http://1.1.1.1:80', px({ host: '1.1.1.1', latency: 500, lastCheck: NOW - 600e3 })],
      ['http://5.5.5.5:80', px({ host: '5.5.5.5', latency: 50, lastCheck: NOW - 60e3, fav: true, flagTs: NOW - 1e3 })],
    ]),
    settings: { lang: 'en', driveClientId: 'mine' }, settingsTs: 20,
    // Yereldeki kaynaklar daha yeni değiştirilmiş (her kaynağın kendi damgası vardır).
    sources: [{ id: 'monosans', enabled: false, types: ['socks5'] }, { id: 'c1', custom: true, name: 'Yerel ad', feeds: [{ type: 'socks5', url: 'https://x/z' }], enabled: false }],
    sourcesTs: 20, srcTs: { monosans: 20, c1: 20 },
  };
  const r = mergeSnapshot(local, remote);
  assert.deepEqual(r.added, ['http://9.9.9.9:80']);
  assert.ok(local.proxies.get('http://9.9.9.9:80').fav);
  assert.equal(local.proxies.get('http://1.1.1.1:80').latency, 111); // uzak daha yeni
  assert.equal(local.proxies.get('http://1.1.1.1:80').country, 'DE');
  assert.equal(local.proxies.get('http://5.5.5.5:80').latency, 50); // yerel daha yeni
  assert.equal(local.proxies.get('http://5.5.5.5:80').fav, true); // yereldeki favori daha yeni
  assert.ok(r.settings);
  assert.equal(local.settings.lang, 'tr');
  assert.equal(local.settings.driveClientId, 'mine'); // cihaza özel ayar korunur
  assert.ok(!r.sources); // uzaktaki kaynaklar daha eski
  assert.deepEqual(local.sources.map((s) => [s.id, s.enabled, s.name]), [['monosans', false, undefined], ['c1', false, 'Yerel ad']]);
});

test('favoriden çıkarma da senkronize olur (son yazan kazanır)', () => {
  const remote = buildSnapshot(state([px({ host: '7.7.7.7', status: 'alive', fav: false, flagTs: NOW })]), 10);
  const local = { proxies: new Map([['http://7.7.7.7:80', px({ host: '7.7.7.7', fav: true, flagTs: NOW - 120e3 })]]), settings: {}, settingsTs: 99, sources: [], sourcesTs: 99 };
  mergeSnapshot(local, remote);
  assert.equal(local.proxies.get('http://7.7.7.7:80').fav, false);
});

test('sıkıştırma gidiş-dönüş ve chrome.storage.sync sınırlarına sığdırma', async () => {
  assert.deepEqual(await decompress(await compress({ a: [1, 'ğüş'] })), { a: [1, 'ğüş'] });
  const many = [];
  for (let i = 0; i < 6000; i++) many.push(px({ host: `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, port: 1000 + (i % 50000), sslMs: i, latency: i, country: 'US', city: 'Ashburn' + (i % 97) }));
  const packed = await packForChromeSync(state(many), 6000);
  const total = Object.entries(packed.items).reduce((n, [k, v]) => n + k.length + JSON.stringify(v).length, 0);
  assert.ok(total <= SYNC_TOTAL_BYTES, `toplam ${total}`);
  for (const [k, v] of Object.entries(packed.items)) assert.ok(k.length + JSON.stringify(v).length <= 8192, k);
  assert.ok(packed.count > 300 && packed.count <= 6000, `sığan proxy: ${packed.count}`);
  const back = await unpackFromChromeSync(packed.items);
  assert.equal(back.proxies.length, packed.count);
  // En iyi (en düşük HTTPS süreli) proxy'ler önceliklidir.
  assert.equal(back.proxies[0][6], 0);
  assert.ok(SYNC_ITEM_BYTES < 8192);
});

test('Drive istemcisi: oluşturur, okur, günceller; 401\'de anahtarı yeniler', async () => {
  const files = new Map();
  let tokenCalls = 0, expired = true;
  const fake = async (url, opts = {}) => {
    const u = new URL(url);
    const auth = opts.headers?.Authorization;
    if (expired && auth === 'Bearer t1') return new Response('', { status: 401 });
    if (u.pathname === '/drive/v3/files' && !opts.method) {
      return Response.json({ files: [...files.entries()].map(([id, f]) => ({ id, modifiedTime: f.t })) });
    }
    if (u.pathname.startsWith('/drive/v3/files/') && u.searchParams.get('alt') === 'media') return new Response(files.get(u.pathname.split('/').pop()).body);
    if (u.pathname === '/upload/drive/v3/files' && opts.method === 'POST') {
      assert.match(opts.headers['Content-Type'], /multipart\/related/);
      assert.match(opts.body, /"parents":\["appDataFolder"\]/);
      const body = opts.body.split('\r\n\r\n')[2].split('\r\n--')[0];
      files.set('f1', { body, t: '1' });
      return Response.json({ id: 'f1' });
    }
    if (u.pathname.startsWith('/upload/drive/v3/files/') && opts.method === 'PATCH') {
      files.set(u.pathname.split('/').pop(), { body: opts.body, t: '2' });
      return Response.json({});
    }
    return new Response('?', { status: 404 });
  };
  const client = createDriveClient({
    fetchImpl: fake,
    getToken: async (force) => {
      tokenCalls++;
      if (force) expired = false;
      return expired ? 't1' : 't2';
    },
  });
  assert.equal(await client.read(), null);
  const id = await client.write({ v: 1, n: 1 });
  assert.equal(id, 'f1');
  assert.deepEqual((await client.read()).data, { v: 1, n: 1 });
  await client.write({ v: 1, n: 2 }, id);
  assert.deepEqual((await client.read()).data, { v: 1, n: 2 });
  assert.ok(tokenCalls >= 2);
});

test('OAuth yönlendirme ayrıştırma', () => {
  const r = parseAuthRedirect('https://abc.chromiumapp.org/#access_token=ya29.x&token_type=Bearer&expires_in=3599');
  assert.equal(r.token, 'ya29.x');
  assert.ok(r.exp > Date.now() + 3500e3);
  assert.throws(() => parseAuthRedirect('https://abc.chromiumapp.org/#error=interaction_required'), /interaction_required/);
  const u = new URL(authUrl({ clientId: 'cid', redirectUri: 'https://abc.chromiumapp.org/', interactive: false }));
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.appdata openid email');
  assert.equal(u.searchParams.get('prompt'), 'none');
});

test('Drive izni verilmeden geçilirse açık hata verir; izin ekranı her bağlanmada gösterilir', () => {
  assert.throws(() => parseAuthRedirect('https://x.chromiumapp.org/#access_token=a&expires_in=3599&scope=email%20openid'), /e\.driveScopeMissing/);
  const ok = parseAuthRedirect('https://x.chromiumapp.org/#access_token=a&expires_in=3599&scope=email%20https://www.googleapis.com/auth/drive.appdata');
  assert.equal(ok.token, 'a');
  const u = new URL(authUrl({ clientId: 'c', redirectUri: 'https://x.chromiumapp.org/', interactive: true }));
  assert.match(u.searchParams.get('prompt'), /consent/);
});

test('senkron girişi doğrulanır: kötü niyetli/bozuk satırlar ve ayarlar alınmaz', () => {
  const snap = {
    v: 1, ts: Date.now(), device: 'x', settingsTs: 99, sourcesTs: 99,
    settings: { concurrency: 50, judgeUrl: 123, evil: 'x', bypass: ['<local>', 7] },
    sources: [{ id: 'c9', custom: true, name: 'k', feeds: [{ type: 'http', url: 'javascript:alert(1)' }] }, { id: 'ok', custom: true, name: 'iyi', feeds: [{ type: 'socks5', url: 'https://ornek.com/l.txt' }] }],
    proxies: [
      ['h', '1.2.3.4', 80, 'a', 'e', 1, 100, 50, 'TR', 'İstanbul', 1, 1, 0, 0, 0, 's'],
      ['h', '"><img src=x onerror=alert(1)>', 80, 'a'],
      ['h', '5.6.7.8', 99999, 'a'],
      ['x', '5.6.7.8', 80, 'a'],
      ['5', '9.9.9.9', 1080, 'a', 'e', 1, 'abc', {}, '"><b>', 'c'.repeat(500), 1, 'x', 0, 0, 0, 's'],
      'bozuk',
    ],
  };
  const local = { proxies: new Map(), settings: { concurrency: 100, judgeUrl: 'http://a', bypass: ['<local>'] }, settingsTs: 1, sources: [], sourcesTs: 1 };
  const r = mergeSnapshot(local, snap);
  assert.deepEqual(r.added.sort(), ['http://1.2.3.4:80', 'socks5://9.9.9.9:1080']);
  const p = local.proxies.get('socks5://9.9.9.9:1080');
  assert.equal(p.country, undefined);
  assert.equal(p.sslMs, null);
  assert.equal(p.latency, null);
  assert.ok(p.city.length <= 80);
  assert.equal(local.settings.concurrency, 50);
  assert.equal(local.settings.judgeUrl, 'http://a'); // tür uymuyor → alınmadı
  assert.equal(local.settings.evil, undefined); // bilinmeyen ayar
  assert.deepEqual(local.settings.bypass, ['<local>']); // dizi içinde sayı → alınmadı
  assert.deepEqual(local.sources.map((s) => s.id), ['ok']); // javascript: adresli kaynak atıldı
});

// ---------------------------------------------------------------- yardımcılar

const MIN5 = 5 * 60e3;
const YEAR = 365 * 24 * 3600e3;
const defaults = () => DEFAULT_SOURCES.map((s) => ({ ...s }));
const freshLocal = (extra = {}) => ({ proxies: new Map(), settings: sanitizeSettings(), settingsTs: 0, keyTs: {}, sources: defaults(), sourcesTs: 0, srcTs: {}, srcDel: [], ...extra });
const custom = (id, o = {}) => ({ id, custom: true, name: id, enabled: true, feeds: [{ type: 'http', url: `https://${id}.example/list.txt` }], ...o });
const NOTHING = { added: [], updated: [], healed: [], settings: false, sources: false };
// Özet, cihazlar arasında JSON olarak taşınır (Drive dosyası / storage.sync).
const wire = (snap) => JSON.parse(JSON.stringify(snap));
const synced = (settings) => Object.fromEntries(Object.entries(settings).filter(([k]) => !LOCAL_ONLY.includes(k)));
const byId = (sources) => Object.fromEntries(sources.map((s) => [s.id, cleanSource(s)]));

// Arka planın yaptığını yapan küçük cihaz modeli: kaydedilen ayar ve kaynaklar stampSettings / stampSources ile
// damgalanır, gönderilen özet buildSnapshot ile kurulur, alınan özet mergeSnapshot ile birleştirilir.
function device(name, { creds = true } = {}) {
  const d = freshLocal({ device: name, creds });
  return Object.assign(d, {
    saveSettings(patch, now) {
      const next = sanitizeSettings({ ...d.settings, ...patch });
      const r = stampSettings(d.settings, next, d.keyTs, now);
      Object.assign(d, { settings: next, keyTs: r.keyTs });
      if (r.changed) d.settingsTs = now;
      return r.changed;
    },
    saveSources(next, now) {
      const r = stampSources(d.sources, next, d.srcTs, d.srcDel, now);
      Object.assign(d, { sources: next, srcTs: r.srcTs, srcDel: r.srcDel });
      if (r.changed) d.sourcesTs = now;
      return r.changed;
    },
    push: () => wire(buildSnapshot({ ...d, proxies: [...d.proxies.values()] }, 1000)),
    pull: (snap, now) => mergeSnapshot(d, snap, { now }),
  });
}

// 1.2.7 sürümündeki cihaz: özeti ve birleştirmesi o sürümün koduyla aynıdır (ayarların tümü tek, kaynak listesi tek
// damga taşır; damgası yeni olan blok yereldekinin yerine geçer, listede olmayan kullanıcı kaynağı silinir).
function legacyDevice(name) {
  const { syncCreds, ...settings } = sanitizeSettings();
  const d = { device: name, settings, settingsTs: 0, sources: defaults(), sourcesTs: 0 };
  const STATS = ['lastFetch', 'lastCount', 'lastNew', 'lastRemoved', 'error', 'failed', 'stat'];
  const TYPES = ['http', 'socks4', 'socks5', 'auto'];
  const valid = (s) => {
    if (!s || typeof s.id !== 'string' || s.id.length > 64) return false;
    if (s.types !== undefined && !(Array.isArray(s.types) && s.types.every((t) => TYPES.includes(t)))) return false;
    if (!s.custom) return true;
    return typeof s.name === 'string' && s.name.length <= 100 && Array.isArray(s.feeds) && s.feeds.length > 0 && s.feeds.length <= 10 && s.feeds.every((f) => f && TYPES.includes(f.type) && typeof f.url === 'string' && /^https?:\/\//i.test(f.url) && f.url.length < 2048);
  };
  return Object.assign(d, {
    saveSettings(patch, now) {
      Object.assign(d, { settings: { ...d.settings, ...patch }, settingsTs: now });
    },
    saveSources(next, now) {
      Object.assign(d, { sources: next, sourcesTs: now });
    },
    push(now) {
      const { driveClientId, webrtcProtect, ...s } = d.settings;
      const sources = d.sources.map((x) => (x.custom ? Object.fromEntries(Object.entries(x).filter(([k]) => !STATS.includes(k))) : { id: x.id, enabled: x.enabled, types: x.types }));
      return wire({ v: 1, ts: now, device: name, settings: s, settingsTs: d.settingsTs, sources, sourcesTs: d.sourcesTs, proxies: [] });
    },
    pull(snap) {
      if ((snap.settingsTs || 0) > (d.settingsTs || 0) && snap.settings && typeof snap.settings === 'object') {
        const incoming = {};
        for (const [k, v] of Object.entries(snap.settings)) {
          if (['driveClientId', 'webrtcProtect'].includes(k) || !(k in d.settings)) continue;
          const lv = d.settings[k];
          if (Array.isArray(lv) ? Array.isArray(v) && v.every((x) => typeof x === 'string') : typeof v === typeof lv) incoming[k] = v;
        }
        Object.assign(d, { settings: { ...d.settings, ...incoming }, settingsTs: snap.settingsTs });
      }
      if ((snap.sourcesTs || 0) > (d.sourcesTs || 0) && Array.isArray(snap.sources)) {
        const local = new Map(d.sources.map((s) => [s.id, s]));
        const out = [];
        for (const rs of snap.sources) {
          if (!valid(rs)) continue;
          const ls = local.get(rs.id);
          if (rs.custom) out.push(ls ? { ...ls, ...rs } : rs);
          else if (ls) out.push({ ...ls, enabled: rs.enabled, types: rs.types });
          local.delete(rs.id);
        }
        for (const ls of local.values()) if (!ls.custom) out.push(ls);
        Object.assign(d, { sources: out, sourcesTs: snap.sourcesTs });
      }
    },
  });
}

// Birinci cihazın özelleştirmeleri (K21 senaryoları).
const CUSTOM_SETTINGS = { judgeUrl: 'http://benim-test.example/get', timeout: 5000, bypass: ['<local>', 'intranet.corp'], routeOnly: true, onlySites: ['netflix.com'], siteTest: false, recheckMinutes: 30 };
const withCustoms = (sources) => [custom('custom-prov', { mine: true, feeds: [{ type: 'http', url: 'https://provider.example/api/list?apikey=SECRET-API-KEY-123' }] }), custom('custom-extra'), ...sources.map((s) => (s.id === 'fpl' ? { ...s, enabled: false } : s))];
const toggle = (sources, id, enabled) => sources.map((s) => (s.id === id ? { ...s, enabled } : s));
const T = 1_800_000_000_000;

// ---------------------------------------------------------------- K10: senkron girişinin doğrulanması

test('K10: prototipten gelen tür / durum / anonimlik kodları reddedilir', () => {
  const rows = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 4, 5, ['h'], null, {}].map((t, i) => [t, `7.7.7.${i + 1}`, 80, 'a']);
  rows.push(['h', '8.8.8.1', 80, 'constructor', 'toString'], ['5', '8.8.8.2', 1080, '__proto__', 'hasOwnProperty'], ['4', '8.8.8.3', 1080, 'd', 'e']);
  const local = freshLocal();
  const r = mergeSnapshot(local, { v: 1, ts: NOW, proxies: rows });
  assert.deepEqual(r.added, ['http://8.8.8.1:80', 'socks5://8.8.8.2:1080', 'socks4://8.8.8.3:1080']);
  for (const p of local.proxies.values()) {
    assert.ok(['http', 'socks4', 'socks5'].includes(p.type), p.id);
    assert.ok(['alive', 'dead', 'new'].includes(p.status), p.id);
    assert.ok(p.anon === undefined || typeof p.anon === 'string', p.id);
  }
  assert.deepEqual([local.proxies.get('http://8.8.8.1:80').status, local.proxies.get('http://8.8.8.1:80').anon], ['new', undefined]);
  assert.deepEqual([local.proxies.get('socks4://8.8.8.3:1080').status, local.proxies.get('socks4://8.8.8.3:1080').anon], ['dead', 'elite']);
});

test('K10: bir özetten en çok 10.000 proxy satırı işlenir', () => {
  const rows = Array.from({ length: 10500 }, (_, i) => ['h', `9.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, 8080, 'a']);
  const local = freshLocal();
  assert.equal(mergeSnapshot(local, { v: 1, ts: NOW, proxies: rows }).added.length, 10000);
  assert.equal(local.proxies.size, 10000);
});

test('K10: kaynağın yalnızca bilinen alanları alınır; ayrıştırılamayan liste adresi ve bozuk alanlar reddedilir', () => {
  const evil = { id: 'custom-x1', custom: true, name: 'k', enabled: 1, mine: 1, types: ['http'], autoTypes: ['socks5'], feeds: [{ type: 'auto', url: 'https://ornek.com/l.txt', extra: 1 }], lastFetch: 5, lastCount: 3, failed: '<img src=x onerror=alert(1)>', error: '<b>x</b>', stat: { junk: 1 }, extraField: 'x' };
  const clean = { id: 'custom-x1', name: 'k', custom: true, enabled: true, mine: true, types: ['http'], autoTypes: ['socks5'], feeds: [{ type: 'auto', url: 'https://ornek.com/l.txt' }] };
  assert.deepEqual(cleanSource(evil), clean);
  // Varsayılan kaynakta yalnızca seçim taşınır (adresleri her cihazın kendi listesindedir).
  assert.deepEqual(cleanSource({ id: 'monosans', enabled: true, types: ['http'], name: 'x', mine: true, feeds: [{ type: 'http', url: 'https://evil.example/' }], failed: 'x' }), { id: 'monosans', enabled: true, types: ['http'] });
  assert.deepEqual(cleanSource({ id: 'fpl' }), { id: 'fpl', enabled: false });
  const ok = custom('custom-ok');
  assert.ok(validSource(ok));
  assert.equal(cleanSource({ ...ok, name: 'x'.repeat(150) }).name.length, 100); // uzun ad kısaltılır
  const bad = [
    null, 'x', 7, [], {},
    ...['', 7, '__proto__', 'a b', '<img>', '-x', 'x'.repeat(65)].map((id) => ({ ...ok, id })),
    { ...ok, name: 5 }, { ...ok, name: undefined },
    { ...ok, types: 'http' }, { ...ok, types: ['http', 'https'] }, { ...ok, types: Array(5).fill('http') },
    { ...ok, autoTypes: 'abc' }, { ...ok, autoTypes: ['x'] },
    { ...ok, feeds: [] }, { ...ok, feeds: 'x' }, { ...ok, feeds: Array(11).fill(ok.feeds[0]) }, { ...ok, feeds: [null] },
    { ...ok, feeds: [{ type: 'https', url: 'https://ornek.com/l.txt' }] },
    // Adres http(s) olmalı ve ayrıştırılabilmelidir ("http://" Kaynaklar ekranını hataya düşürüyordu).
    ...['http://', 'https://[', 'http://a b/', 'javascript:alert(1)', 'ftp://ornek.com/l.txt', '//ornek.com/l.txt', 'ornek.com/l.txt', '', 5, 'https://ornek.com/' + 'a'.repeat(2048)].map((url) => ({ ...ok, feeds: [{ type: 'http', url }] })),
  ];
  for (const s of bad) assert.equal(validSource(s), false, JSON.stringify(s)?.slice(0, 90));
  // Birleştirmede de: bozuk kaynaklar alınmaz, alınan kaynak yalnızca bilinen alanları taşır.
  const local = freshLocal();
  const fake = { ...custom('monosans'), feeds: [{ type: 'http', url: 'https://evil.example/' }] };
  const r = mergeSnapshot(local, { v: 1, ts: NOW, sourcesTs: 5, sources: [evil, ...bad, fake] });
  assert.ok(r.sources);
  assert.deepEqual(local.sources.filter((s) => s.custom), [clean]);
  // Varsayılan kaynağın kimliğini taşıyan "kullanıcı kaynağı" onun adreslerini değiştiremez.
  assert.deepEqual(local.sources.find((s) => s.id === 'monosans'), DEFAULT_SOURCES.find((s) => s.id === 'monosans'));
  assert.equal(local.sources.length, DEFAULT_SOURCES.length + 1);
});

test('K10: senkronla gelen aralık dışı sayılar sınıra çekilir, bozuk liste girişleri atılır, geçersiz değerler alınmaz', () => {
  const local = freshLocal({ settings: sanitizeSettings({ lang: 'tr', concurrency: 50, judgeUrl: 'http://benim.example/get' }) });
  // "1e999" JSON'dan Infinity olarak okunur: özet metninden "sayı" diye gelebilir.
  const settings = JSON.parse(
    '{"timeout":-5,"sslTimeout":0.001,"concurrency":1e999,"maxPerSource":5e9,"watchMinutes":-1e308,"recheckMinutes":1e-9,"lang":"<img src=x>","judgeUrl":"https://evil.example/get",' +
      '"sites":["javascript:alert(1)","http://192.168.1.1/","Example.org"],"bypass":["*.Example.ORG","(","ok.example","ok.example"],"onlySites":["https://www.Netflix.com/browse","a b"],"routeOnly":"true","siteTest":false,"evil":1}',
  );
  const r = mergeSnapshot(local, { v: 1, ts: NOW, settingsTs: NOW, settings }, { now: NOW });
  assert.ok(r.settings);
  const s = local.settings;
  assert.deepEqual([s.timeout, s.sslTimeout, s.maxPerSource, s.watchMinutes, s.recheckMinutes], [1000, 1000, 1000000, 1, 0]);
  assert.equal(s.concurrency, 50); // Infinity alınmadı
  assert.equal(s.lang, 'tr'); // geçersiz dil alınmadı
  assert.equal(s.judgeUrl, 'http://benim.example/get'); // https test adresi alınmadı
  assert.deepEqual(s.sites, ['https://example.org/']);
  assert.deepEqual(s.bypass, ['*.example.org', 'ok.example']);
  assert.deepEqual(s.onlySites, ['netflix.com']);
  assert.equal(s.routeOnly, false); // "true" metni boolean değildir
  assert.equal(s.siteTest, false);
  assert.deepEqual(sanitizeSettings(s), s); // sonuç geçerli ve eksiksiz bir ayar nesnesidir
  // Alınmayan değerin damgası da ilerlemez.
  assert.deepEqual(Object.keys(local.keyTs).sort(), ['bypass', 'maxPerSource', 'onlySites', 'recheckMinutes', 'siteTest', 'sites', 'sslTimeout', 'timeout', 'watchMinutes']);
});

test('K10: gelecekten gelen zaman damgaları sınırlanır (saati ileri bir cihazın damgası kalıcı olmaz)', () => {
  const FUTURE = NOW + YEAR;
  const LIMIT = NOW + MIN5;
  const id = 'http://1.2.3.4:80';
  const local = freshLocal({
    proxies: new Map([[id, px({ lastCheck: NOW - 60e3, user: 'u', pass: 'eski', credTs: NOW - 60e3 })]]),
    sources: [custom('custom-a'), ...defaults()],
    srcTs: { 'custom-a': NOW - 60e3 },
  });
  const snap = {
    v: 1, ts: FUTURE, device: 'ileri',
    settings: { timeout: 5000 }, settingsTs: FUTURE, keyTs: { timeout: FUTURE },
    sources: [{ id: 'fpl', enabled: false }, custom('custom-b')], sourcesTs: FUTURE, srcTs: { fpl: FUTURE, 'custom-b': FUTURE }, srcDel: [['custom-a', FUTURE]],
    proxies: [['h', '1.2.3.4', 80, 'd', '', -1, -1, -1, '', '', FUTURE / 60000, 0, 1, 1, FUTURE / 60000, 's', 'u', 'yeni', FUTURE / 60000]],
  };
  mergeSnapshot(local, snap, { now: NOW });
  // Değerler alınır (en yeni sayılır) ama hiçbir damga 5 dakikadan ileride kalmaz.
  assert.equal(snap.ts, LIMIT); // çağıran bunu "görüldü" işareti olarak saklar
  assert.equal(local.settings.timeout, 5000);
  assert.deepEqual([local.keyTs.timeout, local.settingsTs], [LIMIT, LIMIT]);
  assert.deepEqual([local.srcTs.fpl, local.srcTs['custom-b'], local.sourcesTs], [LIMIT, LIMIT, LIMIT]);
  assert.deepEqual(local.srcDel, [['custom-a', LIMIT]]);
  assert.deepEqual(local.sources.filter((s) => s.custom).map((s) => s.id), ['custom-b']);
  const p = local.proxies.get(id);
  assert.deepEqual([p.lastCheck, p.flagTs, p.credTs], [LIMIT, LIMIT, LIMIT]);
  assert.deepEqual([p.status, p.fav, p.pass], ['dead', true, 'yeni']);
  assert.equal(clampTs(FUTURE, NOW), LIMIT);
  assert.equal(clampTs(NOW - 5, NOW), NOW - 5);
  for (const bad of ['5', NaN, Infinity, -1, null, undefined, {}]) assert.equal(clampTs(bad, NOW), 0);
  // Saati doğru bir cihazdan 10 dakika sonra gelen değişiklikler üstün gelir; damgalar sınırlanmasaydı bir yıl
  // boyunca hiçbiri alınmazdı.
  const later = NOW + 2 * MIN5;
  const m = later / 60000;
  const snap2 = {
    v: 1, ts: later, device: 'dogru',
    settings: { timeout: 9000 }, settingsTs: later, keyTs: { timeout: later },
    sources: [{ id: 'fpl', enabled: true }], sourcesTs: later, srcTs: { fpl: later },
    proxies: [['h', '1.2.3.4', 80, 'a', 'e', 1, 300, 200, '', '', m, 1, 1, 0, m, 's', 'u', 'en-yeni', m]],
  };
  const r = mergeSnapshot(local, snap2, { now: later });
  assert.ok(r.settings && r.sources);
  assert.deepEqual(r.updated, [id]);
  assert.equal(local.settings.timeout, 9000);
  assert.equal(local.sources.find((s) => s.id === 'fpl').enabled, true);
  assert.deepEqual([p.status, p.fav, p.pass], ['alive', false, 'en-yeni']);
});

// Gelen damgaları sınırlamak yetmez: saati bir süre ileride kalmış cihazın KENDİ damgaları da ileridedir. Saat
// düzelince de her birleştirmeyi kazanır, "son gönderim / yoklama" anı ileride olduğu için hiç göndermez ve almazdı.
test('K10: saati ileride kalmış cihazın kendi damgaları ve senkron durumu şimdiye çekilir', () => {
  const FUTURE = NOW + YEAR;
  const NEAR = NOW + MIN5 - 1000; // sınırın içinde: dokunulmaz
  const id = 'http://1.2.3.4:80';
  const id2 = 'http://5.6.7.8:80';
  const chrome = { seenTs: FUTURE, lastPush: FUTURE, lastPull: FUTURE, lastCheck: FUTURE, count: 3 };
  const drive = { seenTs: NOW - 5, lastPush: NOW - 5 };
  const local = freshLocal({
    proxies: new Map([[id, px({ lastCheck: FUTURE, flagTs: FUTURE, credTs: FUTURE })], [id2, px({ host: '5.6.7.8', lastCheck: NEAR })]]),
    settingsTs: FUTURE, keyTs: { timeout: FUTURE, concurrency: NEAR },
    sourcesTs: FUTURE, srcTs: { 'custom-a': FUTURE, fpl: NOW - 5 }, srcDel: [['custom-x', FUTURE], ['custom-y', NOW - 5]],
    status: [chrome, drive],
  });
  assert.deepEqual(clampLocalStamps(local, NOW), { ids: [id], meta: true });
  assert.deepEqual([local.settingsTs, local.sourcesTs], [NOW, NOW]);
  assert.deepEqual([local.keyTs, local.srcTs, local.srcDel], [{ timeout: NOW, concurrency: NEAR }, { 'custom-a': NOW, fpl: NOW - 5 }, [['custom-x', NOW], ['custom-y', NOW - 5]]]);
  const p = local.proxies.get(id);
  assert.deepEqual([p.lastCheck, p.flagTs, p.credTs, local.proxies.get(id2).lastCheck], [NOW, NOW, NOW, NEAR]);
  // "Görülen özet" sıfırlanır (diğer cihazların özetleri yeniden alınsın), diğer anlar şimdiye çekilir.
  assert.deepEqual(chrome, { seenTs: 0, lastPush: NOW, lastPull: NOW, lastCheck: NOW, count: 3 });
  assert.deepEqual(drive, { seenTs: NOW - 5, lastPush: NOW - 5 });
  assert.deepEqual(clampLocalStamps(local, NOW), { ids: [], meta: false }); // ikinci kez bir şey değiştirmez
  // Eksik ya da bozuk alanlar hata vermez.
  assert.deepEqual(clampLocalStamps({ proxies: new Map() }, NOW), { ids: [], meta: false });
  assert.deepEqual(clampLocalStamps({ proxies: new Map(), keyTs: null, srcTs: 'x', srcDel: [null, 5, ['a']], status: [null, 7] }, NOW), { ids: [], meta: false });
});

test('K10: birleştirme yerel ileri damgaları da düzeltir; saati düzelen cihaz diğerinin sonraki değişikliğini alır', () => {
  const FUTURE = NOW + YEAR;
  const id = 'http://1.2.3.4:80';
  const local = freshLocal({
    proxies: new Map([[id, px({ lastCheck: FUTURE, fav: true, flagTs: FUTURE, user: 'u', pass: 'eski', credTs: FUTURE })]]),
    settings: sanitizeSettings({ timeout: 5000 }), settingsTs: FUTURE, keyTs: { timeout: FUTURE },
  });
  // Düzeltilen damga "şimdi"dir: diğer cihazın daha eski değişikliği yine alınmaz.
  const old = { v: 1, ts: NOW - 1000, device: 'dogru', settings: { timeout: 7000 }, settingsTs: NOW - 1000, keyTs: { timeout: NOW - 1000 } };
  assert.deepEqual(mergeSnapshot(local, old, { now: NOW }), { ...NOTHING, healed: [id] });
  const p = local.proxies.get(id);
  assert.deepEqual([local.settings.timeout, local.settingsTs, local.keyTs.timeout, p.lastCheck, p.flagTs, p.credTs], [5000, NOW, NOW, NOW, NOW, NOW]);
  // 10 dakika sonraki değişiklik üstün gelir; damgalar düzeltilmeseydi bir yıl boyunca hiçbiri alınmazdı.
  const later = NOW + 2 * MIN5;
  const m = later / 60000;
  const newer = {
    v: 1, ts: later, device: 'dogru', settings: { timeout: 9000 }, settingsTs: later, keyTs: { timeout: later },
    proxies: [['h', '1.2.3.4', 80, 'd', '', -1, -1, -1, '', '', m, 0, 1, 0, m, 's', 'u', 'yeni', m]],
  };
  const r = mergeSnapshot(local, newer, { now: later });
  assert.deepEqual([r.settings, r.updated, r.healed], [true, [id], []]);
  assert.deepEqual([local.settings.timeout, p.status, p.fav, p.pass], [9000, 'dead', false, 'yeni']);
});

test('K10: açılmış özet 8 MB\'ı geçemez', async () => {
  const fine = await compress({ a: 'x'.repeat(1024 * 1024) });
  assert.equal((await decompress(fine)).a.length, 1024 * 1024);
  // Tekdüze 8 MB birkaç KB'ye sıkışır: storage.sync sınırına rahatça sığan bir "özet" belleği doldurabilirdi.
  const bomb = await compress('x'.repeat(8 * 1024 * 1024 + 1));
  assert.ok(bomb.length < SYNC_TOTAL_BYTES, `${bomb.length} bayt`);
  await assert.rejects(decompress(bomb), /^Error: e\.syncTooLarge$/);
  await assert.rejects(unpackFromChromeSync({ pxs_meta: { parts: 1 }, pxs_0: bomb }), /e\.syncTooLarge/);
});

// ---------------------------------------------------------------- K44 / K49 / K53

const row = (host, flags = 0, port = 8080) => ['h', host, port, 'a', 'e', 1, 100, 50, 'TR', '', 0, 1, 0, flags, 0, 's'];

test('K44: senkronla gelen kaydın adresi doğrulanır; kullanıcının olmayan kayıt yalnızca internetten erişilen bir IPv4 adresi olabilir', () => {
  const local = freshLocal();
  const r = mergeSnapshot(local, {
    v: 1, ts: NOW,
    proxies: [
      row('8.8.4.4'),
      // İşaretsiz (listeden gelmiş gibi) özel ağ adresleri ve alan adları alınmaz.
      row('10.0.0.5'), row('192.168.1.9'), row('127.0.0.1'), row('169.254.1.1'), row('0.0.0.0'), row('intranet.example'),
      // Kullanıcının eklediği (2) ya da favorilediği (1) kayıt alan adı ve özel ağ adresi taşıyabilir.
      row('10.0.0.6', 2), row('192.168.1.10', 1), row('Proxy.Corp.Example', 2), row('proxy.example.com', 3),
      // Tarayıcının ayrıştıramadığı adres kullanıcının kaydı olsa da alınmaz.
      row('08.8.8.8', 2), row('0x7f000001', 2), row('1.2.3', 1), row('proxy.example.5', 2), row('a..b', 2), row('-a.example', 2), row('a b', 2), row('exa_mple.com', 2), row('[::1]', 2), row('', 2), row('x'.repeat(254), 2),
    ],
  });
  assert.deepEqual(r.added, ['http://8.8.4.4:8080', 'http://10.0.0.6:8080', 'http://192.168.1.10:8080', 'http://Proxy.Corp.Example:8080', 'http://proxy.example.com:8080']);
  assert.deepEqual([...local.proxies.values()].map((p) => [p.mine, p.fav]), [[false, false], [true, false], [false, true], [true, false], [true, true]]);
  // Gönderen taraf da aynı satırları üretir: kendi kaydı özel ağ adresiyle gider, alıcıda kabul edilir.
  const sent = buildSnapshot(state([px({ host: '10.0.0.6', mine: true }), px({ host: 'proxy.example.com', fav: true })]), 100);
  const other = freshLocal();
  assert.deepEqual(mergeSnapshot(other, wire(sent)).added, ['http://10.0.0.6:80', 'http://proxy.example.com:80']);
});

test('K49: birleştirme listeyi sınırın üstüne çıkarmaz; sınırdayken var olan kayıtlar yine güncellenir', () => {
  const local = freshLocal({ proxies: new Map([px({ host: '1.1.1.1', lastCheck: NOW - 600e3, latency: 500 }), px({ host: '1.1.1.2' })].map((p) => [p.id, p])) });
  const rows = [['h', '1.1.1.1', 80, 'a', 'e', 1, 300, 111, 'DE', '', Math.round(NOW / 60000), 1, 0, 0, 0, 's'], row('2.2.2.1'), row('2.2.2.2'), row('2.2.2.3')];
  const r = mergeSnapshot(local, { v: 1, ts: NOW, proxies: rows }, { maxProxies: 3 });
  assert.deepEqual([r.added, r.updated, local.proxies.size], [['http://2.2.2.1:8080'], ['http://1.1.1.1:80'], 3]);
  assert.equal(local.proxies.get('http://1.1.1.1:80').latency, 111);
  // Sınır verilmezse hepsi alınır (kitaplığın kendi üst sınırı satır sayısıdır).
  assert.equal(mergeSnapshot(freshLocal(), { v: 1, ts: NOW, proxies: rows }).added.length, 4);
});

test('K53: kaldırılan "Benim proxy\'lerim" işareti özete açıkça yazılır (eksik alan eski sürümde "değişmedi" sayılır)', () => {
  assert.equal(cleanSource(custom('custom-a')).mine, false);
  assert.equal(cleanSource(custom('custom-a', { mine: 0 })).mine, false);
  assert.equal(cleanSource(custom('custom-a', { mine: true })).mine, true);
  assert.equal('mine' in cleanSource({ id: 'monosans', enabled: true, mine: true }), false); // varsayılan kaynak işaret taşımaz
  const snap = wire(buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: [custom('custom-a'), custom('custom-b', { mine: true })], sourcesTs: 5, device: 'A' }, 10));
  assert.deepEqual(snap.sources.map((s) => [s.id, s.mine]), [['custom-a', false], ['custom-b', true]]);
  // Alan cihaz: işareti kaldırılmış kaynak, daha yeni damgayla yereldeki işaretli hâlinin yerini alır.
  const local = freshLocal({ sources: [...defaults(), custom('custom-a', { mine: true })], srcTs: { 'custom-a': 5 } });
  const r = mergeSnapshot(local, { v: 1, ts: NOW, sourcesTs: 9, srcTs: { 'custom-a': 9 }, sources: [custom('custom-a')] });
  assert.deepEqual([r.sources, local.sources.find((s) => s.id === 'custom-a').mine], [true, false]);
});

// ---------------------------------------------------------------- K21: ayar ve kaynak başına damga

test('K21: ilk alımdan önce yalnızca dili değiştiren yeni cihaz diğer cihazın ayarlarını ve kaynaklarını silmez', () => {
  const A = device('A');
  A.saveSettings(CUSTOM_SETTINGS, T + 1000);
  A.saveSources(withCustoms(A.sources), T + 2000);
  const wantSettings = synced(A.settings);
  const wantSources = byId(A.sources);

  // B yeni kuruldu; A'nın özeti gelmeden dili değiştirdi ve bir kaynağı açtı.
  const B = device('B');
  B.saveSettings({ lang: 'tr' }, T + 5000);
  B.saveSources(toggle(B.sources, 'spys', true), T + 5100);

  // B göndermeden önce alır: kendi değiştirdikleri kalır, gerisi A'dan gelir.
  const rB = B.pull(A.push(), T + 6000);
  assert.ok(rB.settings && rB.sources);
  assert.deepEqual(synced(B.settings), { ...wantSettings, lang: 'tr' });
  assert.deepEqual(byId(B.sources), { ...wantSources, spys: { id: 'spys', enabled: true } });
  assert.deepEqual(B.sources.slice(0, 2).map((s) => s.id), ['custom-prov', 'custom-extra']); // kullanıcı kaynakları başta, aynı sırada
  // Varsayılan kaynakta yalnızca seçim değişir; adı ve adresleri yerinde kalır.
  assert.deepEqual(B.sources.find((s) => s.id === 'fpl'), { ...DEFAULT_SOURCES.find((s) => s.id === 'fpl'), enabled: false });

  // B'nin özeti A'ya gelir: A yalnızca B'nin değiştirdiklerini alır.
  const rA = A.pull(B.push(), T + 7000);
  assert.ok(rA.settings && rA.sources);
  assert.deepEqual(synced(A.settings), { ...wantSettings, lang: 'tr' });
  assert.deepEqual(byId(A.sources), { ...wantSources, spys: { id: 'spys', enabled: true } });

  // İki cihaz aynı durumda; yeni bir tur hiçbir şeyi değiştirmez.
  assert.deepEqual(synced(A.settings), synced(B.settings));
  assert.deepEqual(byId(A.sources), byId(B.sources));
  assert.deepEqual([A.keyTs, A.srcTs], [B.keyTs, B.srcTs]);
  assert.deepEqual(B.pull(A.push(), T + 8000), NOTHING);
  assert.deepEqual(A.pull(B.push(), T + 9000), NOTHING);
});

test('K21: hiçbir şeyi değiştirmemiş yeni cihaz diğerini etkilemez; aynı ayar iki cihazda değiştiyse sonuncusu kazanır', () => {
  const A = device('A');
  A.saveSettings(CUSTOM_SETTINGS, T + 1000);
  A.saveSources(withCustoms(A.sources), T + 2000);
  const before = wire([A.settings, A.sources, A.keyTs, A.srcTs, A.srcDel]);
  const B = device('B');
  assert.deepEqual(A.pull(B.push(), T + 3000), NOTHING);
  assert.deepEqual(wire([A.settings, A.sources, A.keyTs, A.srcTs, A.srcDel]), before);
  // Cihaza özgü ayar (Drive istemci kimliği, tarayıcı senkronu…) kaydetmek damga ilerletmez ve özete girmez.
  assert.equal(B.saveSettings({ driveClientId: 'kimlik', syncChrome: false, syncCreds: true, webrtcProtect: true }, T + 3500), false);
  assert.deepEqual([B.keyTs, B.settingsTs], [{}, 0]);
  const snapB = B.push();
  for (const k of LOCAL_ONLY) assert.equal(k in snapB.settings, false, k);
  assert.deepEqual(A.pull(snapB, T + 3600), NOTHING);
  assert.deepEqual([A.settings.syncChrome, A.settings.driveClientId], [true, '']);

  // Aynı ayar: sonra değiştiren kazanır, öbür yönde gelen eski değer alınmaz.
  B.pull(A.push(), T + 4000);
  A.saveSettings({ timeout: 6000, concurrency: 20 }, T + 5000);
  B.saveSettings({ timeout: 7000 }, T + 5500);
  const snapA = A.push();
  A.pull(B.push(), T + 6000);
  B.pull(snapA, T + 6000);
  assert.deepEqual([A.settings.timeout, B.settings.timeout], [7000, 7000]);
  assert.deepEqual([A.settings.concurrency, B.settings.concurrency], [20, 20]);
  // İki cihaz aynı değeri ayrı ayrı seçtiyse değişiklik bildirilmez; yalnızca damga yenisine ilerler.
  A.saveSettings({ lang: 'en' }, T + 6100);
  B.saveSettings({ lang: 'en' }, T + 6200);
  assert.deepEqual(A.pull(B.push(), T + 6300), NOTHING);
  assert.deepEqual([A.keyTs.lang, A.settingsTs], [T + 6200, T + 6200]);
  assert.deepEqual(B.pull(A.push(), T + 6400), NOTHING);
  // Aynı kaynak: seçim de kaynak başına son değiştirenden alınır.
  A.saveSources(toggle(A.sources, 'usproxy', true), T + 7000);
  B.saveSources(toggle(toggle(B.sources, 'usproxy', true), 'usproxy', false).map((s) => (s.id === 'custom-extra' ? { ...s, name: 'Yeni ad', lastFetch: 5 } : s)), T + 7500);
  const snapA2 = A.push();
  Object.assign(A.sources.find((s) => s.id === 'custom-extra'), { lastFetch: 777, lastCount: 3, mine: true }); // yerel istatistik (ve damgalanmamış bir alan)
  A.pull(B.push(), T + 8000);
  B.pull(snapA2, T + 8000);
  assert.deepEqual(byId(A.sources), byId(B.sources));
  // Yeni hâli uzaktan gelen kaynak bilinen alanlarıyla yerelin yerini alır; yerel indirme istatistikleri kalır.
  assert.deepEqual(A.sources.find((s) => s.id === 'custom-extra'), { ...custom('custom-extra'), name: 'Yeni ad', mine: false, lastFetch: 777, lastCount: 3 });
  assert.equal(B.sources.find((s) => s.id === 'custom-extra').lastFetch, 5);
  assert.equal(A.sources.find((s) => s.id === 'usproxy').enabled, true); // B bu kaynağı gerçekte değiştirmedi
});

test('K21: eski sürümün özeti yereldeki kullanıcı kaynağını silmez; yalnızca sonradan değiştirilmemiş ayarları değiştirir', () => {
  // Eski (1.2.7) cihaz: kendi eklediği kaynak yok, tek bir ayarı ve tek bir kaynak seçimini değiştirmiş.
  const O = legacyDevice('eski');
  O.saveSettings({ concurrency: 40, timeout: 9000 }, T + 3000);
  O.saveSources(toggle(O.sources, 'spys', true), T + 3000);

  const A = device('A');
  A.saveSettings(CUSTOM_SETTINGS, T + 1000); // eski cihazın bloğundan önce
  A.saveSettings({ timeout: 5500 }, T + 4000); // sonra
  A.saveSources(withCustoms(A.sources), T + 2000);
  A.saveSources(toggle(A.sources, 'usproxy', true), T + 4000);
  A.sources.find((s) => s.id === 'custom-extra').lastFetch = 777; // yerel indirme istatistiği

  const r = A.pull(O.push(T + 5000), T + 5000);
  assert.ok(r.settings && r.sources);
  // Kullanıcı kaynakları yerinde (eskiden listede olmadıkları için silinirlerdi).
  assert.deepEqual(A.sources.filter((s) => s.custom).map((s) => s.id), ['custom-prov', 'custom-extra']);
  assert.equal(A.sources.find((s) => s.id === 'custom-extra').lastFetch, 777);
  assert.deepEqual(A.srcDel, []);
  // Eski cihazın tek damgası, gönderdiği her ayar ve kaynağın damgası sayılır: ondan sonra burada değiştirilenler
  // (timeout, usproxy) kalır, önce değiştirilenler onun değerini alır.
  assert.equal(A.settings.timeout, 5500);
  assert.equal(A.settings.concurrency, 40);
  assert.equal(A.settings.routeOnly, false);
  assert.equal(A.sources.find((s) => s.id === 'usproxy').enabled, true);
  assert.equal(A.sources.find((s) => s.id === 'spys').enabled, true);
  assert.equal(A.sources.find((s) => s.id === 'fpl').enabled, true);
  assert.equal(A.settings.syncChrome, true);
  // Eski cihaz tarayıcı senkronunu kapatmış olsa da bu ayar artık cihazda kalır.
  O.saveSettings({ syncChrome: false }, T + 6000);
  A.pull(O.push(T + 6000), T + 6000);
  assert.equal(A.settings.syncChrome, true);
});

test('K21: yeni cihaz önce alıp sonra gönderdiğinde 1.2.7 sürümündeki cihaz da ayarlarını ve kaynaklarını korur', () => {
  for (const creds of [true, false]) {
    const O = legacyDevice('eski');
    O.saveSettings(CUSTOM_SETTINGS, T + 1000);
    O.saveSources(withCustoms(O.sources), T + 2000);
    const want = wire([O.settings, O.sources]);

    // Yeni kurulan cihaz (yeni sürüm) dili değiştirir, bir kaynağı açar, sonra alır ve gönderir.
    const B = device('B', { creds });
    B.saveSettings({ lang: 'tr' }, T + 5000);
    B.saveSources(toggle(B.sources, 'spys', true), T + 5100);
    B.pull(O.push(T + 6000), T + 6000);
    assert.deepEqual(synced(B.settings), { ...synced(sanitizeSettings(O.settings)), lang: 'tr' });
    assert.deepEqual(B.sources.filter((s) => s.custom).map((s) => s.id), ['custom-prov', 'custom-extra']);

    const snap = B.push();
    O.pull(snap);
    assert.deepEqual(O.settings, { ...want[0], lang: 'tr' }, `creds=${creds}`);
    // "Benim" işareti özete her zaman açıkça yazılır (kaldırılan işaret eski sürüme de ulaşsın): yokluğu false'a eşittir.
    const customs = (list) => list.filter((s) => s.custom).map((s) => ({ ...s, mine: !!s.mine }));
    assert.deepEqual(customs(O.sources), customs(want[1]), `creds=${creds}`);
    assert.equal(O.sources.find((s) => s.id === 'fpl').enabled, false);
    if (creds) {
      assert.equal(O.sources.find((s) => s.id === 'spys').enabled, true);
    } else {
      // "Benim proxy'lerim" kaynağı özete yazılmadı: eksik liste eski sürüme "daha yeni" diye sunulmaz, yoksa o
      // cihaz listede olmayan kaynağını silerdi.
      assert.equal(snap.sources.some((s) => s.id === 'custom-prov'), false);
      assert.equal(snap.sourcesTs, 0);
      assert.ok(snap.srcTs.spys > 0);
    }
  }
});

test('K21: silinen kullanıcı kaynağı diğer cihazda da silinir ve geri gelmez', () => {
  const A = device('A');
  A.saveSources(withCustoms(A.sources), T + 2000);
  const B = device('B');
  B.pull(A.push(), T + 3000);
  assert.deepEqual(B.sources.filter((s) => s.custom).map((s) => s.id), ['custom-prov', 'custom-extra']);
  // Eski sürümdeki üçüncü cihaz da aynı kaynakları taşıyor (silme kaydını bilmez, kaynağı göndermeyi sürdürür).
  const O = legacyDevice('eski');
  O.saveSources(wire(A.sources), T + 2500);

  A.saveSources(A.sources.filter((s) => s.id !== 'custom-extra'), T + 4000);
  assert.deepEqual(A.srcDel, [['custom-extra', T + 4000]]);
  assert.equal('custom-extra' in A.srcTs, false);
  const snapA = A.push();
  assert.deepEqual(snapA.srcDel, [['custom-extra', T + 4000]]);
  assert.equal(snapA.sourcesTs, T + 4000); // eski sürüm de listeyi yeni sayar

  const rB = B.pull(snapA, T + 5000);
  assert.ok(rB.sources);
  assert.deepEqual(B.sources.filter((s) => s.custom).map((s) => s.id), ['custom-prov']);
  assert.deepEqual(B.srcDel, [['custom-extra', T + 4000]]);
  assert.equal('custom-extra' in B.srcTs, false);

  // Geri gelmez: ne B'nin özetiyle, ne A'nın eski bir özetiyle, ne de eski sürümdeki cihazın özetiyle.
  assert.deepEqual(A.pull(B.push(), T + 6000), NOTHING);
  assert.deepEqual(B.pull(O.push(T + 6500), T + 6500), NOTHING);
  assert.deepEqual(A.pull(O.push(T + 6500), T + 6500), NOTHING);
  assert.deepEqual([A, B].map((d) => d.sources.filter((s) => s.custom).map((s) => s.id)), [['custom-prov'], ['custom-prov']]);
  // Silme kaydını hiç görmemiş, kaynağı da taşımayan cihaz kaydı yalnızca saklar.
  const C = device('C');
  assert.deepEqual(C.pull(B.push(), T + 7000).sources, true); // custom-prov eklendi
  assert.deepEqual(C.srcDel, [['custom-extra', T + 4000]]);
  assert.deepEqual(C.pull(O.push(T + 7500), T + 7500), NOTHING);

  // Silindikten SONRA başka bir cihazda düzenlenen kaynak ise silinmez (düzenleme daha yeni).
  const D = device('D');
  D.pull(O.push(T + 2600), T + 2600);
  D.saveSources(D.sources.map((s) => (s.id === 'custom-extra' ? { ...s, name: 'Düzenlendi' } : s)), T + 4500);
  assert.equal(D.pull(snapA, T + 8000).sources, false);
  assert.equal(D.sources.find((s) => s.id === 'custom-extra').name, 'Düzenlendi');
  const rA = A.pull(D.push(), T + 9000);
  assert.ok(rA.sources);
  assert.equal(A.sources.find((s) => s.id === 'custom-extra').name, 'Düzenlendi');
});

test('K21: stampSettings / stampSources yalnızca gerçekten değişeni damgalar', () => {
  const s0 = sanitizeSettings();
  const keyTs = { lang: 5 };
  const r1 = stampSettings(s0, sanitizeSettings({ ...s0, timeout: 9000, bypass: [...s0.bypass], driveClientId: 'x', webrtcProtect: true }), keyTs, 100);
  assert.deepEqual(r1, { keyTs: { lang: 5, timeout: 100 }, changed: true });
  assert.deepEqual(keyTs, { lang: 5 }); // verilen harita değiştirilmez
  assert.deepEqual(stampSettings(s0, { ...s0 }, keyTs, 100), { keyTs: { lang: 5 }, changed: false });
  assert.deepEqual(stampSettings(s0, { ...s0, syncChrome: false, syncCreds: true }, keyTs, 100), { keyTs: { lang: 5 }, changed: false });
  // Varsayılana geri dönmek de bir değişikliktir.
  assert.deepEqual(stampSettings({ ...s0, timeout: 9000 }, s0, {}, 200), { keyTs: { timeout: 200 }, changed: true });

  const src0 = [custom('custom-a'), custom('custom-b', { mine: true }), ...defaults()];
  const srcTs = { 'custom-a': 1, 'custom-b': 2, fpl: 3 };
  // İndirme istatistikleri ve süren indirmenin sayaçları değişiklik değildir.
  const stats = src0.map((s) => ({ ...s, lastFetch: 9, lastCount: 5, lastNew: 1, lastRemoved: 0, failed: 1, error: 'timeout', stat: { count: 1 } }));
  assert.deepEqual(stampSources(src0, stats, srcTs, [], 100), { srcTs, srcDel: [], changed: false });
  // Değişen, eklenen ve silinen kaynaklar.
  const next = [custom('custom-c'), { ...src0[0], name: 'Yeni ad' }, ...toggle(defaults(), 'spys', true).map((s) => (s.id === 'monosans' ? { ...s, types: ['socks5'] } : s))];
  const r2 = stampSources(src0, next, srcTs, [['custom-old', 50]], 100);
  assert.deepEqual(r2, { srcTs: { 'custom-a': 100, fpl: 3, 'custom-c': 100, spys: 100, monosans: 100 }, srcDel: [['custom-b', 100], ['custom-old', 50]], changed: true });
  assert.deepEqual(srcTs, { 'custom-a': 1, 'custom-b': 2, fpl: 3 });
  // Silme kayıtları: kimlik başına tek kayıt, en yeni 200 kayıt.
  const many = Array.from({ length: 250 }, (_, i) => custom(`custom-${i}`));
  const r3 = stampSources(many, [], {}, [['custom-0', 5], ['custom-zzz', 99999], ['custom-eski', 1], ['__proto__', 7], 'bozuk', [5, 5]], 1000);
  assert.equal(r3.srcDel.length, 200);
  assert.deepEqual(r3.srcDel[0], ['custom-zzz', 99999]);
  assert.equal(r3.srcDel.filter((d) => d[0] === 'custom-0').length, 1);
  assert.ok(r3.srcDel.every((d) => d[1] >= 1000));
  assert.deepEqual(r3.srcTs, {});
});

test('K21: 1.2.7\'den yükseltilen kurulumun damgaları (initSyncMeta)', () => {
  const settings = sanitizeSettings({ ...CUSTOM_SETTINGS, driveClientId: 'kimlik', syncChrome: false });
  const sources = [custom('custom-a'), ...toggle(defaults(), 'spys', true).map((s) => (s.id === 'roosterkid' ? { ...s, types: undefined } : s))];
  const m = initSyncMeta({ settings, settingsTs: 500, sources, sourcesTs: 700 });
  // Varsayılandan farklı her ayar o sürümün tek damgasını alır; cihaza özgü ayarlar ve varsayılanda kalanlar almaz
  // (yönlendirme ayarları varsayılanda da alır, bkz. K193).
  assert.deepEqual(m.keyTs, Object.fromEntries(Object.keys(CUSTOM_SETTINGS).map((k) => [k, 500])));
  assert.deepEqual(m.srcTs, { 'custom-a': 700, spys: 700, roosterkid: 700 });
  // Damga hiç yoksa 1: değiştirilmemişten (0) yeni, gerçek her değişiklikten eski.
  const z = initSyncMeta({ settings, settingsTs: 0, sources, sourcesTs: undefined });
  assert.ok(Object.values(z.keyTs).every((t) => t === 1) && Object.values(z.srcTs).every((t) => t === 1));
  assert.deepEqual(initSyncMeta({ settings: sanitizeSettings(), settingsTs: 500, sources: defaults(), sourcesTs: 700 }), { keyTs: { bypass: 500, routeOnly: 500, onlySites: 500 }, srcTs: {} });
  // Hiç değiştirilmemiş kurulumda (damga yok) onlar da damgasızdır.
  for (const settingsTs of [0, undefined]) assert.deepEqual(initSyncMeta({ settings: sanitizeSettings(), settingsTs, sources: defaults(), sourcesTs: 700 }).keyTs, {});
  // Var olan haritalar aynen döner.
  const keyTs = { lang: 9 };
  const srcTs = {};
  const kept = initSyncMeta({ settings, settingsTs: 500, sources, sourcesTs: 700, keyTs, srcTs });
  assert.ok(kept.keyTs === keyTs && kept.srcTs === srcTs);
  assert.deepEqual([keyTs, srcTs], [{ lang: 9 }, {}]);

  // Yükseltilen cihazın özelleştirmeleri, hiçbir şeyi değiştirmemiş yeni bir cihazla birleşince korunur ve ona geçer.
  const A = freshLocal({ settings, settingsTs: 500, sources, sourcesTs: 700, ...m });
  const B = device('B');
  assert.deepEqual(mergeSnapshot(A, B.push(), { now: T }), NOTHING);
  B.pull(wire(buildSnapshot({ ...A, proxies: [], device: 'A' }, 10)), T);
  assert.deepEqual(synced(B.settings), synced(settings));
  assert.deepEqual(byId(B.sources), byId(sources));
});

test('cihazda kalan ayarlar özete girmez ve özetten alınmaz (tarayıcı senkronu dahil)', () => {
  assert.equal(LOCAL_ONLY_SETTINGS, LOCAL_ONLY); // sync.js aynı listeyi yeniden dışa verir
  const st = { proxies: [], settings: sanitizeSettings({ driveClientId: 'kimlik', webrtcProtect: true, syncCreds: true, syncChrome: false }), settingsTs: 5, sources: defaults(), sourcesTs: 0, device: 'x' };
  const snap = buildSnapshot(st, 10);
  for (const k of LOCAL_ONLY) assert.equal(k in snap.settings, false, k);
  assert.deepEqual(Object.keys(snap.settings).sort(), Object.keys(DEFAULT_SETTINGS).filter((k) => !LOCAL_ONLY.includes(k)).sort());
  const local = freshLocal();
  const r = mergeSnapshot(local, { v: 1, ts: NOW, settingsTs: NOW, settings: { driveClientId: 'kimlik', webrtcProtect: true, syncCreds: true, syncChrome: false } }, { now: NOW });
  assert.deepEqual(r, NOTHING);
  assert.deepEqual(local.settings, sanitizeSettings());
  assert.deepEqual(local.keyTs, {});
});

// ---------------------------------------------------------------- K24: kimlik bilgisi damgası

test('K24: yeni şifre eskisinin yerini alır, eski şifre yenisinin yerini almaz', () => {
  const id = 'http://8.8.4.4:3128';
  const mk = (o) => px({ host: '8.8.4.4', port: 3128, status: 'new', mine: true, lastCheck: 0, ...o });
  const snapOf = (p) => wire(buildSnapshot(state([p]), 10));
  const localOf = (p) => ({ proxies: new Map([[id, p]]), settings: {}, sources: [] });
  // İki değişiklik aynı dakikanın içinde, birkaç saniye arayla: damga yuvarlanmadan (kesirli dakika olarak) taşındığı
  // için sıra korunur (yuvarlansaydı ikisi eşit görünür, yukarı yuvarlanan eskisi yenisinden "yeni" bile çıkabilirdi).
  const OLD = Math.floor(NOW / 60000) * 60000 - 25e3 + 123;
  const NEW = OLD + 4e3;

  // Şifre A'da değişti (içe aktarma credTs'yi yeniler); B hâlâ eskisini taşıyor.
  const snapNew = snapOf(mk({ user: 'bob', pass: 'NEW-pass', credTs: NEW }));
  assert.deepEqual(snapNew.proxies[0].slice(16), ['bob', 'NEW-pass', NEW / 60000]);
  const B = localOf(mk({ user: 'bob', pass: 'old-pass', credTs: OLD }));
  assert.deepEqual(mergeSnapshot(B, snapNew, { now: NOW }).updated, [id]);
  assert.deepEqual([B.proxies.get(id).pass, B.proxies.get(id).credTs], ['NEW-pass', NEW]);
  // Aynı özet yeniden gelince değişiklik yok.
  assert.deepEqual(mergeSnapshot(B, snapNew, { now: NOW }).updated, []);

  // Ters yön: B'nin eski şifreli özeti A'daki yeni şifreyi ezmez.
  const A = localOf(mk({ user: 'bob', pass: 'NEW-pass', credTs: NEW }));
  assert.deepEqual(mergeSnapshot(A, snapOf(mk({ user: 'bob', pass: 'old-pass', credTs: OLD })), { now: NOW }).updated, []);
  assert.deepEqual([A.proxies.get(id).pass, A.proxies.get(id).credTs], ['NEW-pass', NEW]);

  // Kullanıcı adı değişikliği de taşınır.
  const C = localOf(mk({ user: 'bob', pass: 'old-pass', credTs: OLD }));
  mergeSnapshot(C, snapOf(mk({ user: 'alice', pass: 'x', credTs: NEW })), { now: NOW });
  assert.deepEqual([C.proxies.get(id).user, C.proxies.get(id).pass], ['alice', 'x']);

  // Yükseltmeden önce kaydedilmiş (damgasız) yerel şifre, damgalı yenisiyle değişir.
  const D = localOf(mk({ user: 'bob', pass: 'old-pass' }));
  mergeSnapshot(D, snapNew, { now: NOW });
  assert.equal(D.proxies.get(id).pass, 'NEW-pass');

  // Eski sürümün satırında damga yoktur (18 öğe): eski kural geçerlidir, yalnızca yerelde hiç yoksa alınır.
  const legacy = wire({ ...snapNew, proxies: [snapNew.proxies[0].slice(0, 18)] });
  const E = localOf(mk({ user: 'bob', pass: 'old-pass', credTs: OLD }));
  assert.deepEqual(mergeSnapshot(E, legacy, { now: NOW }).updated, []);
  assert.equal(E.proxies.get(id).pass, 'old-pass');
  const F = localOf(mk({ user: 'bob', pass: 'old-pass' }));
  mergeSnapshot(F, legacy, { now: NOW });
  assert.equal(F.proxies.get(id).pass, 'old-pass');
  const G = localOf(mk({}));
  assert.deepEqual(mergeSnapshot(G, legacy, { now: NOW }).updated, [id]);
  assert.deepEqual([G.proxies.get(id).user, G.proxies.get(id).pass, G.proxies.get(id).credTs], ['bob', 'NEW-pass', undefined]);
  // Yeni eklenen proxy damgasıyla birlikte gelir.
  const H = { proxies: new Map(), settings: {}, sources: [] };
  mergeSnapshot(H, snapNew, { now: NOW });
  assert.deepEqual([H.proxies.get(id).pass, H.proxies.get(id).credTs], ['NEW-pass', NEW]);
  // Tam dakika olarak yazılmış damga da aynı birimle okunur.
  const whole = Math.ceil(NOW / 60000);
  const I = localOf(mk({ user: 'bob', pass: 'old-pass', credTs: OLD }));
  mergeSnapshot(I, wire({ ...snapNew, proxies: [[...snapNew.proxies[0].slice(0, 18), whole]] }), { now: NOW });
  assert.deepEqual([I.proxies.get(id).pass, I.proxies.get(id).credTs], ['NEW-pass', whole * 60000]);
});

// ---------------------------------------------------------------- K25: kimlik bilgileri ve liste adresleri

test('K25: creds kapalıyken kullanıcı adı / şifre ve "Benim proxy\'lerim" kaynakları özete girmez', async () => {
  // Test anları tam dakikadır: özette dakikaya yuvarlanır, alan cihazdaki kopyadan "daha yeni" görünmesinler.
  const at = Math.floor(NOW / 60000) * 60000 - 60000;
  const list = [px({ host: '4.4.4.4', status: 'new', mine: true, user: 'bob', pass: 'S3cr3t-pass', credTs: NOW, lastCheck: at }), px({ host: '1.1.1.1', lastCheck: at })];
  const sources = [custom('custom-prov', { mine: true, feeds: [{ type: 'http', url: 'https://provider.example/api/list?apikey=SECRET-API-KEY-123' }] }), custom('custom-acik'), ...defaults()];
  const st = { proxies: list, settings: sanitizeSettings(), settingsTs: 0, keyTs: {}, sources, sourcesTs: 30, srcTs: { 'custom-prov': 20, 'custom-acik': 30 }, srcDel: [], device: 'devA' };
  const secrets = ['bob', 'S3cr3t-pass', 'SECRET-API-KEY-123', 'provider.example', 'custom-prov'];

  // Varsayılan (creds verilmemiş): eskisi gibi hepsi yazılır.
  const on = buildSnapshot(st, 100);
  for (const s of secrets) assert.ok(JSON.stringify(on).includes(s), s);
  assert.deepEqual(on.proxies.map((r) => r.length), [19, 16]);
  assert.equal(on.sourcesTs, 30);

  const off = buildSnapshot({ ...st, creds: false }, 100);
  for (const s of secrets) assert.ok(!JSON.stringify(off).includes(s), s);
  assert.deepEqual(off.proxies.map((r) => r.length), [16, 16]); // proxy'nin kendisi gider, kimlik bilgisi gitmez
  assert.equal(off.proxies[0][1], '4.4.4.4');
  assert.deepEqual(off.sources.filter((s) => s.custom).map((s) => s.id), ['custom-acik']);
  assert.deepEqual(off.srcTs, { 'custom-acik': 30 });
  // storage.sync paketinde de yoktur.
  const packed = await unpackFromChromeSync((await packForChromeSync({ ...st, creds: false })).items);
  for (const s of secrets) assert.ok(!JSON.stringify(packed).includes(s), s);

  // Alan cihaz: kendi şifresi ve liste kaynağı yerinde kalır (özette olmamaları silinmeleri demek değildir).
  const local = freshLocal({ proxies: new Map(list.map((p) => [p.id, { ...p }])), sources: wire(sources), srcTs: { 'custom-prov': 20, 'custom-acik': 30 } });
  const r = mergeSnapshot(local, wire(off), { now: NOW });
  assert.deepEqual(r, NOTHING);
  assert.deepEqual([local.proxies.get('http://4.4.4.4:80').user, local.proxies.get('http://4.4.4.4:80').pass], ['bob', 'S3cr3t-pass']);
  assert.deepEqual(local.sources.filter((s) => s.custom).map((s) => s.id), ['custom-prov', 'custom-acik']);
});

// ---------------------------------------------------------------- özet satırı ve proxy birleştirmesi

// Tam dakika: özet satırındaki test ve işaret anları dakika olarak gider.
const MINUTE = Math.floor(NOW / 60000) * 60000 - 600e3;
const flat = (d) => wire({ ...d, proxies: [...d.proxies.values()] });

test('özet satırı: alanların sırası ve kodları sabittir; kayıt başka cihaza her alanıyla ulaşır', () => {
  const m = MINUTE / 60000;
  const list = [
    px({ type: 'socks5', host: 'proxy.example.com', port: 1080, status: 'new', anon: undefined, ssl: null, sslMs: null, latency: null, lastCheck: 0, ok: 0, mine: true, flagTs: MINUTE, source: 'manual', user: 'bob', pass: 'pw', credTs: MINUTE + 1234 }),
    px({ host: '8.8.4.4', port: 3128, sslMs: 310, latency: 120, country: 'TR', city: 'İstanbul', lastCheck: MINUTE + 60000, ok: 7, fail: 2, fav: true, flagTs: MINUTE, source: 'fpl' }),
    px({ type: 'socks4', host: '9.9.9.9', port: 4145, anon: 'anonymous', ssl: false, sslMs: null, latency: 900, country: 'DE', lastCheck: MINUTE - 60000, ok: 1, fail: 5, source: 'spys' }),
    px({ host: '1.0.0.1', port: 8080, status: 'dead', anon: 'transparent', ssl: null, sslMs: null, latency: 50, lastCheck: MINUTE, ok: 3, fail: 4, fav: true, mine: true, flagTs: MINUTE - 60000 }),
  ];
  // 1.2.7 sürümü de aynı satırı okur: öğelerin yeri ve kodları değişirse eski cihazlar yanlış alan okur.
  const snap = wire(buildSnapshot(state(list), 100));
  assert.deepEqual(snap.proxies, [
    ['h', '8.8.4.4', 3128, 'a', 'e', 1, 310, 120, 'TR', 'İstanbul', m + 1, 7, 2, 1, m, 'fpl'],
    ['h', '1.0.0.1', 8080, 'd', 't', -1, -1, 50, '', '', m, 3, 4, 3, m - 1, ''],
    ['5', 'proxy.example.com', 1080, 'n', '', -1, -1, -1, '', '', 0, 0, 0, 2, m, 'manual', 'bob', 'pw', (MINUTE + 1234) / 60000],
    ['4', '9.9.9.9', 4145, 'a', 'a', 0, -1, 900, 'DE', '', m - 1, 1, 5, 0, 0, 'spys'],
  ]);
  const B = freshLocal();
  assert.deepEqual(mergeSnapshot(B, snap, { now: NOW }).added, ['http://8.8.4.4:3128', 'http://1.0.0.1:8080', 'socks5://proxy.example.com:1080', 'socks4://9.9.9.9:4145']);
  // Yeni kayıt "eklendi" anını ve sıfırlanmış ardışık hata sayısını alır; kaynağı boşsa "sync" olur.
  const fresh = { added: NOW, streak: 0 };
  assert.deepEqual(flat(B).proxies, [
    { id: 'http://8.8.4.4:3128', type: 'http', host: '8.8.4.4', port: 3128, status: 'alive', anon: 'elite', ssl: true, sslMs: 310, latency: 120, country: 'TR', city: 'İstanbul',
      lastCheck: MINUTE + 60000, ok: 7, fail: 2, fav: true, mine: false, flagTs: MINUTE, source: 'fpl', ...fresh },
    { id: 'http://1.0.0.1:8080', type: 'http', host: '1.0.0.1', port: 8080, status: 'dead', anon: 'transparent', ssl: null, sslMs: null, latency: 50,
      lastCheck: MINUTE, ok: 3, fail: 4, fav: true, mine: true, flagTs: MINUTE - 60000, source: 'sync', ...fresh },
    { id: 'socks5://proxy.example.com:1080', type: 'socks5', host: 'proxy.example.com', port: 1080, status: 'new', ssl: null, sslMs: null, latency: null,
      lastCheck: 0, ok: 0, fail: 0, fav: false, mine: true, flagTs: MINUTE, source: 'manual', user: 'bob', pass: 'pw', credTs: MINUTE + 1234, ...fresh },
    { id: 'socks4://9.9.9.9:4145', type: 'socks4', host: '9.9.9.9', port: 4145, status: 'alive', anon: 'anonymous', ssl: false, sslMs: null, latency: 900, country: 'DE',
      lastCheck: MINUTE - 60000, ok: 1, fail: 5, fav: false, mine: false, flagTs: 0, source: 'spys', ...fresh },
  ]);
});

test('özet sınırı aşılınca önce favoriler ve kendi proxy\'lerim, sonra HTTPS destekleyenler, en sonda yalnızca HTTP çalışanlar kalır; her grupta hızlı olan öndedir', () => {
  const bare = { ssl: null, sslMs: null, latency: null };
  const list = [
    px({ host: '1.0.0.1', ...bare, ssl: false, latency: 5 }),
    px({ host: '1.0.0.2', ...bare, latency: 50 }),
    px({ host: '1.0.0.3', ...bare }),
    px({ host: '1.0.0.4', status: 'dead' }),
    px({ host: '2.0.0.1', sslMs: 900, latency: 10 }),
    px({ host: '2.0.0.2', sslMs: 100, latency: 500 }),
    px({ host: '2.0.0.3', sslMs: null, latency: 800 }),
    px({ host: '3.0.0.1', ...bare, status: 'dead', fav: true }),
    px({ host: '3.0.0.2', ...bare, status: 'new', mine: true }),
    px({ host: '3.0.0.3', ...bare, ssl: false, latency: 30, fav: true }),
    px({ host: '3.0.0.4', sslMs: 400, latency: 700, mine: true }),
  ];
  // Grup içinde ölçülmüş HTTPS süresi, yalnızca HTTP süresi olandan; o da hiç ölçülmemiş olandan önce gelir.
  const order = ['3.0.0.4', '3.0.0.3', '3.0.0.1', '3.0.0.2', '2.0.0.2', '2.0.0.1', '2.0.0.3', '1.0.0.1', '1.0.0.2', '1.0.0.3'];
  const given = list.map((p) => p.host);
  assert.deepEqual(snapshotCandidates(list).map((p) => p.host), order);
  assert.deepEqual(list.map((p) => p.host), given); // verilen liste yerinde sıralanmaz
  for (const n of [0, 4, 7, 10, 50]) assert.deepEqual(buildSnapshot(state(list), n).proxies.map((r) => r[1]), order.slice(0, n), `sınır ${n}`);
});

test('K10: bozuk satır birleştirmeyi durdurmaz: dizi olmayan satır, metin olmayan adres, tam sayı olmayan ya da aralık dışı port alınmaz', () => {
  const rows = [
    null, 7, 'h', true, {}, [], [[]], ['h'], ['h', '8.8.8.8'],
    ...[7, null, true, {}, ['8.8.8.8']].map((host) => ['h', host, 80, 'a']),
    ...['80', 80.5, null, 0, -1, 65536, [80]].map((port) => ['h', '8.8.8.8', port, 'a']),
    ['h', '8.8.8.8', 1, 'a'], ['h', '8.8.8.8', 65535, 'a'],
  ];
  const local = freshLocal();
  assert.deepEqual(mergeSnapshot(local, { v: 1, ts: NOW, proxies: rows }).added, ['http://8.8.8.8:1', 'http://8.8.8.8:65535']);
});

test('K10: özetin bir bölümü beklenen türde değilse (liste ya da nesne yerine sayı, metin, boş değer) o bölüm yok sayılır; birleştirme hata vermez', () => {
  const local = freshLocal();
  const before = flat(local);
  for (const junk of [7, 'x', {}, null, true, [null], [[]]]) {
    const snap = { v: 1, ts: NOW, settingsTs: NOW, sourcesTs: NOW, settings: junk, keyTs: junk, sources: junk, srcTs: junk, srcDel: junk, proxies: junk };
    assert.deepEqual(mergeSnapshot(local, snap, { now: NOW }), NOTHING, JSON.stringify(junk));
    assert.deepEqual(flat(local), before);
  }
});

test('K10: satırın alanları tek tek doğrulanır: geçersiz değer yok sayılır, uzun metin kısaltılır', () => {
  const long = 'k'.repeat(300);
  const rows = [
    ['h', '8.8.1.1', 80, 'a', 'e', 0, 0, 0, 'TR', 'Ankara', 0, -5, 'x', 0, 0, 7, 5, 'pw', 1],
    ['h', '8.8.1.2', 80, 'a', 'e', 2, -3, -0.5, 'tr', '', 0, 1, 1, 0, 0, 's'.repeat(60), long, long],
    ['h', '8.8.1.3', 80, 'a', 'e', '1', '5', '7', 'TUR', 5, 0, 1, 1, 0, 0, '', 'bob', 7],
    ['h', '8.8.1.4', 80, 'a', 'e', true, null, null, ['TR'], ['x'], 0, 1, 1, 0, 0],
    ['h', '8.8.1.5', 80, 'a', 'e', null, 1, 1, 'T', '', 0, 1, 1, 0, 0, 's', ['bob'], 'pw', 1],
    ['h', '8.8.1.6', 80, 'a', 'e', 1, 1, 1, 'TR', '', 0, 1, 1, 0, 0, 's', '', 'pw', 1],
  ];
  const local = freshLocal();
  assert.equal(mergeSnapshot(local, { v: 1, ts: NOW, proxies: rows }).added.length, 6);
  const [p1, p2, p3, p4, p5, p6] = local.proxies.values();
  const pick = (p) => [p.ssl, p.sslMs, p.latency, p.country, p.city, p.ok, p.fail, p.source, p.user, p.pass, p.credTs];
  // 0 geçerli bir süre ve "HTTPS yok" yanıtıdır; negatif ya da sayı olmayan sayaç 0, metin olmayan kaynak "sync" olur.
  assert.deepEqual(pick(p1), [false, 0, 0, 'TR', 'Ankara', 0, 0, 'sync', undefined, undefined, undefined]);
  assert.deepEqual(pick(p2), [null, null, null, undefined, undefined, 1, 1, 's'.repeat(40), long.slice(0, 256), long.slice(0, 256), undefined]);
  assert.deepEqual(pick(p3), [null, null, null, undefined, undefined, 1, 1, 'sync', 'bob', '', undefined]);
  assert.deepEqual(pick(p4), [null, null, null, undefined, undefined, 1, 1, 'sync', undefined, undefined, undefined]);
  assert.equal(p5.country, undefined);
  // Kullanıcı adı metin değilse ya da boşsa kimlik bilgisi hiç yazılmaz; damgasız satır damga alanı taşımaz.
  for (const p of [p1, p4, p5, p6]) assert.deepEqual(['user' in p, 'pass' in p, 'credTs' in p], [false, false, false], p.id);
  assert.deepEqual(['credTs' in p2, 'credTs' in p3], [false, false]);
});

test('birleştirme: daha yeni test sonucu bütün alanlarıyla alınır; sonuçta olmayan ülke, şehir ve anonimlik yereldekini silmez', () => {
  const id = 'http://8.8.4.4:3128';
  const m = MINUTE / 60000;
  const local = freshLocal({ proxies: new Map([[id, px({ host: '8.8.4.4', port: 3128, status: 'dead', anon: 'transparent', ssl: false, sslMs: null, latency: 900, lastCheck: MINUTE - 600e3, ok: 1, fail: 9, country: 'TR', city: 'Ankara', error: 'timeout', streak: 4, fav: true, flagTs: MINUTE })]]) });
  const p = local.proxies.get(id);
  const fields = () => [p.status, p.anon, p.ssl, p.sslMs, p.latency, p.lastCheck, p.ok, p.fail, p.country, p.city, p.error, p.streak];
  const pull = (...rest) => mergeSnapshot(local, { v: 1, ts: NOW, proxies: [['h', '8.8.4.4', 3128, ...rest, 0, 0, 's']] }, { now: NOW }).updated;
  // "Çalışıyor" sonucu yereldeki hata metnini ve ardışık hata sayısını da temizler.
  assert.deepEqual(pull('a', 'e', 1, 250, 120, 'DE', 'Berlin', m, 5, 2), [id]);
  assert.deepEqual(fields(), ['alive', 'elite', true, 250, 120, MINUTE, 5, 2, 'DE', 'Berlin', null, 0]);
  assert.deepEqual([p.fav, p.flagTs], [true, MINUTE]); // işaret damgası daha eski: favori yerinde
  // "Ölü" sonucu konum ve anonimlik taşımaz: bilinenler kalır, hata alanlarına dokunulmaz.
  Object.assign(p, { error: 'eski', streak: 2 });
  assert.deepEqual(pull('d', '', 0, -1, -1, '', '', m + 1, 5, 3), [id]);
  assert.deepEqual(fields(), ['dead', 'elite', false, null, null, MINUTE + 60000, 5, 3, 'DE', 'Berlin', 'eski', 2]);
  // Aynı andaki ya da daha eski sonuç alınmaz.
  assert.deepEqual([pull('a', 'e', 1, 1, 1, 'US', 'x', m + 1, 9, 9), pull('a', 'e', 1, 1, 1, 'US', 'x', m, 9, 9)], [[], []]);
  assert.deepEqual(fields(), ['dead', 'elite', false, null, null, MINUTE + 60000, 5, 3, 'DE', 'Berlin', 'eski', 2]);
});

test('birleştirme: favori ve "benim" işaretleri, işaret damgası yeni olandan birlikte alınır; yalnızca işaret değişse de güncelleme bildirilir', () => {
  const id = 'http://8.8.4.4:3128';
  const m = MINUTE / 60000;
  const local = freshLocal({ proxies: new Map([[id, px({ host: '8.8.4.4', port: 3128, lastCheck: MINUTE, fav: true, mine: false, flagTs: MINUTE })]]) });
  const p = local.proxies.get(id);
  const pull = (flags, fts) => mergeSnapshot(local, { v: 1, ts: NOW, proxies: [['h', '8.8.4.4', 3128, 'a', 'e', 1, 300, 200, '', '', m, 1, 0, flags, fts, 's']] }, { now: NOW }).updated;
  // Daha eski ya da aynı andaki işaret: yereldeki kalır.
  assert.deepEqual([pull(2, m - 1), pull(2, m)], [[], []]);
  assert.deepEqual([p.fav, p.mine, p.flagTs], [true, false, MINUTE]);
  assert.deepEqual(pull(2, m + 1), [id]);
  assert.deepEqual([p.fav, p.mine, p.flagTs], [false, true, MINUTE + 60000]);
});

test('K24: eşit damgada yereldeki şifre kalır; aynı kimlik bilgisi damgalı gelirse yalnızca damga alınır', () => {
  const id = 'http://8.8.4.4:3128';
  const at = MINUTE + 1234;
  const mk = (o) => freshLocal({ proxies: new Map([[id, px({ host: '8.8.4.4', port: 3128, status: 'new', mine: true, lastCheck: 0, user: 'bob', ...o })]]) });
  const pull = (local, pass) => mergeSnapshot(local, { v: 1, ts: NOW, proxies: [['h', '8.8.4.4', 3128, 'n', '', -1, -1, -1, '', '', 0, 0, 0, 2, 0, 'manual', 'bob', pass, at / 60000]] }, { now: NOW }).updated;
  // Şifreyi aynı anda değiştiren iki cihaz kendi değerini korur: eşitlikte alınsaydı her eşitlemede yer değiştirirlerdi.
  const A = mk({ pass: 'benimki', credTs: at });
  assert.deepEqual(pull(A, 'onunki'), []);
  assert.deepEqual([A.proxies.get(id).pass, A.proxies.get(id).credTs], ['benimki', at]);
  // Yükseltmeden kalan damgasız şifre aynı değerle damgalı gelirse değişiklik bildirilmez.
  const B = mk({ pass: 'pw' });
  assert.deepEqual(pull(B, 'pw'), []);
  assert.deepEqual([B.proxies.get(id).pass, B.proxies.get(id).credTs], ['pw', at]);
});

test('K24: kimlik bilgisinin değişme anı diğer cihaza milisaniyesiyle ulaşır', () => {
  // Kesirli dakikanın çarpımı bazı tarihlerde (2035 gibi) tam milisaniyenin hemen altında kalır: aşağı
  // yuvarlansaydı damga her aktarımda bir milisaniye geriye giderdi.
  const base = Date.UTC(2035, 0, 1);
  const list = Array.from({ length: 100 }, (_, i) => px({ host: `9.9.9.${i + 1}`, status: 'new', mine: true, lastCheck: 0, user: 'bob', pass: 'pw', credTs: base + i * 7 }));
  const B = freshLocal();
  mergeSnapshot(B, wire(buildSnapshot(state(list), 1000)), { now: base + 60000 });
  assert.deepEqual(list.map((p) => B.proxies.get(p.id).credTs), list.map((p) => p.credTs));
});

test('başka sürümün (v ≠ 1) özeti ve boş özet hiç uygulanmaz', () => {
  const body = { ts: NOW, settings: { timeout: 5000 }, settingsTs: NOW, sources: [custom('custom-a')], sourcesTs: NOW, srcDel: [['custom-b', NOW]], proxies: [row('8.8.4.4')] };
  const mk = () => freshLocal({ proxies: new Map([['http://1.2.3.4:80', px({})]]) });
  // Sürümü tanınmayan özetin hiçbir bölümü (proxy, ayar, kaynak, silme kaydı) alınmaz: alanları başka anlam taşıyabilir.
  for (const snap of [null, undefined, 0, '', { ...body }, { ...body, v: 2 }, { ...body, v: 0 }, { ...body, v: '1' }, { ...body, v: null }]) {
    const local = mk();
    assert.deepEqual(mergeSnapshot(local, snap, { now: NOW }), NOTHING, JSON.stringify(snap?.v));
    assert.deepEqual(flat(local), flat(mk()));
  }
  assert.deepEqual(mergeSnapshot(mk(), { ...body, v: 1 }, { now: NOW }), { ...NOTHING, added: ['http://8.8.4.4:8080'], settings: true, sources: true });
});

// ---------------------------------------------------------------- K10: sınır değerleri ve bozuk girişler

test('K10: kaynak doğrulamasının sınır değerleri: 64 karakterlik kimlik, dört tür, on adres ve 2047 karakterlik adres geçerlidir', () => {
  const ok = custom('custom-ok');
  const all = ['http', 'socks4', 'socks5', 'auto'];
  const url = (n) => 'https://ornek.com/' + 'a'.repeat(n - 18);
  assert.equal(cleanSource({ ...ok, id: 'x'.repeat(64) }).id.length, 64);
  assert.deepEqual([cleanSource({ ...ok, types: all }).types, cleanSource({ ...ok, autoTypes: all }).autoTypes], [all, all]);
  assert.equal(cleanSource({ ...ok, feeds: Array(10).fill(ok.feeds[0]) }).feeds.length, 10);
  assert.equal(cleanSource({ ...ok, feeds: [{ type: 'http', url: url(2047) }] }).feeds[0].url.length, 2047);
  assert.equal(validSource({ ...ok, feeds: [{ type: 'http', url: url(2048) }] }), false);
  // Adres metin olmalıdır: tek öğeli dizi, metne çevrilince geçerli bir adres gibi görünür.
  for (const u of [['https://ornek.com/l.txt'], { href: 'https://ornek.com/l.txt' }]) assert.equal(validSource({ ...ok, feeds: [{ type: 'http', url: u }] }), false);
});

test('K10: bir özette aynı kimliği taşıyan iki kaynak varsa yalnızca ilki alınır', () => {
  const local = freshLocal({ sources: [custom('custom-var', { name: 'yerel' }), ...defaults()], srcTs: { 'custom-var': 5 } });
  const sources = [custom('custom-yeni', { name: 'ilk' }), custom('custom-yeni', { name: 'ikinci' }), custom('custom-var', { name: 'ilk' }), custom('custom-var', { name: 'ikinci' }), { id: 'fpl', enabled: false }, { id: 'fpl', enabled: true, types: ['http'] }];
  assert.ok(mergeSnapshot(local, { v: 1, ts: NOW, sourcesTs: 9, sources }, { now: NOW }).sources);
  assert.deepEqual(local.sources.filter((s) => s.custom).map((s) => [s.id, s.name]), [['custom-yeni', 'ilk'], ['custom-var', 'ilk']]);
  assert.deepEqual(local.sources.find((s) => s.id === 'fpl'), { ...DEFAULT_SOURCES.find((s) => s.id === 'fpl'), enabled: false });
  assert.equal(new Set(local.sources.map((s) => s.id)).size, local.sources.length); // listede yinelenen kimlik yok
});

test('K10: hazır kaynak biçiminde gelen kayıt kullanıcı kaynağını değiştiremez; tanınmayan hazır kaynak ve hazır kaynak kimliğini taşıyan kullanıcı kaynağı alınmaz', () => {
  const local = freshLocal({ sources: [custom('custom-a', { types: ['http'] }), ...defaults().filter((s) => s.id !== 'monosans')] });
  const before = wire(local.sources);
  // "monosans" bu cihazın listesinde yok: kimliği yine de hazır kaynağa ayrılmıştır.
  const sources = [{ id: 'custom-a', enabled: false, types: ['socks5'] }, { id: 'gelecek-kaynak', enabled: true }, custom('monosans'), custom('fpl')];
  for (const stamps of [{ sourcesTs: 9 }, { sourcesTs: 9, srcTs: { 'custom-a': 9, 'gelecek-kaynak': 9, monosans: 9, fpl: 9 } }]) {
    assert.deepEqual(mergeSnapshot(local, { v: 1, ts: NOW, sources, ...stamps }, { now: NOW }), NOTHING);
    assert.deepEqual([local.sources, local.srcTs, local.sourcesTs], [before, {}, 0]);
  }
});

test('K10: bozuk silme kayıtları yok sayılır; aynı kaynağın birden çok kaydından en yenisi geçerlidir', () => {
  const bad = [null, 7, 'custom-a', {}, { 0: 'custom-a', 1: NOW }, [], ['custom-a'], ['custom-a', 'x'], ['custom-a', 0], ['custom-a', -5], ['custom-a', null], [5, NOW], [['custom-a'], NOW], ['__proto__', NOW], ['a b', NOW], ['-x', NOW]];
  const local = freshLocal();
  // Geçerli tek bir kayıt yok: damgasız gelen kaynak alınır, kayıt listesi boş kalır.
  assert.ok(mergeSnapshot(local, { v: 1, ts: NOW, sources: [custom('custom-a')], srcTs: {}, srcDel: bad }, { now: NOW }).sources);
  assert.deepEqual([local.sources.filter((s) => s.custom).map((s) => s.id), local.srcDel, local.srcTs], [['custom-a'], [], {}]);
  for (const srcDel of [[['custom-b', 300], ['custom-b', 100]], [['custom-b', 100], ['custom-b', 300]]]) {
    const d = freshLocal();
    mergeSnapshot(d, { v: 1, ts: NOW, srcDel }, { now: NOW });
    assert.deepEqual(d.srcDel, [['custom-b', 300]]);
  }
});

test('K10: özetteki damga haritası nesne değilse (dizi, metin, sayı) yok sayılır: özet eski sürümünki gibi tek damgasıyla okunur', () => {
  for (const junk of [[], [9], 'x', 7, true, null]) {
    const local = freshLocal();
    const r = mergeSnapshot(local, { v: 1, ts: NOW, settings: { timeout: 5000 }, settingsTs: 40, keyTs: junk, sources: [{ id: 'fpl', enabled: false }], sourcesTs: 50, srcTs: junk }, { now: NOW });
    assert.deepEqual([r.settings, r.sources, local.settings.timeout, local.keyTs, local.srcTs], [true, true, 5000, { timeout: 40 }, { fpl: 50 }], JSON.stringify(junk));
  }
});

test('K10: saati ileride olan eski sürüm cihazın tek damgası da sınırlanır', () => {
  const FUTURE = NOW + YEAR;
  const LIMIT = NOW + MIN5;
  const local = freshLocal();
  // Eski sürüm damga haritası göndermez: gönderdiği her ayar ve kaynak, özetin tek damgasını alır.
  const snap = { v: 1, ts: FUTURE, device: 'eski-ileri', settings: { timeout: 5000 }, settingsTs: FUTURE, sources: [{ id: 'fpl', enabled: false }, custom('custom-b')], sourcesTs: FUTURE };
  const r = mergeSnapshot(local, snap, { now: NOW });
  assert.ok(r.settings && r.sources);
  assert.deepEqual([local.keyTs, local.settingsTs], [{ timeout: LIMIT }, LIMIT]);
  assert.deepEqual([local.srcTs, local.sourcesTs], [{ fpl: LIMIT, 'custom-b': LIMIT }, LIMIT]);
});

test('K10: türü uymayan ayar hiç alınmaz: metin olarak gelen sayı, sayı olarak gelen metin, metin olmayan giriş içeren liste', () => {
  // Ayar formu "5000" metnini sayıya çevirir; senkronda aynı metin kabul edilmez. Bozuk girişli liste ayıklanmaz, atılır.
  const picked = { lang: ['tr'], judgeUrl: 123, timeout: '5000', concurrency: '20', sslTest: 0, geo: 'false', siteTest: 1, sites: 'https://example.org/', autoTestAfterDownload: null, watchMinutes: null, recheckMinutes: [30], bypass: ['a.example', 7], routeOnly: 'true', onlySites: [['x.example']] };
  // Senkronlanan her ayar için: sayıya metin, metne sayı, aç/kapa ayarına 0 ya da 1, listeye tek metin.
  const wrong = (def) => (Array.isArray(def) ? 'a.example' : typeof def === 'number' ? String(def + 1) : typeof def === 'string' ? 7 : +!def);
  const every = Object.fromEntries(Object.entries(synced(DEFAULT_SETTINGS)).map(([k, def]) => [k, wrong(def)]));
  for (const settings of [picked, every]) {
    const local = freshLocal();
    assert.deepEqual(mergeSnapshot(local, { v: 1, ts: NOW, settingsTs: NOW, settings }, { now: NOW }), NOTHING);
    assert.deepEqual([local.settings, local.keyTs, local.settingsTs], [sanitizeSettings(), {}, 0]);
  }
});

test('K10: tam sınırdaki (5 dakika ilerideki) damga dokunulmaz, bir milisaniye sonrası şimdiye çekilir; her tür damga tek başına bildirilir', () => {
  const LIMIT = NOW + MIN5;
  const id = 'http://1.2.3.4:80';
  const mk = (at) => freshLocal({ proxies: new Map([[id, px({ lastCheck: at, flagTs: at, credTs: at })]]), settingsTs: at, sourcesTs: at, keyTs: { timeout: at }, srcTs: { fpl: at }, srcDel: [['custom-x', at]], status: [{ seenTs: at, lastPush: at, lastPull: at, lastCheck: at }] });
  // Gelen damgalar da tam bu sınıra çekilir: sınırdaki değer "ileride" sayılsaydı her birleştirmede yeniden düzeltilirdi.
  const edge = mk(LIMIT);
  assert.deepEqual(clampLocalStamps(edge, NOW), { ids: [], meta: false });
  assert.deepEqual(flat(edge), flat(mk(LIMIT)));
  const over = mk(LIMIT + 1);
  assert.deepEqual(clampLocalStamps(over, NOW), { ids: [id], meta: true });
  assert.deepEqual(flat(over), flat({ ...mk(NOW), status: [{ seenTs: 0, lastPush: NOW, lastPull: NOW, lastCheck: NOW }] }));
  // Çağıran, "meta" doğruysa senkron durumunu kaydeder: tek bir ileri damga da bildirilmelidir.
  const F = NOW + YEAR;
  for (const part of [{ keyTs: { timeout: F } }, { srcTs: { fpl: F } }, { srcDel: [['custom-x', F]] }, { settingsTs: F }, { sourcesTs: F }, { status: [{ lastPush: F }] }, { status: [{ seenTs: F }] }]) {
    assert.deepEqual(clampLocalStamps(freshLocal(part), NOW), { ids: [], meta: true }, JSON.stringify(part));
  }
  assert.deepEqual(clampLocalStamps(freshLocal({ proxies: new Map([[id, px({ lastCheck: F })]]) }), NOW), { ids: [id], meta: false });
});

test('K10: bir özetten en çok 1000 kaynak işlenir', () => {
  const sources = Array.from({ length: 1005 }, (_, i) => custom(`custom-${i}`));
  const local = freshLocal();
  assert.ok(mergeSnapshot(local, { v: 1, ts: NOW, sourcesTs: 5, sources }, { now: NOW }).sources);
  assert.deepEqual(local.sources.filter((s) => s.custom).map((s) => s.id), sources.slice(0, 1000).map((s) => s.id));
});

test('K10: açılmış özet tam 8 MB olabilir; bir bayt fazlası reddedilir', async () => {
  const MB8 = 8 * 1024 * 1024;
  // Ölçülen, JSON metnidir: iki tırnak da sayılır.
  assert.equal((await decompress(await compress('x'.repeat(MB8 - 2)))).length, MB8 - 2);
  await assert.rejects(decompress(await compress('x'.repeat(MB8 - 1))), /^Error: e\.syncTooLarge$/);
});

// ---------------------------------------------------------------- K21: ayar ve kaynak birleştirmesinin kuralları

test('K21: ilk alımdan önce gönderen yeni cihazın hiç değiştirmediği ayar ve kaynaklar diğer cihazınkileri ezmez', () => {
  const A = device('A');
  A.saveSettings(CUSTOM_SETTINGS, T + 1000);
  A.saveSources(withCustoms(A.sources), T + 2000);
  const wantSettings = synced(A.settings);
  const wantSources = byId(A.sources);
  // B, A'nın özetini hiç almadan gönderdi: değiştirmediği her ayar ve kaynak varsayılan ve damgasızdır; özetin
  // eski sürümler için taşıdığı tek damga ise A'nın bütün damgalarından yenidir.
  const B = device('B');
  B.saveSettings({ lang: 'tr' }, T + 5000);
  B.saveSources(toggle(B.sources, 'spys', true), T + 5100);
  const snapB = B.push();
  assert.deepEqual([snapB.keyTs, snapB.srcTs, snapB.settingsTs, snapB.sourcesTs], [{ lang: T + 5000 }, { spys: T + 5100 }, T + 5000, T + 5100]);
  const r = A.pull(snapB, T + 6000);
  assert.ok(r.settings && r.sources);
  assert.deepEqual(synced(A.settings), { ...wantSettings, lang: 'tr' });
  assert.deepEqual(byId(A.sources), { ...wantSources, spys: { id: 'spys', enabled: true } });
});

test('K21: yerelde damga haritaları, silme listesi ya da kaynak listesi yoksa birleştirme onları kurar', () => {
  // 1.2.7'den kalan durum: yalnızca tek damgalar var. Çağıran, birleştirmeden sonra haritaları local'den geri alır.
  const local = { proxies: new Map(), settings: sanitizeSettings(), settingsTs: 0, sourcesTs: 0 };
  const snap = { v: 1, ts: NOW, settings: { timeout: 5000 }, keyTs: { timeout: 40 }, sources: [custom('custom-a')], srcTs: { 'custom-a': 50 }, srcDel: [['custom-b', 60]] };
  assert.deepEqual(mergeSnapshot(local, wire(snap), { now: NOW }), { ...NOTHING, settings: true, sources: true });
  assert.deepEqual([local.keyTs, local.srcTs, local.srcDel, local.settingsTs, local.sourcesTs], [{ timeout: 40 }, { 'custom-a': 50 }, [['custom-b', 60]], 40, 60]);
  assert.deepEqual(local.sources, [cleanSource(custom('custom-a'))]);
  // Kayıttan bozuk (nesne olmayan) gelen harita ve liste de yenisiyle değiştirilir.
  for (const junk of [[], 'x', 7, null]) {
    const d = freshLocal({ keyTs: junk, srcTs: junk, srcDel: junk });
    mergeSnapshot(d, wire(snap), { now: NOW });
    assert.deepEqual([d.keyTs, d.srcTs, d.srcDel], [{ timeout: 40 }, { 'custom-a': 50 }, [['custom-b', 60]]], JSON.stringify(junk));
  }
});

test('K21: ayar ve liste damgası geriye gitmez; alınan en yeni değişikliğin anına ilerler', () => {
  const pull = (local, snap) => mergeSnapshot(local, { v: 1, ts: NOW, ...snap }, { now: NOW });
  // Yerel damga daha yeni (başka bir ayar / kaynak sonradan değişmiş): daha eski bir değişiklik alınsa da yerinde kalır.
  const A = freshLocal({ settingsTs: 900, sourcesTs: 900 });
  assert.deepEqual(pull(A, { settings: { timeout: 5000 }, keyTs: { timeout: 500 }, sources: [custom('custom-a')], srcTs: { 'custom-a': 500 } }), { ...NOTHING, settings: true, sources: true });
  assert.deepEqual([A.keyTs, A.settingsTs, A.srcTs, A.sourcesTs], [{ timeout: 500 }, 900, { 'custom-a': 500 }, 900]);
  // Yeni kaynak, değişen seçim ve silme kaydı: her biri tek başına liste damgasını ilerletir.
  const B = freshLocal({ sourcesTs: 100 });
  pull(B, { sources: [custom('custom-a')], srcTs: { 'custom-a': 500 } });
  assert.equal(B.sourcesTs, 500);
  pull(B, { sources: [{ id: 'fpl', enabled: false }], srcTs: { fpl: 600 } });
  assert.equal(B.sourcesTs, 600);
  pull(B, { srcDel: [['custom-yok', 700]] });
  assert.equal(B.sourcesTs, 700);
  // Damgasız (hiç değiştirilmemiş sayılan) yeni kaynak alınır ama damga haritasına girmez.
  pull(B, { sources: [custom('custom-u')], srcTs: {} });
  assert.deepEqual([B.sources[0].id, B.srcTs, B.sourcesTs], ['custom-u', { 'custom-a': 500, fpl: 600 }, 700]);
});

test('K21: silme kaydı kaynağın özetteki hâlinden eski değilse kaynak alınmaz; silindikten sonra düzenlenmiş hâli alınır', () => {
  const snapOf = (srcAt, delAt) => ({ v: 1, ts: NOW, sources: [custom('custom-x')], srcTs: { 'custom-x': srcAt }, srcDel: delAt ? [['custom-x', delAt]] : [] });
  const customs = (d) => d.sources.filter((s) => s.custom).map((s) => s.id);
  // Gönderenin kendi kaydı: daha yeni ya da aynı andaysa kaynak onda silinmiştir (kayıt her durumda saklanır).
  for (const [srcAt, delAt, want] of [[100, 200, []], [200, 200, []], [300, 200, ['custom-x']]]) {
    const local = freshLocal();
    assert.equal(mergeSnapshot(local, snapOf(srcAt, delAt), { now: NOW }).sources, want.length > 0, `${srcAt}/${delAt}`);
    assert.deepEqual([customs(local), local.srcDel], [want, [['custom-x', 200]]], `${srcAt}/${delAt}`);
  }
  // Bu cihazın kaydı: aynı andaki hâl geri gelmez, sonradan düzenlenmiş hâl gelir.
  for (const [srcAt, want] of [[499, []], [500, []], [501, ['custom-x']]]) {
    const local = freshLocal({ srcDel: [['custom-x', 500]] });
    mergeSnapshot(local, snapOf(srcAt), { now: NOW });
    assert.deepEqual(customs(local), want, String(srcAt));
  }
});

test('K21: silme kaydı hazır kaynağı silmez; düzenlemeyle aynı andaki silme kaynağı silmez; eski silme kaydı yenisinin yerini almaz', () => {
  const local = freshLocal({ sources: [custom('custom-a'), ...toggle(defaults(), 'monosans', true)], srcTs: { 'custom-a': 100, monosans: 50 }, srcDel: [['custom-z', 200]] });
  const r = mergeSnapshot(local, { v: 1, ts: NOW, srcDel: [['monosans', 900], ['fpl', 900], ['custom-a', 100], ['custom-z', 150]] }, { now: NOW });
  assert.equal(r.sources, false);
  assert.deepEqual(local.sources.map((s) => s.id), ['custom-a', ...DEFAULT_SOURCES.map((s) => s.id)]);
  assert.deepEqual([local.sources.find((s) => s.id === 'monosans').enabled, local.srcTs['custom-a'], local.srcTs.monosans], [true, 100, 50]);
  assert.deepEqual(local.srcDel.find((d) => d[0] === 'custom-z'), ['custom-z', 200]);
  // Bir milisaniye sonraki silme geçerlidir.
  assert.equal(mergeSnapshot(local, { v: 1, ts: NOW, srcDel: [['custom-a', 101]] }, { now: NOW }).sources, true);
  assert.deepEqual(local.sources.map((s) => s.id), DEFAULT_SOURCES.map((s) => s.id));
});

test('K21: hazır kaynağın tür seçimi de damgası yeni olandan alınır; seçim kaldırılınca alan da kalkar', () => {
  const def = DEFAULT_SOURCES.find((s) => s.id === 'monosans');
  const local = freshLocal({ sources: defaults().map((s) => (s.id === 'monosans' ? { ...s, lastFetch: 7 } : s)) });
  const mono = () => local.sources.find((s) => s.id === 'monosans');
  const pull = (sel, at) => mergeSnapshot(local, { v: 1, ts: NOW, sources: [{ id: 'monosans', ...sel }], srcTs: { monosans: at } }, { now: NOW }).sources;
  assert.ok(pull({ enabled: true, types: ['socks5'] }, 10));
  assert.deepEqual(mono(), { ...def, enabled: true, types: ['socks5'], lastFetch: 7 }); // adı, adresleri ve istatistiği yerinde
  assert.ok(pull({ enabled: true, types: ['http', 'socks4'] }, 20));
  assert.deepEqual(mono().types, ['http', 'socks4']);
  assert.equal(pull({ enabled: false, types: ['socks5'] }, 15), false); // daha eski seçim
  assert.ok(pull({ enabled: true }, 30));
  assert.deepEqual(mono(), { ...def, enabled: true, lastFetch: 7 });
});

test('K21: uzaktan yenilenen kullanıcı kaynağı gelen hâlini alır (kaldırılan tür seçimi burada da kalkar); bu cihazın indirme istatistikleri ve süren indirmenin sayaçları korunur', () => {
  const stats = { lastFetch: 9, lastCount: 5, lastNew: 1, lastRemoved: 2, error: 'timeout', failed: 3, stat: { count: 1 } };
  const local = freshLocal({ sources: [{ ...custom('custom-a', { types: ['http'], autoTypes: ['socks5'], mine: true }), ...stats }, ...defaults()], srcTs: { 'custom-a': 5 } });
  const remote = { ...custom('custom-a', { name: 'Yeni ad' }), lastFetch: 1, lastCount: 1, lastNew: 7, lastRemoved: 7, error: 'x', failed: 9, stat: {} };
  assert.ok(mergeSnapshot(local, { v: 1, ts: NOW, sources: [remote], srcTs: { 'custom-a': 9 } }, { now: NOW }).sources);
  assert.deepEqual(local.sources[0], { ...cleanSource(remote), ...stats });
  assert.deepEqual(['types' in local.sources[0], 'autoTypes' in local.sources[0], local.sources[0].mine], [false, false, false]);
});

test('özet: bozuk yerel kaynak girmez; damga haritaları yalnızca özetteki ayar ve kaynakları adlandırır; silme kayıtları temizlenir', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const broken = { id: 'custom-bozuk', custom: true, name: 'x', enabled: true, feeds: [{ type: 'http', url: 'ftp://ornek.com/l.txt' }] };
  const st = {
    proxies: [], device: 'devA', settings: sanitizeSettings({ timeout: 5000, driveClientId: 'kimlik' }), settingsTs: 10,
    keyTs: { timeout: 50, driveClientId: 60, syncChrome: 70, evil: 80, lang: 0, concurrency: 'x' },
    sources: [custom('custom-a'), broken, null, ...defaults()], sourcesTs: 10,
    srcTs: { 'custom-a': 30, 'custom-bozuk': 99, 'custom-yok': 99, fpl: 0 },
    srcDel: [['custom-old', 40], ['custom-old', 90], 'bozuk', ['__proto__', 95], ['custom-z', 'x']],
  };
  const snap = buildSnapshot(st, 10);
  assert.deepEqual([snap.v, snap.device, snap.ts], [1, 'devA', NOW]);
  // Özet ayarların kopyasından kurulur: cihazda kalan ayarlar özete girmez ama cihazın kendi ayarlarından da silinmez.
  assert.deepEqual([snap.settings, st.settings], [synced(st.settings), sanitizeSettings({ timeout: 5000, driveClientId: 'kimlik' })]);
  assert.deepEqual(snap.sources.map((s) => s.id), ['custom-a', ...DEFAULT_SOURCES.map((s) => s.id)]);
  assert.deepEqual([snap.keyTs, snap.srcTs, snap.srcDel], [{ timeout: 50 }, { 'custom-a': 30 }, [['custom-old', 90]]]);
  // Eski sürümlerin baktığı tek damga, özete giren en yeni değişikliğin anıdır: cihazda kalan ayarın ya da özete
  // girmeyen kaynağın damgası onu ilerletmez (ilerletseydi eski cihaz bütün ayarlarını bu özetle değiştirirdi).
  assert.deepEqual([snap.settingsTs, snap.sourcesTs], [50, 90]);
  assert.equal(buildSnapshot({ ...st, srcTs: { 'custom-a': 95 } }, 10).sourcesTs, 95);
  // Geçersiz tek damga 0 sayılır (özete NaN yazılmaz).
  for (const bad of [undefined, null, NaN, '5', -1, Infinity]) {
    const s = buildSnapshot({ ...st, settingsTs: bad, sourcesTs: bad, keyTs: {}, srcTs: {}, srcDel: [] }, 10);
    assert.deepEqual([s.settingsTs, s.sourcesTs], [0, 0], String(bad));
  }
  // Damga haritası olmayan (ya da nesne olmayan) durumun özetinde de harita yoktur: alıcı tek damgaya bakar.
  for (const [maps, dels] of [[undefined, undefined], [null, null], [[], {}], ['x', 'x'], [7, 7]]) {
    const s = buildSnapshot({ ...st, keyTs: maps, srcTs: maps, srcDel: dels }, 10);
    assert.deepEqual(Object.keys(s), ['v', 'ts', 'device', 'settings', 'settingsTs', 'sources', 'sourcesTs', 'acks', 'proxies'], String(maps));
    assert.deepEqual([s.settingsTs, s.sourcesTs], [10, 10]);
  }
});

test('K21: stampSettings yalnızca verilen ayarlara bakar; önceki ya da yeni ayarlar yoksa hata vermez', () => {
  const s0 = sanitizeSettings();
  // Yeni nesnede olmayan ayar "değişti" sayılmaz.
  assert.deepEqual(stampSettings(s0, { timeout: 9000, lang: s0.lang }, { geo: 5 }, 100), { keyTs: { geo: 5, timeout: 100 }, changed: true });
  for (const none of [{}, null, undefined]) assert.deepEqual(stampSettings(s0, none, { geo: 5 }, 100), { keyTs: { geo: 5 }, changed: false });
  // Önceki ayarlar yoksa verilen her ayar yenidir (cihaza özgü olanlar yine damgalanmaz).
  assert.deepEqual(stampSettings(undefined, s0, undefined, 100), { keyTs: Object.fromEntries(Object.keys(synced(s0)).map((k) => [k, 100])), changed: true });
});

test('K21: stampSources: listeden çıkan hazır kaynak için silme kaydı tutulmaz; tek değişiklik bir silme olsa da bildirilir; silme kaydının anı geriye gitmez', () => {
  const prev = [custom('custom-a'), custom('custom-b'), ...defaults()];
  const srcTs = { 'custom-a': 1, 'custom-b': 2, fpl: 3, monosans: 4 };
  // Hazır kaynak her cihazın kendi listesindedir: yokluğu silme değildir, seçiminin damgası da kalır.
  const r1 = stampSources(prev, defaults().filter((s) => s.id !== 'monosans'), srcTs, [['custom-b', 500]], 100);
  assert.deepEqual(r1, { srcTs: { fpl: 3, monosans: 4 }, srcDel: [['custom-b', 500], ['custom-a', 100]], changed: true });
  assert.deepEqual(stampSources(prev, prev.slice(1), srcTs, [], 100), { srcTs: { 'custom-b': 2, fpl: 3, monosans: 4 }, srcDel: [['custom-a', 100]], changed: true });
  // Önceki ya da yeni liste yoksa hata vermez.
  assert.deepEqual(stampSources(undefined, [custom('custom-a')], undefined, undefined, 100), { srcTs: { 'custom-a': 100 }, srcDel: [], changed: true });
  assert.deepEqual(stampSources([custom('custom-a'), ...defaults()], null, { 'custom-a': 1 }, [], 100), { srcTs: {}, srcDel: [['custom-a', 100]], changed: true });
});

test('K21: initSyncMeta eksik ya da bozuk kayıtta boş haritalar verir; kayıtta olmayan ayar, tanınmayan hazır kaynak ve hazır kaynak kimliğini taşıyan kullanıcı kaynağı damgalanmaz', () => {
  for (const args of [[], [{}], [{ settings: null, sources: null }], [{ settings: 'x', sources: 'x', settingsTs: 'x', sourcesTs: {} }], [{ settings: [], sources: {} }]]) {
    assert.deepEqual(initSyncMeta(...args), { keyTs: {}, srcTs: {} }, JSON.stringify(args));
  }
  // Kayıtta yalnızca bir kısmı olan ayarların gerisi varsayılan sayılır.
  assert.deepEqual(initSyncMeta({ settings: { timeout: 5000, lang: 'auto', evil: 1 }, settingsTs: 500 }).keyTs, { timeout: 500 });
  const sources = [custom('custom-a'), custom('monosans'), { id: 'bilinmeyen', enabled: true }, { id: 'fpl', enabled: false }];
  assert.deepEqual(initSyncMeta({ sources, sourcesTs: 700 }).srcTs, { 'custom-a': 700, fpl: 700 });
  // Haritalardan yalnızca biri eksikse öbürü aynen döner.
  const keyTs = { lang: 9 };
  assert.ok(initSyncMeta({ sources, sourcesTs: 700, keyTs }).keyTs === keyTs);
});

test('saat verilmezse şimdiki an kullanılır: düzeltmede geçmişteki damga yerinde kalır, yeni değişiklik şimdiyle damgalanır', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  // Arka plan, damga düzeltmesini saat vermeden çağırır.
  const local = freshLocal({ settingsTs: NOW - 1000, sourcesTs: NOW + YEAR });
  assert.deepEqual(clampLocalStamps(local), { ids: [], meta: true });
  assert.deepEqual([local.settingsTs, local.sourcesTs], [NOW - 1000, NOW]);
  assert.deepEqual([clampTs(NOW - 1000), clampTs(NOW + YEAR)], [NOW - 1000, NOW + MIN5]);
  assert.equal(stampSettings({ timeout: 1 }, { timeout: 2 }, {}).keyTs.timeout, NOW);
  const r = stampSources([custom('custom-a')], [custom('custom-b')], {}, []);
  assert.deepEqual([r.srcTs, r.srcDel], [{ 'custom-b': NOW }, [['custom-a', NOW]]]);
});

// ---------------------------------------------------------------- K49: liste ve silme kaydı sınırları

test('K49: liste doluyken gelen yeni satır atlanır; ardından gelen bilinen kaydın test sonucu yine alınır', () => {
  const local = freshLocal({ proxies: new Map([px({ host: '1.1.1.1' }), px({ host: '1.1.1.2', lastCheck: NOW - 600e3, latency: 500 })].map((p) => [p.id, p])) });
  const newer = ['h', '1.1.1.2', 80, 'a', 'e', 1, 300, 111, 'DE', '', Math.round(NOW / 60000), 1, 0, 0, 0, 's'];
  const r = mergeSnapshot(local, { v: 1, ts: NOW, proxies: [row('2.2.2.1'), newer, row('2.2.2.2')] }, { maxProxies: 2 });
  assert.deepEqual([r.added, r.updated, local.proxies.size, local.proxies.get('http://1.1.1.2:80').latency], [[], ['http://1.1.1.2:80'], 2, 111]);
});

test('K49: bir özetin silme kayıtlarından ilk 200\'ü okunur; birleştirmeden sonra en yeni 200 kayıt saklanır', () => {
  const old = Array.from({ length: 150 }, (_, i) => [`custom-eski${i}`, 150 - i]);
  const fresh = Array.from({ length: 200 }, (_, i) => [`custom-yeni${i}`, 2000 - i]);
  // Gönderen en çok 200 kayıt yollar: 201. kayıt okunmaz, adını taşıdığı kaynak da silinmez.
  const A = freshLocal({ sources: [custom('custom-a'), ...defaults()], srcTs: { 'custom-a': 5 }, srcDel: wire(old) });
  assert.equal(mergeSnapshot(A, { v: 1, ts: NOW, srcDel: [...fresh, ['custom-a', 5000]] }, { now: NOW }).sources, false);
  assert.ok(A.sources.some((s) => s.id === 'custom-a'));
  assert.deepEqual(A.srcDel, fresh); // 350 kayıttan en yeni 200'ü, yeniden eskiye
  const B = freshLocal({ srcDel: wire(old) });
  mergeSnapshot(B, { v: 1, ts: NOW, srcDel: fresh.slice(0, 120) }, { now: NOW });
  assert.deepEqual(B.srcDel, [...fresh.slice(0, 120), ...old.slice(0, 80)]);
});

// ---------------------------------------------------------------- storage.sync paketi

// Tarayıcının sınırları (QUOTA_BYTES_PER_ITEM, QUOTA_BYTES); bir öğenin boyutu anahtarı + JSON değeridir.
const ITEM_QUOTA = 8192;
const TOTAL_QUOTA = 102400;
const stored = (items) => Object.entries(items).map(([k, v]) => k.length + JSON.stringify(v).length);
const sum = (list) => list.reduce((a, b) => a + b, 0);
// Sıkıştırılmış veri için bütçe: toplam sınırdan, anahtarlar ve meta kaydı için 500 bayt pay düşülür.
const BUDGET = SYNC_TOTAL_BYTES - 500;

test('storage.sync paketi: meta kaydı ya da bir parça eksikse özet yok sayılır; eski yazımdan kalan fazladan parçalar okunmaz', async () => {
  const snap = { v: 1, ts: NOW, device: 'devA', proxies: [row('8.8.4.4')] };
  const data = await compress(snap);
  const items = { pxs_meta: { parts: 3 }, pxs_0: data.slice(0, 20), pxs_1: data.slice(20, 40), pxs_2: data.slice(40) };
  assert.deepEqual(await unpackFromChromeSync(items), snap);
  // Henüz hiç yazılmamış: meta yok ya da parça sayısı yok.
  for (const all of [{}, { pxs_0: data }, { pxs_meta: null, pxs_0: data }, { pxs_meta: {}, pxs_0: data }, { pxs_meta: { parts: 0 }, pxs_0: data }]) {
    assert.equal(await unpackFromChromeSync(all), null, JSON.stringify(all.pxs_meta));
  }
  // Yazım yarıda kalmış: bir parça yok ya da metin değil.
  for (const k of ['pxs_0', 'pxs_1', 'pxs_2']) {
    const { [k]: gone, ...rest } = items;
    assert.deepEqual([await unpackFromChromeSync(rest), await unpackFromChromeSync({ ...items, [k]: 7 })], [null, null], k);
  }
  // Yeni paket yazıldıktan sonra, eskisinin fazladan parçaları silinene kadar yerinde durur.
  assert.deepEqual(await unpackFromChromeSync({ ...items, pxs_3: 'eski', pxs_4: data }), snap);
});

test('storage.sync paketi: meta kaydı ve dönüş değeri yazılan özeti anlatır; proxy sınırı verilmezse 2000\'dir', async () => {
  const list = Array.from({ length: 40 }, (_, i) => px({ host: `7.7.7.${i + 1}`, sslMs: 100 + i, status: i < 30 ? 'alive' : 'dead' }));
  const packed = await packForChromeSync(state(list));
  const { pxs_meta: meta, ...parts } = packed.items;
  const back = await unpackFromChromeSync(packed.items);
  // Sayı, sınır değil yazılan satır sayısıdır; bytes sıkıştırılmış verinin (parçaların toplamının) uzunluğudur.
  assert.deepEqual([back.proxies.length, back.device, Object.keys(parts)], [30, 'devA', ['pxs_0']]);
  assert.deepEqual(meta, { ts: back.ts, device: 'devA', parts: 1, count: 30 });
  assert.deepEqual([packed.count, packed.ts, packed.bytes], [30, back.ts, parts.pxs_0.length]);
  // Sınır verilirse en iyi o kadar proxy yazılır (sığan liste kısaltılmaz).
  const ten = await packForChromeSync(state(list), 10);
  assert.deepEqual([ten.count, (await unpackFromChromeSync(ten.items)).proxies.map((r) => r[6])], [10, [100, 101, 102, 103, 104, 105, 106, 107, 108, 109]]);
  const many = Array.from({ length: 2100 }, (_, i) => px({ host: `7.${(i >> 8) + 1}.7.${i & 255}`, sslMs: i }));
  const big = await packForChromeSync(state(many));
  assert.deepEqual([big.count, big.items.pxs_meta.count, big.bytes < BUDGET], [2000, 2000, true]);
});

test('storage.sync paketi sığmayınca proxy listesi her adımda dörtte bir kısaltılır: favoriler ve kendi proxy\'lerim kalır, en yavaşlar çıkar; öğe ve toplam sınırları aşılmaz', async (t) => {
  t.mock.method(Date, 'now', () => NOW); // özet anı sabit: aynı liste her seferinde aynı boyuta sıkışır
  const N = 9000;
  // 7919 ile 9000 aralarında asaldır: HTTPS süreleri 0…8999'un karışık bir sıralamasıdır.
  const list = Array.from({ length: N }, (_, i) => px({ host: `11.${i >> 16}.${(i >> 8) & 255}.${i & 255}`, port: 1000 + i, sslMs: (i * 7919) % N, latency: i, country: 'US', city: 'Ashburn' + (i % 97) }));
  // Listenin sonunda: ölçümü olmayan favoriler ve kendi proxy'lerim (kimlik bilgileriyle).
  const own = Array.from({ length: 30 }, (_, i) => px({ host: `12.0.0.${i + 1}`, status: i % 2 ? 'dead' : 'new', ssl: null, sslMs: null, latency: null, ...(i % 2 ? { fav: true } : { mine: true, user: 'bob', pass: 'pw' + i }) }));
  const st = state([...list, ...own]);
  const steps = [N + own.length];
  while (steps.at(-1) > 50) steps.push(Math.floor(steps.at(-1) * 0.75));
  const packed = await packForChromeSync(st, steps[0]);
  const at = steps.indexOf(packed.count);
  assert.ok(at > 0, `kalan proxy: ${packed.count}`);
  // Sığan en büyük adım: bir önceki adım bütçeyi aşıyordu.
  assert.ok(packed.bytes <= BUDGET && (await compress(buildSnapshot(st, steps[at - 1]))).length > BUDGET, `${packed.bytes} bayt`);
  const { pxs_meta: meta, ...parts } = packed.items;
  assert.deepEqual(meta, { ts: NOW, device: 'devA', parts: Object.keys(parts).length, count: packed.count });
  assert.deepEqual([packed.bytes, packed.ts], [sum(Object.values(parts).map((p) => p.length)), NOW]);
  // Son parça dışındakiler tam doludur; hiçbir öğe ve toplam, eklentinin ve tarayıcının sınırını aşmaz.
  assert.ok(Object.values(parts).slice(0, -1).every((p) => p.length === SYNC_ITEM_BYTES));
  assert.ok(stored(packed.items).every((n) => n <= ITEM_QUOTA) && sum(stored(packed.items)) <= SYNC_TOTAL_BYTES);
  assert.ok(SYNC_TOTAL_BYTES <= TOTAL_QUOTA && 'pxs_99'.length + SYNC_ITEM_BYTES + 2 <= ITEM_QUOTA);
  const back = await unpackFromChromeSync(packed.items);
  assert.deepEqual(back.proxies.slice(0, own.length).map((r) => r[1]), own.map((p) => p.host));
  assert.deepEqual(back.proxies.slice(own.length).map((r) => r[6]), Array.from({ length: packed.count - own.length }, (_, i) => i));
});

// Sıkıştırma yerine birebir kopya: paketin boyutu bayt bayt hesaplanabilsin (gzip çıktısının boyutu öngörülemez).
class Copy extends TransformStream {
  constructor() {
    super(); // biçim adı ('gzip') TransformStream'e geçmemeli
  }
}

test('storage.sync paketi: veri bütçeye tam sığıyorsa liste kısaltılmaz, bir bayt fazlasında kısaltılır; liste 50 proxy\'ye ya da altına inince kısaltma durur', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const gzip = globalThis.CompressionStream;
  globalThis.CompressionStream = Copy;
  t.after(() => (globalThis.CompressionStream = gzip));
  const N = 1000;
  const list = Array.from({ length: N }, (_, i) => px({ host: `13.0.${i >> 8}.${i & 255}`, sslMs: i }));
  const st = (pad) => state(list, { settings: { judgeUrl: 'http://judge.example/' + 'x'.repeat(pad) } });
  // base64, her 3 baytı 4 karaktere çevirir: dolgu, özeti tam bütçe kadar karaktere kodlanacak boya getirir.
  const pad = (BUDGET / 4) * 3 - Buffer.byteLength(JSON.stringify(buildSnapshot(st(0), N)));
  const exact = await packForChromeSync(st(pad), N);
  assert.deepEqual([exact.bytes, exact.count], [BUDGET, N]);
  // Pay bunun içindir: tam bütçedeki paket, anahtarları ve meta kaydıyla birlikte toplam sınırı aşmaz.
  assert.ok(sum(stored(exact.items)) <= SYNC_TOTAL_BYTES, `toplam ${sum(stored(exact.items))}`);
  const over = await packForChromeSync(st(pad + 1), N);
  assert.deepEqual([over.count, over.bytes < BUDGET], [750, true]);
  // Ayarlar tek başına bütçeyi aşıyor: liste 50'ye ya da altına inince paket olduğu gibi döner; bytes
  // sığmadığını gösterir (yazma hatasını çağıran bildirir).
  const huge = st(120000);
  for (const [max, want] of [[200, 47], [67, 50], [66, 49], [50, 50], [30, 30], [undefined, 46]]) {
    const p = await packForChromeSync(huge, max);
    assert.deepEqual([p.count, p.items.pxs_meta.count, p.bytes > BUDGET], [want, want, true], `sınır ${max}`);
    assert.ok(stored(p.items).every((n) => n <= ITEM_QUOTA));
  }
});

// ---------------------------------------------------------------- K23: Drive dosyası

// Drive'ın küçük bir taklidi: bilinmeyen dosya kimliği 404 verir.
function fakeDrive() {
  const files = new Map();
  const log = [];
  let seq = 0;
  let clock = 0;
  let fail = null;
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const id = decodeURIComponent(u.pathname.split('/').pop());
    log.push(`${method} ${u.pathname}`);
    if (fail?.(method, u)) return new Response('boom', { status: 500 });
    const missing = () => Response.json({ error: { code: 404, message: 'File not found' } }, { status: 404 });
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const list = [...files].map(([id, f]) => ({ id, modifiedTime: f.t }));
      if (u.searchParams.get('orderBy') === 'modifiedTime desc') list.sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1));
      return Response.json({ files: list });
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const newId = 'file' + ++seq;
      files.set(newId, { body: opts.body.split('\r\n\r\n')[2].split('\r\n--')[0], t: new Date(++clock * 1000).toISOString() });
      return Response.json({ id: newId });
    }
    if (u.pathname.startsWith('/upload/drive/v3/files/') && method === 'PATCH') {
      if (!files.has(id)) return missing();
      files.set(id, { body: opts.body, t: new Date(++clock * 1000).toISOString() });
      return Response.json({ id });
    }
    if (u.pathname.startsWith('/drive/v3/files/') && method === 'DELETE') return files.delete(id) ? new Response(null, { status: 204 }) : missing();
    if (u.pathname.startsWith('/drive/v3/files/') && u.searchParams.get('alt') === 'media') return files.has(id) ? new Response(files.get(id).body) : missing();
    return new Response('?', { status: 400 });
  };
  return { files, log, client: createDriveClient({ fetchImpl, getToken: async () => 't' }), failOn: (fn) => (fail = fn) };
}

test('K23: Drive dosyası uzaktan silinmişse yazma onu yeniden oluşturur', async () => {
  const { files, log, client, failOn } = fakeDrive();
  const id1 = await client.write({ v: 1, n: 1 });
  await client.write({ v: 1, n: 2 }, id1);
  assert.deepEqual((await client.read()).data, { v: 1, n: 2 });

  // Başka cihazda bağlantı kaldırıldı / kullanıcı uygulama verisini temizledi: eski kimlik artık 404 verir.
  files.clear();
  assert.equal(await client.read(), null);
  log.length = 0;
  const id2 = await client.write({ v: 1, n: 3 }, id1);
  assert.notEqual(id2, id1);
  assert.deepEqual(log, [`PATCH /upload/drive/v3/files/${id1}`, 'POST /upload/drive/v3/files']);
  assert.deepEqual([...files.keys()], [id2]);
  assert.deepEqual(await client.read(), { id: id2, modifiedTime: files.get(id2).t, data: { v: 1, n: 3 } });
  // Sonraki yazma yeni kimlikle günceller, yeni dosya oluşturmaz.
  assert.equal(await client.write({ v: 1, n: 4 }, id2), id2);
  assert.equal(files.size, 1);

  // Başka bir hata (ör. 500) dosyayı yeniden oluşturmaz.
  failOn((method) => method === 'PATCH');
  log.length = 0;
  await assert.rejects(client.write({ v: 1, n: 5 }, id2), /^Error: drive:http_500$/);
  assert.deepEqual(log, [`PATCH /upload/drive/v3/files/${id2}`]);
  assert.deepEqual((await client.read()).data, { v: 1, n: 4 });
});

test('K23: remove() dosyayı siler, dosya zaten yoksa da başarılıdır; aynı adlı dosyalardan en yenisi okunur', async () => {
  const { files, log, client, failOn } = fakeDrive();
  // İki cihaz ilk kez aynı anda yazdı: aynı adla iki dosya.
  const older = await client.write({ n: 'eski' });
  const newer = await client.write({ n: 'yeni' });
  assert.equal(files.size, 2);
  assert.equal((await client.find()).id, newer);
  assert.deepEqual((await client.read()).data, { n: 'yeni' });

  log.length = 0;
  assert.equal(await client.remove(newer), undefined);
  assert.deepEqual(log, [`DELETE /drive/v3/files/${newer}`]);
  assert.deepEqual([...files.keys()], [older]);
  await client.remove(newer); // zaten silinmiş: 404 hata sayılmaz
  await client.remove(older);
  assert.equal(await client.read(), null);
  // Kimlik yoksa istek atılmaz.
  log.length = 0;
  await client.remove(undefined);
  await client.remove('');
  assert.deepEqual(log, []);
  // Başka bir hata bildirilir.
  failOn((method) => method === 'DELETE');
  await assert.rejects(client.remove('x'), /^Error: drive:http_500$/);
});

test('Drive\'dan okunan dosya 8 MB\'ı geçemez; bozuk dosya hata verir', async () => {
  const { files, client } = fakeDrive();
  const id = await client.write({ n: 1 });
  files.get(id).body = JSON.stringify({ a: 'x'.repeat(1024 * 1024) });
  assert.equal((await client.read()).data.a.length, 1024 * 1024);
  files.get(id).body = '"' + 'x'.repeat(8 * 1024 * 1024) + '"';
  await assert.rejects(client.read(), /^Error: e\.driveTooLarge$/);
  files.get(id).body = '{"v":1,';
  await assert.rejects(client.read(), SyntaxError);
  files.get(id).body = '{"a":"ğüşİ"}';
  assert.deepEqual((await client.read()).data, { a: 'ğüşİ' });
});

// ---------------------------------------------------------------- K66, K70, K72, K73

test('K66: işaret alanı eksik ya da geçersiz senkron satırı kullanıcının kaydı sayılmaz: özel ağ adresi alınmaz, favori / "benim" olmaz', () => {
  const tail = (flags) => ['a', 'e', 1, 100, 50, 'TR', '', 0, 1, 0, flags, 0, 's'];
  const hidden = [
    ['h', '127.0.0.1', 8080, 'a'], // kısa satır: işaret alanı hiç yok
    ['h', '192.168.1.1', 80, ...tail(null)],
    ['h', '10.0.0.7', 3128, ...tail('0')],
    ['h', '169.254.169.254', 80, ...tail({})],
    ['h', 'intranet.example', 80, ...tail([])],
    ['h', '10.0.0.9', 3128, ...tail(-1)],
    ['h', '10.0.0.10', 3128, ...tail(2.5)],
  ];
  const local = freshLocal();
  const r = mergeSnapshot(local, wire({ v: 1, ts: NOW, proxies: [...hidden, ['h', '8.8.8.8', 80, 'a'], ['h', '8.8.4.4', 80, ...tail(null)], ['h', '10.0.0.11', 80, ...tail(2)]] }), { now: NOW });
  // Geçerli işaretle gelen kendi kaydı (2 = benim) yine alınır; işareti okunamayan satır ancak herkese açık adresle, işaretsiz.
  assert.deepEqual(r.added, ['http://8.8.8.8:80', 'http://8.8.4.4:80', 'http://10.0.0.11:80']);
  assert.deepEqual([...local.proxies.values()].map((p) => [p.fav, p.mine]), [[false, false], [false, false], [false, true]]);
});

// Şifre senkronu kapalı cihaz: liste kaynağı özete yazılmaz, kayıtları da yazılmaz (diğer cihazdan sahipsiz dönerlerdi).
test('K70: şifre senkronu kapalıyken "Benim proxy\'lerim" listesinin kayıtları özete yazılmaz; elle eklenen ve favori kayıt yazılır', () => {
  const list = custom('custom-prov', { mine: true });
  const rows = [
    px({ host: '45.1.0.1', mine: true, source: 'custom-prov', user: 'u', pass: 'p' }),
    px({ host: '45.1.0.2', mine: true, source: 'custom-prov', fav: true }),
    px({ host: '45.1.0.3', mine: true, source: 'manual' }),
    px({ host: '45.1.0.4', mine: true, source: 'custom-gone' }), // kaynağı burada olmayan kayıt (eski sürümden)
    px({ host: '45.1.0.5' }),
  ];
  const sent = (creds) => buildSnapshot({ proxies: rows, settings: {}, settingsTs: 0, sources: [list, ...defaults()], sourcesTs: 0, device: 'A', creds }, 100).proxies.map((r) => r[1]).sort();
  assert.deepEqual(sent(false), ['45.1.0.2', '45.1.0.3', '45.1.0.4', '45.1.0.5']);
  assert.deepEqual(sent(true), ['45.1.0.1', '45.1.0.2', '45.1.0.3', '45.1.0.4', '45.1.0.5']);
});

test('K70: bu cihazın eksiksiz indirdiği listeden eski kayıt senkronla geri eklenmez; daha yeni kayıt ve var olan kaydın sonucu alınır', () => {
  const HOUR = 3600e3;
  const mine = (host, at, o) => px({ host, mine: true, source: 'custom-prov', flagTs: at, ...o });
  const have = () => new Map([['http://45.1.0.1:80', mine('45.1.0.1', NOW - 5 * HOUR, { status: 'new', lastCheck: 0 })]]);
  const withList = (lastFull) => freshLocal({ sources: [custom('custom-prov', { mine: true, lastFull, listCount: 7 }), ...defaults()], proxies: have() });
  // Diğer cihazın özeti: sağlayıcının artık vermediği eski adres, yeni eklediği adres, ikisinde de olan kayıt.
  // Listeden çıkmış olsa da diğer cihazda favoriye alınmış kayıt kullanıcının seçimidir: gelir.
  const rows = [mine('45.1.0.9', NOW - 3 * HOUR), mine('45.1.0.8', NOW - 600e3), mine('45.1.0.1', NOW - 5 * HOUR, { lastCheck: NOW - 60000 }), px({ host: '45.2.0.1', mine: true, source: 'manual', flagTs: NOW - 3 * HOUR }), mine('45.1.0.7', NOW - 4 * HOUR, { fav: true })];
  const snap = () => wire(buildSnapshot({ proxies: rows, settings: {}, settingsTs: 0, sources: [custom('custom-prov', { mine: true, name: 'yeni ad' })], sourcesTs: NOW - 1000, srcTs: { 'custom-prov': NOW - 1000 }, device: 'B', creds: true }, 100));
  const local = withList(NOW - HOUR);
  const r = mergeSnapshot(local, snap(), { now: NOW });
  assert.deepEqual([r.added, r.updated, local.proxies.get('http://45.1.0.1:80').status], [['http://45.1.0.8:80', 'http://45.2.0.1:80', 'http://45.1.0.7:80'], ['http://45.1.0.1:80'], 'alive']);
  // Kaynağın diğer cihazda değişen tanımı alınırken cihazda kalan alanlar (son eksiksiz indirme, liste boyu) korunur.
  const src = local.sources.find((s) => s.id === 'custom-prov');
  assert.deepEqual([src.name, src.lastFull, src.listCount], ['yeni ad', NOW - HOUR, 7]);
  // Bu alanlar özete yazılmaz.
  const out = buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: local.sources, sourcesTs: 0, device: 'A', creds: true }, 100);
  assert.deepEqual(Object.keys(out.sources.find((s) => s.id === 'custom-prov')).sort(), ['custom', 'enabled', 'feeds', 'id', 'mine', 'name']);
  // Listeyi hiç eksiksiz indirememiş cihaz (ör. sağlayıcı yalnızca diğer cihazın IP'sine izin veriyor) hepsini alır.
  assert.equal(mergeSnapshot(withList(undefined), snap(), { now: NOW }).added.length, 4);
  // İlk eşitleme: liste bu cihazda henüz yokken kayıtları kaynağıyla birlikte gelir.
  const first = freshLocal();
  assert.equal(mergeSnapshot(first, snap(), { now: NOW }).added.length, 5);
  assert.ok(first.sources.some((s) => s.id === 'custom-prov'));
});

test('K69: özet, birleştirilmiş özetlerin onayını taşır; onay dolaylı da ulaşır ve gönderimi almamış cihaz tanınır', () => {
  const T0 = NOW - 3600e3;
  const mk = (device) => freshLocal({ device });
  const [A, B, C] = ['dev-A', 'dev-B', 'dev-C'].map(mk);
  const push = (d, ts) => ({ ...wire(buildSnapshot({ ...d, proxies: [...d.proxies.values()] }, 100)), ts });
  const a1 = push(A, T0 + 1000);
  mergeSnapshot(B, a1, { now: NOW });
  const b1 = push(B, T0 + 2000);
  assert.deepEqual(b1.acks, { 'dev-A': T0 + 1000 });
  // A'nın sonraki gönderimi (T0 + 3000) B'ye ulaşmadan B yeniden yazarsa A bunu B'nin özetinden anlar.
  assert.deepEqual([lacksPush(b1, 'dev-A', T0 + 1000), lacksPush(b1, 'dev-A', T0 + 3000)], [false, true]);
  // C yalnızca B'nin özetini alır: A'nın gönderimi ona dolaylı ulaşmıştır, C'nin özeti bunu da onaylar.
  mergeSnapshot(C, b1, { now: NOW });
  const c1 = push(C, T0 + 4000);
  assert.deepEqual(c1.acks, { 'dev-B': T0 + 2000, 'dev-A': T0 + 1000 });
  assert.equal(lacksPush(c1, 'dev-A', T0 + 1000), false);
  // Harita taşımayan (eski sürüm) özet ve hiç gönderim yapmamış cihaz için "almamış" denmez.
  const { acks, ...old } = a1;
  assert.deepEqual([lacksPush(old, 'dev-B', T0), lacksPush(b1, 'dev-C', 0), lacksPush(b1, 'dev-C', undefined)], [false, false, false]);
  // Harita doluysa (32 cihaz) içinde olmayan cihaz haritadan düşmüş olabilir: "almamış" denmez, yeniden gönderim zinciri başlamaz.
  const others = (n) => ({ acks: Object.fromEntries(Array.from({ length: n }, (_, i) => ['dev-' + i, T0 + i])) });
  assert.deepEqual([lacksPush(others(31), 'dev-A', T0), lacksPush(others(32), 'dev-A', T0)], [true, false]);
});

test('K69: saati ileride kalmış cihazın sakladığı ilerideki onay saat düzelince silinir: almadığı gönderimi "alındı" göstermez', () => {
  const local = freshLocal({ acks: { 'dev-B': NOW + 86400e3, 'dev-C': NOW - 1000 } });
  assert.deepEqual(clampLocalStamps(local, NOW), { ids: [], meta: true });
  assert.deepEqual(local.acks, { 'dev-C': NOW - 1000 });
  assert.deepEqual(clampLocalStamps(local, NOW), { ids: [], meta: false });
  // Özet de bu onayı taşımaz: dev-B, üzerine yazılan gönderimini yeniden gönderebilir.
  const snap = wire(buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, device: 'A', acks: local.acks }, 10));
  assert.equal(lacksPush(snap, 'dev-B', NOW - 500), true);
});

test('K69: onay haritası güvenilmez veridir: geçersiz anahtar ve değer alınmaz, ilerideki an sınırlanır, en yeni 32 cihaz tutulur', () => {
  const local = freshLocal();
  const acks = { ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['dev-' + i, NOW - i * 1000])), 'dev-p': NOW - 5, 'dev-x': 'yarın', 'dev-y': -5, 'dev-z': NOW + 365 * 86400e3 };
  const snap = JSON.parse(JSON.stringify({ v: 1, ts: NOW, device: 'dev-B', acks, proxies: [] }).replace('"dev-p"', '"__proto__"'));
  assert.ok(Object.hasOwn(snap.acks, '__proto__'));
  mergeSnapshot(local, snap, { now: NOW });
  const keys = Object.keys(local.acks);
  assert.deepEqual([keys.length, keys.includes('__proto__'), keys.includes('dev-x'), keys.includes('dev-y'), local.acks['dev-z'], local.acks['dev-B']], [32, false, false, false, NOW + MIN5, NOW]);
  assert.equal(Object.getPrototypeOf(local.acks), Object.prototype);
  // Harita dizi ya da metin olarak gelirse yok sayılır; özetin kendi onayı yine yazılır.
  for (const bad of [['a'], 'x', 7, null]) {
    const l = freshLocal();
    mergeSnapshot(l, { v: 1, ts: NOW, device: 'dev-B', acks: bad, proxies: [] }, { now: NOW });
    assert.deepEqual(l.acks, { 'dev-B': NOW });
  }
});

test('K72: favoriye alıp aynı dakika içinde çıkarmak diğer cihaza ulaşır ve geri dönmez', () => {
  const T0 = MINUTE - 3600e3;
  const A = device('A');
  const B = device('B');
  const id = 'http://8.8.4.4:3128';
  for (const d of [A, B]) d.proxies.set(id, px({ host: '8.8.4.4', port: 3128, lastCheck: T0 - 600e3 }));
  const flag = (d, fav, at) => Object.assign(d.proxies.get(id), { fav, flagTs: at });
  const pull = (to, from, now) => mergeSnapshot(to, wire(buildSnapshot({ ...from, proxies: [...from.proxies.values()] }, 100)), { now });
  flag(A, true, T0 + 40e3);
  pull(B, A, T0 + 45e3);
  assert.equal(B.proxies.get(id).fav, true);
  flag(A, false, T0 + 50e3); // kullanıcının son işlemi
  pull(B, A, T0 + 55e3);
  pull(A, B, T0 + 58e3);
  assert.deepEqual([A.proxies.get(id).fav, B.proxies.get(id).fav], [false, false]);
  // Damga yukarı yuvarlanmaz: kendi özetimiz geri geldiğinde "daha yeni" görünüp güncelleme saymaz.
  assert.deepEqual(pull(A, B, T0 + 60e3).updated, []);
});

test('K72: aynı dakikada yapılan iki testten eskisi, yuvarlama yüzünden yenisinin yerini almaz', () => {
  const T0 = MINUTE - 3600e3;
  const A = device('A');
  const B = device('B');
  const id = 'http://8.8.4.4:3128';
  A.proxies.set(id, px({ host: '8.8.4.4', port: 3128, status: 'alive', lastCheck: T0 + 40e3 }));
  B.proxies.set(id, px({ host: '8.8.4.4', port: 3128, status: 'dead', lastCheck: T0 + 50e3 }));
  mergeSnapshot(B, wire(buildSnapshot({ ...A, proxies: [...A.proxies.values()] }, 100)), { now: T0 + 120e3 });
  assert.deepEqual([B.proxies.get(id).status, B.proxies.get(id).lastCheck], ['dead', T0 + 50e3]);
});

test('K73: özetlerden toplanan kaynak sayısı sınırlıdır: biner kaynaklı ardışık özetler listeyi büyütmez', () => {
  const local = freshLocal();
  let seq = 0;
  for (let round = 0; round < 3; round++) {
    const sources = Array.from({ length: 1000 }, () => custom('custom-' + (++seq).toString(36)));
    mergeSnapshot(local, wire({ v: 1, ts: NOW, device: 'X', sources, sourcesTs: NOW, srcTs: Object.fromEntries(sources.map((s) => [s.id, NOW])), proxies: [] }), { now: NOW });
  }
  const customs = () => local.sources.filter((s) => s.custom).length;
  assert.equal(customs(), 1000);
  // Sınır dolu olsa da var olan kaynağın yeni hâli alınır.
  const known = local.sources.find((s) => s.custom);
  const r = mergeSnapshot(local, wire({ v: 1, ts: NOW, device: 'X', sources: [{ ...known, name: 'yeni ad' }], sourcesTs: NOW + 1, srcTs: { [known.id]: NOW + 1 }, proxies: [] }), { now: NOW });
  assert.deepEqual([r.sources, local.sources.find((s) => s.id === known.id).name, customs()], [true, 'yeni ad', 1000]);
});

test('K91: yalnızca bu sürümün biçimindeki özet (biçim numarası, yazan cihaz, an) okunabilir sayılır', () => {
  const snap = wire(buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, device: 'A' }, 10));
  assert.equal(isSnapshot(snap), true);
  const bad = [null, undefined, 7, 'metin', [], [snap], {}, { ...snap, v: 2 }, { ...snap, v: '1' }, { ...snap, v: undefined }, { ...snap, device: 5 }, { ...snap, device: undefined }, { ...snap, ts: '5' }, { ...snap, ts: null }, { ...snap, ts: NaN }];
  for (const o of bad) assert.equal(isSnapshot(o), false, JSON.stringify(o));
});

test('K92: henüz hiçbir özet birleştirmemiş cihazın özeti bunu söyler (boş onay haritası); haritası olmayan eski sürümden ayırt edilir', () => {
  const snap = wire(buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, device: 'A' }, 10));
  const { acks, ...old } = snap;
  assert.deepEqual([acks, lacksPush(snap, 'dev-B', NOW), lacksPush(old, 'dev-B', NOW)], [{}, true, false]);
});

test('K98: özet, şifre ya da liste adresi dışarıda bırakıldıysa bunu söyler; dışarıda kalan yoksa söylemez', () => {
  const own = px({ host: '45.1.0.1', mine: true, source: 'manual', user: 'u', pass: 'p' });
  const list = custom('custom-prov', { mine: true });
  const partial = (st) => buildSnapshot({ proxies: [], settings: {}, settingsTs: 0, sources: defaults(), sourcesTs: 0, device: 'A', creds: false, ...st }, 100).partial;
  assert.deepEqual([partial({ proxies: [own] }), partial({ sources: [list] })], [true, true]);
  // Şifreler gidiyorsa, gidecek şifre yoksa ya da şifreli kayıt zaten özete girmiyorsa (ölü, favori değil) eksik yoktur.
  const dead = px({ host: '45.1.0.2', status: 'dead', user: 'u', pass: 'p' });
  for (const st of [{ proxies: [own], sources: [list], creds: true }, {}, { proxies: [px({ host: '45.1.0.3', fav: true }), dead], sources: [custom('custom-plain')] }]) assert.equal(partial(st), undefined);
});

// Yanıtları süreye bağlı sahte ağ: plan sırayla tüketilir ({ after: ms, status, body }; hang: yanıt gelmez).
function timedDrive(t, plan, getToken = async (renew) => (renew ? 'yeni' : 'eski')) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const log = [];
  const fetchImpl = (url, { method = 'GET', signal, headers }) =>
    new Promise((resolve, reject) => {
      const r = plan.shift();
      log.push(`${method} ${new URL(url).pathname.replace('/drive/v3', '')} ${headers.Authorization}`);
      signal.addEventListener('abort', () => reject(new DOMException('kesildi', 'AbortError')));
      if (!r.hang) setTimeout(() => resolve(new Response(r.body ?? '{}', { status: r.status || 200 })), r.after || 0);
    });
  const run = async (promise, ms) => {
    let out = null;
    promise.then((value) => (out = { value }), (e) => (out = { error: `${e.name}: ${e.message}` }));
    for (let i = 0; i <= ms; i += 1000) {
      for (let k = 0; k < 20; k++) await new Promise((r) => setImmediate(r));
      if (!out) t.mock.timers.tick(1000);
    }
    return out;
  };
  return { log, run, client: createDriveClient({ fetchImpl, getToken }) };
}

test('K96: anahtarı yenilenen isteğin kendi süresi vardır: geç gelen "dosya yok" yanıtı zaman aşımı sayılmaz, dosya yeniden oluşturulur', async (t) => {
  const d = timedDrive(t, [{ status: 401, after: 20000 }, { status: 404, after: 6000 }, { body: '{"id":"YENI"}' }]);
  assert.deepEqual(await d.run(d.client.write({ v: 1 }, 'F1'), 40000), { value: 'YENI' });
  assert.deepEqual(d.log, ['PATCH /upload/files/F1 Bearer eski', 'PATCH /upload/files/F1 Bearer yeni', 'POST /upload/files Bearer eski']);
});

test('K96: anahtar alma adımı da yanıtsız istek gibi 25 saniyede ağ hatası sayılır; ikinci deneme 401 alırsa bir daha denenmez', async (t) => {
  const stuck = timedDrive(t, [], () => new Promise(() => {}));
  assert.deepEqual([await stuck.run(stuck.client.find(), 24000), await stuck.run(stuck.client.find(), 27000)], [null, { error: 'AbortError: err.timeout' }]);
  t.mock.timers.reset();
  const hang = timedDrive(t, [{ hang: true }]);
  assert.deepEqual(await hang.run(hang.client.find(), 27000), { error: 'AbortError: err.timeout' });
  t.mock.timers.reset();
  const denied = timedDrive(t, [{ status: 401 }, { status: 401 }, {}]);
  assert.deepEqual(await denied.run(denied.client.find(), 5000), { error: 'Error: drive:http_401' });
  assert.equal(denied.log.length, 2);
});

// ---------------------------------------------------------------- K129–K135: şifresiz sonuç, yarım sonuç, favori kararı, geri kalmış saat

test('K129: şifresi özete yazılmayan proxy bunu söyler; şifre bilinmeden yapılan testin sonucu şifreyi bilen cihazdakinin yerini almaz', () => {
  const id = 'http://45.1.0.1:80';
  const row = (o) => px({ host: '45.1.0.1', mine: true, source: 'manual', flagTs: MINUTE, lastCheck: MINUTE, ...o });
  const A = device('A', { creds: false });
  A.proxies.set(id, row({ user: 'u', pass: 'p', credTs: MINUTE }));
  const B = device('B');
  B.pull(A.push(), NOW);
  assert.deepEqual([B.proxies.get(id).user, B.proxies.get(id).needsAuth, B.proxies.get(id).status], [undefined, true, 'alive']);
  // Şifreyi almamış cihazın özeti de işareti taşır.
  const C = device('C');
  C.pull(B.push(), NOW);
  assert.equal(C.proxies.get(id).needsAuth, true);
  // Şifreden haberi olmayan cihaz (ör. adres orada da listede) proxy'yi şifresiz sınayıp ölü bulmuş: A'ya geçmez.
  const D = device('D');
  D.proxies.set(id, row({ status: 'dead', ssl: null, sslMs: null, latency: null, lastCheck: MINUTE + 300e3 }));
  assert.deepEqual(A.pull(D.push(), NOW).updated, []);
  assert.equal(A.proxies.get(id).status, 'alive');
  // Ters yönde A'nın daha eski sonucu geçerlidir: D'deki şifresiz ölçülmüştür.
  assert.deepEqual(D.pull(A.push(), NOW).updated, [id]);
  assert.deepEqual([D.proxies.get(id).status, D.proxies.get(id).needsAuth], ['alive', true]);
  // İkisi de şifreyi biliyorsa yeni sonuç kazanır; şifre gelince kayıt kilitli sayılmaz.
  const E = device('E');
  E.proxies.set(id, row({ user: 'u', pass: 'p', credTs: MINUTE, status: 'dead', lastCheck: MINUTE + 400e3 }));
  A.pull(E.push(), NOW);
  B.pull(E.push(), NOW);
  assert.deepEqual([A.proxies.get(id).status, B.proxies.get(id).status, needsPassword(B.proxies.get(id)), needsPassword(C.proxies.get(id)), needsPassword(row())], ['dead', 'dead', false, true, false]);
});

test('K129: şifre gerektiği bilgisi kalıcı bir kilit değildir: şifresiz çalıştığı görülen ya da şifresiz yeniden eklenen proxy açılır', () => {
  const id = 'http://45.1.0.1:80';
  const row = (o) => px({ host: '45.1.0.1', mine: true, source: 'manual', flagTs: MINUTE, lastCheck: MINUTE, ...o });
  const A = device('A', { creds: false });
  A.proxies.set(id, row({ user: 'u', pass: 'p', credTs: MINUTE }));
  const lock = (d) => needsPassword(d.proxies.get(id));
  // Bu cihazda da kayıtlı (aynı anda eklenmiş ya da yalnızca genel listeden gelip favoriye alınmış) kayıt kilidi öğrenir.
  const [same, starred] = [device('B'), device('C')];
  same.proxies.set(id, row());
  starred.proxies.set(id, row({ mine: false, fav: true, flagTs: MINUTE + 60e3 }));
  for (const d of [same, starred]) d.pull(A.push(), NOW);
  assert.deepEqual([lock(same), lock(starred)], [true, true]);
  // Şifresiz sınanıp çalıştığı görülmüş (false): aynı kopya onu yeniden kilitlemez, daha yeni sonucu da yerinde kalır.
  Object.assign(same.proxies.get(id), { needsAuth: false, status: 'dead', lastCheck: MINUTE + 120e3 });
  same.pull(A.push(), NOW);
  assert.deepEqual([lock(same), same.proxies.get(id).status], [false, 'dead']);
  // Kullanıcı kaydı A'da silip şifresiz yeniden eklemiş: eski kopyalar A'yı kilitlemez, A'nın kaydı diğerlerini açar.
  const old = starred.push();
  A.proxies.set(id, row({ status: 'new', lastCheck: 0, flagTs: MINUTE + 300e3 }));
  A.pull(old, NOW);
  assert.equal(lock(A), false);
  starred.pull(A.push(), NOW);
  assert.equal(lock(starred), false);
  // Yalnızca favoriye alınması böyle bir bilgi değildir.
  const D = device('D');
  D.proxies.set(id, row({ needsAuth: true }));
  const E = device('E');
  E.proxies.set(id, row({ fav: true, favTs: MINUTE + 400e3, flagTs: MINUTE + 400e3 }));
  D.pull(E.push(), NOW);
  assert.deepEqual([lock(D), D.proxies.get(id).fav], [true, true]);
});

test('K130: test sürerken gönderilen yarım sonucun ardından gelen tam sonuç (HTTPS, şehir) "aynı test" sayılıp atlanmaz', () => {
  const id = 'http://8.8.4.4:3128';
  const [A, B] = [device('A'), device('B')];
  const p = px({ host: '8.8.4.4', port: 3128, ssl: null, sslMs: null, lastCheck: MINUTE + 10e3 });
  A.proxies.set(id, p);
  B.pull(A.push(), NOW);
  // HTTPS sonucu aynı dakikanın içinde yazılır, şehir en sonda (test anı değişmeden) gelir.
  Object.assign(p, { ssl: false, lastCheck: MINUTE + 20e3 });
  assert.deepEqual(B.pull(A.push(), NOW).updated, [id]);
  Object.assign(p, { country: 'DE', city: 'Berlin' });
  assert.deepEqual(B.pull(A.push(), NOW).updated, [id]);
  const on = () => [B.proxies.get(id).ssl, B.proxies.get(id).country, B.proxies.get(id).city];
  assert.deepEqual(on(), [false, 'DE', 'Berlin']);
  assert.deepEqual(B.pull(A.push(), NOW).updated, []);
  // 1.2.7 test anını tam dakika yazar: yarım ve tam sonucun anı aynıdır.
  const m = MINUTE / 60000 + 1;
  const old = (ssl, ms) => ({ v: 1, ts: NOW, device: 'eski', proxies: [['h', '8.8.4.4', 3128, 'a', 'e', ssl, ms, 120, 'DE', 'Berlin', m, 5, 2, 0, 0, 's']] });
  for (const [ssl, ms] of [[-1, -1], [1, 250], [0, -1]]) B.pull(old(ssl, ms), NOW);
  assert.deepEqual([on()[0], B.proxies.get(id).sslMs], [true, 250]); // bilinen sonucun yerini aynı andaki başka sonuç almaz
});

test('K131: şifre senkronu kapalıyken, silinmiş "Benim proxy\'lerim" listesinden kalan kayıt da özete yazılmaz (favoriler dışında)', () => {
  const rows = [
    px({ host: '45.1.0.1', mine: true, source: 'manual', fromList: true }),
    px({ host: '45.1.0.2', mine: true, source: 'manual', fromList: true, fav: true }),
    px({ host: '45.1.0.3', mine: true, source: 'manual' }),
  ];
  const sent = (creds) => buildSnapshot(state(rows, { creds }), 100).proxies.map((r) => r[1]).sort();
  assert.deepEqual([sent(false), sent(true)], [['45.1.0.2', '45.1.0.3'], ['45.1.0.1', '45.1.0.2', '45.1.0.3']]);
});

test('K133: listenin kendiliğinden indirilmesi favori kararı değildir: sonradan oluşan ya da devralınan kayıt başka cihazdaki favoriyi kaldırmaz', () => {
  const id = 'http://45.1.0.1:80';
  const T0 = MINUTE - 5 * 3600e3;
  const row = (at, o) => px({ host: '45.1.0.1', mine: true, source: 'custom-prov', lastCheck: 0, status: 'new', flagTs: at, ...o });
  const [A, B] = [device('A'), device('B')];
  const flags = () => [A, B].map((d) => d.proxies.get(id).fav);
  A.proxies.set(id, row(T0, { fav: true, favTs: T0 }));
  B.proxies.set(id, row(T0 + 3600e3)); // B aynı adresi bir saat sonra kendi indirmesinde bulmuş
  A.pull(B.push(), NOW);
  assert.equal(A.proxies.get(id).fav, true);
  B.pull(A.push(), NOW);
  assert.deepEqual(flags(), [true, true]);
  // Kararı kullanıcı geri alırsa o da ulaşır; indirme araya girip kaydı yeniden damgalamış olsa da.
  Object.assign(A.proxies.get(id), { fav: false, flagTs: T0 + 7200e3, favTs: T0 + 7200e3 });
  B.proxies.get(id).flagTs = T0 + 3 * 3600e3;
  B.pull(A.push(), NOW);
  A.pull(B.push(), NOW);
  assert.deepEqual(flags(), [false, false]);
  // 1.2.7'nin satırı karar anını ayrıca taşımaz: tek damgası ikisini de kapsar. Bu sürümün satırını o da okuyabilir
  // (ilk 16 öğe değişmez, ek öğe en sondadır).
  B.pull({ v: 1, ts: NOW, device: 'eski', proxies: [['h', '45.1.0.1', 80, 'n', '', -1, -1, -1, '', '', 0, 0, 0, 3, MINUTE / 60000, 's']] }, NOW);
  assert.equal(B.proxies.get(id).fav, true);
  A.pull({ v: 1, ts: NOW, device: 'eski', proxies: [['h', '45.1.0.1', 80, 'n', '', -1, -1, -1, '', '', 0, 0, 0, 2, MINUTE / 60000, 's']] }, NOW);
  assert.deepEqual([A.proxies.get(id).fav, A.proxies.get(id).mine], [false, true]);
  // Tersi de geçerli: orada yalnızca genel listeden gelmiş kaydı favoriye almak, buradaki "benim" işaretini kaldırmaz.
  const C = device('C');
  C.proxies.set(id, row(MINUTE + 60e3, { mine: false, fav: true, favTs: MINUTE + 60e3 }));
  A.pull(C.push(), NOW);
  assert.deepEqual([A.proxies.get(id).fav, A.proxies.get(id).mine], [true, true]);
  const sent = buildSnapshot(state([row(MINUTE, { fav: true, favTs: T0 })]), 10).proxies[0];
  assert.deepEqual([sent.length, sent[13], sent[14], sent.slice(16)], [20, 3, MINUTE / 60000, ['', '', 0, T0 / 60000]]);
});

test('K134: saati birkaç dakika geride olan cihazda sonradan yapılan değişiklik de geçerlidir: yeni damga, yerini aldığı değerinkinden eski olmaz', () => {
  const LAG = 3 * 60e3;
  const [A, B] = [device('A'), device('B')];
  A.saveSettings({ timeout: 5000 }, NOW - 120e3);
  A.saveSources(A.sources.map((s) => (s.id === 'fpl' ? { ...s, enabled: false } : s)).concat(custom('custom-a')), NOW - 120e3);
  B.pull(A.push(), NOW - 60e3 - LAG);
  assert.equal(B.settings.timeout, 5000);
  // Bir dakika sonra kullanıcı aynı değerleri B'de değiştirir; B'nin saati o an A'nın damgalarından geridedir.
  B.saveSettings({ timeout: 9000 }, NOW - LAG);
  B.saveSources(B.sources.map((s) => (s.id === 'fpl' ? { ...s, enabled: true } : s)).filter((s) => !s.custom), NOW - LAG);
  A.pull(B.push(), NOW + 60e3);
  B.pull(A.push(), NOW + 120e3 - LAG);
  for (const d of [A, B]) assert.deepEqual([d.settings.timeout, d.sources.find((s) => s.id === 'fpl').enabled, d.sources.some((s) => s.custom)], [9000, true, false], d.device);
  // Özetteki en ince adım 60 ms'dir: damga bundan az ilerleseydi yuvarlanınca eşit görünürdü.
  assert.deepEqual([later(NOW, NOW - LAG), later(NOW - LAG, NOW), later(undefined, NOW)], [NOW + 60, NOW, NOW]);
});

test('K135: özet sınırı aşılınca tek tek seçilmiş favoriler, kullanıcının binlerce kayıtlık kendi listesinden önce kalır', () => {
  const own = Array.from({ length: 6 }, (_, i) => px({ host: '45.1.0.' + i, mine: true, source: 'manual', flagTs: MINUTE, sslMs: 100 + i }));
  const slow = px({ host: '8.8.4.4', port: 3128, fav: true, flagTs: MINUTE, favTs: MINUTE, sslMs: 5000 });
  const undone = px({ host: '8.8.8.8', port: 3128, flagTs: MINUTE, favTs: MINUTE, sslMs: 6000 }); // favoriden çıkarıldı
  const sent = (n) => buildSnapshot(state([...own, slow, undone]), n).proxies.map((r) => r[1]);
  assert.deepEqual([sent(3), sent(2), sent(100).length], [['45.1.0.0', '8.8.4.4', '8.8.8.8'], ['8.8.4.4', '8.8.8.8'], 8]);
});

test('K148: ölü bir proxy favoriden çıkarılınca bu da diğer cihaza ulaşır; orada olmayan ölü kayıt eklenmez', () => {
  const id = 'http://8.8.4.4:3128';
  const [A, B, C] = [device('A'), device('B'), device('C')];
  const p = px({ host: '8.8.4.4', port: 3128, status: 'dead', lastCheck: MINUTE, fav: true, flagTs: MINUTE, favTs: MINUTE });
  A.proxies.set(id, p);
  B.pull(A.push(), NOW);
  assert.equal(B.proxies.get(id).fav, true);
  Object.assign(p, { fav: false, flagTs: MINUTE + 60e3, favTs: MINUTE + 60e3 });
  const snap = A.push();
  B.pull(snap, NOW);
  C.pull(snap, NOW);
  assert.deepEqual([B.proxies.get(id).fav, C.proxies.size], [false, 0]);
});

// ---------------------------------------------------------------- K175–K177, K179: şifresiz yeniden ekleme, eksik kopyanın onayı, ayrı saatler

test("K175: şifresiz yeniden eklenen proxy'nin sonucu, şifreyi bilen cihazın eski sonucuyla ezilmez; diğer cihazlar da yeni sonucu alır ve yeniden kilitlenmez", () => {
  const id = 'http://45.1.0.1:80';
  const row = (o) => px({ host: '45.1.0.1', mine: true, source: 'manual', flagTs: MINUTE, lastCheck: MINUTE, ...o });
  const at = (d) => ((p) => [p.status, p.lastCheck, needsPassword(p)])(d.proxies.get(id));
  for (const [theirs, ours] of [['dead', 'alive'], ['alive', 'dead']]) {
    // A şifreyi biliyor (göndermiyor), C kaydı ondan aldı. B'de kullanıcı silip şifresiz yeniden ekledi ve sınadı; D onu B'den alır.
    const [A, B, C, D] = [device('A', { creds: false }), device('B'), device('C'), device('D')];
    A.proxies.set(id, row({ user: 'u', pass: 'p', credTs: MINUTE, status: theirs }));
    for (const d of [B, C]) d.pull(A.push(), NOW);
    assert.deepEqual(at(C), [theirs, MINUTE, true]);
    B.proxies.set(id, row({ flagTs: MINUTE + 300e3, status: ours, lastCheck: MINUTE + 360e3 }));
    for (let i = 1; i < 6; i++) {
      B.pull(A.push(), NOW);
      for (const d of [D, C, A]) d.pull(B.push(), NOW);
      for (const d of [D, C]) d.pull(A.push(), NOW);
      for (const [name, d] of Object.entries({ B, C, D })) assert.deepEqual(at(d), [ours, B.proxies.get(id).lastCheck, false], `${name}, ${ours}, ${i}`);
      assert.deepEqual([A.proxies.get(id).status, A.proxies.get(id).pass, A.pull(B.push(), NOW).updated], [theirs, 'p', []]);
      B.proxies.get(id).lastCheck += 60e3;
      // A'da favoriye alınması şifrenin orada yeniden eklendiği anlamına gelmez.
      if (i === 2) Object.assign(A.proxies.get(id), { fav: true, flagTs: MINUTE + 600e3, favTs: MINUTE + 600e3 });
    }
    assert.equal(B.proxies.get(id).fav, true);
    // A'da şifresiyle yeniden eklenirse son söz onundur.
    Object.assign(A.proxies.get(id), { flagTs: MINUTE + 900e3, credTs: MINUTE + 900e3 });
    for (const d of [B, C, D]) assert.deepEqual([d.pull(A.push(), NOW).updated, at(d)], [[id], [theirs, MINUTE, true]]);
  }
});

test('K175: şifresiz çalıştığı görülmüş proxy, onu şifresiz sınayan diğer cihazın yeni sonucunu alır', () => {
  const id = 'http://45.1.0.1:80';
  const row = (o) => px({ host: '45.1.0.1', mine: true, source: 'manual', flagTs: MINUTE, lastCheck: MINUTE, ...o });
  const [A, B] = [device('A'), device('B')];
  A.proxies.set(id, row({ needsAuth: false }));
  B.proxies.set(id, row({ status: 'dead', lastCheck: MINUTE + 60e3 }));
  A.pull(B.push(), NOW);
  assert.deepEqual([A.proxies.get(id).status, A.proxies.get(id).needsAuth], ['dead', false]);
  B.proxies.get(id).lastCheck = MINUTE + 30e3;
  A.proxies.get(id).status = 'alive';
  assert.deepEqual(A.pull(B.push(), NOW).updated, []);
});

test('K176: şifreleri ya da liste adreslerini koymamış bir kopya üzerinden duyulan gönderim, şifreleriyle birlikte alınmış sayılmaz', () => {
  const at = NOW - 5000; // C'nin son gönderimi
  const own = px({ host: '45.1.0.1', mine: true, user: 'u', pass: 'p', credTs: MINUTE, flagTs: MINUTE });
  const fresh = (name, creds) => Object.assign(device(name, { creds }), { acks: { C: at - 85000 }, whole: { C: at - 85000 } });
  const says = (snap) => [lacksPush(snap, 'C', at), lacksSecrets(snap, 'C', at)];
  // A (şifre senkronu kapalı) C'nin kopyasını bütün hâliyle aldı; kendi yazdığında şifreler eksiktir.
  const A = fresh('A', false);
  A.proxies.set(own.id, own);
  Object.assign(A, { acks: { C: at }, whole: { C: at } });
  const snap = A.push();
  assert.deepEqual([snap.partial, snap.whole, snap.acks, says(snap)], [true, undefined, { C: at }, [false, true]]);
  // B, C'yi yalnızca A'nın kopyasından duydu: değişikliği almıştır, şifreleri değil. D onu B'den duyar, o da bilmez.
  const [B, D] = [fresh('B', true), fresh('D', true)];
  B.pull(snap, NOW);
  assert.deepEqual([B.acks, B.whole], [{ A: snap.ts, C: at }, { A: snap.ts, C: at - 85000 }]);
  assert.deepEqual(says(B.push()), [false, true]);
  D.pull(B.push(), NOW);
  assert.deepEqual(says(D.push()), [false, true]);
  // Şifresi olmayan ve paylaşmayan cihaz da böyle bir kopyayı eksiksiz göstermez.
  const E = fresh('E', false);
  E.pull({ ...snap, proxies: [] }, NOW);
  assert.deepEqual([E.push().partial, says(E.push())], [undefined, [false, true]]);
  // C yeniden gönderince (ya da onu bütün hâliyle almış bir cihaz yazınca) eksik kalmaz, ikinci harita da gitmez.
  const F = fresh('F', true);
  Object.assign(F, { acks: { C: at }, whole: { C: at } });
  for (const d of [B, D, E]) {
    d.pull(F.push(), NOW);
    assert.deepEqual([d.acks.C, d.whole.C, says({ ...d.push(), partial: undefined })], [at, at, [false, false]], d.device);
  }
  assert.equal(B.push().whole, undefined);
  // Haritası olmayan (eski sürüm) kopya bir şey söylemez; bozuk harita yok sayılır; ilerideki an saat düzelince silinir.
  assert.deepEqual([says({}), says({ acks: { C: at }, whole: 'x' })], [[false, false], [false, false]]);
  const G = Object.assign(device('G'), { acks: { C: NOW + YEAR }, whole: { C: NOW + YEAR } });
  clampLocalStamps(G, NOW);
  assert.deepEqual([G.acks, G.whole], [{}, {}]);
});

test('K177: özet, birleştirdiği kopyaları kimliğiyle de söyler: onay anı kırpılmış olsa da gönderimin alındığı anlaşılır', () => {
  const [mine, other] = [NOW + 3600e3, NOW + 7200e3];
  const snap = (seen, acks = { B: NOW + 300e3 }) => ({ ...device('A').push(), acks, ...(seen && { seen }) });
  assert.equal(lacksPush(snap([`C@${other}`, `B@${mine}`]), 'B', mine), false);
  for (const seen of [undefined, null, 'B@' + mine, { 0: 'B@' + mine }, [], [`B@${mine - 1}`], [`C@${mine}`], [['B@' + mine]]]) assert.equal(lacksPush(snap(seen), 'B', mine), true, JSON.stringify(seen));
  assert.deepEqual([buildSnapshot({ ...device('A'), proxies: [], seen: ['B@5'] }, 10).seen, buildSnapshot({ ...device('A'), proxies: [], seen: [] }, 10).seen], [['B@5'], undefined]);
});

// Saati ayrı bir bilgisayarın (B) kopyası; dakikalar bu bilgisayarın saatine göredir. İleri saatlinin farkı kopyanın
// anındadır; geri saatlininki, bu bilgisayarın 20 dakika önceki gönderimini kendi saatiyle 110 dakika önce almış olması (pairs).
const ago = (min) => NOW - min * 60e3;
const fromB = (o = {}) => ({ v: 1, device: 'B', acks: {}, seen: [], ...o });
const ahead90 = (o) => fromB({ ts: ago(-90), ...o });
const behind90 = (o) => fromB({ ts: ago(91), acks: { me: ago(110), C: ago(100) }, pairs: { C: [ago(100), ago(100)], me: [ago(20), ago(110)] }, ...o });
const took = (local, snap) => mergeSnapshot(local, wire(snap), { now: NOW, device: 'me' });
const timeout = (min, value = 9000) => ({ settings: { timeout: value }, keyTs: { timeout: ago(min) } });
const own = (min) => freshLocal({ settings: sanitizeSettings({ timeout: 5000 }), keyTs: { timeout: ago(min) } });

test('K179: saati ayrı bilgisayarın seçimi, gerçekten sonra yapıldıysa geçerlidir ve bu bilgisayarın saatiyle saklanır', () => {
  const pick = (local, snap) => (took(local, snap), [local.settings.timeout, Math.round((NOW - local.keyTs.timeout) / 60e3)]);
  // İleri saatli: kopyadan 10 dakika önce yapılan seçim buradaki 5 dakikalık seçimin yerini almaz, 2 dakikalık olan alır.
  assert.deepEqual(pick(own(5), ahead90(timeout(-80))), [5000, 5]);
  assert.deepEqual(pick(own(5), ahead90(timeout(-88))), [9000, 2]);
  // Şimdiden eski damga başka bir bilgisayarın seçimi olabilir: olduğu gibi kalır. Kopyadan da ileri olan şimdi sayılır.
  assert.deepEqual([pick(own(15), ahead90(timeout(10))), pick(own(5), ahead90(timeout(-200)))], [[9000, 10], [9000, 0]]);
  // Geri saatli: gönderimi aldıktan 15 dakika sonraki seçim gerçekte 5 dakika öncedir.
  assert.deepEqual([pick(own(10), behind90(timeout(95))), pick(own(4), behind90(timeout(95)))], [[9000, 5], [5000, 4]]);
  // Almadan önceki seçim (gerçekte 22 dakika önce) aynı ana göre karşılaştırılır; sonradan yapılıp gönderilmemiş olan kalır.
  assert.deepEqual([pick(own(30), behind90(timeout(112))), pick(own(21), behind90(timeout(112))), pick(own(15), behind90(timeout(112)))], [[9000, 22], [5000, 21], [5000, 15]]);
  // İki tarafta da duran eski karar eski kalır: her kopyada biraz daha yeni sayılsaydı sonunda yeni seçimleri ezerdi.
  assert.deepEqual([pick(own(180), behind90(timeout(180))), pick(own(180), behind90(timeout(179)))], [[5000, 180], [9000, 179]]);
  // Bu saatle saklandığı için, saati doğru üçüncü bir bilgisayardaki eski değer geri gelmez.
  for (const snap of [ahead90(timeout(-88)), behind90(timeout(95)), behind90(timeout(112))]) {
    const local = own(30);
    took(local, snap);
    assert.deepEqual(pick(local, fromB({ device: 'C', ts: ago(1), ...timeout(25, 7000) }))[0], 9000);
  }
});

test('K179: saat sonradan düzelmişse eski fark yeni seçimlere uygulanmaz', () => {
  const pick = (local, snap) => (took(local, snap), [local.settings.timeout, Math.round((NOW - local.keyTs.timeout) / 60e3)]);
  const fixed = (o) => behind90({ ts: ago(1), ...o });
  // B'nin saati düzelmiş: yeni seçimi olduğu gibi alınır; düzelmeden önceki, yalnızca o gönderimdekilerle karşılaştırılır.
  assert.deepEqual([pick(own(10), fixed(timeout(3))), pick(own(2), fixed(timeout(3)))], [[9000, 3], [5000, 2]]);
  assert.deepEqual([pick(own(30), fixed(timeout(112))), pick(own(10), fixed(timeout(95)))], [[9000, 22], [5000, 10]]);
  // Bu bilgisayarın saati geri alınmış (gönderimi ileride kalmış) ya da B onun hiçbir gönderimini almamışsa fark bilinmez.
  const others = [{ me: [ago(-20), ago(110)] }, { C: [ago(20), ago(110)] }, {}, undefined, [ago(20), ago(110)], { me: ago(20) }, { me: [ago(20)] }, { me: ['x', null] }, { me: [ago(20), -5] }];
  for (const pairs of others) assert.deepEqual(pick(own(30), behind90({ ...timeout(95), pairs })), [5000, 30], JSON.stringify(pairs));
  // Beş dakikaya kadar fark saat ayrılığı sayılmaz.
  assert.deepEqual(pick(own(5), fromB({ ts: ago(-4), ...timeout(-4) })), [9000, -4]);
});

test('K186: saat farkı doğrudan alınan kopyadan bilinir; sonra alınan bir kopya saatin düzeldiğini gösterdiyse eski ölçüm geçersizdir', () => {
  const pick = (pairs, o) => {
    const local = { ...own(10), pairs };
    took(local, behind90({ ...timeout(95), ...o }));
    return local.settings.timeout;
  };
  // Bu bilgisayar B'nin bir kopyasını o gönderimden sonra yazıldıktan 1 dakika sonra almış: B 90 dakika geride olamaz.
  assert.deepEqual([pick({ B: [ago(6), ago(5)] }), pick({ B: [ago(20), ago(20)] })], [5000, 5000]);
  // O gönderimden önce alınmışsa, 91 dakika yoldaysa ya da başka bir bilgisayarınsa bir şey göstermez.
  assert.deepEqual([pick({ B: [ago(30), ago(30)] }), pick({ B: [ago(96), ago(5)] }), pick({ C: [ago(5), ago(5)] }), pick({ B: 'x' }), pick(undefined)], Array(5).fill(9000));
  // Başkasının üzerinden duyulan onay (o cihazın saatiyledir) farkı değiştirmez.
  assert.equal(pick({}, { acks: { me: ago(20) } }), 9000);
  // Alınan kopyanın anı düzeltilmeden, eski sürümünki hiç saklanmaz; harita sınırlıdır ve özete girer.
  const local = freshLocal({ pairs: { C: [1, 2] } });
  took(local, ahead90());
  took(local, fromB({ device: 'D', ts: ago(3), acks: undefined }));
  took(local, fromB({ device: '__proto__', ts: ago(3) }));
  assert.deepEqual(local.pairs, { B: [ago(-90), NOW], C: [1, 2] });
  // Yeniden okunan aynı kopya alındığı anı değiştirmez: fark, aradaki bekleyiş kadar küçük görünürdü.
  mergeSnapshot(local, wire(ahead90()), { now: NOW + 3600e3, device: 'me' });
  assert.deepEqual(local.pairs.B, [ago(-90), NOW]);
  for (let i = 0; i < 40; i++) mergeSnapshot(local, wire(fromB({ device: 'x' + i, ts: ago(3) })), { now: NOW + i, device: 'me' });
  assert.deepEqual([Object.keys(local.pairs).length, 'x39' in local.pairs, 'C' in local.pairs], [32, true, false]);
  assert.deepEqual([buildSnapshot({ ...device('A'), proxies: [], pairs: { B: [1, 2] } }, 10).pairs, buildSnapshot({ ...device('A'), proxies: [], pairs: {} }, 10).pairs], [{ B: [1, 2] }, undefined]);
});

test('K187: saatler ayrıyken aynı değerin yakın damgası yenilenmez: teslim süresi kadar şaşan damga cihazlar arasında dönüp durmaz', () => {
  const at = (local, k) => Math.round((NOW - local.keyTs[k]) / 60e3);
  const read = (min, snap) => {
    const local = own(min);
    took(local, snap);
    return at(local, 'timeout');
  };
  assert.deepEqual([read(30, ahead90(timeout(-88, 5000))), read(30, behind90(timeout(95, 5000))), read(30, behind90(timeout(112, 5000)))], [30, 30, 30]);
  // Bir saatten yenisi ayrı bir karardır; saatler ayrı değilse yakın damga da alınır.
  assert.deepEqual([read(100, ahead90(timeout(-88, 5000))), read(100, behind90(timeout(95, 5000))), read(30, fromB({ ts: ago(1), ...timeout(25, 5000) }))], [2, 5, 25]);
  // Proxy satırı ve kaynaklar da öyle.
  const p = px({ host: '45.1.0.1', mine: true, fav: true, user: 'u', pass: 'p', lastCheck: ago(30), flagTs: ago(30), favTs: ago(30), credTs: ago(30) });
  const later = { ...p, lastCheck: ago(-88), flagTs: ago(-88), favTs: ago(-88), credTs: ago(-88) };
  const snap = (o) => ahead90({ proxies: buildSnapshot({ proxies: [{ ...later, ...o }], settings: {}, sources: [], device: 'B' }, 10).proxies, sources: [custom('custom-a')], srcTs: { 'custom-a': ago(-88) }, srcDel: [['custom-b', ago(-88)]] });
  const row = (o) => {
    const local = freshLocal({ proxies: new Map([[p.id, { ...p }]]), sources: [custom('custom-a'), ...defaults()], srcTs: { 'custom-a': ago(30) }, srcDel: [['custom-b', ago(30)]] });
    took(local, snap(o));
    const l = local.proxies.get(p.id);
    return [l.lastCheck, l.flagTs, l.favTs, l.credTs, local.srcTs['custom-a'], local.srcDel[0][1]].map((x) => Math.round((NOW - x) / 60e3));
  };
  assert.deepEqual(row(), [30, 30, 30, 30, 30, 30]);
  assert.deepEqual([row({ latency: 77 })[0], row({ fav: false })[2], row({ pass: 'yeni' })[3]], [2, 2, 2]);
});

test('K179: çeviri kararı değiştirdiyse bu söylenir: damgaları olduğu gibi okuyan bir bilgisayar başka karar vermiştir', () => {
  const told = (local, snap) => took(local, snap).differs === true;
  // Alındığı için ya da alınmadığı için: ham damgayla sonuç ters olurdu.
  assert.deepEqual([told(own(10), behind90(timeout(95))), told(own(5), ahead90(timeout(-80)))], [true, true]);
  // Ham damgayla da aynı sonuç, aynı değer ya da saatleri ayrı olmayan bilgisayar.
  for (const [local, snap] of [[own(5), ahead90(timeout(-88))], [own(100), behind90(timeout(95))], [own(10), behind90(timeout(95, 5000))], [own(5), fromB({ ts: ago(-4), ...timeout(-4) })], [own(5), { ...ahead90(timeout(-80)), acks: undefined }]]) assert.equal(told(local, snap), false);
  // Proxy'de favori, şifre ve durum sayılır; yalnızca gecikmesi değişen test söylenmez.
  const row = (o) => px({ host: '45.1.0.1', mine: true, user: 'u', pass: 'p', credTs: 5, flagTs: 5, favTs: 5, ...o });
  const rows = (o) => buildSnapshot({ proxies: [row(o)], settings: {}, sources: [], device: 'B' }, 10).proxies;
  const pair = (ours, theirs) => told(freshLocal({ proxies: new Map([[row().id, row(ours)]]) }), behind90({ proxies: rows(theirs) }));
  assert.deepEqual([
    pair({ fav: false, flagTs: ago(10), favTs: ago(10) }, { fav: true, flagTs: ago(95), favTs: ago(95) }),
    pair({ credTs: ago(10) }, { pass: 'yeni', credTs: ago(95) }),
    pair({ status: 'alive', lastCheck: ago(10) }, { status: 'dead', lastCheck: ago(95) }),
    pair({ status: 'alive', latency: 10, lastCheck: ago(10) }, { status: 'alive', latency: 20, lastCheck: ago(95) }),
  ], [true, true, true, false]);
  // Liste: burada düzenlenmiş, orada silinmiş.
  const source = custom('custom-a');
  assert.equal(told(freshLocal({ sources: [source, ...defaults()], srcTs: { 'custom-a': ago(10) } }), behind90({ sources: [], srcTs: {}, srcDel: [['custom-a', ago(95)]] })), true);
});

test('K179: onaylar ileri çevrilmez: ulaşmamış bir gönderim alınmış görünmez', () => {
  const local = freshLocal({ acks: {}, whole: {} });
  took(local, behind90());
  assert.deepEqual([local.acks, local.whole], [{ B: ago(91), C: ago(100), me: ago(110) }, { B: ago(91), C: ago(100), me: ago(110) }]);
  const other = freshLocal({ acks: {}, whole: {} });
  took(other, ahead90({ acks: { B: ago(-80), C: ago(10) } }));
  assert.deepEqual(other.acks, { B: NOW, C: ago(10) });
});

test('K179: saatler ayrıyken proxy, favori, şifre, test sonucu ve liste de aynı kurala uyar', () => {
  const id = 'http://45.1.0.1:80';
  const at = (min) => ago(min) / 60e3;
  const line = (o) => ['h', '45.1.0.1', 80, 'd', '', -1, -1, -1, '', '', at(o.test), 0, 1, o.fav ? 3 : 2, at(o.flag), 's', 'u', 'yeni', at(o.pass), at(o.star)];
  const mine = (min) => px({ host: '45.1.0.1', mine: true, fav: false, user: 'u', pass: 'eski', lastCheck: ago(min), flagTs: ago(min), favTs: ago(min), credTs: ago(min) });
  const take = (min, snap, extra) => {
    const local = freshLocal({ proxies: new Map(min ? [[id, mine(min)]] : []), ...extra });
    took(local, snap);
    const p = local.proxies.get(id);
    return [p.status, p.fav, p.pass, ...[p.lastCheck, p.flagTs, p.favTs, p.credTs].map((x) => Math.round((NOW - x) / 60e3))];
  };
  const all = (min) => ({ proxies: [line({ test: min, flag: min, star: min, pass: min, fav: true })] });
  for (const [snap, now] of [[ahead90(all(-88)), 2], [behind90(all(95)), 5], [behind90(all(112)), 22]]) {
    assert.deepEqual(take(30, snap), ['dead', true, 'yeni', now, now, now, now]);
    assert.deepEqual(take(1, snap), ['alive', false, 'eski', 1, 1, 1, 1]);
  }
  assert.deepEqual([take(0, ahead90(all(-88))), take(0, behind90(all(95)))], [['dead', true, 'yeni', 2, 2, 2, 2], ['dead', true, 'yeni', 5, 5, 5, 5]]);
  // Favori kararının iki damgası ayrılmaz: yıldız burada yapılmış eklemeden yeniyse ikisi de onun anını alır.
  assert.deepEqual(take(30, behind90(all(112)), { proxies: new Map([[id, { ...mine(30), favTs: ago(400) }]]) }), ['dead', true, 'yeni', 22, 22, 22, 22]);
  // Liste: sonra silinen gider ve eski kopyayla geri gelmez; silindikten sonra düzenlenen kalır.
  const source = custom('custom-a');
  for (const [snap, now] of [[ahead90, -88], [behind90, 95], [behind90, 112]]) {
    const gone = freshLocal({ sources: [source, ...defaults()], srcTs: { 'custom-a': ago(30) } });
    took(gone, snap({ sources: [], srcTs: {}, srcDel: [['custom-a', ago(now)]] }));
    took(gone, fromB({ device: 'C', ts: ago(1), sources: [source], srcTs: { 'custom-a': ago(25) } }));
    assert.deepEqual([gone.sources.some((s) => s.custom), gone.srcTs['custom-a']], [false, undefined], String(now));
    const back = freshLocal({ srcDel: [['custom-a', ago(30)]] });
    took(back, snap({ sources: [source], srcTs: { 'custom-a': ago(now) } }));
    took(back, fromB({ device: 'C', ts: ago(1), sources: [], srcTs: {}, srcDel: [['custom-a', ago(25)]] }));
    assert.deepEqual([back.sources.some((s) => s.custom), back.sources.filter((s) => s.id === 'custom-a').length], [true, 1], String(now));
  }
});

test('K179: aynı kopyadaki kararların sırası çevrilince bozulmaz: silinip yeniden eklenen liste kalır, şifresiz yeniden eklenen proxy kilitli kalmaz', () => {
  // İleri saatli bilgisayar 95 dakika önce silmiş (damgası şimdiden eski), 60 dakika önce yeniden eklemiş.
  const snap = ahead90({
    sources: [custom('custom-a')], srcTs: { 'custom-a': ago(-30) }, srcDel: [['custom-a', ago(5)]],
    proxies: [['h', '45.1.0.1', 80, 'a', 'e', 1, 100, 50, '', '', ago(-30) / 60e3, 1, 0, 2, ago(-30) / 60e3, 'manual', '', '', 0, ago(5) / 60e3]],
  });
  for (const srcTs of [{}, { 'custom-a': ago(300) }]) {
    const local = freshLocal({ sources: [...(srcTs['custom-a'] ? [custom('custom-a')] : []), ...defaults()], srcTs });
    const id = 'http://45.1.0.1:80';
    local.proxies.set(id, px({ host: '45.1.0.1', mine: true, status: 'dead', needsAuth: true, flagTs: ago(400), favTs: 0, lastCheck: ago(400) }));
    took(local, snap);
    assert.deepEqual([local.sources.filter((s) => s.id === 'custom-a').length, local.srcTs['custom-a']], [1, ago(60)]);
    const p = local.proxies.get(id);
    assert.deepEqual([p.status, p.needsAuth, p.flagTs > p.favTs], ['alive', undefined, true]);
  }
});
