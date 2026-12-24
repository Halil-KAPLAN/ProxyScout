// Popup ve yönetici sayfasının ortak kodu: arka planla bağlantı, kategoriler, biçimlendirme.
import { t, getLang, errorText, SETTING_ERRORS } from './i18n.js';
import { needsPassword } from './parse.js';

export { t, errorText };

export async function send(cmd, args = {}) {
  const r = await chrome.runtime.sendMessage({ cmd, ...args });
  if (!r?.ok) throw new Error(r?.error || 'Error');
  return r.data;
}

// Arka plandaki durumu canlı tutan depo. onChange({ full, changed, logs, sources }) çağrılır.
export function createStore(onChange) {
  const st = { proxies: new Map(), settings: {}, sources: [], active: {}, connecting: null, job: null, realIp: null, logs: [], control: '', ready: false };
  let port = null;
  let lastSeen = 0;
  let retry = 0;
  // Tek yeniden bağlanma yolu: her çağrı bekleyen yeniden bağlanmayı iptal eder ve önceki bağlantıyı kapatır
  // (iki canlı bağlantı her güncellemeyi iki kez uygulatır).
  const connect = () => {
    clearTimeout(retry);
    const old = port;
    port = null;
    try {
      old?.disconnect();
    } catch {}
    const me = (port = chrome.runtime.connect({ name: 'ui' }));
    lastSeen = Date.now();
    let head = null; // parçaları gelmekte olan tam durum: sıralama ve seçim, listenin yalnızca ilk parçasına bakmasın
    me.onMessage.addListener((msg) => {
      if (me !== port) return; // bırakılmış bağlantıdan geç kalan mesaj
      lastSeen = Date.now();
      if (msg.type === 'pong') return;
      if (msg.type === 'full') head = msg;
      else if (head) head.state.proxies.push(...msg.proxies);
      if (msg.more) return;
      if (head) (msg = head), (head = null);
      if (msg.type === 'full') {
        const { proxies, ...rest } = msg.state;
        Object.assign(st, rest, { proxies: new Map(proxies.map((p) => [p.id, p])), ready: true });
        onChange({ full: true, changed: true, logs: [] });
      } else if (msg.type === 'patch') {
        for (const p of msg.proxies) st.proxies.set(p.id, p);
        for (const id of msg.removed) st.proxies.delete(id);
        Object.assign(st, { job: msg.job, active: msg.active, connecting: msg.connecting, realIp: msg.realIp, sync: msg.sync, control: msg.control ?? st.control });
        st.logs.push(...msg.logs);
        if (st.logs.length > 500) st.logs.splice(0, st.logs.length - 500);
        onChange({ full: false, changed: msg.proxies.length > 0 || msg.removed.length > 0, logs: msg.logs });
      } else if (msg.type === 'sources') {
        st.sources = msg.sources;
        onChange({ full: false, changed: false, logs: [], sources: true });
      }
    });
    // Servis çalışanı yeniden başlarsa bağlantıyı yenile (kopan bağlantı hâlâ geçerli olansa).
    me.onDisconnect.addListener(() => {
      if (me === port) retry = setTimeout(connect, 500);
    });
  };
  connect();
  // Bağlantı bazen onDisconnect olmadan kopar (Edge for Android'de kurulumda açılan sayfa hiç güncelleme
  // almadı). 10 sn'de bir yokla; 25 sn'dir yanıt yoksa yeniden bağlan ve tam durumu yeniden al.
  setInterval(() => {
    if (Date.now() - lastSeen > 25000) return connect();
    try {
      port.postMessage({ type: 'ping' });
    } catch {
      connect();
    }
  }, 10000);
  return st;
}

// "Çalışan" = bu cihazda gerçekten kullanılabilir: şifresi başka cihazda duran ya da HTTPS testini geçemeyen ("Yalnız
// HTTP", gerçek siteleri açamaz) proxy çalışan sayılmaz.
export const isUsable = (p) => p.status === 'alive' && p.ssl !== false && !needsPassword(p);
export const isHttpOnly = (p) => p.status === 'alive' && p.ssl === false && !needsPassword(p);

export const CATEGORIES = [
  { id: 'all', icon: 'list', test: () => true },
  { id: 'new', icon: 'spark', hint: true, test: (p) => p.status === 'new' },
  { id: 'alive', icon: 'check', test: isUsable },
  // Çalışanların alt grupları birbiriyle çakışmaz: her proxy tam olarak birinde yer alır.
  { id: 'eliteSsl', parent: 'alive', hint: true, test: (p) => isUsable(p) && p.anon === 'elite' && p.ssl === true },
  { id: 'ssl', parent: 'alive', hint: true, test: (p) => isUsable(p) && p.anon !== 'elite' && p.ssl === true },
  { id: 'sslUnknown', parent: 'alive', hint: true, test: (p) => isUsable(p) && p.ssl == null },
  { id: 'httpOnly', icon: 'globe', hint: true, test: isHttpOnly },
  { id: 'dead', icon: 'x', test: (p) => p.status === 'dead' },
  { id: 'fav', icon: 'star', test: (p) => !!p.fav },
  { id: 'mine', icon: 'user', test: (p) => !!p.mine },
];

export const anonText = (a) => (a ? t('anon.' + a) : '');
// Kaydın durumu: { cls: renk sınıfı, text, hint }.
export function stateOf(p) {
  if (p.checking) return { cls: 'checking', text: t('status.checking') };
  if (needsPassword(p)) return { cls: 'httponly', text: t('status.needsPassword'), hint: t('status.needsPassword.hint') };
  if (isHttpOnly(p)) return { cls: 'httponly', text: t('status.httpOnly'), hint: t('cat.httpOnly.hint') };
  return { cls: p.status, text: t('status.' + p.status) };
}
export const phaseText = (p) => t('phase.' + p);
export const logText = (l) => (l.key ? t(l.key, l.params) : l.msg || '');

// Bölge adları seçili dilde (Intl); bayrak, bölge göstergesi harfleridir (Windows'ta common.css'teki font çizer).
// Ülke kodu dışarıdan gelir (konum servisi, senkron): metin değilse yok sayılır, hata fırlatılmaz.
const regionCache = {};
export function countryName(p) {
  const cc = p?.country;
  if (!cc || typeof cc !== 'string') return '';
  const own = typeof p.countryName === 'string' ? p.countryName : '';
  const lang = getLang();
  try {
    regionCache[lang] ||= new Intl.DisplayNames([lang], { type: 'region' });
    return regionCache[lang].of(cc) || own || cc;
  } catch {
    return own || cc;
  }
}

export function flag(cc) {
  if (typeof cc !== 'string' || !/^[A-Za-z]{2}$/.test(cc)) return '';
  return String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

// "🇩🇪 Almanya" — isteğe bağlı şehir: "🇩🇪 Almanya, Frankfurt"
export function place(p, withCity = false) {
  if (!p.country) return '';
  const name = countryName(p);
  return `${flag(p.country)} ${name}${withCity && p.city ? ', ' + p.city : ''}`;
}

export function ago(ts) {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t('ago.now'); // saniyeleri saymak yerine: sürekli değişen sayı göze batıyordu
  if (s < 3600) return t('ago.m', { n: Math.round(s / 60) });
  if (s < 86400) return t('ago.h', { n: Math.round(s / 3600) });
  return t('ago.d', { n: Math.round(s / 86400) });
}

export function latencyClass(ms) {
  if (ms == null) return '';
  return ms < 800 ? 'fast' : ms < 2500 ? 'mid' : 'slow';
}

export const addr = (p) => `${p.host}:${p.port}`;

export function uptime(p) {
  const n = (p.ok || 0) + (p.fail || 0);
  return n ? Math.round(((p.ok || 0) * 100) / n) : null;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Tür adı büyük harfle ("HTTP"). Tür metin değilse (bozuk kayıt) boş döner; liste çizimi yarıda kalmasın.
export const typeName = (p) => (typeof p.type === 'string' ? p.type.toUpperCase() : '');

// Bağlantı sorununun metni; sorun proxy'de değilse (SETTING_ERRORS) yalnızca durumun kendisi yazılır.
export const failText = (code, key = 'conn.noResp', params = {}) =>
  SETTING_ERRORS.includes(code) ? '⚠ ' + errorText(code) : t(key, { ...params, err: errorText(code) });

export function toast(msg, kind = 'info', ms = 3200) {
  let box = document.getElementById('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  box.append(el);
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

// Komut çalıştır; hata mesajı bir dil anahtarıysa çevrilerek gösterilir.
export async function run(cmd, args, okMsg) {
  try {
    const r = await send(cmd, args);
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok');
    return r;
  } catch (e) {
    toast(t(e.message), 'err');
    throw e;
  }
}

// Bağlan / bağlantıyı doğrula; sonucu bildirim olarak göster.
export async function connectWithFeedback(store, p, onState) {
  store.connecting = p.id;
  onState?.();
  try {
    const r = await send('connect', { id: p.id });
    if (r.superseded) return r;
    const sw = r.switchedTo && store.proxies.get(r.switchedTo);
    if (r.ok && sw) toast(t('toast.switched', { from: addr(p), to: addr(sw), ms: r.ms }), 'ok', 5000);
    else if (r.ok) toast(t('toast.connected', { addr: addr(p), ms: r.ms }), 'ok');
    else toast(failText(r.error, 'toast.connectedNoResp', { addr: addr(p) }), 'err', 5000);
    return r;
  } catch (e) {
    toast(t(e.message), 'err');
  } finally {
    if (store.connecting === p.id) store.connecting = null;
    onState?.();
  }
}
