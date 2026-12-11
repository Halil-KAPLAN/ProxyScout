// Site testi: adres normalleştirme, liste ve yönlendirme (hostMap) testleri.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSiteUrl, siteList, siteInfo, DEFAULT_SITES, BUILTIN_SITES, shortMs, siteHost, siteHostname } from '../extension/lib/sites.js';
import { findProxy, buildPac } from '../extension/lib/pac.js';
import vm from 'node:vm';

test('site adresi normalleştirilir; geçersiz ve yerel adresler reddedilir', () => {
  assert.equal(normalizeSiteUrl('discord.com'), 'https://discord.com/');
  assert.equal(normalizeSiteUrl('  HTTPS://X.com/home '), 'https://x.com/home');
  assert.equal(normalizeSiteUrl('http://example.org'), 'http://example.org/');
  for (const bad of ['', 'localhost', 'http://192.168.1.1/', 'printer.local', 'not a url', 'https://']) assert.equal(normalizeSiteUrl(bad), null, bad);
});

test('varsayılan siteler ve kullanıcı siteleri listede doğru görünür', () => {
  assert.deepEqual(DEFAULT_SITES, ['https://www.youtube.com/', 'https://discord.com/', 'https://www.google.com/', 'https://www.instagram.com/', 'https://x.com/']);
  const list = siteList(['https://discord.com/', 'https://example.org/']);
  assert.equal(list.length, BUILTIN_SITES.length + 1);
  assert.equal(list.find((s) => s.url === 'https://discord.com/').enabled, true);
  assert.equal(list.find((s) => s.url === 'https://www.youtube.com/').enabled, false);
  const custom = list.find((s) => s.url === 'https://example.org/');
  assert.ok(custom.custom && custom.enabled);
  assert.equal(siteInfo('https://www.example.org/').short, 'EXA');
  assert.equal(shortMs(320), '320');
  assert.equal(shortMs(1450), '1.4s');
  assert.equal(shortMs(2000), '2s');
});

test('siteHostname: PAC\'in gördüğü alan adı (portsuz, küçük harfli, köşeli parantezsiz); siteHost görüntü içindir', () => {
  assert.equal(siteHostname('https://www.youtube.com/'), 'www.youtube.com');
  assert.equal(siteHostname('https://Example.ORG:8443/yol?x=1'), 'example.org');
  assert.equal(siteHost('https://example.org:8443/yol'), 'example.org:8443'); // görüntüde port kalır
  assert.equal(siteHostname('https://example.org:443/'), 'example.org');
  assert.equal(siteHostname('http://[2001:DB8::1]:8080/'), '2001:db8::1');
  assert.equal(siteHostname('https://münchen.de/'), 'xn--mnchen-3ya.de');
  for (const bad of ['', 'not a url', 'example.org', null, undefined]) assert.equal(siteHostname(bad), '', String(bad));
});

test('site testi yönlendirmesi: yalnızca listedeki alan adları seçilen proxy\'ye gider (PAC ve Firefox aynı karar)', () => {
  // Portlu site de test edilir: hostMap alan adıyla (siteHostname) anahtarlanır, PAC de alan adına bakar.
  const urls = ['https://www.youtube.com/', 'https://discord.com/', 'https://Panel.Example.net:8443/giris'];
  const cfg = { token: 'abcdef0123456789', active: 'PROXY 9.9.9.9:8080', bypass: ['<local>'], hostMap: Object.fromEntries(urls.map((u) => [siteHostname(u), 'SOCKS5 1.2.3.4:1080'])) };
  const sandbox = {};
  vm.runInNewContext(buildPac(cfg), sandbox); // çıplak ortam: PAC hazır işlevlere (shExpMatch…) dayanmaz
  // Chrome HTTPS'de PAC'e yalnızca "https://alan-adı[:port]/" ve portsuz alan adını verir.
  const cases = [
    ['https://www.youtube.com/', 'www.youtube.com', 'SOCKS5 1.2.3.4:1080'],
    ['https://discord.com/', 'discord.com', 'SOCKS5 1.2.3.4:1080'],
    ['https://panel.example.net:8443/', 'panel.example.net', 'SOCKS5 1.2.3.4:1080'],
    ['https://m.youtube.com/', 'm.youtube.com', 'PROXY 9.9.9.9:8080'], // listede olmayan alt alan adı etkilenmez
    ['https://example.org/', 'example.org', 'PROXY 9.9.9.9:8080'],
  ];
  for (const [url, host, want] of cases) {
    assert.equal(findProxy(cfg, url, host), want, url);
    assert.equal(sandbox.FindProxyForURL(url, host), want, 'PAC ' + url);
  }
  // Eski anahtar (siteHost, portlu) PAC'in baktığı alan adıyla hiç eşleşmezdi.
  const old = { ...cfg, hostMap: { [siteHost(urls[2])]: 'SOCKS5 1.2.3.4:1080' } };
  assert.equal(findProxy(old, 'https://panel.example.net:8443/', 'panel.example.net'), 'PROXY 9.9.9.9:8080');
});
