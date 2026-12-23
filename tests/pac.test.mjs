// Yönlendirme kararının (lib/pac.js) testleri: K1, K2, K4, K44 (bkz. docs/SECURITY.md). Kırılan testi değil kodu düzeltin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import {
  buildPac, findProxy, shExpMatch, mac, MARKER_TTL, HTTPS_CHECK_DOMAIN,
  checkMarker, directMarker, markDirect, httpsCheckHost, activeCheckHost, cleanSiteEntry, cleanBypassEntry,
} from '../extension/lib/pac.js';

const BYPASS = ['<local>', 'localhost', '127.0.0.1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '*.local']; // varsayılan ayar
const T = '5f0c9a1e7b3d42688c1a0e6f9d2b7a34'; // kuruluma özel anahtar
const OTHER = 'a3'.repeat(16); // başka bir kurulumun anahtarı
const ACTIVE = 'PROXY 1.2.3.4:8080';
const PH = { type: 'http', host: '6.6.6.6', port: 80 };
const P4 = { type: 'socks4', host: '9.9.9.9', port: 4145 };
const P5 = { type: 'socks5', host: '5.6.7.8', port: 1080 };
const PAST = () => Date.now() - 2 * MARKER_TTL * 1000; // bu anda üretilen işaretin süresi geçmiştir
const cp = (...codes) => String.fromCharCode(...codes); // görünmeyen ve özel karakterler koduyla yazılır
const BS = cp(92); // ters eğik çizgi

// Tekrarlanabilir rastgele sayı üreteci (mulberry32): rnd(n) → 0 … n-1. Test her çalıştırmada aynı girdileri dener.
function prng(seed) {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

// Chrome'un PAC'e verdiği (adres, alan adı) çifti: alan adı köşeli parantezsiz; https ve wss'de adres olarak
// yalnızca "şema://alan-adı[:port]/" (yol ve sorgu verilmez).
function chromeArgs(url) {
  const u = new URL(url);
  return [/^(https|wss):$/.test(u.protocol) ? `${u.protocol}//${u.host}/` : url, u.hostname.replace(/^\[|\]$/g, '')];
}

// PAC metnini çıplak bir ortamda çalıştırır: yalnızca dilin kendi nesneleri vardır (shExpMatch, dnsResolve… yok).
function load(text) {
  const ctx = vm.createContext({});
  vm.runInContext(text, ctx);
  return ctx;
}

// Kararı hem PAC'ten hem findProxy'den alır, aynı olduklarını doğrular ve döndürür.
function decide(cfg) {
  const ctx = load(buildPac(cfg));
  return (url) => {
    const [u, h] = chromeArgs(url);
    const r = ctx.FindProxyForURL(u, h);
    assert.equal(findProxy(cfg, u, h), r, 'findProxy ≠ PAC: ' + url);
    return r;
  };
}

// PAC'in CFG'sine temizlenmemiş alanlar koyar (gömülü işlevler kendi başlarına da sağlam olmalı).
function rawPac(cfg, fields) {
  const text = buildPac(cfg);
  const i = text.indexOf('var CFG=') + 8;
  const j = text.indexOf(';\nfunction FindProxyForURL');
  return load(text.slice(0, i) + JSON.stringify({ ...JSON.parse(text.slice(i, j)), ...fields }) + text.slice(j));
}

// ---------------------------------------------------------------- K1

test("K1: IPv6 ve IPv4-eşlemeli adresler yerel sayılmaz; varsayılan atlama listesiyle proxy'ye gider", () => {
  const cfg = { token: T, active: ACTIVE, bypass: BYPASS };
  const D = decide(cfg);
  // IPv4-eşlemeli adres PAC'e onaltılık yazımıyla ve köşeli parantezsiz gelir.
  assert.deepEqual(chromeArgs('https://[::ffff:192.0.2.9]:8443/gizli?x=1'), ['https://[::ffff:c000:209]:8443/', '::ffff:c000:209']);
  const urls = [
    'http://[2001:db8::1]/', 'https://[2001:db8::1]/gizli', 'ws://[2606:4700:4700::1111]/', 'wss://[2606:4700:4700::1111]:8443/x',
    'http://[::ffff:192.0.2.9]/', 'http://[::ffff:10.0.0.1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::1]:3000/', 'http://[fe80::1]/', 'http://[fd00::1]/', 'http://[::]/',
  ];
  for (const u of urls) assert.equal(D(u), ACTIVE, u);
  // Firefox'ta alan adı köşeli parantezli ya da büyük harfli gelse de karar değişmez.
  for (const h of ['[2001:db8::1]', '2001:DB8::1', '[2001:DB8::1]', '::FFFF:C000:209']) assert.equal(findProxy(cfg, 'http://x/', h), ACTIVE, h);
  // "Yalnızca bu siteler" listesindeki <local> de IP adreslerini kapsamaz.
  const O = decide({ token: T, active: ACTIVE, bypass: [], only: ['<local>'] });
  assert.equal(O('http://router/'), ACTIVE);
  assert.equal(O('http://[2001:db8::1]/'), 'DIRECT');
});

test('K1: noktasız adlar ve özel ağ adresleri doğrudan gitmeyi sürdürür; listeye yazılan IPv6 adresi tam eşleşir', () => {
  const D = decide({ token: T, active: ACTIVE, bypass: BYPASS });
  for (const u of ['http://router/', 'https://nas/', 'http://intranet:8080/x', 'http://localhost:3000/', 'http://127.0.0.1:8000/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/', 'https://printer.local/']) {
    assert.equal(D(u), 'DIRECT', u);
  }
  for (const u of ['https://example.com/', 'http://127.0.0.2/', 'http://11.0.0.1/', 'http://172.32.0.1/', 'http://192.169.1.1/', 'https://local.example.com/']) assert.equal(D(u), ACTIVE, u);
  // IPv6 CIDR yoktur; adres hangi yazımla girilirse girilsin (parantezli, büyük harfli, uzun) tam eşleşir.
  const E = decide({ token: T, active: ACTIVE, bypass: [...BYPASS, '[::1]', 'FE80::1', '::ffff:192.0.2.9', '2001:0db8:0000:0000:0000:0000:0000:0001'] });
  for (const u of ['http://[::1]:3000/', 'http://[fe80::1]/', 'http://[::ffff:c000:209]/', 'https://[2001:db8::1]/']) assert.equal(E(u), 'DIRECT', u);
  for (const u of ['http://[::2]/', 'http://[fe80::2]/', 'http://[::ffff:c000:20a]/', 'https://[2001:db8::2]/']) assert.equal(E(u), ACTIVE, u);
  const O = decide({ token: T, active: ACTIVE, bypass: [], only: ['2001:db8::1'] });
  assert.equal(O('http://[2001:db8::1]/'), ACTIVE);
  assert.equal(O('http://[2001:db8::2]/'), 'DIRECT');
});

test('K1: CIDR yalnızca geçerli a.b.c.d/n girişleriyle ve noktalı dörtlü adreslerle eşleşir', () => {
  // Eski kod "300.0.0.0/8"i 44.0.0.0/8, "/33"ü "/1" gibi okuyordu.
  const D = decide({ token: T, active: ACTIVE, bypass: ['10.0.0.0/8', '192.168.1.128/25', '8.8.8.8/32', '300.0.0.0/8', '11.0.0.0/33', '2001:db8::/32'] });
  for (const u of ['http://10.0.0.0/', 'http://10.255.255.255/', 'http://192.168.1.128/', 'http://192.168.1.255/', 'https://8.8.8.8/']) assert.equal(D(u), 'DIRECT', u);
  for (const u of ['http://9.255.255.255/', 'http://11.0.0.0/', 'http://11.200.0.1/', 'http://192.168.1.127/', 'http://8.8.8.9/', 'http://44.0.0.1/', 'http://139.0.0.1/', 'http://[2001:db8::5]/']) {
    assert.equal(D(u), ACTIVE, u);
  }
  // "/0" her IPv4 adresidir; alan adı ya da IPv6 değildir.
  const Z = decide({ token: T, active: ACTIVE, bypass: ['0.0.0.0/0'] });
  for (const u of ['http://1.2.3.4/', 'http://255.255.255.255/']) assert.equal(Z(u), 'DIRECT', u);
  for (const u of ['https://example.com/', 'http://1.2.3.4.example.com/', 'http://[::ffff:1.2.3.4]/']) assert.equal(Z(u), ACTIVE, u);
  // Gömülü eşleştirici, CFG'ye bir biçimde girmiş bozuk CIDR'ları da yok sayar; bozuk adres CIDR'a uymaz.
  const raw = ['300.0.0.0/8', '11.0.0.0/33', '11.0.0.0/-1', '11.0.0.0/8/8', '11.0.0/8', '11.0.0.0/', '/', '/8', 'a/b', '11.0.0.0/ 8', '11.0.0.0/8 ', '11.0.0.0/1e1', '10.0.0.0/8'];
  const F = rawPac({ token: T, active: ACTIVE }, { bypass: raw }).FindProxyForURL;
  assert.equal(F('http://10.9.9.9/', '10.9.9.9'), 'DIRECT');
  for (const h of ['11.0.0.1', '44.0.0.1', '139.0.0.1', '10.1.2', '10.1.2.3.4', '10.1.2.x', '10.1.2.300', '10..1.2', '0x0a.1.2.3', 'example.com', '::ffff:a00:1']) assert.equal(F(`http://${h}/`, h), ACTIVE, h);
});

// ---------------------------------------------------------------- K4

test("K4: düzenli ifade karakterli girişler hiçbir şeyi düşürmez; sıradan siteler proxy'ye gider", () => {
  const junk = ['(ofis', '+.corp.example', '[fe80::1', '*.intra)'];
  assert.deepEqual(junk.map(cleanBypassEntry), ['', '', '', '']);
  assert.deepEqual(junk.map(cleanSiteEntry), ['', '', '', '']);
  const sites = ['https://example.com/', 'http://example.com/a?b=(1)+[2]', 'https://www.wikipedia.org/', 'http://ofis.corp.example/', 'https://x.intra/'];
  // Atlama listesinde: bozuk girişler atılır, geçerliler çalışmayı sürdürür.
  for (const bypass of [junk, [...BYPASS, ...junk], [...junk, ...BYPASS]]) {
    const D = decide({ token: T, active: ACTIVE, bypass });
    for (const u of sites) assert.equal(D(u), ACTIVE, u);
    assert.equal(D('http://router/'), bypass.length > junk.length ? 'DIRECT' : ACTIVE);
  }
  // "Yalnızca bu siteler" listesinde: hepsi bozuksa liste yok sayılır (tüm trafik proxy'den) …
  const A = decide({ token: T, active: ACTIVE, bypass: BYPASS, only: junk });
  for (const u of sites) assert.equal(A(u), ACTIVE, u);
  // … geçerli giriş de varsa yalnızca o proxy'den geçer.
  const O = decide({ token: T, active: ACTIVE, bypass: junk, only: [...junk, 'example.com'] });
  assert.equal(O('https://example.com/'), ACTIVE);
  assert.equal(O('https://www.wikipedia.org/'), 'DIRECT');
});

test('K4: gömülü eşleştirici temizlenmemiş girişlerle de hata vermez (düzenli ifade üretmez)', () => {
  const raw = ['(ofis', '+.corp.example', '[fe80::1', '*.intra)', '[', ']', '\\', '*(', '$^', '{1,', 'a|b', '.', '', '(?=x)'];
  for (const lists of [{ bypass: raw }, { only: raw }, { bypass: raw, only: raw }]) {
    const F = rawPac({ token: T, active: ACTIVE }, lists).FindProxyForURL;
    for (const h of ['example.com', 'ofis', 'x.corp.example', 'a', 'b', 'x', 'fe80::1', '1.2.3.4']) {
      assert.equal(F(`http://${h}/`, h), lists.only ? 'DIRECT' : ACTIVE, JSON.stringify(lists) + ' ' + h);
    }
    // Özel karakterler düz karakterdir: yalnızca kendileriyle eşleşir.
    assert.equal(F('http://x/', '(ofis'), lists.bypass ? 'DIRECT' : ACTIVE);
    assert.equal(F('http://x/', 'y.intra)'), lists.bypass ? 'DIRECT' : ACTIVE);
  }
  // shExpMatch dışa aktarımı da aynı eşleştiricidir.
  for (const p of raw) assert.doesNotThrow(() => shExpMatch('example.com', p));
  assert.ok(shExpMatch('x.INTRA)', '*.intra)') && shExpMatch('a|b', 'A|B') && !shExpMatch('a', 'a|b') && !shExpMatch('axcorp', 'a.corp'));
  assert.ok(shExpMatch('abc', 'abc*') && shExpMatch('abc', '*abc**') && shExpMatch('', '*') && shExpMatch('a.b.c', 'a*b*c') && shExpMatch('abc', '???') && shExpMatch('aXbXc', 'a?b?c'));
  assert.ok(!shExpMatch('abc', 'abc?') && !shExpMatch('abc', '??') && !shExpMatch('abcd', 'abc') && !shExpMatch('abc', 'abcd') && !shExpMatch('abcabd', '*abc') && shExpMatch('abdabc', '*abc'));
  // En kötü durum O(n*m): binlerce karakterlik ad ve kalıp anında sonuçlanır.
  const t0 = performance.now();
  assert.equal(shExpMatch('a'.repeat(5000), '*' + 'a'.repeat(2500) + 'b'), false);
  assert.equal(shExpMatch('a'.repeat(100000), '*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b'), false);
  assert.equal(shExpMatch('a'.repeat(100000) + 'b', '*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b'), true);
  assert.ok(performance.now() - t0 < 1000);
});

test('K4: büyük harfli, IDN ve "İnstagram.com" girişleri iki listede de eşleşir', () => {
  const entries = ['Intranet.Example.COM', 'münchen.de', '*.ÇİÇEK.com.tr', 'İnstagram.com', 'HTTPS://WWW.Wikipedia.ORG/wiki/Proxy'];
  const B = decide({ token: T, active: ACTIVE, bypass: entries });
  const O = decide({ token: T, active: ACTIVE, bypass: [], only: entries });
  for (const u of ['http://intranet.example.com/', 'https://münchen.de/', 'https://xn--mnchen-3ya.de/', 'https://www.çiçek.com.tr/', 'https://instagram.com/', 'https://INSTAGRAM.com/']) {
    assert.equal(B(u), 'DIRECT', u);
    assert.equal(O(u), ACTIVE, u);
  }
  for (const u of ['https://example.org/', 'https://çiçek.com.tr/', 'https://notinstagram.com/']) {
    assert.equal(B(u), ACTIVE, u);
    assert.equal(O(u), 'DIRECT', u);
  }
  // Fark: "yalnızca bu siteler"de düz alan adı alt alan adlarını da kapsar ve "www." atılır; atlama listesi tam eşleşir.
  assert.equal(O('https://www.instagram.com/'), ACTIVE);
  assert.equal(B('https://www.instagram.com/'), ACTIVE);
  assert.equal(O('https://tr.wikipedia.org/'), ACTIVE);
  assert.equal(B('https://www.wikipedia.org/'), 'DIRECT');
  assert.equal(B('https://tr.wikipedia.org/'), ACTIVE);
});

test('K4: ASCII dışı girişlerle de PAC yalnızca ASCII karakter içerir (Chromium aksini reddeder)', () => {
  const cfg = {
    token: T, active: 'PROXY vekil.xn--rnek-5qa.com:8080', bypass: ['münchen.de', 'İnstagram.com', '日本語.jp', '😀.example', 'şifre'],
    only: ['çiçek.com', '*.ÖRNEK.net'], hostMap: { 'ÖRNEK.com': 'PROXY 7.7.7.7:80', [cp(0x2028)]: 'DIRECT' }, direct: ['Şifre.Example', cp(0x7f)],
  };
  const text = buildPac(cfg);
  assert.match(text, /^[\x09\x0a\x0d\x20-\x7e]+$/);
  assert.ok(text.includes('xn--mnchen-3ya.de') && text.includes('"instagram.com"') && text.includes(BS + 'u00f6rnek.com') && text.includes(BS + 'u2028') && text.includes(BS + 'u007f'));
  // Kaçışlar değeri değiştirmez: PAC aynı kararları verir.
  const D = decide(cfg);
  assert.equal(D('https://münchen.de/'), 'DIRECT');
  assert.equal(D('https://www.çiçek.com/'), 'PROXY vekil.xn--rnek-5qa.com:8080');
  assert.equal(D('https://example.org/'), 'DIRECT');
  assert.equal(load(text).FindProxyForURL('https://x/', 'örnek.com'), 'PROXY 7.7.7.7:80');
  assert.equal(load(text).FindProxyForURL('https://x/', 'şifre.example'), 'DIRECT');
});

test('K4: tarayıcının ayrıştıramayacağı yönerge kara deliğe çevrilir (Chromium onu sessizce DIRECT sayardı)', () => {
  // Eski sürüm "300.1.2.3" gibi adresleri içe aktarmaya izin veriyordu; böyle bir kayda bağlanınca trafik doğrudan çıkardı.
  const bad = ['PROXY 300.1.2.3:80', 'PROXY 1.2.3:80', 'PROXY 2130706433:80', 'PROXY host:0', 'PROXY host:70000', 'PROXY vekil.örnek.com:8080', 'PROXY a b:80', 'bozuk', 'PROXY -x.com:80'];
  for (const active of bad) {
    const D = decide({ token: T, active, bypass: ['<local>'] });
    assert.equal(D('https://example.com/'), 'PROXY 0.0.0.0:9', active);
    assert.equal(D('http://router/'), 'DIRECT', active); // atlama listesi etkilenmez
  }
  for (const active of ['PROXY 1.2.3.4:8080', 'SOCKS 9.9.9.9:4145', 'SOCKS5 proxy.example.com:1080', 'PROXY My-Proxy.LAN:3128']) {
    assert.equal(decide({ token: T, active })('https://example.com/'), active);
  }
  // Site testi eşlemesindeki yönergeler de aynı denetimden geçer.
  const M = decide({ token: T, active: 'PROXY 1.2.3.4:8080', hostMap: { 'a.example': 'SOCKS5 300.1.2.3:1080', 'b.example': 'SOCKS5 5.6.7.8:1080', 'c.example': 'DIRECT' } });
  assert.equal(M('https://a.example/'), 'PROXY 0.0.0.0:9');
  assert.equal(M('https://b.example/'), 'SOCKS5 5.6.7.8:1080');
  assert.equal(M('https://c.example/'), 'DIRECT');
});

test('K44: tarayıcının IPv4 diye okuyup ayrıştıramadığı adresler (sıfır dolgulu, onaltılık, eksik) kara deliğe gider', () => {
  // Son etiketi sayı olan adı tarayıcı IPv4 sayar; düzgün dörtlü değilse yönergeyi atar ve isteği doğrudan çıkarır.
  const bad = ['08.8.8.8', '127.0.0.08', '127.0.0.300.', '1.2.3.4.5', '1.2.3', '2130706433', '0x7f000001', '0X7F.0.0.1', '1.2.3.0x4', 'foo.0x1', 'x.0x', 'a.1.', 'proxy.example.5'];
  const good = ['1.2.3.4', '1.2.3.4.', '0.0.0.1', '255.255.255.255', 'proxy.example.com', 'proxy.example.com.', 'a1.b2', '3com.example', 'p1', 'x.0xg', 'My-Proxy.LAN'];
  const D = decide({ token: T, active: ACTIVE, bypass: BYPASS });
  for (const [hosts, ok] of [[bad, false], [good, true]]) {
    for (const host of hosts) {
      for (const kind of ['PROXY', 'SOCKS', 'SOCKS5']) {
        const dir = `${kind} ${host}:8080`;
        assert.equal(decide({ token: T, active: dir })('https://example.com/'), ok ? dir : 'PROXY 0.0.0.0:9', dir);
        assert.equal(decide({ token: T, active: ACTIVE, hostMap: { 'a.example': dir } })('https://a.example/'), ok ? dir : 'PROXY 0.0.0.0:9', dir);
      }
      // Böyle bir kaydın testi de (imzası geçerli işaret) doğrudan çıkmaz: çıksaydı proxy "çalışıyor" görünürdü.
      const p = { type: 'socks5', host, port: 1080 };
      assert.equal(D(`http://httpbin.org/get?${checkMarker(T, p, 'httpbin.org')}&_=x`), ok ? `SOCKS5 ${host}:1080` : 'PROXY 0.0.0.0:9', host);
    }
  }
  // HTTPS test adı: sekizli taşıyan dört sayı. Sıfır dolgulu ya da 255'i aşan sayı da kara deliğe gider.
  for (const [host, ok] of [['5.6.7.8', true], ['05.6.7.8', false], ['5.6.7.256', false], ['0.0.0.0', true]]) {
    const h = httpsCheckHost(T, { type: 'http', host, port: 80 }, 'ab12cd34');
    assert.equal(D(`https://${h}/cdn-cgi/trace`), ok ? `PROXY ${host}:80` : 'PROXY 0.0.0.0:9', host);
  }
  // Port da denetlenir.
  for (const port of [0, 65536, 99999]) assert.equal(D(`http://httpbin.org/get?${checkMarker(T, { type: 'http', host: '6.6.6.6', port }, 'httpbin.org')}`), 'PROXY 0.0.0.0:9', String(port));
});

test('K4: liste girişleri temizlenir (cleanSiteEntry / cleanBypassEntry): tek biçim, yalnızca güvenli karakterler', () => {
  // [giriş, "yalnızca bu siteler" sonucu, atlama listesi sonucu (aynıysa yazılmaz)]
  const cases = [
    // Eski davranış: URL'den alan adı; joker, CIDR ve <local> olduğu gibi.
    ['https://www.YouTube.com/watch?v=1', 'youtube.com', 'www.youtube.com'], ['youtube.com/', 'youtube.com'], ['example.com:443', 'example.com'],
    ['*.example.org', '*.example.org'], ['10.0.0.0/8', '10.0.0.0/8'], ['<local>', '<local>'], ['<LOCAL>', '<local>'], ['  Example.COM.  ', 'example.com'],
    ['.example.com', 'example.com'], ['www.example.com', 'example.com', 'www.example.com'], ['.www.example.com', 'example.com', 'www.example.com'],
    ['ftp://files.example.com:21/pub', 'files.example.com'], ['example.com#bolum', 'example.com'], ['https://example.com?x=1', 'example.com'],
    ['host?', 'host?'], ['??.example.com', '??.example.com'], ['192.168.*', '192.168.*'], ['my_host', 'my_host'], ['1.2.3.4:8080', '1.2.3.4'],
    ['example.com?x=1', 'example.com'], ['www.example.com?a&b', 'example.com', 'www.example.com'], ['host?.example.com', 'host?.example.com'], ['*.example.com:8080', '*.example.com'],
    // (b) Türkçe büyük İ.
    ['İnstagram.com', 'instagram.com'], ['WWW.İNSTAGRAM.COM', 'instagram.com', 'www.instagram.com'], ['INSTAGRAM.COM', 'instagram.com'],
    // (c) IDN → punycode; joker yalnızca ASCII etikette kalabilir.
    ['münchen.de', 'xn--mnchen-3ya.de'], ['MÜNCHEN.DE', 'xn--mnchen-3ya.de'], ['*.münchen.de', '*.xn--mnchen-3ya.de'], ['https://www.Çiçek.com/x', 'xn--iek-1lab.com', 'www.xn--iek-1lab.com'],
    ['www?.münchen.de', 'www?.xn--mnchen-3ya.de'], ['mün*chen.de', ''], ['*ü.com', ''], ['mün＊chen.de', ''], ['ｗｗｗ.example.com', 'example.com', 'www.example.com'],
    ['xn--mnchen-3ya.de', 'xn--mnchen-3ya.de'], ['mü nchen.de', ''], ['kullanıcı@münchen.de', ''], ['mün%2echen.de', ''], [cp(0xd800) + '.com', ''],
    // (d) IPv6: parantezsiz, küçük harfli, kısaltılmış; port ayıklaması adresi bozmaz.
    ['[::1]', '::1'], ['::1', '::1'], ['[::1]:8080', '::1'], ['http://[2001:DB8::1]:8080/x?y', '2001:db8::1'], ['FE80:0:0:0:0:0:0:1', 'fe80::1'],
    ['::ffff:192.0.2.9', '::ffff:c000:209'], ['[::]', '::'], ['fe80::*', 'fe80::*'], ['[fe80::1', ''], ['::1]', ''], ['[1.2.3.4]', ''], ['[abc]', ''], ['fe80::1%eth0', ''], ['1:2:3', ''],
    // (e) Başka her şey atılır.
    ['(ofis', ''], ['+.corp.example', ''], ['*.intra)', ''], ['a b', ''], ['user@example.com', ''], ['user:pass@example.com:8080', ''], ['a:b', ''], ['c:' + BS + 'windows', ''],
    ['a' + BS + 'b', ''], ['"x"', ''], ["a'b", ''], ['a,b', ''], ['a;b', ''], ['<script>', ''], ['a\nb', ''], ['', ''], ['   ', ''], [null, ''], [undefined, ''], [{}, ''],
    // CIDR: yalnızca geçerli olan; tek biçimde yazılır.
    ['010.001.0.0/08', '10.1.0.0/8'], ['10.0.0.0/33', ''], ['300.0.0.0/8', ''], ['1.2.3.4/32', '1.2.3.4/32'], ['0.0.0.0/0', '0.0.0.0/0'],
    // Yalnızca jokerden oluşan kalıp her şeyle eşleşir: ancak tam olarak öyle yazıldıysa kalır.
    ['*', '*'], ['*.*', '*.*'], ['.*', ''], ['*.', ''], ['*:8080', ''], ['http://*', ''],
  ];
  for (const [input, site, bypass = site] of cases) {
    assert.equal(cleanSiteEntry(input), site, 'site ' + JSON.stringify(input));
    assert.equal(cleanBypassEntry(input), bypass, 'bypass ' + JSON.stringify(input));
  }
  // (a) Uzunluk sınırı: çok uzun giriş kilitlemez; uzun bir URL'nin alan adı yine alınır, ortasından kesilen ad atılır.
  const t0 = performance.now();
  for (const c of ['a', '.', 'a.', '*', ':', '/', 'ü', 'w.', '[']) for (const f of [cleanSiteEntry, cleanBypassEntry]) assert.equal(f(c.repeat(2000000)), '');
  // Sınır olmasaydı sondaki noktaları silen ifade bu girdide karesel sürerdi (saniyelerce).
  for (const f of [cleanSiteEntry, cleanBypassEntry]) assert.equal(f('x' + '.'.repeat(100000) + 'y/z'), '');
  assert.equal(cleanSiteEntry('https://www.example.com/' + 'a/'.repeat(1000000)), 'example.com');
  assert.equal(cleanSiteEntry('https://' + 'a'.repeat(300) + '.com/'), '');
  assert.equal(cleanSiteEntry('a.'.repeat(125) + 'com'), 'a.'.repeat(125) + 'com'); // 253 karakter: en uzun alan adı
  assert.equal(cleanSiteEntry('a.'.repeat(126) + 'com'), '');
  const cjk = Array.from({ length: 5 }, (_, l) => Array.from({ length: 50 }, (_, i) => String.fromCharCode(0x4e00 + (((l * 50 + i) * 397) % 0x5000))).join('')).join('.');
  assert.equal(cleanSiteEntry(cjk), ''); // 254 karakter, ama punycode'u (778) sınırı aşar: ikinci temizlikte kesilirdi
  assert.ok(performance.now() - t0 < 1000);
  // Sonuç her zaman küçük harfli ASCII'dir, izin verilen kümededir ve ikinci kez uygulamak onu değiştirmez.
  const ok = /^(?:<local>|\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}|[a-z0-9.*?:_-]{1,253}|)$/;
  const parts = ['a', 'B', 'www.', '.', '*', '?', ':', '::', '/', '#', '[', ']', '@', '1', '0', 'ff', 'ü', 'İ', 'I', cp(0x307), '-', '_', ' ', '<local>', '(', '%', '＊', '。', '１', 'http://', BS, '\n', '10.0.0.0/8', 'xn--', '.com'];
  const rnd = prng(20261114);
  for (let i = 0; i < 50000; i++) {
    let s = '';
    for (let k = rnd(8); k >= 0; k--) s += parts[rnd(parts.length)];
    for (const f of [cleanSiteEntry, cleanBypassEntry]) {
      const r = f(s);
      assert.match(r, ok, JSON.stringify(s));
      assert.equal(f(r), r, 'ikinci temizlik: ' + JSON.stringify(s));
    }
  }
});

test('K4: buildPac ve findProxy girdilerini kendileri temizler; CFG yalnızca bilinen alanları taşır', () => {
  const cfg = {
    token: T, active: ACTIVE, bypass: ['<LOCAL>', 'Printer.LAN', 'http://Wiki.Corp/x', '(ofis', '', '   ', null, 5],
    only: ['WWW.YouTube.com', 'https://X.com/home', '*.intra)'], hostMap: { 'WWW.Google.com': 'SOCKS5 9.9.9.9:1080' }, direct: ['OAuth2.GoogleAPIs.com', '', null],
    socksAuth: { '9.9.9.9:1080': { user: 'kullanici', pass: 'gizli-sifre' } }, // Firefox yapılandırmasındaki ek alan PAC'e sızmamalı
  };
  const text = buildPac(cfg);
  const i = text.indexOf('\nvar CFG=');
  const j = text.indexOf(';\nfunction FindProxyForURL');
  assert.deepEqual(JSON.parse(text.slice(i + 9, j)), {
    token: T, active: ACTIVE, bypass: ['<local>', 'printer.lan', 'wiki.corp', '5'], hostMap: { 'www.google.com': 'SOCKS5 9.9.9.9:1080' }, only: ['youtube.com', 'x.com'], direct: ['oauth2.googleapis.com'],
  });
  assert.ok(!text.includes('gizli-sifre') && !text.includes('socksAuth'));
  const D = decide(cfg);
  assert.equal(D('https://www.google.com/'), 'SOCKS5 9.9.9.9:1080');
  assert.equal(D('https://oauth2.googleapis.com/token'), 'DIRECT');
  assert.equal(D('https://m.youtube.com/'), ACTIVE);
  assert.equal(D('http://printer.lan/'), 'DIRECT');
  assert.equal(D('https://example.org/'), 'DIRECT');
  // Eksik ya da yanlış türde alanlar hata vermez; proxy yoksa her şey doğrudan gider.
  for (const bad of [undefined, null, {}, { token: T }, { token: 5, active: 7, bypass: 'x', only: 'y', hostMap: 'z', direct: 3 }, { token: T, active: ACTIVE, bypass: null, only: {}, hostMap: null, direct: {} }]) {
    const want = bad && bad.active === ACTIVE ? ACTIVE : 'DIRECT';
    assert.equal(findProxy(bad, 'https://example.com/', 'example.com'), want);
    assert.equal(load(buildPac(bad)).FindProxyForURL('https://example.com/', 'example.com'), want);
  }
  // "__proto__", "constructor" gibi adlar hostMap'te yanlışlıkla eşleşmez.
  const P = decide({ token: T, active: ACTIVE, hostMap: JSON.parse('{"__proto__":"PROXY 6.6.6.6:80","a.example":"PROXY 7.7.7.7:80"}') });
  for (const h of ['__proto__', 'constructor', 'tostring', 'hasownproperty', 'valueof']) assert.equal(P(`http://${h}.example.com/`), ACTIVE, h);
  for (const h of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) assert.equal(findProxy({ token: T, active: ACTIVE }, 'http://x/', h), ACTIVE, h);
  assert.equal(P('http://a.example/'), 'PROXY 7.7.7.7:80');
});

// Dilin ES5'ten sonra eklenen nesne ve yöntemlerini ortamdan siler: PAC yalnızca ES5 ile çalışabilmeli.
const ES5_ONLY = `(function (g) {
  var keep = {
    global: 'Object Function Array String Boolean Number Date RegExp Error EvalError RangeError ReferenceError SyntaxError TypeError URIError Math JSON NaN Infinity undefined parseInt parseFloat isNaN isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval',
    Object: 'prototype length name getPrototypeOf getOwnPropertyDescriptor getOwnPropertyNames create defineProperty defineProperties seal freeze preventExtensions isSealed isFrozen isExtensible keys',
    Array: 'prototype length name isArray',
    String: 'prototype length name fromCharCode',
    Number: 'prototype length name MAX_VALUE MIN_VALUE NaN NEGATIVE_INFINITY POSITIVE_INFINITY',
    Date: 'prototype length name now parse UTC',
    Math: 'E LN10 LN2 LOG2E LOG10E PI SQRT1_2 SQRT2 abs acos asin atan atan2 ceil cos exp floor log max min pow random round sin sqrt tan',
    ArrayProto: 'constructor length concat join pop push reverse shift slice sort splice unshift indexOf lastIndexOf every some forEach map filter reduce reduceRight toString toLocaleString',
    StringProto: 'constructor length charAt charCodeAt concat indexOf lastIndexOf localeCompare match replace search slice split substring substr toLowerCase toLocaleLowerCase toUpperCase toLocaleUpperCase trim toString valueOf',
    NumberProto: 'constructor toString toLocaleString valueOf toFixed toExponential toPrecision',
    RegExpProto: 'constructor exec test toString global ignoreCase multiline source lastIndex',
    FunctionProto: 'constructor length name apply call bind toString arguments caller'
  };
  function strip(o, list) {
    var names = Object.getOwnPropertyNames(o), ok = ' ' + list + ' ', i;
    for (i = 0; i < names.length; i++) if (ok.indexOf(' ' + names[i] + ' ') === -1) try { delete o[names[i]]; } catch (e) {}
  }
  strip(Object, keep.Object); strip(Array, keep.Array); strip(String, keep.String); strip(Number, keep.Number); strip(Date, keep.Date); strip(Math, keep.Math);
  strip(Array.prototype, keep.ArrayProto); strip(String.prototype, keep.StringProto); strip(Number.prototype, keep.NumberProto);
  strip(RegExp.prototype, keep.RegExpProto); strip(Function.prototype, keep.FunctionProto);
  strip(g, keep.global);
})(this);`;

test('K4: PAC çıplak bir ES5 ortamında çalışır: yalnızca px işlevleri, CFG ve FindProxyForURL; hazır PAC işlevi yok', () => {
  const cfg = {
    token: T, active: ACTIVE, bypass: [...BYPASS, '*.corp.lan', '::1', 'host?'], only: ['youtube.com', '*.wikipedia.org', '192.168.0.0/16', 'cloudflare.com'],
    hostMap: { 'api.ipify.org': 'PROXY 7.7.7.7:80' }, direct: ['oauth2.googleapis.com'],
  };
  const text = buildPac(cfg);
  const i = text.indexOf('\nvar CFG=');
  const j = text.indexOf(';\nfunction FindProxyForURL');
  assert.ok(i > 0 && j > i);
  const code = text.slice(0, i);
  // Biçim: işlev kaynakları, "var CFG=" + JSON, sonra kararı pxDecide'a bırakan FindProxyForURL.
  assert.deepEqual(Object.keys(JSON.parse(text.slice(i + 9, j))), ['token', 'active', 'bypass', 'hostMap', 'only', 'direct']);
  assert.equal(text.slice(j + 2), 'function FindProxyForURL(url,host){return pxDecide(CFG,url,host,Date.now());}');
  const names = [...code.matchAll(/^function (\w+)\(/gm)].map((m) => m[1]);
  assert.ok(names.includes('pxDecide') && names.includes('pxSha256') && names.every((n) => /^px[A-Z]/.test(n)), names.join());
  assert.equal(code.match(/\bfunction\b/g).length, names.length); // iç içe işlev, kapanış yok
  // ES5 sonrası sözdizimi ve tarayıcının hazır PAC işlevleri kullanılmaz; kullanıcı metninden düzenli ifade üretilmez.
  assert.doesNotMatch(code, /=>|`|\.\.\.|\b(?:let|const|class|async|await|yield|import|export|new RegExp|RegExp\()|function \w+\([^)]*=/);
  assert.doesNotMatch(text, /\b(?:shExpMatch|dnsResolve|isInNet|isPlainHostName|dnsDomainIs|localHostOrDomainIs|isResolvable|myIpAddress|dnsDomainLevels|weekdayRange|dateRange|timeRange|alert)\b/);
  // Her dal, ES5 sonrası her şeyin silindiği ortamda da çalışır ve findProxy ile aynı kararı verir.
  const ctx = vm.createContext({});
  vm.runInContext(ES5_ONLY, ctx);
  assert.equal(vm.runInContext('typeof Map + typeof Symbol + typeof Promise + typeof URL + typeof "".includes + typeof [].find + typeof Object.assign + typeof globalThis', ctx), 'undefined'.repeat(8));
  vm.runInContext(text, ctx);
  const urls = [
    `http://httpbin.org/get?${checkMarker(T, P5, 'httpbin.org')}&_=x`, `http://httpbin.org/get?${checkMarker(OTHER, P5, 'httpbin.org')}`, `http://httpbin.org/get?${checkMarker(T, P5, 'httpbin.org', PAST())}`,
    markDirect(T, 'http://httpbin.org/ip'), markDirect(OTHER, 'http://httpbin.org/ip'), `https://${httpsCheckHost(T, P4, 'ab12cd34')}/cdn-cgi/trace`, `https://${httpsCheckHost(OTHER, P4, 'ab12cd34')}/`,
    `https://${activeCheckHost(T, 'ab12cd34')}/cdn-cgi/trace`, `https://${activeCheckHost(OTHER, 'ab12cd34')}/`, 'https://api.ipify.org/', 'https://oauth2.googleapis.com/token',
    'https://www.youtube.com/', 'https://tr.wikipedia.org/', 'https://example.com/', 'https://www.cloudflare.com/', 'http://router/', 'http://192.168.1.1/', 'http://10.1.2.3/', 'http://8.8.8.8/',
    'http://[::1]/', 'http://[2001:db8::1]/', 'https://git.corp.lan/', 'http://host7/', 'https://münchen.de/', 'http://example.com/ü?ş=😀',
  ];
  const seen = new Set();
  for (const url of urls) {
    const [u, h] = chromeArgs(url);
    const r = ctx.FindProxyForURL(u, h);
    assert.equal(r, findProxy(cfg, u, h), url);
    seen.add(r);
  }
  assert.deepEqual([...seen].sort(), ['DIRECT', ACTIVE, 'PROXY 7.7.7.7:80', 'SOCKS 9.9.9.9:4145', 'SOCKS5 5.6.7.8:1080'].sort());
});

test('K4: PAC ile findProxy geniş bir adres × yapılandırma matrisinde aynı kararı verir', () => {
  const past = PAST();
  const far = Date.now() + 20 * 60 * 1000; // 10 dakikadan ileri: geçersiz
  const named = { type: 'http', host: 'Vekil.Example.com', port: 3128 };
  const marks = [
    checkMarker(T, P5, 'httpbin.org'), checkMarker(T, P4, 'httpbin.org'), checkMarker(T, PH, 'httpbin.org'), checkMarker(T, named, 'httpbin.org'), checkMarker(OTHER, P5, 'httpbin.org'), checkMarker(T, P5, 'httpbin.org', past), checkMarker(T, P5, 'httpbin.org', far),
    checkMarker(T, P5, 'router'), checkMarker(T, P4, '2001:db8::1'), checkMarker(T, PH, 'api.ipify.org'),
    checkMarker(T, P5, 'httpbin.org').replace('5.6.7.8', '5.6.7.9'), `__pxc${T}=PROXY~6.6.6.6~80`, '__pxc=PROXY~6.6.6.6~80', '__pxc=BOZUK', '__pxc=',
  ];
  const urls = [
    ...marks.flatMap((m) => [`http://httpbin.org/get?${m}`, `http://httpbin.org/get?${m}&_=x1`, `http://router/get?a=1&${m}`, `http://[2001:db8::1]/?${m}`, `http://api.ipify.org/?${m}#x`]),
    ...['http://httpbin.org/ip', 'http://ip-api.com/json/?fields=query', 'http://api.ipify.org/', 'http://[2001:db8::1]/ip', 'http://router/ip'].flatMap((u) => [
      markDirect(T, u), markDirect(OTHER, u), markDirect(T, u, past), markDirect(T, u, far), markDirect(T, u).replace(/^http:\/\/[^/]+/, 'http://evil.example'), `${u}${u.includes('?') ? '&' : '?'}__pxd${T}=1`,
    ]),
    ...[
      httpsCheckHost(T, PH, 'ab12cd34'), httpsCheckHost(T, P4, 'ab12cd34'), httpsCheckHost(T, P5, 'ab12cd34'), httpsCheckHost(OTHER, PH, 'ab12cd34'), httpsCheckHost(T, PH, 'ab12cd34', past),
      httpsCheckHost(T, PH, 'ab12cd34', far), httpsCheckHost(T, PH, 'ab12cd34').replace('-6-6-6-6-', '-6-6-6-7-'), `pxs${T.slice(0, 10)}-h-6-6-6-6-80-x.${HTTPS_CHECK_DOMAIN}`, `pxs${T.slice(0, 10)}-h-bozuk.${HTTPS_CHECK_DOMAIN}`,
      activeCheckHost(T, 'ab12cd34'), activeCheckHost(OTHER, 'ab12cd34'), activeCheckHost(T, 'ab12cd34', past), activeCheckHost(T, 'ab12cd34', far), `pxa${T.slice(0, 10)}-x1.${HTTPS_CHECK_DOMAIN}`,
      `${T}.${HTTPS_CHECK_DOMAIN}`, `pxs.${HTTPS_CHECK_DOMAIN}`, `pxa.${HTTPS_CHECK_DOMAIN}`, `x.${HTTPS_CHECK_DOMAIN}`,
    ].flatMap((h) => [`https://${h}/cdn-cgi/trace`, `http://${h}/`]),
    'https://example.com/', 'http://example.com:8080/a/b?c=d#e', 'https://WWW.Example.COM/', 'https://www.youtube.com/watch?v=1', 'https://youtube.com/', 'https://notyoutube.com/',
    'https://m.wikipedia.org/', 'https://wikipedia.org/', 'https://api.ipify.org/', 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/drive/v3/files',
    'wss://gateway.discord.gg/?v=10', 'ws://echo.example.org/', 'ftp://ftp.example.org/pub', 'https://example.com./', 'https://xn--mnchen-3ya.de/', 'https://münchen.de/',
    'https://www.çiçek.com.tr/', 'https://instagram.com/', 'https://www.instagram.com/', 'http://router/', 'http://localhost:3000/', 'https://printer.local/', 'https://git.corp.lan/', 'https://corp.lan/',
    'http://ofis/', 'http://127.0.0.1/', 'http://10.20.30.40/', 'http://172.16.1.1/', 'http://172.32.1.1/', 'http://192.168.1.10/', 'https://192.168.5.5/', 'http://192.169.1.10/', 'http://8.8.8.8/',
    'http://44.0.0.1/', 'http://[::1]/', 'http://[::1]:3000/', 'http://[2001:db8::1]/', 'https://[2001:db8::1]:8443/', 'http://[::ffff:192.0.2.9]/', 'http://[fe80::1]/',
  ];
  const map = { 'api.ipify.org': 'PROXY 7.7.7.7:80', 'WWW.YouTube.com': 'SOCKS5 8.8.4.4:1080', '2001:db8::1': 'SOCKS 4.4.4.4:4145' };
  const cfgs = [
    { token: T },
    { token: T, active: null, bypass: BYPASS, hostMap: map },
    { token: T, active: 'DIRECT', bypass: BYPASS, hostMap: map, direct: ['api.ipify.org'] },
    { token: T, active: ACTIVE, bypass: BYPASS },
    { token: T, active: 'SOCKS5 5.5.5.5:1080', bypass: [] },
    { token: T, active: ACTIVE, bypass: [...BYPASS, '*.corp.lan', 'Git.Corp.LAN', '(ofis', '[::1]', 'FE80::1', 'münchen.de', '8.8.8.8/32', '300.0.0.0/8', 'fe80::*'], hostMap: map, direct: ['oauth2.googleapis.com', 'WWW.GoogleApis.com', 'httpbin.org'] },
    { token: T, active: ACTIVE, bypass: ['<local>', '192.168.0.0/16'], only: ['youtube.com', '*.wikipedia.org', '192.168.0.0/16', 'İnstagram.com', '*.ÇİÇEK.com.tr', '2001:db8::1', '<local>', `*.${HTTPS_CHECK_DOMAIN}`] },
    { token: T, active: ACTIVE, bypass: BYPASS, only: ['example.com'], hostMap: map, direct: ['ip-api.com'] },
    { token: T, active: ACTIVE, bypass: BYPASS, only: [] },
    { token: T, active: ACTIVE, bypass: BYPASS, only: ['(ofis', '+.corp.example'] },
    { token: T, active: 'SOCKS 4.4.4.4:4145', bypass: ['*'], only: ['example.com'] },
    { token: T, active: ACTIVE, bypass: [`*.${HTTPS_CHECK_DOMAIN}`, 'httpbin.org', '2001:db8::1'] },
    { token: OTHER, active: ACTIVE, bypass: BYPASS },
    { token: '', active: ACTIVE, bypass: BYPASS },
  ];
  const seen = new Set();
  let n = 0;
  for (const cfg of cfgs) {
    const F = load(buildPac(cfg)).FindProxyForURL;
    for (const url of urls) {
      const [u, h] = chromeArgs(url);
      const r = F(u, h);
      const where = `${url} ← ${JSON.stringify(cfg)}`;
      assert.match(r, /^(?:DIRECT|(?:PROXY|SOCKS5?) [0-9A-Za-z.-]+:\d+)$/, where);
      assert.equal(findProxy(cfg, u, h), r, where);
      // Büyük harfli ya da (IPv6'da) köşeli parantezli alan adı kararı değiştirmez.
      for (const alt of [h.toUpperCase(), ...(h.includes(':') ? [`[${h}]`] : [])]) {
        assert.equal(F(u, alt), r, alt + ' ' + where);
        assert.equal(findProxy(cfg, u, alt), r, alt + ' ' + where);
      }
      seen.add(r);
      n++;
    }
  }
  assert.ok(n > 2000, String(n));
  // Matris boş dönmüyor: her tür karar çıktı; sahte/eski işaretlerdeki 6.6.6.7 ve kara delik hiç çıkmadı.
  for (const d of ['DIRECT', ACTIVE, 'SOCKS5 5.5.5.5:1080', 'SOCKS5 5.6.7.8:1080', 'SOCKS 9.9.9.9:4145', 'PROXY 6.6.6.6:80', 'PROXY Vekil.Example.com:3128', 'PROXY 7.7.7.7:80', 'SOCKS5 8.8.4.4:1080', 'SOCKS 4.4.4.4:4145']) {
    assert.ok(seen.has(d), d);
  }
  assert.ok(!seen.has('PROXY 0.0.0.0:9') && !seen.has('PROXY 6.6.6.7:80') && !seen.has('SOCKS5 5.6.7.9:1080'), [...seen].join(' | '));
});

test('K4: 100.000 sıradan karar bir saniyenin çok altında sürer', () => {
  // Sıradan istekte özet (SHA-256) hesaplanmaz; liste eşleşmesi tek geçiştir.
  const cfg = {
    token: T, active: ACTIVE, bypass: [...BYPASS, '*.corp.lan', 'intranet.example.com', '::1'], only: ['youtube.com', '*.wikipedia.org', 'example.org', 'reddit.com', 'twitch.tv', '192.168.0.0/16'],
    hostMap: Object.fromEntries(['www.youtube.com', 'discord.com', 'www.google.com', 'www.instagram.com', 'x.com'].map((h) => [h, 'SOCKS5 9.9.9.9:1080'])), direct: ['oauth2.googleapis.com', 'www.googleapis.com'],
  };
  const F = load(buildPac(cfg)).FindProxyForURL;
  const reqs = [
    'https://www.example.com/', 'http://cdn.example.net/bir/uzun/yol/dosya.js?surum=1&dil=tr', 'https://tr.wikipedia.org/wiki/Vekil_sunucu', 'http://192.168.1.1/', 'http://8.8.8.8/dns-query',
    'https://a.b.c.d.e.f.example.co.uk/', 'https://www.youtube.com/watch?v=1', 'http://[2001:db8::1]/', 'http://router/', 'wss://gateway.discord.gg/',
  ].map(chromeArgs);
  // Sınır aşılırsa iki tur daha ölçülür ve en hızlısı sayılır: yük altındaki makine yanlış alarm vermesin.
  let ms = Infinity;
  for (let round = 0; round < 3 && ms >= 1000; round++) {
    const t0 = performance.now();
    for (let i = 0; i < 100000; i++) F(reqs[i % reqs.length][0], reqs[i % reqs.length][1]);
    ms = Math.min(ms, performance.now() - t0);
  }
  assert.ok(ms < 1000, ms.toFixed(0) + ' ms');
});

// ---------------------------------------------------------------- K2

test('K2: mac, SHA-256(anahtar + "\\n" + metin) özetinin başıdır (node:crypto ile aynı sonuç)', () => {
  const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
  assert.equal(mac('anahtar', 'metin', 64), sha('anahtar\nmetin'));
  assert.equal(mac(T, 'c|x|PROXY~1.2.3.4~80', 16), sha(T + '\nc|x|PROXY~1.2.3.4~80').slice(0, 16));
  assert.equal(mac(T, 'a|x|y', 12).length, 12);
  // Dolgu sınırları: toplam 55 / 56 / 64 bayt ve çevresi (tek blok, iki blok, üç blok).
  for (let len = 1; len <= 200; len++) {
    for (const ch of ['x', 'ü', '漢', '😀']) {
      const t = ch.repeat(Math.ceil(len / Buffer.byteLength(ch))).slice(0, len);
      assert.equal(mac('', t, 64), sha('\n' + t), `${ch} × ${len}`);
      assert.equal(mac(t, '', 64), sha(t + '\n'), `anahtar ${ch} × ${len}`);
    }
  }
  for (const total of [55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129]) {
    const key = 'k'.repeat(20);
    const t = 'ş'.repeat(Math.floor((total - 21) / 2)) + 'x'.repeat((total - 21) % 2);
    assert.equal(Buffer.byteLength(key + '\n' + t), total);
    assert.equal(mac(key, t, 64), sha(key + '\n' + t), String(total));
  }
  // Rastgele (tekrarlanabilir) metinler: ASCII, Türkçe, CJK, emoji, eşi olmayan vekil (surrogate) kodlar, denetim karakterleri.
  const parts = ['a', 'Z', '0', '|', '~', ' ', '\n', cp(0), cp(0x7f), cp(0x80), cp(0x7ff), cp(0x800), cp(0xffff), 'ü', 'İ', 'ı', 'ğ', '漢', '😀', cp(0xd800), cp(0xdc00), cp(0xdbff, 0xdfff)];
  const rnd = prng(1);
  const text = (max) => Array.from({ length: rnd(max) }, () => parts[rnd(parts.length)]).join('');
  for (let i = 0; i < 3000; i++) {
    const k = text(40);
    const t = text(160);
    assert.equal(mac(k, t, 64), sha(k + '\n' + t), JSON.stringify([k, t]));
  }
  const long = text(50000);
  assert.equal(mac(T, long, 64), sha(T + '\n' + long));
});

test('K2: işaret biçimleri: son geçerlilik anı + kısaltılmış imza; anahtar hiçbir işarette yer almaz', () => {
  const now = Date.UTC(2026, 10, 14, 12, 0, 0, 500);
  const e = (Math.floor(now / 1000) + MARKER_TTL).toString(36);
  assert.equal(MARKER_TTL, 60);
  assert.equal(HTTPS_CHECK_DOMAIN, 'cloudflareaccess.com');
  const all = [
    [checkMarker(T, P5, 'httpbin.org', now), `__pxc=${e}~SOCKS5~5.6.7.8~1080~${mac(T, `c|${e}|httpbin.org|SOCKS5~5.6.7.8~1080`, 16)}`],
    [checkMarker(T, P4, 'httpbin.org', now), `__pxc=${e}~SOCKS~9.9.9.9~4145~${mac(T, `c|${e}|httpbin.org|SOCKS~9.9.9.9~4145`, 16)}`],
    [checkMarker(T, PH, 'httpbin.org', now), `__pxc=${e}~PROXY~6.6.6.6~80~${mac(T, `c|${e}|httpbin.org|PROXY~6.6.6.6~80`, 16)}`],
    [directMarker(T, 'HttpBin.org', now), `__pxd=${e}~${mac(T, `d|${e}|httpbin.org`, 16)}`],
    [directMarker(T, '[2001:DB8::1]', now), `__pxd=${e}~${mac(T, `d|${e}|2001:db8::1`, 16)}`],
    [markDirect(T, 'http://httpbin.org/ip', now), `http://httpbin.org/ip?__pxd=${e}~${mac(T, `d|${e}|httpbin.org`, 16)}`],
    [markDirect(T, 'http://IP-API.com:80/json/?fields=query', now), `http://IP-API.com:80/json/?fields=query&__pxd=${e}~${mac(T, `d|${e}|ip-api.com`, 16)}`],
    [httpsCheckHost(T, P5, 'ab12cd34', now), `pxs${e}-5-5-6-7-8-1080-ab12cd34-${mac(T, `s|${e}|5|5.6.7.8|1080|ab12cd34`, 12)}.cloudflareaccess.com`],
    [httpsCheckHost(T, P4, 'ab12cd34', now), `pxs${e}-4-9-9-9-9-4145-ab12cd34-${mac(T, `s|${e}|4|9.9.9.9|4145|ab12cd34`, 12)}.cloudflareaccess.com`],
    [httpsCheckHost(T, PH, 'ab12cd34', now), `pxs${e}-h-6-6-6-6-80-ab12cd34-${mac(T, `s|${e}|h|6.6.6.6|80|ab12cd34`, 12)}.cloudflareaccess.com`],
    [activeCheckHost(T, 'ab12cd34', now), `pxa${e}-ab12cd34-${mac(T, `a|${e}|ab12cd34`, 12)}.cloudflareaccess.com`],
  ];
  for (const [got, want] of all) {
    assert.equal(got, want);
    for (let i = 0; i + 8 <= T.length; i++) assert.ok(!got.includes(T.slice(i, i + 8)), 'anahtar parçası işarette: ' + got);
  }
  // İmza başka anahtarla, başka içerikle ya da başka sürede başka çıkar.
  assert.notEqual(checkMarker(T, P5, 'httpbin.org', now), checkMarker(OTHER, P5, 'httpbin.org', now));
  assert.notEqual(checkMarker(T, P5, 'httpbin.org', now).slice(-16), checkMarker(T, P5, 'httpbin.org', now + 1000).slice(-16));
  assert.notEqual(directMarker(T, 'httpbin.org', now), directMarker(T, 'ip-api.com', now));
  // Varsayılan zaman şimdidir.
  assert.ok(checkMarker(T, P5, 'httpbin.org').startsWith(`__pxc=${(Math.floor(Date.now() / 1000) + MARKER_TTL).toString(36).slice(0, 4)}`));
  // Alan adına girecek ek PAC'in beklediği biçime indirilir ([0-9a-z]{1,16}); bozuk ek test isteğini sessizce saptıramaz.
  const D = decide({ token: T, active: ACTIVE, bypass: BYPASS, only: ['example.com'] });
  for (const nonce of ['ab12cd34', 'AB12CD34', 'x', 'a-b.c_d!', '', undefined, 'z'.repeat(40), Math.random().toString(36).slice(2, 10)]) {
    const hs = httpsCheckHost(T, P5, nonce);
    const ha = activeCheckHost(T, nonce);
    assert.match(hs, /^pxs[0-9a-z]+-5-5-6-7-8-1080-[0-9a-z]{1,16}-[0-9a-f]{12}\.cloudflareaccess\.com$/);
    assert.match(ha, /^pxa[0-9a-z]+-[0-9a-z]{1,16}-[0-9a-f]{12}\.cloudflareaccess\.com$/);
    assert.equal(D(`https://${hs}/cdn-cgi/trace`), 'SOCKS5 5.6.7.8:1080', String(nonce));
    assert.equal(D(`https://${ha}/cdn-cgi/trace`), ACTIVE, String(nonce));
  }
});

test('K2: HTTPS test alan adının ilk etiketi en uzun girdilerle de 63 karakteri aşmaz', () => {
  const longest = { type: 'socks5', host: '255.255.255.255', port: 65535 };
  // 36'lık saniye 2038'de 7 haneye çıkar; ek, kalan yere sığdırılır.
  for (const now of [Date.now(), Date.UTC(2038, 0, 1), Date.UTC(2040, 0, 1), Date.UTC(2400, 0, 1)]) {
    for (const nonce of ['ab12cd34', 'z'.repeat(16), 'z'.repeat(64)]) {
      const h = httpsCheckHost(T, longest, nonce, now);
      assert.ok(h.split('.')[0].length <= 63, `${h.split('.')[0].length}: ${h}`);
      assert.ok(activeCheckHost(T, nonce, now).split('.')[0].length <= 63);
      // Geçerli bir alan adıdır ve o anda PAC'te tanınır.
      assert.equal(new URL(`https://${h}/`).hostname, h);
      assert.equal(findProxy({ token: T, active: ACTIVE }, `https://${h}/`, h, now), 'SOCKS5 255.255.255.255:65535');
    }
  }
});

test('K2: başka anahtarlı, süresi geçmiş, değiştirilmiş ve eski biçimli işaretler yok sayılır; istek sıradan istek gibi yönlenir', () => {
  // Üç durum: proxy açık; "yalnızca bu siteler" açık (listede olmayan site doğrudan); proxy kapalı.
  const cfgs = [
    [{ token: T, active: ACTIVE, bypass: BYPASS }, ACTIVE],
    [{ token: T, active: ACTIVE, bypass: BYPASS, only: ['example.com'] }, 'DIRECT'],
    [{ token: T, bypass: BYPASS }, 'DIRECT'],
  ];
  const good = checkMarker(T, PH, 'httpbin.org');
  const exp = good.slice(6, good.indexOf('~'));
  const later = (parseInt(exp, 36) + 300).toString(36);
  const badUrl = [
    checkMarker(OTHER, PH, 'httpbin.org'), // başka anahtar
    checkMarker(T, PH, 'httpbin.org', PAST()), // süresi geçmiş
    checkMarker(T, PH, 'www.httpbin.org'), // başka alan adı için üretilmiş
    good.replace('6.6.6.6', '6.6.6.7'), good.replace('~80~', '~81~'), good.replace('PROXY', 'SOCKS5'), // adres, port ya da tür değiştirilmiş
    good.replace(exp, later), // süre uzatılmış
    good.slice(0, -1) + (good.endsWith('0') ? '1' : '0'), good.slice(0, -1), good + '0', good.toUpperCase(), // imza bozulmuş
    `__pxc${T}=PROXY~6.6.6.6~80`, '__pxc=PROXY~6.6.6.6~80', `__pxc=${T}~PROXY~6.6.6.6~80`, `__pxc=${exp}~PROXY~6.6.6.6~80`, `__pxc=${exp}~PROXY~6.6.6.6~80~${T.slice(0, 16)}`, // eski biçim ve imzasızlar
  ];
  const goodHost = httpsCheckHost(T, PH, 'ab12cd34');
  const goodActive = activeCheckHost(T, 'ab12cd34');
  const badHost = [
    httpsCheckHost(OTHER, PH, 'ab12cd34'), httpsCheckHost(T, PH, 'ab12cd34', PAST()),
    goodHost.replace('-6-6-6-6-', '-6-6-6-7-'), goodHost.replace('-80-', '-81-'), goodHost.replace('-h-', '-5-'), goodHost.replace('ab12cd34', 'ab12cd35'), goodHost.replace(exp, later),
    goodHost.replace(HTTPS_CHECK_DOMAIN, 'evil.example'), 'x' + goodHost, 'pxs.' + goodHost, 'pxs-' + goodHost, goodHost + '.evil.example', goodHost.replace('.', '0.'),
    'x' + goodActive, 'pxa.' + goodActive, 'pxa-' + goodActive, goodActive + '.evil.example', goodActive.replace(HTTPS_CHECK_DOMAIN, 'evil.example'),
    `pxs${T.slice(0, 10)}-h-6-6-6-6-80-x.${HTTPS_CHECK_DOMAIN}`, `pxs${T}-h-6-6-6-6-80-x.${HTTPS_CHECK_DOMAIN}`, // eski biçim
    activeCheckHost(OTHER, 'ab12cd34'), activeCheckHost(T, 'ab12cd34', PAST()), goodActive.replace('ab12cd34', 'ab12cd35'), goodActive.replace(exp, later),
    `pxa${T.slice(0, 10)}-x1.${HTTPS_CHECK_DOMAIN}`, `pxa${T}-x1.${HTTPS_CHECK_DOMAIN}`, // eski biçim
    `${T}.${HTTPS_CHECK_DOMAIN}`, `${T}.example.org`, `pxs-${T}.example.org`, // anahtar alan adının içinde
  ];
  for (const [cfg, ordinary] of cfgs) {
    const D = decide(cfg);
    // Gerçek işaretler her durumda çalışır …
    assert.equal(D(`http://httpbin.org/get?${good}&_=x`), 'PROXY 6.6.6.6:80');
    assert.equal(D(`https://${goodHost}/cdn-cgi/trace`), 'PROXY 6.6.6.6:80');
    assert.equal(D(`https://${goodActive}/cdn-cgi/trace`), cfg.active || 'DIRECT');
    // … diğerleri işaretsiz istekle aynı yere gider: işaretteki proxy'ye de, kara deliğe de değil.
    for (const m of badUrl) {
      for (const u of [`http://httpbin.org/get?${m}`, `http://httpbin.org/get?${m}&_=x`, `http://evil.example/?a=1&${m}`]) assert.equal(D(u), ordinary, u);
      assert.equal(D(`http://router/?${m}`), 'DIRECT', m);
    }
    for (const h of badHost) assert.equal(D(`https://${h}/cdn-cgi/trace`), ordinary, h);
    assert.equal(D(`http://httpbin.org/ip?__pxd${T}=1`), ordinary);
    assert.equal(D(`http://httpbin.org/ip?__pxd=${T}`), ordinary);
    assert.equal(D(`http://httpbin.org/ip?__pxd=1`), ordinary);
  }
  // İşaret yalnızca kendi yerinde tanınır: alan adı işareti URL'nin içinde, URL işareti alan adında geçmez.
  const D = decide(cfgs[0][0]);
  assert.equal(D(`http://evil.example/${goodHost}?h=${goodHost}`), ACTIVE);
  assert.equal(D(`http://evil.example/?x=${encodeURIComponent(good)}`), ACTIVE);
  // HTTPS'de Chrome PAC'e sorguyu vermez: işaret görülmez. Firefox tam adresi görür ve aynı işareti tanır.
  assert.equal(D(`https://httpbin.org/get?${good}`), ACTIVE);
  assert.equal(findProxy(cfgs[0][0], `https://httpbin.org/get?${good}`, 'httpbin.org'), 'PROXY 6.6.6.6:80');
});

test('K2: adreste birden çok işaret varsa yalnızca sonuncusu değerlendirilir; işaretin sonu "&", "#" ya da adresin sonudur', () => {
  const D = decide({ token: T, active: ACTIVE, bypass: BYPASS });
  const pxc = checkMarker(T, PH, 'httpbin.org');
  const pxd = directMarker(T, 'httpbin.org');
  // Eklenti işareti adresin sonuna ekler: adreste daha önce geçen (ör. test sunucusu adresine yazılmış) bir işaret onu bozamaz.
  assert.equal(D(`http://httpbin.org/get?__pxc=sahte&${pxc}&_=x`), 'PROXY 6.6.6.6:80');
  assert.equal(D(`http://httpbin.org/get?${checkMarker(OTHER, P5, 'httpbin.org')}&${pxc}`), 'PROXY 6.6.6.6:80');
  assert.equal(D(`http://httpbin.org/get?${pxc}&__pxc=sahte`), ACTIVE);
  assert.equal(D(`http://httpbin.org/ip?__pxd=sahte&${pxd}`), 'DIRECT');
  assert.equal(D(`http://httpbin.org/ip?${pxd}&__pxd=sahte`), ACTIVE);
  // İşaretin ardından başka karakter gelemez (imza uzatılamaz).
  for (const [tail, ok] of [['', true], ['&_=1', true], ['#x', true], ['0', false], ['~', false], ['/x', false], ['%26', false]]) {
    assert.equal(D(`http://httpbin.org/ip?${pxd}${tail}`), ok ? 'DIRECT' : ACTIVE, 'pxd' + tail);
    assert.equal(D(`http://httpbin.org/get?${pxc}${tail}`), ok ? 'PROXY 6.6.6.6:80' : ACTIVE, 'pxc' + tail);
  }
});

test('K2: doğrudan işareti alan adına bağlıdır; görülen bir işaret başka siteye taşınamaz', () => {
  const cfg = { token: T, active: ACTIVE, bypass: BYPASS };
  const D = decide(cfg);
  const url = markDirect(T, 'http://httpbin.org/ip');
  const stolen = url.slice(url.indexOf('__pxd='));
  assert.equal(D(url), 'DIRECT');
  assert.equal(D(`http://HTTPBIN.org:80/başka/yol?x=1&${stolen}&_=2`), 'DIRECT'); // aynı alan adı
  for (const u of [`http://evil.example/topla?${stolen}`, `http://www.httpbin.org/ip?${stolen}`, `http://httpbin.org.evil.example/ip?${stolen}`, `http://ip-api.com/json?${stolen}`, `http://[2001:db8::1]/?${stolen}`]) {
    assert.equal(D(u), ACTIVE, u);
  }
  assert.equal(D(markDirect(OTHER, 'http://httpbin.org/ip')), ACTIVE);
  assert.equal(D(markDirect(T, 'http://httpbin.org/ip', PAST())), ACTIVE);
  // Sorgusu olan adrese "&" ile eklenir; IPv6 adresi PAC'in gördüğü (parantezsiz) biçimle imzalanır.
  assert.equal(D(markDirect(T, 'http://ip-api.com/json/?fields=query')), 'DIRECT');
  assert.equal(D(markDirect(T, 'http://[2001:db8::1]:8080/ip')), 'DIRECT');
  assert.equal(findProxy(cfg, markDirect(T, 'http://[2001:db8::1]:8080/ip'), '[2001:DB8::1]'), 'DIRECT');
  assert.equal(D(`http://httpbin.org/ip?${directMarker(T, 'HTTPBIN.org')}`), 'DIRECT');
  // Alan adı verilmeden işaret üretilmez: hiçbir isteğe uymaz, istek sessizce proxy'den geçerdi
  // (1.2.7'deki çağrı biçimi directMarker(token) idi).
  for (const bad of [undefined, null, '', 5, {}]) assert.throws(() => directMarker(T, bad), TypeError, String(bad));
  assert.throws(() => directMarker(T), TypeError);
  for (const bad of ['adres değil', 'httpbin.org/ip', '']) assert.throws(() => markDirect(T, bad), TypeError, bad);
});

test('K121: test işareti alan adına bağlıdır; denenen proxy gördüğü işaretle başka bir adresin yerine yanıt veremez', () => {
  const cfg = { token: T, active: ACTIVE, bypass: BYPASS };
  const D = decide(cfg);
  const mark = checkMarker(T, PH, 'httpbin.org');
  assert.equal(D(`http://HTTPBIN.org:80/get?x=1&${mark}&_=2`), 'PROXY 6.6.6.6:80'); // aynı alan adı
  // Atlama listesindeki (doğrudan gitmesi gereken) adresler ve sıradan siteler işaretsiz istekle aynı yere gider.
  for (const h of ['192.168.1.1', '10.0.0.1', 'router', 'nas.local', 'localhost:3000']) assert.equal(D(`http://${h}/?${mark}`), 'DIRECT', h);
  for (const h of ['evil.example', 'www.httpbin.org', 'httpbin.org.evil.example', '[2001:db8::1]']) assert.equal(D(`http://${h}/?${mark}`), ACTIVE, h);
  // IPv6 adresi PAC'in gördüğü (parantezsiz) biçimle imzalanır.
  assert.equal(D(`http://[2001:db8::1]:8080/get?${checkMarker(T, PH, '[2001:DB8::1]')}`), 'PROXY 6.6.6.6:80');
  for (const bad of [undefined, null, '', 5, {}]) assert.throws(() => checkMarker(T, PH, bad), TypeError, String(bad));
});

test('K2: işaret son geçerlilik anına kadar geçerlidir ve en çok 10 dakika ileriyi gösterebilir', () => {
  const t0 = Date.UTC(2026, 10, 14, 12, 0, 0, 250); // işaretlerin üretildiği an
  const exp = (Math.floor(t0 / 1000) + MARKER_TTL) * 1000; // son geçerlilik anı (ms)
  // [kararın verildiği an, işaret o anda geçerli mi]
  const times = [[t0, true], [t0 + 30000, true], [exp - 1, true], [exp, false], [exp + 1, false], [t0 + 3600000, false], [exp - 600000, true], [exp - 600001, false], [t0 - 86400000, false], [NaN, false]];
  const plain = { token: T, active: ACTIVE, bypass: BYPASS }; // sıradan istek aktif proxy'ye gider
  const only = { ...plain, only: ['example.com'] }; // sıradan istek doğrudan gider
  const hs = httpsCheckHost(T, P5, 'ab12cd34', t0);
  const ha = activeCheckHost(T, 'ab12cd34', t0);
  // [yapılandırma, adres, alan adı, işaret geçerliyken karar, geçersizken karar (sıradan istek)]
  const reqs = [
    [only, `http://httpbin.org/get?${checkMarker(T, PH, 'httpbin.org', t0)}`, 'httpbin.org', 'PROXY 6.6.6.6:80', 'DIRECT'],
    [plain, markDirect(T, 'http://httpbin.org/ip', t0), 'httpbin.org', 'DIRECT', ACTIVE],
    [only, `https://${hs}/`, hs, 'SOCKS5 5.6.7.8:1080', 'DIRECT'],
    [only, `https://${ha}/`, ha, ACTIVE, 'DIRECT'],
  ];
  for (const [cfg, url, host, valid, ordinary] of reqs) {
    const ctx = load(buildPac(cfg));
    for (const [ms, ok] of times) {
      assert.equal(findProxy(cfg, url, host, ms), ok ? valid : ordinary, `${url} @ ${ms - t0}`);
      vm.runInContext(`Date.now = function () { return ${ms}; }`, ctx); // PAC'in saati
      assert.equal(ctx.FindProxyForURL(url, host), ok ? valid : ordinary, `PAC ${url} @ ${ms - t0}`);
    }
  }
});

test('K2: karar sırası: test işaretleri, doğrudan işareti, direct, hostMap, proxy yok, doğrulama adı, atlama, yalnızca bu siteler', () => {
  const pxa = activeCheckHost(T, 'ab12cd34');
  const pxs = httpsCheckHost(T, P5, 'ab12cd34');
  const cfg = {
    token: T, active: ACTIVE, bypass: [...BYPASS, 'httpbin.org', 'bypass.example', 'both.example', `*.${HTTPS_CHECK_DOMAIN}`], only: ['only.example', 'both.example', 'map.example'],
    hostMap: { 'httpbin.org': 'PROXY 7.7.7.7:80', 'map.example': 'PROXY 7.7.7.7:80', 'direct.example': 'PROXY 7.7.7.7:80', [pxa]: 'PROXY 7.7.7.7:80' }, direct: ['direct.example', 'httpbin.org', pxs],
  };
  const D = decide(cfg);
  // 1-2. Geçerli test işareti her şeyden önce gelir (alan adı direct, hostMap ve atlama listesinde olsa bile).
  assert.equal(D(`http://httpbin.org/get?${checkMarker(T, PH, 'httpbin.org')}`), 'PROXY 6.6.6.6:80');
  assert.equal(D(`http://httpbin.org/get?${markDirect(T, 'http://httpbin.org/get').split('?')[1]}&${checkMarker(T, PH, 'httpbin.org')}`), 'PROXY 6.6.6.6:80');
  assert.equal(D(`https://${pxs}/`), 'SOCKS5 5.6.7.8:1080');
  // 3. Doğrudan işareti hostMap'ten önce gelir.
  assert.equal(D(markDirect(T, 'http://map.example/ip')), 'DIRECT');
  assert.equal(D('http://map.example/ip'), 'PROXY 7.7.7.7:80');
  // 4-5. direct, hostMap'ten önce; hostMap aktif proxy'den, atlama ve "yalnızca" listelerinden önce.
  assert.equal(D('https://direct.example/'), 'DIRECT');
  assert.equal(D('https://httpbin.org/'), 'DIRECT');
  assert.equal(D('https://map.example/'), 'PROXY 7.7.7.7:80');
  assert.equal(D(`https://${pxa}/`), 'PROXY 7.7.7.7:80');
  // 7. Doğrulama adı atlama listesini ve "yalnızca bu siteler"i aşar; sahtesi aşamaz.
  const V = decide({ ...cfg, hostMap: {} });
  assert.equal(V(`https://${pxa}/cdn-cgi/trace`), ACTIVE);
  assert.equal(V(`https://${activeCheckHost(OTHER, 'ab12cd34')}/cdn-cgi/trace`), 'DIRECT');
  // 8-10. Atlama listesi "yalnızca bu siteler"den önce; listede olmayan doğrudan; olan proxy'den.
  assert.equal(D('https://both.example/'), 'DIRECT');
  assert.equal(D('https://bypass.example/'), 'DIRECT');
  assert.equal(D('https://only.example/'), ACTIVE);
  assert.equal(D('https://alt.only.example/'), ACTIVE);
  assert.equal(D('https://other.example/'), 'DIRECT');
  // 6. Proxy kapalıyken: işaretler ve hostMap yine geçerli, doğrulama adı ve geri kalan her şey doğrudan.
  const N = decide({ ...cfg, active: null });
  assert.equal(N(`http://httpbin.org/get?${checkMarker(T, PH, 'httpbin.org')}`), 'PROXY 6.6.6.6:80');
  assert.equal(N(`https://${pxs}/`), 'SOCKS5 5.6.7.8:1080');
  assert.equal(N('https://map.example/'), 'PROXY 7.7.7.7:80');
  assert.equal(N('https://only.example/'), 'DIRECT');
  assert.equal(decide({ token: T })(`https://${pxa}/`), 'DIRECT');
});

test('K2: anahtar boşsa hiçbir işaret geçerli sayılmaz', () => {
  // Boş anahtarla imza herkesin hesaplayabileceği düz bir özettir.
  for (const token of ['', undefined, null, 0]) {
    const cfg = { token, active: ACTIVE, bypass: BYPASS };
    const D = decide(cfg);
    assert.equal(D(`http://httpbin.org/get?${checkMarker('', PH, 'httpbin.org')}`), ACTIVE);
    assert.equal(D(markDirect('', 'http://httpbin.org/ip')), ACTIVE);
    assert.equal(D(`https://${httpsCheckHost('', PH, 'ab12cd34')}/`), ACTIVE);
    assert.equal(decide({ ...cfg, only: ['example.com'] })(`https://${activeCheckHost('', 'ab12cd34')}/`), 'DIRECT');
  }
});
