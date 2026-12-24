// Liste ayrıştırıcısının (lib/parse.js) testleri: K8, K9, K32 (bkz. docs/SECURITY.md). Kırılan testi değil kodu düzeltin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TYPES, normalizeType, proxyId, parseProxyList, parseManualList, formatProxy, isPublicIPv4, validProxyHost } from '../extension/lib/parse.js';

const addr = (list) => list.map((p) => `${p.host}:${p.port}`);

// fn'in süresi (ms). Sınır aşılırsa iki kez daha ölçülür, en kısası sayılır: yük altındaki makine yanlış alarm vermesin.
function fastest(limit, fn) {
  let ms = Infinity;
  for (let round = 0; round < 3 && ms >= limit; round++) {
    const t0 = performance.now();
    fn();
    ms = Math.min(ms, performance.now() - t0);
  }
  return ms;
}

// ---------------------------------------------------------------- C1: doğrusal süre

test('süre doğrusaldır: 2.000.000 karakterlik tek satır bir saniyenin altında ayrıştırılır', () => {
  // Eski ifadede ilk üçü kareseldi (60.000 karakter 1,5 sn; 2.000.000 karakter yaklaşık yarım saat), dördüncüsü de
  // "auto" yolundaki etiket silme ifadesinde.
  const cases = (n) => ({
    'tek harf': 'a'.repeat(n),
    '"a:" + harfler': 'a:' + 'b'.repeat(n),
    'rakam ve nokta': '1.'.repeat(n / 2),
    '"<tr>" + "<" dizisi': '<tr>' + '<'.repeat(n / 2),
    // Aynı kalıbın çeşitleri: sınırlar başka bir konumdan dolanılamamalı.
    'yalnızca rakam': '7'.repeat(n),
    '"a:" tekrarı': 'a:'.repeat(n / 2),
    'boşlukla ayrılmış "a:"': ' a:'.repeat(n / 3),
    'tırnak + kullanıcı + ":" dizisi': ('"' + 'u'.repeat(10) + ':' + 'p:'.repeat(64)).repeat(n / 139),
    'IP + boşluklar': ('1.1.1.1' + ' '.repeat(993)).repeat(n / 1000),
    'IP + "</td><td"': '1.1.1.1</td><td'.repeat(n / 15),
    '"<tr>" + "socks" + boşluklar': '<tr>socks' + ' '.repeat(n),
    '"<tr>" tekrarı': '<tr>'.repeat(n / 4),
    'yalnızca ":"': ':'.repeat(n),
    'yalnızca "@"': '@'.repeat(n),
  });
  // Önce küçük boyut: karesel bir ifade geri gelirse test yarım saat asılı kalmak yerine birkaç saniyede kırılır.
  for (const n of [100000, 2000000]) {
    for (const [name, text] of Object.entries(cases(n))) {
      for (const [how, fn] of [['auto', () => parseProxyList(text, 'auto')], ['http', () => parseProxyList(text, 'http')], ['elle', () => parseManualList(text, 'http')]]) {
        const ms = fastest(1000, () => assert.deepEqual(fn(), [], `${name} (${how})`));
        assert.ok(ms < 1000, `${name}, ${n} karakter (${how}): ${ms.toFixed(0)} ms`);
      }
    }
  }
  // Büyük ama geçerli bir liste de aynı sürede okunur.
  const list = Array.from({ length: 100000 }, (_, i) => `11.${i % 256}.${(i >> 8) % 256}.${(i >> 16) + 1}:${1024 + (i % 60000)}`).join('\n');
  const ms = fastest(2000, () => {
    assert.equal(parseProxyList(list, 'http').length, 100000);
    assert.equal(parseProxyList(list.replace(/\n/g, ' '), 'auto').length, 100000);
    assert.equal(parseManualList(list, 'socks5').length, 100000);
  });
  assert.ok(ms < 2000, `${ms.toFixed(0)} ms`);
});

test('herkese açık liste: kullanıcı adı en çok 64, şifre en çok 128 karakter; şifre boş olabilir', () => {
  const u64 = 'u'.repeat(64);
  const p128 = 'p'.repeat(128);
  const r = parseProxyList(
    [
      'user:@1.2.3.4:80', // boş şifre
      'user:pass@5.6.7.8:81',
      `${u64}:${p128}@9.9.9.9:82`, // sınırda
      `x${u64}:pw@8.8.8.8:83`, // 65 karakterlik ad: kimlik bilgisi sayılmaz (kırpılmış bir ad da uydurulmaz)
      `user:${p128}p@8.8.4.4:84`, // 129 karakterlik şifre
      'socks5://a:b:c@4.4.4.4:1080', // şifre ":" içerebilir
      '"k:s"@3.3.3.3:85', // tırnak kimlik bilgisine girmez
      ':pw@2.2.2.2:86', // adsız
    ].join('\n'),
    'auto',
  );
  assert.deepEqual(r, [
    { type: 'http', host: '1.2.3.4', port: 80, user: 'user', pass: '' },
    { type: 'http', host: '5.6.7.8', port: 81, user: 'user', pass: 'pass' },
    { type: 'http', host: '9.9.9.9', port: 82, user: u64, pass: p128 },
    { type: 'http', host: '8.8.8.8', port: 83 },
    { type: 'http', host: '8.8.4.4', port: 84 },
    { type: 'socks5', host: '4.4.4.4', port: 1080, user: 'a', pass: 'b:c' },
    { type: 'http', host: '3.3.3.3', port: 85 },
    { type: 'http', host: '2.2.2.2', port: 86 },
  ]);
});

test('"auto" + HTML tablo: tür sütunu etiketler silinerek okunur; bozuk etiketler ayrıştırmayı bozmaz', () => {
  const html = `<table><tr><td>1.2.3.4</td><td>8080</td><td>US</td></tr>
    <tr class="x"><td>5.6.7.8</td><td class="p">1080</td><td>DE</td><td><b>Socks</b><i>5</i></td></tr>
    <tr><td>9.8.7.6</td><td>4145</td><td>FR</td><td>Socks4</td></tr>
    <tr><td>7.7.7.7</td><td>3128</td><td><<<>>><</td><td>socks <5</td></tr></table>`;
  assert.deepEqual(parseProxyList(html, 'auto').map((p) => `${p.type} ${p.host}:${p.port}`), ['http 1.2.3.4:8080', 'socks5 5.6.7.8:1080', 'socks4 9.8.7.6:4145', 'http 7.7.7.7:3128']);
  assert.deepEqual(addr(parseProxyList(html, 'socks4')), ['1.2.3.4:8080', '5.6.7.8:1080', '9.8.7.6:4145', '7.7.7.7:3128']);
});

// ---------------------------------------------------------------- C2: bozuk "%" dizisi

test('kullanıcı adı ve şifredeki bozuk "%" dizisi hata vermez; ham metin kalır', () => {
  const r = parseProxyList('k%41:p%40s@1.2.3.4:80\nk%zz:p%@5.6.7.8:81\n%E0%A4%A:%@9.9.9.9:82\n%:%25@8.8.8.8:83', 'http');
  assert.deepEqual(r, [
    { type: 'http', host: '1.2.3.4', port: 80, user: 'kA', pass: 'p@s' },
    { type: 'http', host: '5.6.7.8', port: 81, user: 'k%zz', pass: 'p%' },
    { type: 'http', host: '9.9.9.9', port: 82, user: '%E0%A4%A', pass: '%' },
    { type: 'http', host: '8.8.8.8', port: 83, user: '%', pass: '%' },
  ]);
  // Tek bozuk satır listenin kalanını düşürmez.
  assert.equal(parseProxyList('a%:b%@1.1.1.1:80\n2.2.2.2:80\n3.3.3.3:80', 'http').length, 3);
});

// ---------------------------------------------------------------- C3: herkese açık listede yalnızca genel IPv4

test('isPublicIPv4: yerel, özel ağ ve ayrılmış aralıklar genel adres değildir', () => {
  const ranges = [
    // [aralığın ilk adresi, son adresi, hemen öncesi, hemen sonrası]
    ['0.0.0.0', '0.255.255.255', null, '1.0.0.0'], // 0/8
    ['10.0.0.0', '10.255.255.255', '9.255.255.255', '11.0.0.0'], // 10/8
    ['100.64.0.0', '100.127.255.255', '100.63.255.255', '100.128.0.0'], // 100.64/10
    ['127.0.0.0', '127.255.255.255', '126.255.255.255', '128.0.0.0'], // 127/8
    ['169.254.0.0', '169.254.255.255', '169.253.255.255', '169.255.0.0'], // 169.254/16
    ['172.16.0.0', '172.31.255.255', '172.15.255.255', '172.32.0.0'], // 172.16/12
    ['192.0.0.0', '192.0.0.255', '191.255.255.255', '192.0.1.0'], // 192.0.0/24
    ['192.0.2.0', '192.0.2.255', '192.0.1.255', '192.0.3.0'], // 192.0.2/24
    ['192.168.0.0', '192.168.255.255', '192.167.255.255', '192.169.0.0'], // 192.168/16
    ['198.18.0.0', '198.19.255.255', '198.17.255.255', '198.20.0.0'], // 198.18/15
    ['198.51.100.0', '198.51.100.255', '198.51.99.255', '198.51.101.0'], // 198.51.100/24
    ['203.0.113.0', '203.0.113.255', '203.0.112.255', '203.0.114.0'], // 203.0.113/24
    ['224.0.0.0', '255.255.255.255', '223.255.255.255', null], // 224/4 ve üstü
  ];
  for (const [first, last, before, after] of ranges) {
    assert.equal(isPublicIPv4(first), false, first);
    assert.equal(isPublicIPv4(last), false, last);
    if (before) assert.equal(isPublicIPv4(before), true, before);
    if (after) assert.equal(isPublicIPv4(after), true, after);
  }
  for (const ip of ['239.255.255.250', '240.0.0.1', '127.0.0.1', '192.168.1.1', '10.0.0.1', '172.20.10.5', '169.254.169.254', '100.100.100.100']) assert.equal(isPublicIPv4(ip), false, ip);
  for (const ip of ['1.1.1.1', '8.8.8.8', '100.0.0.1', '172.15.0.1', '192.0.1.1', '198.51.99.1', '203.0.112.1', '223.255.255.255']) assert.equal(isPublicIPv4(ip), true, ip);
  // Yalnızca tek anlamlı noktalı dörtlü: baştaki sıfır (sekizlik mi, onluk mu?), eksik/fazla parça, boşluk, başka yazımlar reddedilir.
  for (const bad of ['08.8.8.8', '8.8.8.08', '8.8.8.008', '010.0.0.1', '8.8.8', '8.8.8.8.8', '256.8.8.8', '8.8.8.256', '8.8.8.-8', ' 8.8.8.8', '8.8.8.8 ', '8.8.8.8\n', '8,8,8,8', '0x8.8.8.8', '134744072', '８.8.8.8', '', 'a.b.c.d', null, undefined, 8]) {
    assert.equal(isPublicIPv4(bad), false, JSON.stringify(bad));
  }
});

test('herkese açık liste: yerel, özel ağ ve ayrılmış adresler ile baştaki sıfırlı yazımlar proxy sayılmaz', () => {
  const bad = [
    '0.0.0.0:80', '0.1.2.3:80', '10.0.0.1:8000', '100.64.0.1:80', '100.127.255.254:80', '127.0.0.1:8080', '127.0.0.1:9050', '169.254.169.254:80', '172.16.0.1:3128', '172.31.255.254:80',
    '192.0.0.1:80', '192.0.2.1:80', '192.168.1.1:80', '192.168.0.254:8080', '198.18.0.1:80', '198.19.255.254:80', '198.51.100.7:80', '203.0.113.7:80', '224.0.0.1:80', '239.255.255.250:1900',
    '240.0.0.1:80', '255.255.255.255:80', '999.1.1.1:80', '256.1.1.1:80', '01.2.3.4:80', '1.2.3.04:80', '001.002.003.004:80', '192.168.001.001:80',
  ];
  const good = ['1.2.3.4:8080', '9.255.255.255:80', '11.0.0.1:80', '100.63.255.255:80', '100.128.0.1:80', '126.255.255.255:80', '128.0.0.1:80', '172.15.255.255:80', '172.32.0.1:80', '192.0.1.1:80', '192.169.0.1:80', '198.17.255.255:80', '198.20.0.1:80', '223.255.255.255:80'];
  for (const sep of ['\n', ' ', '\r\n']) {
    for (const type of ['http', 'auto', 'socks5']) assert.deepEqual(addr(parseProxyList([...bad, ...good].join(sep), type)), good, JSON.stringify(sep) + type);
  }
  // Her biçimde: şemalı, kimlik bilgili, boşluklu, tablo hücresi.
  for (const line of ['socks5://127.0.0.1:9050', 'user:pass@192.168.1.1:8080', '10.0.0.1 8000', '10.0.0.1\t8000', '<td>192.168.1.1</td><td>8080</td>', '169.254.169.254 : 80']) {
    assert.deepEqual(parseProxyList(line, 'auto'), [], line);
  }
  assert.deepEqual(addr(parseProxyList('<table><tr><td>192.168.1.1</td><td>8080</td></tr><tr><td>8.8.8.8</td><td>8080</td></tr></table>', 'auto')), ['8.8.8.8:8080']);
});

// ---------------------------------------------------------------- C4: elle içe aktarma

test('elle içe aktarma: alan adı küçük harfe çevrilir; özel ağ adresleri serbesttir', () => {
  assert.deepEqual(parseManualList('Proxy.EXAMPLE.com:8080\nSOCKS5://Kullanici:Sifre@Gate.Example.NET:1080', 'http'), [
    { type: 'http', host: 'proxy.example.com', port: 8080 },
    { type: 'socks5', host: 'gate.example.net', port: 1080, user: 'Kullanici', pass: 'Sifre' }, // kimlik bilgisi olduğu gibi kalır
  ]);
  assert.deepEqual(addr(parseManualList('10.0.0.5:3128\n192.168.1.1:8080\n127.0.0.1:9050\n172.16.0.9 1080\nrouter:8080\nlocalhost:3128', 'http')), ['10.0.0.5:3128', '192.168.1.1:8080', '127.0.0.1:9050', '172.16.0.9:1080', 'router:8080', 'localhost:3128']);
});

test('elle içe aktarma: port yalnızca 1-5 rakamdır', () => {
  for (const bad of ['1.2.3.4:8080abc', '1.2.3.4:80a', '1.2.3.4:8e3', '1.2.3.4:0x50', '1.2.3.4:+80', '1.2.3.4:-80', '1.2.3.4:80.0', '1.2.3.4:080808', '1.2.3.4:0', '1.2.3.4:00000', '1.2.3.4:65536', '1.2.3.4:99999', '1.2.3.4:', '1.2.3.4', '1.2.3.4:１２', 'u:p@1.2.3.4:80x', '1.2.3.4:80:u:p:x'.replace(':80:', ':80x:'), '1.2.3.4 80x', '1.2.3.4:80//']) {
    assert.deepEqual(parseManualList(bad, 'http'), [], bad);
  }
  assert.deepEqual(addr(parseManualList('1.2.3.4:1\n1.2.3.5:65535\n1.2.3.6:00080\n1.2.3.7 8080 US elite\n1.2.3.8:80 US elite\nu:p@1.2.3.9:8080 US elite\n1.2.3.10:80\t# not', 'http')), ['1.2.3.4:1', '1.2.3.5:65535', '1.2.3.6:80', '1.2.3.7:8080', '1.2.3.8:80', '1.2.3.9:8080', '1.2.3.10:80']);
  // URL biçiminde sondaki tek "/" porttan sayılmaz (ortam değişkenlerindeki "http://proxy:3128/" yazımı).
  assert.deepEqual(parseManualList('http://1.2.3.4:8080/\nhttp://u:p@proxy.example.com:7000/', 'socks5'), [
    { type: 'http', host: '1.2.3.4', port: 8080 },
    { type: 'http', host: 'proxy.example.com', port: 7000, user: 'u', pass: 'p' },
  ]);
});

test('elle içe aktarma: adres düzgün bir IPv4 ya da alan adı olmalı; sayı gibi görünen belirsiz yazımlar reddedilir', () => {
  const bad = [
    '01.2.3.4:80', '1.2.3.04:80', '1.2.3.999:80', '256.1.1.1:80', '1.2.3.4.5:80', '1.2.3:80', '127.1:80', // bozuk ya da kısaltılmış noktalı yazım
    '2130706433:80', '12345 8080', '0:80', '00:80', // yalnızca rakam (tarayıcı bunları IPv4 diye okur)
    'a.b.c.123:80', 'proxy.8080:80', // son etiketi sayı olan ad
    '0x7f000001:80', '0x7f.0.0.1:80', '1.2.3.0x4:80', 'foo.0x1:80', 'x.0x:80', // son etiketi onaltılık sayı (tarayıcı bunu da IPv4 diye okur)
    '-bad.example.com:80', 'bad-.example.com:80', 'a..b:80', '.example.com:80', 'example.com.:80', 'a_b.example.com:80', 'exa mple.com:80', 'münchen.de:80', 'a*b.com:80', '[::1]:8080',
    'a'.repeat(64) + '.com:80', ('a'.repeat(60) + '.').repeat(4) + 'toolong.example:80', // etiket 63, toplam 253 karakteri aşar
    '<script>:80', 'a,b:80', '"proxy.example.com":80', 'http:///:80', 'bozuk', '# yorum', 'Error 401: Unauthorized',
  ];
  for (const line of bad) assert.deepEqual(parseManualList(line, 'http'), [], line);
  const good = ['1.2.3.4:80', '0.0.0.1:80', '255.255.255.255:80', 'proxy.example.com:80', 'proxy-1.example.com:80', 'p:80', '4chan.org:80', '1a.2b:80', '0x1.example:80', 'x.0xg:80', 'xn--mnchen-3ya.de:80', 'a'.repeat(63) + '.com:80', ('a'.repeat(61) + '.').repeat(4) + 'abc:80'];
  assert.equal(good.at(-1).length, 248 + 3 + 3);
  for (const line of good) assert.deepEqual(addr(parseManualList(line, 'http')), [line], line);
  // Aynı kural senkrondan gelen kayıtlara da uygulanır (validProxyHost; küçük harfli ad bekler).
  for (const line of bad.filter((l) => /^[\w.-]+:80$/.test(l))) assert.equal(validProxyHost(line.slice(0, -3).toLowerCase()), false, line);
  for (const line of good) assert.equal(validProxyHost(line.slice(0, -3)), true, line);
  for (const v of [undefined, null, 5, {}, '', 'A.example']) assert.equal(validProxyHost(v), false, String(v));
});

test('elle içe aktarma: kullanıcı adı varsa kimlik bilgisi korunur (şifre boş olabilir)', () => {
  assert.deepEqual(parseManualList('user@1.2.3.4:80\nuser:@1.2.3.4:81\n1.2.3.4:82:user:\n1.2.3.4:83:user:pw\nuser:p:a@ss@1.2.3.4:84', 'http'), [
    { type: 'http', host: '1.2.3.4', port: 80, user: 'user', pass: '' },
    { type: 'http', host: '1.2.3.4', port: 81, user: 'user', pass: '' },
    { type: 'http', host: '1.2.3.4', port: 82, user: 'user', pass: '' },
    { type: 'http', host: '1.2.3.4', port: 83, user: 'user', pass: 'pw' },
    { type: 'http', host: '1.2.3.4', port: 84, user: 'user', pass: 'p:a@ss' },
  ]);
  // Ad yoksa kimlik bilgisi de yoktur; "ip:port:ülke" satırındaki üçüncü sütun kullanıcı adı sayılmaz.
  assert.deepEqual(parseManualList(':pw@1.2.3.4:85\n@1.2.3.4:86\n1.2.3.4:87::pw\n1.2.3.4:88:Indonesia', 'http'), [
    { type: 'http', host: '1.2.3.4', port: 85 },
    { type: 'http', host: '1.2.3.4', port: 86 },
    { type: 'http', host: '1.2.3.4', port: 87 },
    { type: 'http', host: '1.2.3.4', port: 88 },
  ]);
});

// ---------------------------------------------------------------- C5: dışa aktarma

test('formatProxy: kimlik bilgisi istenirse çıkarılır; eksik şifre "undefined" yazılmaz', () => {
  const p = { type: 'socks5', host: '1.1.1.1', port: 1080, user: 'a', pass: 'x:y@z' };
  assert.equal(formatProxy(p), 'a:x:y@z@1.1.1.1:1080');
  assert.equal(formatProxy(p, true), 'socks5://a:x:y@z@1.1.1.1:1080');
  assert.equal(formatProxy(p, true, true), 'socks5://a:x:y@z@1.1.1.1:1080');
  assert.equal(formatProxy(p, true, false), 'socks5://1.1.1.1:1080');
  assert.equal(formatProxy(p, false, false), '1.1.1.1:1080');
  for (const pass of [undefined, null, '']) {
    const q = { type: 'http', host: 'proxy.example.com', port: 8080, user: 'a', pass };
    assert.equal(formatProxy(q), 'a:@proxy.example.com:8080');
    assert.equal(formatProxy(q, true), 'http://a:@proxy.example.com:8080');
  }
  assert.equal(formatProxy({ type: 'http', host: '2.2.2.2', port: 80, user: 'a' }, true), 'http://a:@2.2.2.2:80');
  assert.equal(formatProxy({ type: 'http', host: '2.2.2.2', port: 80 }, true), 'http://2.2.2.2:80');
  assert.equal(formatProxy({ type: 'http', host: '2.2.2.2', port: 80, pass: 'yalnız-şifre' }), '2.2.2.2:80');
  // Kaydedilen biçim aynen geri okunur (boş şifre dahil).
  for (const q of [p, { type: 'http', host: 'proxy.example.com', port: 8080, user: 'a', pass: '' }, { type: 'socks4', host: '10.0.0.5', port: 1080 }]) {
    assert.deepEqual(parseManualList(formatProxy(q, true), 'http'), [q]);
  }
});

// ---------------------------------------------------------------- C6: değişmeyenler

test('TYPES, normalizeType ve proxyId değişmedi (kayıtlı proxy kimlikleri bunlara bağlı)', () => {
  assert.deepEqual(TYPES, ['http', 'socks4', 'socks5']);
  for (const [t, want] of [['http', 'http'], ['HTTPS', 'http'], ['socks4', 'socks4'], ['Socks4a', 'socks4'], ['socks5', 'socks5'], ['socks5h', 'socks5'], ['SOCKS', 'socks5'], ['ftp', 'http'], ['', 'http'], [null, 'http'], [undefined, 'http']]) {
    assert.equal(normalizeType(t), want, String(t));
  }
  assert.equal(normalizeType('ftp', 'socks5'), 'socks5');
  assert.equal(normalizeType(undefined, 'socks4'), 'socks4');
  assert.equal(proxyId('socks5', '1.2.3.4', 1080), 'socks5://1.2.3.4:1080');
  assert.equal(proxyId('http', 'proxy.example.com', 80), 'http://proxy.example.com:80');
});

test('K123: kimlik bilgisindeki yüzdeli kod denetim karakterine (satır sonu dahil) çözülmez', () => {
  const [a, b, c] = parseProxyList('a%0Ab:p%01%01@31.1.0.1:80\nü%40x:p%20q@31.1.0.2:80\nx:%7F@31.1.0.3:80', 'http');
  assert.deepEqual([a.user, a.pass, b.user, b.pass, c.pass], ['a%0Ab', 'p%01%01', 'ü@x', 'p q', '%7F']);
});

test('K157: eski sürümün kaydettiği ya da başka cihazdan gelen, satır sonu içeren kimlik bilgisi dışa aktarılan listeye yabancı proxy eklemez', () => {
  const evil = '\r\nsocks5://6.6.6.6:1080\n';
  for (const cred of [{ user: 'a' + evil + 'b', pass: 'c' }, { user: 'a', pass: 'b' + evil + 'c' }]) {
    const text = formatProxy({ type: 'http', host: '31.1.0.9', port: 8080, ...cred }, true);
    assert.deepEqual([/[\r\n]/.test(text), parseManualList(text, 'http').map((p) => p.host + ':' + p.port)], [false, ['31.1.0.9:8080']]);
  }
  // Satır sonu dışındaki karakterler (sekme dahil) şifrede olduğu gibi kalır.
  assert.equal(formatProxy({ type: 'http', host: '1.1.1.1', port: 80, user: 'a', pass: 'b\tc%0A' }), 'a:b\tc%0A@1.1.1.1:80');
});
