// Senkronizasyon testleri: node --test tests/sync.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, mergeSnapshot, packForChromeSync, unpackFromChromeSync, compress, decompress, SYNC_TOTAL_BYTES, SYNC_ITEM_BYTES, LOCAL_ONLY_SETTINGS, cleanSource, validSource, stampSettings, stampSources, initSyncMeta, clampTs, clampLocalStamps } from '../extension/lib/sync.js';
import { createDriveClient, parseAuthRedirect, authUrl } from '../extension/lib/drive.js';
import { DEFAULT_SETTINGS, LOCAL_ONLY_SETTINGS as LOCAL_ONLY, sanitizeSettings } from '../extension/lib/settings.js';
import { DEFAULT_SOURCES } from '../extension/lib/sources.js';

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
  // Varsayılandan farklı her ayar o sürümün tek damgasını alır; cihaza özgü ayarlar ve varsayılanda kalanlar almaz.
  assert.deepEqual(m.keyTs, Object.fromEntries(Object.keys(CUSTOM_SETTINGS).map((k) => [k, 500])));
  assert.deepEqual(m.srcTs, { 'custom-a': 700, spys: 700, roosterkid: 700 });
  // Damga hiç yoksa 1: değiştirilmemişten (0) yeni, gerçek her değişiklikten eski.
  const z = initSyncMeta({ settings, settingsTs: 0, sources, sourcesTs: undefined });
  assert.ok(Object.values(z.keyTs).every((t) => t === 1) && Object.values(z.srcTs).every((t) => t === 1));
  assert.deepEqual(initSyncMeta({ settings: sanitizeSettings(), settingsTs: 500, sources: defaults(), sourcesTs: 700 }), { keyTs: {}, srcTs: {} });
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
