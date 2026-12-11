// PAC betiği ve yönlendirme kararı.
//
// Eklentiler ham TCP soketi açamaz; proxy'leri test etmenin tek yolu tarayıcının kendi ağ katmanını
// kullanmaktır. Bunun için tek bir PAC betiği kurulur; hangi isteğin nereye gideceği taşıdığı işaretten anlaşılır:
//  * URL'de "__pxc=…": istek, işarette yazan proxy'ye gider. (Chrome HTTP isteklerinde PAC'e tam URL'yi verir,
//    böylece yüzlerce proxy aynı anda, PAC'i hiç değiştirmeden test edilebilir.)
//  * "pxs….cloudflareaccess.com" alan adı: HTTPS'de PAC yalnızca alan adını gördüğü için proxy bilgisi alan
//    adına yazılır (HTTPS testi).
//  * URL'de "__pxd=…": istek daima DIRECT gider (gerçek IP, ülke sorgusu). İşaret alan adına bağlıdır.
//  * "pxa….cloudflareaccess.com" alan adı: istek daima aktif proxy'ye gider (bağlantı doğrulaması; "yalnızca bu
//    siteler" açıkken bile proxy'nin çıkış IP'si okunabilsin diye).
//  * Site testi: hostMap'teki alan adları o an denenen proxy'ye gider. direct'teki alan adları daima DIRECT gider.
//  * Geri kalan tüm trafik aktif proxy'ye (ya da DIRECT'e) gider; "yalnızca bu siteler" (only) listesi varsa
//    yalnızca listedeki alan adları proxy'ye, diğerleri doğrudan gider.
//
// İşaretleri web sayfaları üretemesin diye her biri kuruluma özel anahtarla (token) imzalanır. Anahtar cihazdan
// çıkmaz: işaret yalnızca son geçerlilik anını ve SHA-256(anahtar + içerik) özetinin başını taşır. (Eskiden
// anahtarın kendisi URL'ye yazılıyordu; test sunucusu ya da denenen proxy onu bir kez görünce istediği isteği
// doğrudan ya da kendi üzerinden geçirtebiliyordu.) Eksik, bozuk, süresi geçmiş ya da sahte işaret yok sayılır
// ve istek sıradan bir istek gibi yönlendirilir; kara deliğe gönderilseydi sayfalar eklentiyi fark edebilirdi.
//
// Karar tek yerde, aşağıdaki "px" önekli işlevlerde verilir: buildPac bunların kaynak metnini PAC'e aynen gömer,
// findProxy (Firefox'un proxy.onRequest'i) aynılarını doğrudan çağırır; iki kopya olmadığı için ayrışamazlar.
// Bu yüzden px işlevleri düz ES5 olmalı ve kendi kendine yetmelidir: modül kapsamından hiçbir şey kullanılmaz,
// PAC'in hazır işlevleri (shExpMatch, dnsResolve…) çağrılmaz, kullanıcı metninden düzenli ifade üretilmez
// (Chrome'un shExpMatch'i bunu yapar: "(" içeren tek bir giriş tüm PAC'i hataya düşürür, her şey doğrudan çıkar).
// Gövdelerinde, yorum dahil, ASCII dışı karakter de olmamalı (Chromium ASCII olmayan PAC'i reddeder).
// Bu kurallar ve yukarıdaki davranış tests/pac.test.mjs'de denetlenir.

// ---------------------------------------------------------------- PAC'e gömülen işlevler (ES5)

// Metnin (UTF-8) SHA-256 özeti, onaltılık.
function pxSha256(s) {
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var q = [], w = [], out = '', n, i, j, x, y, t1, t2, a, b, c, d, e, f, g, h;
  for (i = 0; i < s.length; i++) {
    x = s.charCodeAt(i);
    if (x < 0x80) q.push(x);
    else if (x < 0x800) q.push(0xc0 | (x >> 6), 0x80 | (x & 63));
    else if (x >= 0xd800 && x < 0xdc00 && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      x = 0x10000 + ((x & 0x3ff) << 10) + (s.charCodeAt(++i) & 0x3ff);
      q.push(0xf0 | (x >> 18), 0x80 | ((x >> 12) & 63), 0x80 | ((x >> 6) & 63), 0x80 | (x & 63));
    } else {
      if (x >= 0xd800 && x < 0xe000) x = 0xfffd;
      q.push(0xe0 | (x >> 12), 0x80 | ((x >> 6) & 63), 0x80 | (x & 63));
    }
  }
  n = q.length;
  q.push(0x80);
  while (q.length % 64 !== 56) q.push(0);
  q.push(0, 0, 0, Math.floor(n / 0x20000000) & 255, (n >>> 21) & 255, (n >>> 13) & 255, (n >>> 5) & 255, (n << 3) & 255);
  for (i = 0; i < q.length; i += 64) {
    for (j = 0; j < 16; j++) w[j] = (q[i + 4 * j] << 24) | (q[i + 4 * j + 1] << 16) | (q[i + 4 * j + 2] << 8) | q[i + 4 * j + 3];
    for (j = 16; j < 64; j++) {
      x = w[j - 15];
      y = w[j - 2];
      w[j] = (w[j - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[j - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    a = H[0]; b = H[1]; c = H[2]; d = H[3]; e = H[4]; f = H[5]; g = H[6]; h = H[7];
    for (j = 0; j < 64; j++) {
      t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[j] + w[j]) | 0;
      t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  for (i = 0; i < 8; i++) for (j = 28; j >= 0; j -= 4) out += ((H[i] >>> j) & 15).toString(16);
  return out;
}

// İşaret imzası: SHA-256(anahtar + "\n" + metin) özetinin ilk n onaltılık hanesi.
function pxMac(key, text, n) {
  return pxSha256(key + '\n' + text).substring(0, n);
}

// İşaret geçerli mi: süresi dolmamış (ve en çok 10 dakika ileride) olmalı, imzası tutmalı. exp: 36'lık saniye.
function pxValid(key, now, exp, text, mac) {
  var t = parseInt(exp, 36), s = now / 1000;
  return !!key && t > s && t <= s + 600 && pxMac(key, text, mac.length) === mac;
}

// Joker eşleşmesi: * herhangi bir dizi, ? tek karakter; tam eşleşme, büyük/küçük harf ayırmaz.
// Düzenli ifade üretmez, geri izleme yığını kullanmaz: en kötü durumda O(n*m), hata fırlatamaz.
function pxGlob(str, exp) {
  var s = ('' + str).toLowerCase(), p = ('' + exp).toLowerCase(), i = 0, j = 0, star = -1, mark = 0, c;
  while (i < s.length) {
    c = p.charAt(j);
    if (c === '*') {
      star = j++;
      mark = i;
    } else if (c === '?' || c === s.charAt(i)) {
      i++;
      j++;
    } else if (star !== -1) {
      j = star + 1;
      i = ++mark;
    } else return false;
  }
  while (p.charAt(j) === '*') j++;
  return j === p.length;
}

// "a.b.c.d" (her parça 0-255) → 32 bit sayı; değilse -1.
function pxIp4(s) {
  var p = s.split('.'), n = 0, i;
  if (p.length !== 4) return -1;
  for (i = 0; i < 4; i++) {
    if (!/^[0-9]{1,3}$/.test(p[i]) || +p[i] > 255) return -1;
    n = n * 256 + +p[i];
  }
  return n;
}

// Tarayıcının proxy adresi diye ayrıştırabileceği ad mı? Son etiketi sayı olan ad (onluk ya da 0x'li onaltılık) IPv4
// diye okunur: o zaman yalnızca düzgün yazılmış noktalı dörtlü geçerlidir ("08.8.8.8", "1.2.3", "a.0x1" değildir).
function pxHostOk(h) {
  var a = (h.charAt(h.length - 1) === '.' ? h.substring(0, h.length - 1) : h).split('.'), i;
  if (!/^(?:[0-9]+|0[xX][0-9a-fA-F]*)$/.test(a[a.length - 1])) return true;
  if (a.length !== 4) return false;
  for (i = 0; i < 4; i++) if (!/^(?:0|[1-9][0-9]{0,2})$/.test(a[i]) || +a[i] > 255) return false;
  return true;
}

// İşaretin taşıdığı yönerge. Tarayıcı ayrıştıramadığı yönergeyi sessizce DIRECT sayar: test isteği doğrudan çıkıp
// proxy'yi çalışıyor gösterirdi; böyle bir adres ya da port kara deliğe gider.
function pxVia(kind, host, port) {
  return pxHostOk(host) && +port > 0 && +port < 65536 ? kind + ' ' + host + ':' + port : 'PROXY 0.0.0.0:9';
}

// Listede eşleşme. wide: düz bir alan adı (joker içermeyen) alt alan adlarını da kapsar ("ornek.com" → "www.ornek.com").
// <local> yalnızca noktasız adlardır; IP adresleri (IPv6'da nokta yoktur) yerel sayılmaz, yoksa bir sayfa
// "http://[2001:db8::1]/" gibi bir adresle proxy'yi atlayıp gerçek IP'yi öğrenebilirdi.
function pxInList(host, list, wide) {
  var ip = -2, i, b, c, n, net, mask;
  for (i = 0; i < list.length; i++) {
    b = list[i];
    if (b === '<local>') {
      if (host.indexOf('.') === -1 && host.indexOf(':') === -1) return true;
      continue;
    }
    c = b.indexOf('/');
    if (c !== -1) {
      if (ip === -2) ip = pxIp4(host);
      if (ip === -1) continue;
      n = b.substring(c + 1);
      net = pxIp4(b.substring(0, c));
      if (net === -1 || !/^[0-9]{1,2}$/.test(n) || +n > 32) continue;
      mask = +n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
      if (((ip & mask) >>> 0) === ((net & mask) >>> 0)) return true;
      continue;
    }
    if (b.indexOf('*') === -1 && b.indexOf('?') === -1) {
      if (host === b || (wide && host.slice(-b.length - 1) === '.' + b)) return true;
      continue;
    }
    if (pxGlob(host, b)) return true;
  }
  return false;
}

// Yönlendirme kararı. Dönüş değeri PAC yönergesidir: "DIRECT", "PROXY h:p", "SOCKS h:p" ya da "SOCKS5 h:p".
// cfg temizlenmiş olmalıdır (cleanConfig): listeler küçük harfli ASCII, hostMap anahtarları küçük harfli.
// host köşeli parantezsiz beklenir (Chrome böyle verir); yine de parantez atılır, küçük harfe çevrilir.
function pxDecide(cfg, url, host, now) {
  var key = cfg.token, act = cfg.active, i, m, ip;
  url = '' + url;
  host = ('' + host).toLowerCase();
  if (host.charAt(0) === '[' && host.charAt(host.length - 1) === ']') host = host.substring(1, host.length - 1);
  i = url.lastIndexOf('__pxc=');
  if (i !== -1) {
    m = /^__pxc=([0-9a-z]{1,8})~(PROXY|SOCKS5?)~([0-9A-Za-z.-]{1,253})~([0-9]{1,5})~([0-9a-f]{16})(?:[&#]|$)/.exec(url.substring(i, i + 300));
    if (m && pxValid(key, now, m[1], 'c|' + m[1] + '|' + m[2] + '~' + m[3] + '~' + m[4], m[5])) return pxVia(m[2], m[3], m[4]);
  }
  if (host.substring(0, 3) === 'pxs') {
    m = /^pxs([0-9a-z]{1,8})-([h45])-([0-9]{1,3})-([0-9]{1,3})-([0-9]{1,3})-([0-9]{1,3})-([0-9]{1,5})-([0-9a-z]{1,16})-([0-9a-f]{12})\.cloudflareaccess\.com$/.exec(host);
    ip = m && m[3] + '.' + m[4] + '.' + m[5] + '.' + m[6];
    if (m && pxValid(key, now, m[1], 's|' + m[1] + '|' + m[2] + '|' + ip + '|' + m[7] + '|' + m[8], m[9])) return pxVia(m[2] === 'h' ? 'PROXY' : m[2] === '4' ? 'SOCKS' : 'SOCKS5', ip, m[7]);
  }
  i = url.lastIndexOf('__pxd=');
  if (i !== -1) {
    m = /^__pxd=([0-9a-z]{1,8})~([0-9a-f]{16})(?:[&#]|$)/.exec(url.substring(i, i + 40));
    if (m && pxValid(key, now, m[1], 'd|' + m[1] + '|' + host, m[2])) return 'DIRECT';
  }
  for (i = 0; i < cfg.direct.length; i++) if (cfg.direct[i] === host) return 'DIRECT';
  if (Object.prototype.hasOwnProperty.call(cfg.hostMap, host)) return cfg.hostMap[host];
  if (!act || act === 'DIRECT') return 'DIRECT';
  if (host.substring(0, 3) === 'pxa') {
    m = /^pxa([0-9a-z]{1,8})-([0-9a-z]{1,16})-([0-9a-f]{12})\.cloudflareaccess\.com$/.exec(host);
    if (m && pxValid(key, now, m[1], 'a|' + m[1] + '|' + m[2], m[3])) return act;
  }
  if (pxInList(host, cfg.bypass, false)) return 'DIRECT';
  if (cfg.only && cfg.only.length && !pxInList(host, cfg.only, true)) return 'DIRECT';
  return act;
}

const PX = [pxSha256, pxMac, pxValid, pxGlob, pxIp4, pxHostOk, pxVia, pxInList, pxDecide];

// ---------------------------------------------------------------- işaretler

export function directiveFor(p) {
  const hp = p.host + ':' + p.port;
  if (p.type === 'socks5') return 'SOCKS5 ' + hp;
  if (p.type === 'socks4') return 'SOCKS ' + hp;
  return 'PROXY ' + hp;
}

export const mac = pxMac;
export const shExpMatch = pxGlob;

// İşaretin ömrü (sn). İstek, işaret üretilir üretilmez gönderilir; süre yalnızca sonradan görülen bir işaretin
// (sunucu kayıtları, denenen proxy) yeniden kullanılmasını sınırlar.
export const MARKER_TTL = 60;
const exp36 = (now) => (Math.floor(now / 1000) + MARKER_TTL).toString(36);

const DIR_TOKEN = { http: 'PROXY', socks4: 'SOCKS', socks5: 'SOCKS5' };

export function checkMarker(token, p, now = Date.now()) {
  const e = exp36(now);
  const body = `${DIR_TOKEN[p.type] || 'PROXY'}~${p.host}~${p.port}`;
  return `__pxc=${e}~${body}~${pxMac(token, `c|${e}|${body}`, 16)}`;
}

// Doğrudan gidecek isteğin işareti. Alan adına bağlıdır: görülen bir işaret başka bir siteye giden isteği
// doğrudan çıkarmak için kullanılamaz. host, PAC'in gördüğü biçime (küçük harf, köşeli parantezsiz) çevrilir.
export function directMarker(token, host, now = Date.now()) {
  // Alan adsız işaret hiçbir isteğe uymaz; istek sessizce proxy'den geçeceğine (eski çağrı: directMarker(token)) hata verilir.
  if (typeof host !== 'string' || !host) throw new TypeError('directMarker: host gerekli');
  const e = exp36(now);
  return `__pxd=${e}~${pxMac(token, `d|${e}|${host.toLowerCase().replace(/^\[(.*)\]$/, '$1')}`, 16)}`;
}

// Adresi doğrudan gidecek biçimde işaretler (işaret, adresin alan adına bağlanır).
export function markDirect(token, url, now = Date.now()) {
  return url + (url.includes('?') ? '&' : '?') + directMarker(token, new URL(url).hostname, now);
}

// HTTPS testi için alan adı. *.cloudflareaccess.com her alt alan adı için geçerli sertifikayla
// /cdn-cgi/trace yanıtı (görünen IP dahil) döndürür. PAC HTTPS'de yalnızca alan adını gördüğünden
// proxy bilgisi alan adının içine yazılır; böylece tüm proxy'ler aynı anda, PAC'ı değiştirmeden
// HTTPS üzerinden test edilir. Yalnızca IPv4 adresli proxy'ler için.
export const HTTPS_CHECK_DOMAIN = 'cloudflareaccess.com';
const HOST_TYPE = { http: 'h', socks4: '4', socks5: '5' };
// Alan adına girecek rastgele ek: PAC'in beklediği biçime indirilir, yoksa ad tanınmaz ve test isteği sessizce
// sıradan bir istek gibi (aktif proxy'den ya da doğrudan) giderdi.
const cleanNonce = (n) => String(n).toLowerCase().replace(/[^0-9a-z]/g, '').slice(0, 16) || '0';

export function httpsCheckHost(token, p, nonce, now = Date.now()) {
  const e = exp36(now);
  const t = HOST_TYPE[p.type] || 'h';
  const head = `pxs${e}-${t}-${p.host.replace(/\./g, '-')}-${p.port}-`;
  // Bir DNS etiketi en çok 63 karakterdir: ek, imzadan ("-" + 12 hane) arta kalan yere sığdırılır.
  const n = cleanNonce(nonce).slice(0, Math.max(1, 50 - head.length));
  return `${head}${n}-${pxMac(token, `s|${e}|${t}|${p.host}|${p.port}|${n}`, 12)}.${HTTPS_CHECK_DOMAIN}`;
}

// Aktif proxy üzerinden çıkış IP'sini okumak için alan adı (Cloudflare trace; bkz. HTTPS_CHECK_DOMAIN).
export function activeCheckHost(token, nonce, now = Date.now()) {
  const e = exp36(now);
  const n = cleanNonce(nonce);
  return `pxa${e}-${n}-${pxMac(token, `a|${e}|${n}`, 12)}.${HTTPS_CHECK_DOMAIN}`;
}

// ---------------------------------------------------------------- liste girişleri

const NON_ASCII = /[^\x00-\x7f]/;
// "İ".toLowerCase(), "i" + U+0307 (birleşen üst nokta) verir; düzeltilmezse "İnstagram.com" hiçbir siteyle eşleşmeyen
// bir punycode olur. İşaret koduyla yazılır: kaynakta görünmeyen bir karakter kalmasın.
const DOTTED_I = new RegExp('i' + String.fromCharCode(0x307), 'g');

// Alan adını PAC'in gördüğü biçime (punycode) çevirir: "münchen.de" → "xn--mnchen-3ya.de". Çeviriyi tarayıcının
// URL ayrıştırıcısı yapar; her etiket ayrı çevrilir ki ASCII etiketlerdeki jokerler ("*.münchen.de") korunsun.
// Çevrilemeyen ya da ASCII dışı etiketinde joker/ayraç bulunan ad için null.
function toAscii(name) {
  const out = [];
  for (const label of name.split('.')) {
    if (!NON_ASCII.test(label)) {
      out.push(label);
      continue;
    }
    if (/[^a-z0-9_-]/.test(label.replace(/[^\x00-\x7f]+/g, ''))) return null;
    let h;
    try {
      // ".a" eki: tek başına sayıya dönüşen etiket ("１２７") IPv4 diye okunmasın.
      h = new URL('http://' + label + '.a/').hostname;
    } catch {
      return null;
    }
    if (!/^[a-z0-9._-]+\.a$/.test(h)) return null;
    out.push(h.slice(0, -2));
  }
  return out.join('.');
}

// Liste girişini PAC'in eşleştirebileceği biçime indirir; geçersizse ''. Sonuç küçük harfli ASCII'dir ve şunlardan
// biridir: <local>, IPv4 CIDR (a.b.c.d/n), IPv6 adresi (parantezsiz, kısaltılmış), alan adı ya da jokerli kalıp.
// Aynı girişe ikinci kez uygulamak sonucu değiştirmez.
function cleanEntry(x, wide) {
  // Uzunluk sınırı düzenli ifadelerden önce: çok uzun bir giriş ayrıştırmayı kilitleyemesin.
  const full = String(x || '').trim();
  const typed = full.slice(0, 255).toLowerCase().replace(DOTTED_I, 'i');
  x = typed;
  if (x === '<local>') return x;
  let m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d+)$/.exec(x);
  if (m) {
    const o = m.slice(1, 5).map(Number);
    return o.every((n) => n <= 255) && +m[5] <= 32 ? o.join('.') + '/' + +m[5] : '';
  }
  // URL yapıştırıldıysa yalnızca alan adı kalır. Şemasız girişte "?" jokerdir; ardında "=" ya da "&" varsa sorgudur.
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(x);
  if (scheme) x = x.slice(scheme[0].length);
  const host = x.replace(scheme ? /[/?#].*$/ : /[/#].*$|\?[^/#]*[=&].*$/, '');
  // Sınır alan adının ortasına denk geldiyse (kesilen yer yoldan önce) kalan parça başka bir addır.
  if (full.length > 255 && host.length === x.length) return '';
  x = host;
  // IPv6 ("[::1]", "[::1]:8080", "::1") porttan önce ayrılır: tek ":" porttur, birden çoğu adresin kendisi.
  m = /^\[([^[\]]*)\](?::\d+)?$/.exec(x);
  if (m) x = m[1];
  else if (x.indexOf(':') === x.lastIndexOf(':')) x = x.replace(/:\d+$/, '');
  if (m || x.includes(':')) {
    if (/[*?]/.test(x)) return x.includes(':') && /^[0-9a-f:.*?]+$/.test(x) ? x : '';
    if (!/^[0-9a-f:.]+$/.test(x)) return '';
    try {
      return new URL('http://[' + x + ']/').hostname.slice(1, -1);
    } catch {
      return '';
    }
  }
  if (NON_ASCII.test(x)) x = toAscii(x) || '';
  x = x.replace(wide ? /^(?:www\.|\.)+/ : /^\.+/, '').replace(/\.+$/, '');
  if (x.length > 253 || !/^[a-z0-9.*?_-]+$/.test(x)) return '';
  // Yalnızca jokerden oluşan kalıp her şeyle eşleşir: kullanıcı tam olarak öyle yazdıysa kabul edilir,
  // temizlik sonucu ortaya çıktıysa ("*:8080", ".*") edilmez; yoksa tüm trafik sessizce doğrudan çıkardı.
  if (!/[a-z0-9]/.test(x) && x !== typed) return '';
  return x;
}

// "Yalnızca bu siteler" girişi: "https://www.YouTube.com/watch" → "youtube.com" (baştaki "www." atılır; düz alan adı
// alt alan adlarını zaten kapsar). Joker (*.ornek.com), CIDR (10.0.0.0/8) ve <local> olduğu gibi kalır.
export const cleanSiteEntry = (x) => cleanEntry(x, true);

// Atlama (bypass) listesi girişi: aynı temizlik, ama eşleşme tam olduğu için baştaki "www." kalır.
export const cleanBypassEntry = (x) => cleanEntry(x, false);

// ---------------------------------------------------------------- karar

// Karara giren her şey burada temizlenir: listeler ayarlardan olduğu gibi (eski sürümün ya da başka bir cihazın
// kaydettiği biçimde) gelebilir. Boş kalan "only" listesi yok sayılır (tüm trafik proxy'den).
// Tarayıcının ayrıştıramadığı bir yönerge ("PROXY 300.1.2.3:80") Chromium'da sessizce DIRECT sayılır. Eski sürümden
// kalmış bozuk bir kayda bağlanıldığında trafik doğrudan çıkacağına hiçbir yere gitmesin diye böyle bir yönerge
// kara deliğe çevrilir.
const BLACKHOLE = 'PROXY 0.0.0.0:9';
function cleanDirective(d) {
  if (d === 'DIRECT') return d;
  const m = /^(?:PROXY|SOCKS5?) ([A-Za-z0-9.-]{1,253}):(\d{1,5})$/.exec(String(d || ''));
  return m && +m[2] >= 1 && +m[2] <= 65535 && /^[A-Za-z0-9]/.test(m[1]) && pxHostOk(m[1]) ? d : BLACKHOLE;
}

function cleanConfig(cfg) {
  const { token, active, bypass, hostMap, only, direct } = cfg || {};
  const list = (a, fn) => (Array.isArray(a) ? a.map(fn).filter(Boolean) : []);
  const lower = (h) => String(h || '').toLowerCase();
  const map = {};
  if (hostMap && typeof hostMap === 'object') for (const h of Object.keys(hostMap)) map[lower(h)] = cleanDirective(hostMap[h]);
  const sites = list(only, cleanSiteEntry);
  return {
    token: typeof token === 'string' ? token : '',
    active: typeof active === 'string' && active ? cleanDirective(active) : null,
    bypass: list(bypass, cleanBypassEntry),
    hostMap: map,
    only: sites.length ? sites : null,
    direct: list(direct, lower),
  };
}

// Firefox'un proxy.onRequest'i için: PAC'in vereceği kararın aynısı (aynı işlevle).
// cfg: { token, active, bypass, hostMap, only, direct }. Her istekte çağrıldığı için temizlenmiş hâli nesne başına
// bir kez hesaplanır: yapılandırma değişecekse aynı nesne değiştirilmez, yenisi verilir.
const CLEANED = new WeakMap();
export function findProxy(cfg, url, host, now = Date.now()) {
  const own = cfg && typeof cfg === 'object';
  let c = own && CLEANED.get(cfg);
  if (!c) {
    c = cleanConfig(cfg);
    if (own) CLEANED.set(cfg, c);
  }
  return pxDecide(c, url, host, now);
}

// PAC yönergesini Firefox proxy.onRequest'in beklediği ProxyInfo nesnesine çevirir.
// SOCKS5'te alan adı da proxy üzerinden çözülür (gerçek DNS sızmasın diye).
export function toProxyInfo(directive) {
  const m = /^(PROXY|SOCKS5|SOCKS)\s+([^\s:]+):(\d+)$/.exec(directive || '');
  if (!m) return { type: 'direct' };
  const [, kind, host, port] = m;
  if (kind === 'SOCKS5') return { type: 'socks', host, port: +port, proxyDNS: true };
  if (kind === 'SOCKS') return { type: 'socks4', host, port: +port };
  return { type: 'http', host, port: +port };
}

// PAC metni: karar işlevlerinin kaynağı + yapılandırma. Chromium ASCII olmayan PAC'i reddettiği için
// yapılandırmadaki 0x7e üstü her karakter \uXXXX olarak yazılır.
export function buildPac(cfg) {
  const json = JSON.stringify(cleanConfig(cfg)).replace(/[^\x00-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return PX.map((f) => f.toString()).join('\n') + '\nvar CFG=' + json + ';\nfunction FindProxyForURL(url,host){return pxDecide(CFG,url,host,Date.now());}';
}
