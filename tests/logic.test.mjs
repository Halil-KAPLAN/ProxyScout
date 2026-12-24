// Ayrıştırıcı ve PAC betiği testleri: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parseProxyList, parseManualList, formatProxy } from '../extension/lib/parse.js';
import { buildPac, checkMarker, markDirect, directiveFor, activeCheckHost, cleanSiteEntry } from '../extension/lib/pac.js';
import { Throttle, OpenConnections } from '../extension/lib/throttle.js';

test('düz liste, önekler ve hatalı satırlar', () => {
  const txt = '1.2.3.4:8080\n5.6.7.8:3128:Indonesia\nsocks5://9.9.9.9:1080\n999.1.1.1:80\n0.0.0.0:80\n1.2.3.4:8080\n10.0.0.1 8000\n11.0.0.1 8000\n';
  const r = parseProxyList(txt, 'http');
  // 10.0.0.1 özel ağ adresidir: herkese açık listede proxy sayılmaz (ayrıntı: tests/parse.test.mjs).
  assert.deepEqual(r.map((p) => `${p.type}://${p.host}:${p.port}`), ['http://1.2.3.4:8080', 'http://5.6.7.8:3128', 'http://9.9.9.9:1080', 'http://11.0.0.1:8000']);
  const auto = parseProxyList('http://1.1.1.1:80\nsocks5://2.2.2.2:1080\nsocks4://3.3.3.3:4145', 'auto');
  assert.deepEqual(auto.map((p) => p.type), ['http', 'socks5', 'socks4']);
});

test('HTML tablo (free-proxy-list / socks-proxy.net)', () => {
  const html = `<table><tr><td>1.2.3.4</td><td>8080</td><td>US</td></tr>
    <tr><td>5.6.7.8</td><td>1080</td><td>DE</td><td>Socks5</td></tr>
    <tr><td>9.8.7.6</td><td>4145</td><td>FR</td><td>Socks4</td></tr></table>`;
  assert.deepEqual(parseProxyList(html, 'http').map((p) => p.host + ':' + p.port), ['1.2.3.4:8080', '5.6.7.8:1080', '9.8.7.6:4145']);
  assert.deepEqual(parseProxyList(html, 'auto').map((p) => p.type + ' ' + p.host), ['http 1.2.3.4', 'socks5 5.6.7.8', 'socks4 9.8.7.6']);
});

test('spys.me biçimi', () => {
  const t = 'Proxy list | ...\n\n1.2.3.4:8080 US-H-S + \n5.6.7.8:80 DE-N! -\n';
  assert.equal(parseProxyList(t, 'http').length, 2);
});

test('elle içe aktarma biçimleri', () => {
  const r = parseManualList('user:pa@ss@1.2.3.4:8080\n5.6.7.8:3128:bob:secret\nsocks5://proxy.example.com:1080\n# yorum\nbozuk', 'http');
  assert.equal(r.length, 3);
  assert.deepEqual(r[0], { type: 'http', host: '1.2.3.4', port: 8080, user: 'user', pass: 'pa@ss' });
  assert.deepEqual(r[1], { type: 'http', host: '5.6.7.8', port: 3128, user: 'bob', pass: 'secret' });
  assert.equal(r[2].type, 'socks5');
});

test('elle içe aktarma: ":" içeren şifre, sütunlu satırlar, hata metinleri', () => {
  const r = parseManualList('u:p:a:ss@2.2.2.2:81\n3.3.3.3:82:u:p:x\n1.2.3.4 8080 US elite\n9.9.9.9:80 US elite\nError 401: Unauthorized', 'http');
  assert.deepEqual(r, [
    { type: 'http', host: '2.2.2.2', port: 81, user: 'u', pass: 'p:a:ss' },
    { type: 'http', host: '3.3.3.3', port: 82, user: 'u', pass: 'p:x' },
    { type: 'http', host: '1.2.3.4', port: 8080 }, // ülke/tür sütunları kimlik bilgisi sayılmaz
    { type: 'http', host: '9.9.9.9', port: 80 },
  ]);
  // Dosyaya kaydedilen biçim aynen geri okunur.
  const p = { type: 'socks5', host: '1.1.1.1', port: 1080, user: 'a', pass: 'x:y@z' };
  assert.deepEqual(parseManualList(formatProxy(p, true), 'http'), [p]);
});

test('"yalnızca bu siteler" girişleri alan adına indirilir', () => {
  assert.deepEqual(
    ['https://www.YouTube.com/watch?v=1', 'youtube.com/', 'example.com:443', '*.example.org', '10.0.0.0/8', '<local>'].map(cleanSiteEntry),
    ['youtube.com', 'youtube.com', 'example.com', '*.example.org', '10.0.0.0/8', '<local>'],
  );
});

// PAC'i Chrome'un yaptığı gibi çalıştırır: çıplak ortamda (shExpMatch gibi hazır işlevler yok), alan adı köşeli
// parantezsiz, https/wss adreslerinde ise adres olarak yalnızca "şema://alan-adı/" verilerek.
function pacFn(opts) {
  const ctx = vm.createContext({});
  vm.runInContext(buildPac(opts), ctx);
  return (url) => {
    const u = new URL(url);
    return ctx.FindProxyForURL(/^(https|wss):$/.test(u.protocol) ? `${u.protocol}//${u.host}/` : url, u.hostname.replace(/^\[|\]$/g, ''));
  };
}

test('PAC: test işaretçisi, doğrudan işaretçi, aktif proxy, bypass, hostMap', () => {
  const T = 'abc123';
  const p5 = { type: 'socks5', host: '5.6.7.8', port: 1080 };
  const p4 = { type: 'socks4', host: '9.9.9.9', port: 4145 };
  const ph = { type: 'http', host: '1.2.3.4', port: 8080 };
  const F = pacFn({ token: T, active: directiveFor(ph), bypass: ['<local>', '192.168.0.0/16', '*.corp.lan'], hostMap: { 'api.ipify.org': 'PROXY 7.7.7.7:80' } });
  assert.equal(F(`http://httpbin.org/get?${checkMarker(T, p5, 'httpbin.org')}&_=x`), 'SOCKS5 5.6.7.8:1080');
  assert.equal(F(`http://httpbin.org/get?${checkMarker(T, p4, 'httpbin.org')}`), 'SOCKS 9.9.9.9:4145');
  assert.equal(F(`http://httpbin.org/get?${checkMarker(T, ph, 'httpbin.org')}`), 'PROXY 1.2.3.4:8080');
  assert.equal(F(markDirect(T, 'http://httpbin.org/ip')), 'DIRECT');
  assert.equal(F('https://api.ipify.org/'), 'PROXY 7.7.7.7:80');
  assert.equal(F('https://example.com/'), 'PROXY 1.2.3.4:8080');
  assert.equal(F('http://router/'), 'DIRECT');
  assert.equal(F('http://192.168.1.10/'), 'DIRECT');
  assert.equal(F('http://192.169.1.10/'), 'PROXY 1.2.3.4:8080');
  assert.equal(F('https://git.corp.lan/'), 'DIRECT');
  // Başka anahtarla (ya da eski biçimde) üretilen işaretçi bir web sayfası tarafından kötüye kullanılamaz.
  assert.equal(F(`http://evil.com/?${checkMarker('WRONG', { type: 'http', host: '6.6.6.6', port: 80 }, 'evil.com')}`), 'PROXY 1.2.3.4:8080');
  assert.equal(F('http://evil.com/?__pxcWRONG=PROXY~6.6.6.6~80'), 'PROXY 1.2.3.4:8080');
  // Aktif proxy yoksa her şey doğrudan.
  const D = pacFn({ token: T });
  assert.equal(D('https://example.com/'), 'DIRECT');
  assert.equal(D(`http://httpbin.org/get?${checkMarker(T, ph, 'httpbin.org')}`), 'PROXY 1.2.3.4:8080');
});

test("PAC: yalnızca listedeki siteler proxy'den geçer", () => {
  const T = 'abc123def456';
  const ph = { type: 'http', host: '1.2.3.4', port: 8080 };
  const F = pacFn({ token: T, active: directiveFor(ph), bypass: ['<local>'], only: ['YouTube.com', '*.wikipedia.org'] });
  assert.equal(F('https://youtube.com/'), 'PROXY 1.2.3.4:8080');
  assert.equal(F('https://www.youtube.com/watch?v=1'), 'PROXY 1.2.3.4:8080'); // düz alan adı alt alan adlarını kapsar
  assert.equal(F('https://notyoutube.com/'), 'DIRECT');
  assert.equal(F('https://tr.wikipedia.org/'), 'PROXY 1.2.3.4:8080');
  assert.equal(F('https://wikipedia.org/'), 'DIRECT'); // joker yalnızca kendi kalıbına uyar
  assert.equal(F('https://example.com/'), 'DIRECT');
  // Bağlantı doğrulaması listede olmasa da aktif proxy'den geçer; test işaretçileri etkilenmez.
  assert.equal(F(`https://${activeCheckHost(T, 'x1')}/cdn-cgi/trace`), 'PROXY 1.2.3.4:8080');
  assert.equal(F(`http://httpbin.org/get?${checkMarker(T, { type: 'socks5', host: '5.6.7.8', port: 1080 }, 'httpbin.org')}`), 'SOCKS5 5.6.7.8:1080');
  // Boş liste: her şey proxy'den.
  const A = pacFn({ token: T, active: directiveFor(ph), only: [] });
  assert.equal(A('https://example.com/'), 'PROXY 1.2.3.4:8080');
  // Proxy kapalıyken doğrulama alan adı da doğrudan.
  assert.equal(pacFn({ token: T })(`https://${activeCheckHost(T, 'x2')}/`), 'DIRECT');
});

test('çevrimdışı IP → ülke veritabanı', async () => {
  const { readFileSync } = await import('node:fs');
  const { parseGeo } = await import('../extension/lib/geoip.js');
  const b = readFileSync(new URL('../extension/data/ipv4-country.bin', import.meta.url));
  const g = parseGeo(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  assert.equal(g.lookup('8.8.8.8'), 'US');
  assert.equal(g.lookup('1.1.1.1'), 'AU');
  assert.equal(g.lookup('1.0.1.5'), 'CN');
  assert.equal(g.lookup('10.0.0.1'), null); // özel ağ
  assert.equal(g.lookup('255.255.255.255'), null);
  assert.equal(g.lookup('proxy.example.com'), null);
  assert.ok(g.size > 100000);
});

test('PAC: HTTPS test alan adı proxy bilgisini taşır', async () => {
  const { httpsCheckHost } = await import('../extension/lib/pac.js');
  const T = 'abcdef0123456789';
  const F = pacFn({ token: T, active: 'PROXY 9.9.9.9:1' });
  const hostOf = (p) => httpsCheckHost(T, p, 'x1y2');
  const run = (p) => F(`https://${hostOf(p)}/cdn-cgi/trace`);
  assert.equal(run({ type: 'http', host: '157.230.11.83', port: 3128 }), 'PROXY 157.230.11.83:3128');
  assert.equal(run({ type: 'socks5', host: '31.77.19.92', port: 443 }), 'SOCKS5 31.77.19.92:443');
  assert.equal(run({ type: 'socks4', host: '1.2.3.4', port: 4145 }), 'SOCKS 1.2.3.4:4145');
  assert.ok(hostOf({ type: 'http', host: '255.255.255.255', port: 65535 }).split('.')[0].length <= 63);
  // Başka bir token ile üretilen ad bu kurulumda yönlendirilmez (aktif proxy'ye gider).
  assert.equal(F(`https://${httpsCheckHost('ffffffffffffffff', { type: 'http', host: '6.6.6.6', port: 80 }, 'a')}/`), 'PROXY 9.9.9.9:1');
});

test('K182: açık kalan bağlantı 5 dakika, kapanan 2 dakika sayılır; 6000 bağlantı dolunca ilk boşalana dek beklenir', () => {
  const c = new OpenConnections();
  for (let i = 0; i < 3000; i++) c.answered(1000 + i, true), c.answered(1000 + i);
  assert.equal(c.wait(4000), 117000); // ilk saniyede kapananların portu boşalana dek
  for (const [now, wait] of [[120999, 1], [121000, 0], [250000, 0]]) assert.equal(c.wait(now), wait, String(now));
  for (let i = 0; i < 3000; i++) c.answered(250000);
  assert.deepEqual([c.wait(250000), c.wait(300999), c.wait(301000)], [51000, 1, 0]);
  assert.equal(new OpenConnections().wait(0), 0);
});

test("K101: Chromium'un adres başına istek sınırı aynı kurallarla sayılır", () => {
  const t = new Throttle();
  const u = 'http://Judge.example/Get?a=1#x';
  const left = (now, url = u) => Math.round(t.until(url) - now);
  for (const s of [500, 503]) t.answered(u, s, 1000);
  assert.equal(t.until(u), 0); // ilk iki yanıt sonuçsuzdur
  t.answered('http://judge.example/get?b=2', 509, 1000); // sorgu ve harf büyüklüğü adresi değiştirmez
  assert.deepEqual([left(1000), left(1000, 'http://judge.example/get/2'), left(1000, 'http://judge.example:81/get')], [700, -1000, -1000]);
  t.answered(u, 503, 1000);
  assert.equal(left(1000), 980); // her yanıtta 1,4 katı
  t.answered(u, 200, 1000); // başarılı yanıt sayacı bir azaltır, başlamış süreyi kısaltmaz
  assert.equal(left(1000), 980);
  t.answered(u, 503, 1500);
  assert.equal(left(1500), 980);
  for (const s of [404, 429, 502, 504, 0]) t.answered(u, s, 5000); // yalnızca 500/503/509 sayılır
  for (const s of [503, 503]) t.answered(u, s, 5000);
  assert.ok(left(5000) < 0);
  for (let i = 0; i < 100; i++) t.answered(u, 503, 6000);
  assert.equal(left(6000), 15 * 60000);
  for (let i = 0; i < 100; i++) t.answered(u, 200, 7000);
  for (let i = 0; i < 3; i++) t.answered(u, 503, 7000);
  assert.equal(left(6000), 15 * 60000); // sonraki yanıtlar başlamış süreyi hiçbir zaman kısaltmaz
  // Her denemede değişen adresler birikmez (en eskisi unutulur); hâlâ sayılan adres unutulmaz.
  const other = (i) => 'http://judge.example/anything/' + i;
  for (let i = 0; i < 5000; i++) t.answered(other(i), 503, 7000), i % 1000 || t.answered(u, 503, 7000);
  for (let i = 0; i < 2; i++) t.answered(other(0), 503, 7000);
  assert.deepEqual([left(6000), t.until(other(0))], [15 * 60000, 0]);
});
