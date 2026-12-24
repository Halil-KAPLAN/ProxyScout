// Proxy listesi ayrıştırma ve proxy yardımcıları (arka plan ve arayüz ortak kullanır).

export const TYPES = ['http', 'socks4', 'socks5'];

export function normalizeType(t, fallback = 'http') {
  if (!t) return fallback;
  t = String(t).toLowerCase();
  if (t === 'http' || t === 'https') return 'http';
  if (t === 'socks4' || t === 'socks4a') return 'socks4';
  if (t === 'socks5' || t === 'socks5h' || t === 'socks') return 'socks5';
  return fallback;
}

export const proxyId = (type, host, port) => `${type}://${host}:${port}`;

// Şifresi başka bir cihazda duran proxy: kendiliğinden seçilmez, şifresiz düşen testi bir şey söylemez. needsAuth false
// ise burada şifresiz de çalıştığı görülmüştür.
export const needsPassword = (p) => !!p.needsAuth && !p.user;

// "a.b.c.d" → [a, b, c, d] (her parça 0-255); değilse null. Başında sıfır olan parça ("010") kabul edilmez:
// kimi ayrıştırıcı onu sekizlik (8), kimi onluk (10) okur.
function octets(ip) {
  const m = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(ip);
  const o = m && m.slice(1).map(Number);
  return o && o.every((x) => x <= 255) ? o : null;
}

// İnternetten erişilen bir IPv4 adresi mi? Herkese açık bir listedeki yerel, özel ağ ya da ayrılmış adresler proxy
// sayılmaz; yoksa liste, tarayıcıyı kullanıcının kendi bilgisayarına ve ağındaki cihazlara istek atmaya yöneltebilirdi.
export function isPublicIPv4(ip) {
  const o = octets(String(ip));
  if (!o) return false;
  const [a, b, c] = o;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 || // 0/8, 10/8, 127/8, 224/4 ve üstü
    (a === 100 && b >= 64 && b <= 127) || // 100.64/10
    (a === 169 && b === 254) || // 169.254/16
    (a === 172 && b >= 16 && b <= 31) || // 172.16/12
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0/24, 192.0.2/24
    (a === 192 && b === 168) || // 192.168/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18/15
    (a === 198 && b === 51 && c === 100) || // 198.51.100/24
    (a === 203 && b === 0 && c === 113) // 203.0.113/24
  );
}

function validPort(p) {
  p = +p;
  return Number.isInteger(p) && p > 0 && p < 65536;
}

// Bozuk "%" dizisi ("%zz") tüm listeyi düşürmesin. Denetim karakterine (satır sonu dahil) çözülen kod olduğu gibi
// kalır: dışa aktarılan listeyi bölerdi.
function decode(s) {
  try {
    const d = decodeURIComponent(s);
    return /[\x00-\x1f\x7f]/.test(d) ? s : d;
  } catch {
    return s;
  }
}

// Her türlü metinden (düz liste, HTML tablo, "socks5://ip:port", "ip:port:ülke") IPv4:port çiftlerini çıkarır.
// Kullanıcı adı / şifre sınırlıdır ve yalnızca sözcük başında aranır: süre doğrusal kalmalı (tests/parse.test.mjs).
const LIST_RE = /(?:\b(https?|socks4a?|socks5h?|socks):\/\/)?(?:(?<![^\s@\/<>"'])([^\s:@\/<>"']{1,64}):([^\s@\/<>"']{0,128})@)?\b((?:\d{1,3}\.){3}\d{1,3})(?:\s*:\s*|\s*<\/td>\s*<td[^>]*>\s*|[ \t]+)(\d{2,5})\b/gi;

export function parseProxyList(text, sourceType = 'http') {
  const auto = sourceType === 'auto';
  const fallback = auto ? 'http' : normalizeType(sourceType);
  // "auto" + HTML tablo (ör. socks-proxy.net): türü satırdaki "Socks4/Socks5" sütunundan al.
  if (auto && /<tr[\s>]/i.test(text)) {
    const out = new Map();
    for (const row of text.split(/<tr[\s>]/i)) {
      const v = /\bsocks\s*(4|5)\b/i.exec(row.replace(/<[^<>]*>/g, ' '));
      for (const p of parseProxyList(row, v ? 'socks' + v[1] : 'http')) out.set(proxyId(p.type, p.host, p.port), p);
    }
    return [...out.values()];
  }
  const out = new Map();
  LIST_RE.lastIndex = 0;
  let m;
  while ((m = LIST_RE.exec(text))) {
    const [, scheme, user, pass, host, port] = m;
    if (!isPublicIPv4(host) || !validPort(port)) continue;
    const type = scheme && auto ? normalizeType(scheme, fallback) : fallback;
    const id = proxyId(type, host, +port);
    if (!out.has(id)) {
      const p = { type, host, port: +port };
      if (user) Object.assign(p, { user: decode(user), pass: decode(pass || '') });
      out.set(id, p);
    }
  }
  return [...out.values()];
}

// Kullanıcının kendi proxy'sinin adresi (küçük harfli): IPv4 ya da alan adı. Özel ağ adresleri burada serbesttir.
// Son etiketi sayı olan adı ("2130706433", "127.1", "0x7f000001") tarayıcı IPv4 diye okur: yalnızca düzgün dörtlü geçer.
const NAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const validProxyHost = (h) => typeof h === 'string' && h.length <= 253 && NAME_RE.test(h) && (!/(?:^|\.)(?:\d+|0x[0-9a-f]*)$/.test(h) || !!octets(h));

// Kullanıcının elle yapıştırdığı satırlar: alan adları ve "ip:port:kullanıcı:şifre" biçimini de destekler.
export function parseManualList(text, defaultType = 'http') {
  const out = new Map();
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    let type = normalizeType(defaultType);
    const sm = /^([a-z0-9]+):\/\//i.exec(line);
    if (sm) {
      type = normalizeType(sm[1], type);
      line = line.slice(sm[0].length);
    }
    let user, pass, host, port;
    const at = line.lastIndexOf('@');
    // Şifre ":" içerebilir: kullanıcı adı ilk ":"e kadardır, şifre geri kalanıdır.
    const cred = (s) => {
      const c = s.indexOf(':');
      return c === -1 ? [s, ''] : [s.slice(0, c), s.slice(c + 1)];
    };
    if (at !== -1) {
      [user, pass] = cred(line.slice(0, at));
      [host, port] = line.slice(at + 1).split(/\s+/)[0].split(':');
    } else if (line.includes(':')) {
      // ip:port[:kullanıcı:şifre] — porttan sonra boşlukla gelen sütunlar (ülke, tür…) kimlik bilgisi sayılmaz.
      const [hp, ...rest] = line.split(/\s+/)[0].split(':');
      [host, port] = [hp, rest[0]];
      if (rest.length > 2) [user, pass] = [rest[1], rest.slice(2).join(':')];
    } else {
      [host, port] = line.split(/\s+/); // "ip port ülke …": yalnızca ilk iki sütun
    }
    // Port yalnızca rakamdır ("8080abc", 8080 diye okunmasın); URL biçiminde sondaki tek "/" porttan sayılmaz.
    port = String(port ?? '').replace(/\/$/, '');
    host = String(host || '').toLowerCase();
    if (!/^\d{1,5}$/.test(port) || !validPort(port) || !validProxyHost(host)) continue;
    port = +port;
    const p = { type, host, port };
    if (user) Object.assign(p, { user, pass: pass || '' });
    out.set(proxyId(type, host, port), p);
  }
  return [...out.values()];
}

// withAuth = false: kullanıcı adı ve şifre yazılmaz (panoya ya da başkasıyla paylaşılacak listeye sızmasın).
export function formatProxy(p, withScheme = false, withAuth = true) {
  // Satır sonu, dosyayı içe aktaranın listesine yabancı proxy eklerdi.
  const auth = withAuth && p.user ? `${p.user}:${p.pass ?? ''}@`.replace(/[\r\n]/g, encodeURIComponent) : '';
  return (withScheme ? p.type + '://' : '') + auth + p.host + ':' + p.port;
}
