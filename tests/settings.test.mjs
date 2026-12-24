// Ayar doğrulama testleri: node --test tests/settings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, LOCAL_ONLY_SETTINGS, sanitizeSettings, cleanSetting, shownSetting, fieldMatches, collectSettings } from '../extension/lib/settings.js';
import { DEFAULT_SITES } from '../extension/lib/sites.js';

// Tek ayarı verip sonucu okur.
const one = (key, value) => sanitizeSettings({ [key]: value })[key];

test('varsayılan ayarlar geçerlidir: sanitizeSettings(DEFAULT_SETTINGS) aynısını verir', () => {
  const s = sanitizeSettings(DEFAULT_SETTINGS);
  assert.deepEqual(s, DEFAULT_SETTINGS);
  assert.deepEqual(Object.keys(s), Object.keys(DEFAULT_SETTINGS));
  assert.deepEqual(sanitizeSettings(s), s); // ikinci kez uygulamak bir şey değiştirmez
  // Listeler kopyadır: dönen nesneyi değiştirmek varsayılanları bozmaz.
  for (const k of ['sites', 'bypass', 'onlySites']) assert.notEqual(s[k], DEFAULT_SETTINGS[k], k);
  s.bypass.push('x.example');
  assert.equal(DEFAULT_SETTINGS.bypass.includes('x.example'), false);
  assert.equal(DEFAULT_SETTINGS.syncCreds, false);
});

test('nesne olmayan girdi ve eksik anahtarlar varsayılana döner; bilinmeyen anahtarlar atılır', () => {
  for (const raw of [undefined, null, 'x', 7, [], [{ timeout: 5000 }], true]) assert.deepEqual(sanitizeSettings(raw), DEFAULT_SETTINGS, String(raw));
  // Varsayılana dönen listeler de kopyadır.
  const d = sanitizeSettings({ sites: 'x', bypass: null });
  for (const k of ['sites', 'bypass', 'onlySites']) assert.notEqual(d[k], DEFAULT_SETTINGS[k], k);
  d.sites.length = 0;
  assert.equal(DEFAULT_SETTINGS.sites.length, 5);
  const s = sanitizeSettings({ timeout: 5000, evil: 'x', constructor: 'y', toString: 1 });
  assert.equal(s.timeout, 5000);
  assert.deepEqual(Object.keys(s), Object.keys(DEFAULT_SETTINGS));
  assert.equal(Object.hasOwn(s, 'evil') || Object.hasOwn(s, 'constructor') || Object.hasOwn(s, 'toString'), false);
  // Prototipten gelen değer ayar sayılmaz.
  assert.equal(sanitizeSettings(Object.create({ timeout: 5000 })).timeout, 8000);
  assert.equal(sanitizeSettings(JSON.parse('{"__proto__":{"timeout":5000},"concurrency":50}')).timeout, 8000);
});

test('dil yalnızca auto / tr / en olabilir', () => {
  for (const ok of ['auto', 'tr', 'en']) assert.equal(one('lang', ok), ok);
  for (const bad of ['de', 'TR', '', ' tr', '<img src=x>', 5, null, true, ['tr'], {}]) assert.equal(one('lang', bad), 'auto', String(bad));
});

test('test adresi: http:// ile başlamalı, ayrıştırılabilmeli, en çok 500 karakter olmalı', () => {
  assert.equal(one('judgeUrl', 'http://judge.example/get?x=1'), 'http://judge.example/get?x=1');
  assert.equal(one('judgeUrl', '  HTTP://Judge.Example/get  '), 'HTTP://Judge.Example/get'); // büyük/küçük harf ayırmaz, kırpılır
  const long = (n) => 'http://judge.example/' + 'a'.repeat(n - 'http://judge.example/'.length);
  assert.equal(one('judgeUrl', long(500)).length, 500);
  const bad = ['https://judge.example/get', 'http://', 'http://[', 'http://a b/', 'judge.example/get', 'javascript:alert(1)', 'ftp://judge.example/', '', '   ', long(501), 123, null, true, ['http://a/'], {}];
  for (const b of bad) assert.equal(one('judgeUrl', b), DEFAULT_SETTINGS.judgeUrl, String(b).slice(0, 40));
});

test('sayılar: sayısal metin kabul edilir, aralık dışı sınıra çekilir, sayı olmayan varsayılana döner', () => {
  // Sayı olmayan her şey → varsayılan.
  const notNumbers = ['', '   ', 'abc', '12px', NaN, Infinity, -Infinity, 'Infinity', 'NaN', null, undefined, true, false, [], [5000], {}, () => 5000];
  for (const k of ['timeout', 'sslTimeout', 'concurrency', 'maxPerSource', 'watchMinutes', 'recheckMinutes']) {
    for (const v of notNumbers) assert.equal(one(k, v), DEFAULT_SETTINGS[k], `${k}: ${String(v)}`);
  }
  const cases = {
    timeout: [[5000, 5000], ['5000', 5000], [' 5000 ', 5000], ['5e3', 5000], [5000.4, 5000], [5000.6, 5001], [1000, 1000], [60000, 60000], [999, 1000], [0, 1000], [-5, 1000], [-1e308, 1000], [60001, 60000], [1e12, 60000], [1e308, 60000], ['-5', 1000]],
    sslTimeout: [[0.001, 1000], [20000, 20000], [1e12, 60000]],
    concurrency: [[5, 5], [250, 250], [4, 5], [0, 5], [-5, 5], [251, 250], [1e9, 250], ['50', 50]],
    maxPerSource: [[0, 0], [-1, 0], [-0.4, 0], [500, 500], [1000000, 1000000], [1000001, 1000000], [5e9, 1000000]],
    watchMinutes: [[1, 1], [60, 60], [0, 1], [0.0001, 1], [-1e308, 1], [61, 60], [1e9, 60]],
    // 0 = kapalı; açıksa 5-1440 dakika.
    recheckMinutes: [[0, 0], [1e-9, 0], [0.4, 0], [-3, 0], [1, 5], [4, 5], [4.4, 5], [5, 5], [30, 30], ['30', 30], [1440, 1440], [1441, 1440], [1e9, 1440]],
  };
  for (const [k, list] of Object.entries(cases)) {
    for (const [given, want] of list) assert.equal(one(k, given), want, `${k}: ${String(given)}`);
  }
  // Sonuç her zaman aralık içinde bir tam sayıdır (-0 da değil).
  assert.ok(Object.is(one('maxPerSource', -0.4), 0));
});

test('açma/kapama ayarları gerçek boolean olmalıdır', () => {
  for (const k of ['sslTest', 'geo', 'siteTest', 'autoTestAfterDownload', 'syncChrome', 'webrtcProtect', 'routeOnly', 'syncCreds']) {
    assert.equal(typeof DEFAULT_SETTINGS[k], 'boolean', k);
    assert.equal(one(k, true), true, k);
    assert.equal(one(k, false), false, k);
    for (const bad of ['true', 'false', 'on', 1, 0, null, undefined, [], {}]) assert.equal(one(k, bad), DEFAULT_SETTINGS[k], `${k}: ${String(bad)}`);
  }
});

test('site listesi: adresler normalleştirilir, geçersizler ve yinelenenler atılır, en çok 30 site kalır', () => {
  const given = ['discord.com', '  HTTPS://X.com/home ', 'https://x.com/home', 'javascript:alert(1)', 'http://192.168.1.1/', 'printer.local', 'https://münchen.de/', 7, null, {}, '', 'https://' + 'a'.repeat(2100) + '.example/'];
  assert.deepEqual(one('sites', given), ['https://discord.com/', 'https://x.com/home', 'https://xn--mnchen-3ya.de/']);
  assert.deepEqual(one('sites', []), []); // boş liste geçerlidir (kullanıcı tüm siteleri kaldırmış)
  for (const bad of ['https://x.com/', 7, null, {}, true]) assert.deepEqual(one('sites', bad), DEFAULT_SITES, String(bad));
  const many = Array.from({ length: 100 }, (_, i) => `site${i}.example`);
  const kept = one('sites', many);
  assert.equal(kept.length, 30);
  assert.equal(kept[29], 'https://site29.example/');
  // Çok büyük bir dizi (senkrondan) sınırlı sürede işlenir.
  assert.equal(one('sites', Array.from({ length: 200000 }, (_, i) => `h${i}.example`)).length, 30);
});

test('atlama listesi: büyük harf, IDN ve URL temizlenir; bozuk girişler ve yinelenenler atılır; en çok 500 giriş', () => {
  const given = ['<LOCAL>', 'LocalHost', 'Intranet.CORP', 'münchen.de', 'İnstagram.com', 'https://www.YouTube.com/watch?v=1', '10.0.0.0/8', '10.0.0.0/33', '300.1.2.3/8', '[2001:DB8::1]:8080', 'a b', '(', '', '   ', 7, null, {}, '<img src=x>', 'javascript:alert(1)', 'localhost', 'x'.repeat(300)];
  assert.deepEqual(one('bypass', given), ['<local>', 'localhost', 'intranet.corp', 'xn--mnchen-3ya.de', 'instagram.com', 'www.youtube.com', '10.0.0.0/8', '2001:db8::1']);
  assert.deepEqual(one('bypass', []), []);
  for (const bad of ['<local>', 7, null, {}, true]) assert.deepEqual(one('bypass', bad), DEFAULT_SETTINGS.bypass, String(bad));
  const kept = one('bypass', Array.from({ length: 800 }, (_, i) => `h${i}.example`));
  assert.equal(kept.length, 500);
  assert.equal(kept[499], 'h499.example');
});

test('"yalnızca bu siteler" listesi: site girişleri gibi temizlenir (baştaki www. atılır); en çok 500 giriş', () => {
  const given = ['https://www.YouTube.com/watch', 'youtube.com', '*.Example.org', 'İnstagram.com', 'münchen.de', '((', '', 5, 'netflix.com'];
  assert.deepEqual(one('onlySites', given), ['youtube.com', '*.example.org', 'instagram.com', 'xn--mnchen-3ya.de', 'netflix.com']);
  assert.deepEqual(one('onlySites', 'youtube.com'), []);
  assert.equal(one('onlySites', Array.from({ length: 800 }, (_, i) => `h${i}.example`)).length, 500);
});

test('K194: "yalnızca bu siteler" listesinde tek satıra yazılan siteler de geçerlidir: liste boşalıp bütün trafik sessizce proxy\'ye girmez', () => {
  // 1.2.7 böyle bir satırı tek giriş olarak saklıyordu.
  for (const line of ['netflix.com, www.youtube.com', 'netflix.com youtube.com', 'netflix.com;youtube.com,', ' netflix.com ,,\tyoutube.com ']) {
    assert.deepEqual(one('onlySites', [line]), ['netflix.com', 'youtube.com'], line);
    const f = { onlySites: { type: 'textarea', value: `${line}\n*.example.org` } };
    assert.deepEqual(collectSettings(['onlySites'], (k) => f[k]), { onlySites: ['netflix.com', 'youtube.com', '*.example.org'] }, line);
  }
  // Bozuk giriş siteye dönüşmez.
  assert.deepEqual(one('onlySites', ['a b', 'netflix.com # film']), ['netflix.com']);
  // Kendi başına geçerli bir giriş bölünmez (adresin yolundaki virgül).
  assert.deepEqual(one('onlySites', ['https://www.netflix.com/a,b.com']), ['netflix.com']);
  // Çok büyük bir dizi (senkrondan) sınırlı sürede işlenir.
  assert.equal(one('onlySites', Array.from({ length: 200000 }, (_, i) => `h${i}.example, k${i}.example`)).length, 500);
});

test('Drive istemci kimliği: kırpılmış metin, en çok 200 karakter', () => {
  assert.equal(one('driveClientId', '  123-abc.apps.googleusercontent.com \n'), '123-abc.apps.googleusercontent.com');
  assert.equal(one('driveClientId', 'x'.repeat(200)).length, 200);
  for (const bad of ['x'.repeat(201), 7, null, {}, ['a'], true]) assert.equal(one('driveClientId', bad), '', String(bad).slice(0, 20));
});

test('cihazda kalan ayarlar: Drive kimliği, WebRTC koruması, şifre senkronu ve tarayıcı senkronu', () => {
  assert.deepEqual(LOCAL_ONLY_SETTINGS, ['driveClientId', 'webrtcProtect', 'syncCreds', 'syncChrome']);
  for (const k of LOCAL_ONLY_SETTINGS) assert.ok(Object.hasOwn(DEFAULT_SETTINGS, k), k);
});

test('cleanSetting: tek ayarın denetimi; geçersiz değer ve bilinmeyen ayar için undefined', () => {
  assert.equal(cleanSetting('timeout', 1e12), 60000);
  assert.equal(cleanSetting('timeout', 'abc'), undefined);
  assert.equal(cleanSetting('lang', 'de'), undefined);
  assert.equal(cleanSetting('routeOnly', 'true'), undefined);
  assert.deepEqual(cleanSetting('bypass', ['A.Example', '(']), ['a.example']);
  for (const k of ['evil', 'constructor', '__proto__', 'toString']) assert.equal(cleanSetting(k, 1), undefined, k);
  // Her ayarın bir kuralı vardır: varsayılan değer kendi kuralından değişmeden geçer.
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) assert.deepEqual(cleanSetting(k, v), v, k);
});

// ---------------------------------------------------------------- ayar formu (manager.js bu işlevleri kullanır)

// Form denetimi gibi davranan düz nesne.
const input = (type, v) => (type === 'checkbox' ? { type, checked: v } : { type, value: shownSetting(v) });
const formOf = (s) => ({
  timeout: input('number', s.timeout), concurrency: input('number', s.concurrency), judgeUrl: input('text', s.judgeUrl),
  bypass: input('textarea', s.bypass), onlySites: input('textarea', s.onlySites), routeOnly: input('checkbox', s.routeOnly),
});

test('ayar formu: kayıtlı değeri gösteren alan değişmemiş sayılır (geri alınan değişiklik dahil)', () => {
  const s = sanitizeSettings({ bypass: ['a.example', 'b.example'], routeOnly: true });
  const f = formOf(s);
  for (const k of Object.keys(f)) assert.ok(fieldMatches(f[k], s[k]), k);
  f.timeout.value = '8001';
  f.bypass.value = 'a.example';
  f.routeOnly.checked = false;
  for (const k of ['timeout', 'bypass', 'routeOnly']) assert.equal(fieldMatches(f[k], s[k]), false, k);
  f.timeout.value = '8000';
  assert.ok(fieldMatches(f.timeout, s.timeout));
  // Kayıtta olmayan değer boş alan / işaretsiz kutu gibidir.
  assert.ok(fieldMatches({ type: 'text', value: '' }, undefined) && fieldMatches({ type: 'checkbox', checked: false }, undefined));
  assert.deepEqual([shownSetting(['a', 'b']), shownSetting(5), shownSetting(null), shownSetting('x')], ['a\nb', '5', '', 'x']);
});

// Eskiden form bütün alanlarını gönderiyordu: açıkken başka yerde (diğer sekme, senkron) değişen her ayar eski
// değerine dönüyordu.
test('ayar formu: yalnızca değiştirilen alanlar kaydedilir; dokunulmayan alan başka yerde değişen değeri ezmez', () => {
  const opened = sanitizeSettings({ timeout: 8000, bypass: ['eski.example'] });
  const f = formOf(opened);
  f.timeout.value = '5000';
  const stored = { ...opened, bypass: ['yeni.example'] }; // form açıkken senkronla gelen
  const sent = collectSettings(new Set(['timeout']), (k) => f[k]);
  assert.deepEqual(sent, { timeout: 5000 });
  assert.deepEqual(sanitizeSettings({ ...stored, ...sent }).bypass, ['yeni.example']);
  assert.deepEqual(collectSettings(new Set(), (k) => f[k]), {});
});

test('ayar formu: alanlar türüne göre okunur; boş sayı alanı 0 diye kaydedilmez', () => {
  const f = {
    timeout: { type: 'number', value: '' }, sslTimeout: { type: 'number', value: 'abc' }, concurrency: { type: 'number', value: ' 50 ' }, maxPerSource: { type: 'number', value: '0' },
    routeOnly: { type: 'checkbox', checked: true }, siteTest: { type: 'checkbox', checked: false },
    bypass: { type: 'textarea', value: ' LocalHost \r\n\r\nhttps://www.YouTube.com/watch\nlocalhost\n((\n' },
    onlySites: { type: 'textarea', value: 'https://www.YouTube.com/watch\nyoutube.com\n*.Example.org' },
    judgeUrl: { type: 'text', value: '  http://judge.example/get  ' },
  };
  assert.deepEqual(collectSettings(Object.keys(f), (k) => f[k]), {
    timeout: 8000, sslTimeout: 10000, concurrency: 50, maxPerSource: 0, routeOnly: true, siteTest: false,
    bypass: ['localhost', 'www.youtube.com'], onlySites: ['youtube.com', '*.example.org'], judgeUrl: 'http://judge.example/get',
  });
  // Boş sayı alanı, sayfaya bildirilen varsayılana döner.
  assert.deepEqual(collectSettings(['timeout', 'sslTimeout'], (k) => f[k], { timeout: 1234 }), { timeout: 1234, sslTimeout: 10000 });
  // Ayar olmayan ad ve formda bulunmayan alan atlanır.
  const some = (k) => (k === 'geo' ? null : { type: 'number', value: '7000' });
  assert.deepEqual(collectSettings(['evil', '__proto__', 'constructor', 'toString', 'geo', 'timeout'], some), { timeout: 7000 });
});
