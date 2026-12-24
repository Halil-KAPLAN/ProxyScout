// Firefox uyarlaması testleri: PAC kararının JS sürümü, ProxyInfo çevirisi ve Firefox manifesti.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { buildPac, findProxy, toProxyInfo, shExpMatch, checkMarker, markDirect, directiveFor, httpsCheckHost, activeCheckHost, MARKER_TTL } from '../extension/lib/pac.js';
import { firefoxManifest, GECKO_ID } from '../tools/build-zip.mjs';

// Chrome'un PAC'ini ve Firefox'un findProxy'sini aynı istekle çalıştırıp karşılaştırır. PAC, Chrome'un yaptığı gibi
// çağrılır: alan adı köşeli parantezsiz, https/wss'de adres yalnızca "şema://alan-adı/"; Firefox tam adresi görür.
function both(cfg) {
  const ctx = vm.createContext({});
  vm.runInContext(buildPac(cfg), ctx);
  return (url) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const seen = /^(https|wss):$/.test(u.protocol) ? `${u.protocol}//${u.host}/` : url;
    return [ctx.FindProxyForURL(seen, host), findProxy(cfg, url, host)];
  };
}

test('findProxy, PAC betiğiyle her durumda aynı kararı verir', () => {
  const T = 'abcdef0123456789';
  const ph = { type: 'http', host: '1.2.3.4', port: 8080 };
  const p5 = { type: 'socks5', host: '5.6.7.8', port: 1080 };
  const p4 = { type: 'socks4', host: '9.9.9.9', port: 4145 };
  const past = Date.now() - 2 * MARKER_TTL * 1000; // süresi geçmiş işaretler
  const urls = [
    `http://httpbin.org/get?${checkMarker(T, p5, 'httpbin.org')}&_=x`,
    `http://httpbin.org/get?${checkMarker(T, p4, 'httpbin.org')}`,
    `http://httpbin.org/get?${checkMarker(T, ph, 'httpbin.org')}`,
    `http://httpbin.org/get?${checkMarker(T, ph, 'httpbin.org', past)}`,
    `http://httpbin.org/get?${checkMarker('ffffffffffffffff', ph, 'httpbin.org')}`,
    'http://httpbin.org/get?__pxc=BOZUK',
    `http://httpbin.org/get?__pxc${T}=PROXY~6.6.6.6~80`, // eski biçim
    markDirect(T, 'http://httpbin.org/ip'),
    markDirect(T, 'http://httpbin.org/ip', past),
    markDirect(T, 'http://httpbin.org/ip').replace('httpbin.org', 'evil.com'), // başka alan adına taşınmış işaret
    `http://httpbin.org/ip?__pxd${T}=1`, // eski biçim
    `https://${httpsCheckHost(T, ph, 'n1')}/cdn-cgi/trace`,
    `https://${httpsCheckHost(T, p5, 'n2')}/cdn-cgi/trace`,
    `https://${httpsCheckHost(T, p4, 'n3')}/cdn-cgi/trace`,
    `https://${httpsCheckHost(T, ph, 'n1', past)}/cdn-cgi/trace`,
    `https://pxs${T.slice(0, 10)}-h-bozuk.cloudflareaccess.com/`,
    `https://pxs${T.slice(0, 10)}-h-6-6-6-6-80-x.cloudflareaccess.com/`, // eski biçim
    `https://${httpsCheckHost('ffffffffffffffff', ph, 'a')}/`,
    'http://evil.com/?__pxcWRONG=PROXY~6.6.6.6~80',
    'http://[2001:db8::1]/',
    'https://[2001:db8::1]:8443/x',
    'http://[::ffff:192.0.2.9]/',
    'http://[::1]:3000/',
    'https://api.ipify.org/',
    'https://example.com/path?q=1',
    'http://router/',
    'http://localhost:3000/',
    'http://192.168.1.10/',
    'http://192.169.1.10/',
    'http://10.20.30.40/',
    'https://git.corp.lan/',
    'https://corp.lan/',
    `https://${activeCheckHost(T, 'n4')}/cdn-cgi/trace`,
    `https://${activeCheckHost(T, 'n4', past)}/cdn-cgi/trace`,
    `https://${activeCheckHost('ffffffffffffffff', 'n5')}/`,
    `https://pxa${T.slice(0, 10)}-n6.cloudflareaccess.com/`, // eski biçim
    'https://www.youtube.com/watch',
    'https://youtube.com/',
    'https://notyoutube.com/',
    'https://m.wikipedia.org/',
    'https://192.168.5.5/',
    'https://oauth2.googleapis.com/token',
  ];
  const cfgs = [
    { token: T, active: directiveFor(ph), bypass: ['<local>', 'localhost', '192.168.0.0/16', '10.0.0.0/8', '*.corp.lan'], hostMap: { 'api.ipify.org': 'PROXY 7.7.7.7:80' } },
    { token: T, active: directiveFor(p5), bypass: [] },
    { token: T, active: null, bypass: ['<local>'] },
    { token: T },
    { token: T, active: directiveFor(ph), bypass: ['<local>', '192.168.0.0/16'], only: ['youtube.com', '*.wikipedia.org', '192.168.0.0/16'] },
    { token: T, active: directiveFor(p5), bypass: [], only: [] },
    { token: T, active: directiveFor(ph), bypass: ['<local>', '(ofis', '[::1]', 'Git.Corp.LAN'], only: ['YouTube.com', '+.corp.example', '2001:db8::1'], direct: ['OAuth2.googleapis.com'] },
  ];
  const seen = new Set();
  for (const cfg of cfgs) {
    const run = both(cfg);
    for (const u of urls) {
      const [pac, js] = run(u);
      assert.equal(js, pac, `${u} (active=${cfg.active})`);
      seen.add(pac);
    }
  }
  // Karşılaştırma boş değil: her tür karar (doğrudan, aktif proxy, işaretteki proxy, hostMap) en az bir kez çıktı;
  // eski sürümün bozuk işaretleri gönderdiği kara delik artık hiç dönmüyor.
  for (const d of ['DIRECT', directiveFor(ph), directiveFor(p5), directiveFor(p4), 'PROXY 7.7.7.7:80']) assert.ok(seen.has(d), d);
  assert.ok(!seen.has('PROXY 0.0.0.0:9') && !seen.has('PROXY 6.6.6.6:80'));
});

test('toProxyInfo: PAC yönergesi → Firefox ProxyInfo', () => {
  assert.deepEqual(toProxyInfo('PROXY 1.2.3.4:8080'), { type: 'http', host: '1.2.3.4', port: 8080 });
  assert.deepEqual(toProxyInfo('SOCKS5 5.6.7.8:1080'), { type: 'socks', host: '5.6.7.8', port: 1080, proxyDNS: true });
  assert.deepEqual(toProxyInfo('SOCKS 9.9.9.9:4145'), { type: 'socks4', host: '9.9.9.9', port: 4145 });
  assert.deepEqual(toProxyInfo('PROXY proxy.example.com:3128'), { type: 'http', host: 'proxy.example.com', port: 3128 });
  assert.deepEqual(toProxyInfo('DIRECT'), { type: 'direct' });
  assert.deepEqual(toProxyInfo(''), { type: 'direct' });
});

test('shExpMatch: * ve ? joker karakterleri, tam eşleşme', () => {
  assert.ok(shExpMatch('a.corp.lan', '*.corp.lan'));
  assert.ok(!shExpMatch('corp.lan', '*.corp.lan'));
  assert.ok(shExpMatch('host1', 'host?'));
  assert.ok(!shExpMatch('host12', 'host?'));
  assert.ok(shExpMatch('x.local', '*.local'));
  assert.ok(!shExpMatch('evil.com', 'evil.c'));
  // Büyük/küçük harf ayırmaz; düzenli ifade karakterleri düz karakterdir ve hataya yol açmaz.
  assert.ok(shExpMatch('Git.Corp.LAN', '*.corp.lan'));
  assert.ok(shExpMatch('a.corp.lan', '*.CORP.lan'));
  assert.ok(shExpMatch('(ofis', '(ofis') && !shExpMatch('ofis', '(ofis'));
  assert.ok(!shExpMatch('axb', 'a.b') && shExpMatch('a.b', 'a.b'));
  assert.ok(shExpMatch('', '') && shExpMatch('', '***') && !shExpMatch('', '?') && shExpMatch('abc', '*') && shExpMatch('abc', 'a*c*'));
});

test('Firefox manifesti: MV2, kalıcı arka plan, Firefox izinleri, kimlik ve veri beyanı', () => {
  const src = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  const m = firefoxManifest(src);
  assert.equal(m.manifest_version, 2);
  assert.deepEqual(m.background, { page: 'background.html', persistent: true });
  assert.equal(m.version, src.version);
  assert.ok(m.permissions.includes('webRequestBlocking'));
  assert.ok(!m.permissions.includes('webRequestAuthProvider') && !m.permissions.some((p) => p.startsWith('declarativeNetRequest')));
  assert.ok(m.permissions.includes('<all_urls>'));
  for (const p of src.permissions.filter((p) => p !== 'webRequestAuthProvider' && !p.startsWith('declarativeNetRequest'))) assert.ok(m.permissions.includes(p), p);
  assert.equal(m.host_permissions, undefined);
  assert.equal(m.action, undefined);
  assert.deepEqual(m.browser_action, src.action);
  assert.equal(m.key, undefined);
  assert.equal(m.minimum_chrome_version, undefined);
  const g = m.browser_specific_settings.gecko;
  assert.equal(g.id, GECKO_ID);
  assert.deepEqual(g.data_collection_permissions, { required: ['none'], optional: ['authenticationInfo'] });
  assert.ok(+g.strict_min_version.split('.')[0] >= 140);
});
