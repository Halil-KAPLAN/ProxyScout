import { initLang, reloadForLang, applyI18n, locale, num } from './lib/i18n.js';
import {
  createStore, send, run, toast, t, CATEGORIES, errorText, anonText, stateOf, phaseText, countryName, flag, latencyClass, addr, ago, esc,
  connectWithFeedback, isUsable, typeName, failText,
} from './lib/ui.js';
import { icon } from './lib/icons.js';
import { IS_ANDROID, IS_FIREFOX, incognitoAllowed } from './lib/platform.js';
import { siteInfo, shortMs } from './lib/sites.js';
import { routeScope } from './lib/settings.js';

if (IS_ANDROID) document.documentElement.classList.add('mobile');

const langSetting = await initLang();
applyI18n();

const $ = (s) => document.querySelector(s);
let savedTab = null;
try {
  savedTab = localStorage.getItem('popupTab');
} catch {}
let savedCountry = '';
try {
  savedCountry = localStorage.getItem('popupCountry') || '';
} catch {}
const ui = { filter: savedTab || 'eliteSsl', country: savedCountry, order: null, fastest: null };
if (!['alive', 'eliteSsl', 'ssl', 'fav'].includes(ui.filter)) ui.filter = 'eliteSsl'; // eski "Elit (yalnız HTTP)" sekmesi kaldırıldı
for (const x of document.querySelectorAll('#tabs button')) x.classList.toggle('on', x.dataset.f === ui.filter);
// Liste açılışta, sekme/ülke değişince ve test bitince sıralanır; bağlanırken yerinde kalır.
const resort = () => (ui.order = null);
let hadJob = false;

$('#dl').innerHTML = icon('download') + `<span>${esc(t('pop.dl'))}</span>`;
$('#recheck').innerHTML = icon('refresh');
$('#manager').innerHTML = icon('external') + `<span>${esc(t('pop.manager'))}</span>`;
// Telefonda sayfa uzar, alt çubuk 100 satırın altında kalırdı: düğmeler başlığa taşınır (yalnızca simge, bkz. popup.css).
if (IS_ANDROID) {
  const btns = [$('#dl'), $('#recheck'), $('#manager')];
  btns[0].title = t('pop.dl');
  for (const b of btns) b.setAttribute('aria-label', b.title);
  $('#toggleWrap').before(...btns);
  $('.foot').remove();
}

const store = createStore(({ full }) => {
  if (full && reloadForLang(store.settings.lang, langSetting)) return;
  if (full || (hadJob && !store.job)) resort();
  hadJob = !!store.job;
  render();
});

// Sekmeler yönetici sayfasındaki kategorilerle aynı tanımları kullanır (Elit ve HTTPS çakışmaz).
const FILTERS = Object.fromEntries(['alive', 'eliteSsl', 'ssl', 'fav'].map((id) => [id, CATEGORIES.find((c) => c.id === id).test]));

let raf = 0;
function render() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    renderCard();
    renderJob();
    renderList();
  });
}

const loc = (p) => [countryName(p), p.city].filter(Boolean).join(', ');

function renderCard() {
  const a = store.active;
  const p = a.id && store.proxies.get(a.id);
  const cp = store.connecting && store.proxies.get(store.connecting);
  const on = !!(a.enabled && p);
  $('#toggle').checked = on || !!cp;
  $('#auto').checked = !!a.autoSwitch;
  const card = $('#card');
  card.classList.toggle('connecting', !!cp);
  const bad = on && (a.failed || p.status === 'dead');
  card.classList.toggle('on', !cp && on && !bad);
  card.classList.toggle('bad', !cp && bad);
  $('#toggleWrap').dataset.state = cp ? 'wait' : bad ? 'bad' : on ? 'on' : 'off';
  if (cp) {
    $('#cTitle').innerHTML = `<span class="spin"></span> ${esc(addr(cp))}`;
    $('#cSub').textContent = t('conn.connecting') + ' ' + t('conn.connectingSub').toLocaleLowerCase(locale());
  } else if (on) {
    $('#cTitle').innerHTML = `${p.country ? `<span class="flag">${flag(p.country)}</span>` : ''}${esc(typeName(p))} ${esc(addr(p))}`;
    const scope = routeScope(store.settings);
    $('#cSub').textContent = [a.failed && failText(a.failed), scope && t(...scope), loc(p), anonText(p.anon), p.ssl === true && 'HTTPS ✓', p.latency != null && p.latency + ' ms', a.since && ago(a.since)].filter(Boolean).join(' · ');
  } else {
    $('#cTitle').textContent = t('conn.direct');
    $('#cSub').textContent = p ? t('pop.offLast', { addr: addr(p) }) : t('conn.off');
  }
  $('#privNote').hidden = !on || privateOk;
  $('#rtcNote').hidden = !on || hideRtc || !!store.settings.webrtcProtect || typeof RTCPeerConnection === 'undefined';
}

// Kartın altındaki uyarılar, yalnızca bağlıyken: gizli pencere izni yoksa (bkz. lib/platform.js; sayfa yeniden
// görününce yeniden sorulur) ve WebRTC koruması kapalıysa (satır Ayarlar'ı açar, × ile kalıcı olarak gizlenir).
let privateOk = true;
function checkPrivate() {
  incognitoAllowed().then((ok) => {
    if (ok === privateOk) return;
    privateOk = ok;
    render();
  });
}
let hideRtc = false;
try {
  hideRtc = !!localStorage.getItem('hideWebrtcHint');
} catch {}
$('#privNote').title = IS_FIREFOX ? t('side.privateFx') : t('side.private');
$('#rtcHide').setAttribute('aria-label', t('rate.hide'));
$('#rtcLink').addEventListener('click', (e) => {
  e.preventDefault();
  try {
    Promise.resolve(chrome.tabs.create({ url: chrome.runtime.getURL('manager.html#settings') })).then(() => IS_ANDROID && window.close(), () => {});
  } catch {}
});
$('#rtcHide').addEventListener('click', () => {
  hideRtc = true;
  try {
    localStorage.setItem('hideWebrtcHint', '1');
  } catch {}
  render();
});
checkPrivate();
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkPrivate());
window.addEventListener('focus', checkPrivate);

function renderJob() {
  const j = store.job;
  $('#job').hidden = !j;
  $('#dl').disabled = !!j;
  $('#recheck').disabled = !!j;
  if (!j) return;
  let s = phaseText(j.phase);
  if (j.total) s += ` ${j.done}/${j.total}`;
  if (j.alive) s += ' · ' + t('job.counts', { alive: j.alive, dead: j.dead });
  $('#jobText').textContent = s;
  $('#jobBar').style.width = (j.total ? Math.round((j.done * 100) / j.total) : 0) + '%';
}

let lastCountries = null;
let lastListHtml = null;
function renderList() {
  const f = FILTERS[ui.filter];
  const all = [...store.proxies.values()].filter(f);
  const coll = new Intl.Collator(locale());
  const cs = [...new Set(all.map((p) => p.country).filter((c) => c && typeof c === 'string'))].sort((a, b) => coll.compare(countryName({ country: a }), countryName({ country: b })));
  // Odak ülke kutusundayken (liste açık olabilir) kutu yeniden kurulmaz, değeri de değiştirilmez: yoksa açık liste
  // kullanıcının elinin altında kapanır ya da kayar. Odak çıkınca (blur) yeniden çizilir.
  const sel = $('#country');
  const selBusy = document.activeElement === sel;
  if (!selBusy && cs.join() !== lastCountries) {
    lastCountries = cs.join();
    sel.innerHTML = `<option value="">${esc(t('filter.allCountries'))}</option>` + cs.map((c) => `<option value="${esc(c)}">${flag(c)} ${esc(countryName({ country: c }))}</option>`).join('');
  }
  // Hatırlanan ülke bu sekmede yoksa liste boş kalmasın: "Tüm ülkeler"e dön (kayıt korunur, sonra yine seçilir).
  const country = cs.includes(ui.country) ? ui.country : '';
  if (!selBusy && sel.value !== country) sel.value = country;
  // Gezinmeyi asıl belirleyen HTTPS süresi: varsa ona, yoksa HTTP gecikmesine göre sırala. Kullanılamayanlar (ölü,
  // yalnız HTTP, test edilmemiş; yalnızca Favoriler sekmesinde bulunur) en sonda.
  const ms = (p) => p.sslMs ?? (p.latency != null ? p.latency + 1e6 : 1e9);
  const byLatency = (a, b) => isUsable(b) - isUsable(a) || ms(a) - ms(b);
  const o = ui.order;
  const list = all
    .filter((p) => !country || p.country === country)
    .sort(o ? (a, b) => (o.has(a.id) && o.has(b.id) ? o.get(a.id) - o.get(b.id) : o.has(a.id) ? -1 : o.has(b.id) ? 1 : byLatency(a, b)) : byLatency)
    .slice(0, 100);
  ui.order = new Map(list.map((p, i) => [p.id, i]));
  // "En hızlısı": görünen listedeki (sekme + ülke) en hızlı, kullanılabilir ve bağlı olunmayan proxy.
  ui.fastest = [...list].sort(byLatency).find((p) => isUsable(p) && !(store.active.enabled && store.active.id === p.id)) || null;
  $('#fastest').disabled = !ui.fastest || !!store.connecting;
  if (!store.ready) return;
  const act = store.active.enabled ? store.active.id : null;
  // Boş listedeki metin "İndir ve test et"i adıyla anar; telefonda başlıktaki düğmenin yazısı yoktur, yazılısı burada çıkar.
  const dlBtn = IS_ANDROID && !store.job ? `<br><button type="button" class="btn primary" data-dl>${esc(t('pop.dl'))}</button>` : '';
  const html = list.length
    ? list.map((p) => itemHtml(p, act)).join('')
    : `<div class="empty">${store.proxies.size ? esc(t('pop.emptyFilter')) : t('pop.emptyNone') + dlBtn}</div>`;
  // Değişmeyen liste yeniden kurulmaz: basış ile bırakış arasında düğümler yenilenirse tıklama kaybolur (test
  // sürerken saniyede birkaç güncelleme gelir).
  if (html !== lastListHtml) $('#list').innerHTML = lastListHtml = html;
}

function itemHtml(p, act) {
  const busy = store.connecting === p.id;
  const speed = p.sslMs ?? p.latency;
  // Kullanılamayan favori soluk çizilir; hız ve HTTPS rozeti yerine durumu yazılır (son başarılı ölçümleri onu
  // hızlı, "HTTPS ✓" bir proxy gibi gösteriyordu).
  const usable = isUsable(p);
  const { text: state, hint } = stateOf(p);
  const badge = !usable
    ? `<span class="st ${p.status === 'dead' ? 'dead' : ''}">${esc(state)}</span>`
    : p.ssl === true
      ? `<span class="ok">HTTPS ✓</span>`
      : `<span class="warn" title="${esc(t('pop.httpOnlyHint'))}">${esc(t('pop.httpOnly'))}</span>`;
  const title = usable ? t('pop.itemTitle') : [state, hint || errorText(p.error)].filter(Boolean).join(' — ');
  return `<div class="item ${p.id === act ? 'active' : ''} ${busy ? 'busy' : ''} ${usable ? '' : 'off'}" data-id="${esc(p.id)}" title="${esc(title)}">
        <span class="a">${p.country ? `<span class="flag">${flag(p.country)}</span>` : ''}${esc(addr(p))}</span>
        <span class="lat ${busy || !usable ? '' : latencyClass(speed)}">${busy ? '<span class="spin"></span>' : usable && speed != null ? esc(speed) + ' ms' : ''}</span>
        <span class="m">${esc([typeName(p), loc(p), usable && anonText(p.anon)].filter(Boolean).join(' · '))} · ${badge}</span>${usable ? sitesLine(p) : ''}
      </div>`;
}

// Site testi sonuçları: "YT 320 · DC —" (yalnızca ayarlarda açık siteler).
function sitesLine(p) {
  if (!p.sites || !store.settings.siteTest) return '';
  const parts = (store.settings.sites || [])
    .filter((u) => p.sites[u])
    .map((u) => {
      const r = p.sites[u];
      return `<span class="${r.ok ? 'ok' : 'bad'}" title="${esc(siteInfo(u).name)}">${esc(siteInfo(u).short)} ${r.ok ? esc(shortMs(r.ms)) : '—'}</span>`;
    });
  return parts.length ? `<span class="m sites">${parts.join(' · ')}</span>` : '';
}

function activate(id) {
  const p = id && store.proxies.get(id);
  if (!p || store.connecting === id) return;
  if (store.active.enabled && store.active.id === id) run('setEnabled', { enabled: false }, t('toast.disconnected'));
  else connectWithFeedback(store, p, render);
}

// Basış ile bırakış arasında liste yeniden kurulursa Chrome click olayını göndermez: basılan öğenin kimliği
// pointerdown'da saklanır, 700 ms içinde ve yerinden oynamadan gelen bırakış o proxy'ye tıklama sayılır.
let pressed = null;
let clickMuteUntil = 0;
$('#list').addEventListener('pointerdown', (e) => {
  const el = e.isPrimary && e.button === 0 ? e.target.closest('.item') : null;
  pressed = el ? { id: el.dataset.id, el, t: performance.now(), x: e.clientX, y: e.clientY } : null;
});
$('#list').addEventListener('pointercancel', () => (pressed = null));
$('#list').addEventListener('pointerup', (e) => {
  const d = pressed;
  pressed = null;
  if (!d || d.el.isConnected || performance.now() - d.t > 700 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) return;
  clickMuteUntil = performance.now() + 400;
  activate(d.id);
});
$('#list').addEventListener('click', (e) => {
  if (performance.now() < clickMuteUntil) return;
  if (e.target.closest('[data-dl]')) return $('#dl').click();
  activate(e.target.closest('.item')?.dataset.id);
});

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ui.filter = b.dataset.f;
  try {
    localStorage.setItem('popupTab', ui.filter);
  } catch {}
  resort();
  for (const x of $('#tabs').children) x.classList.toggle('on', x === b);
  render();
});
$('#country').addEventListener('change', (e) => {
  ui.country = e.target.value;
  try {
    localStorage.setItem('popupCountry', ui.country);
  } catch {}
  resort();
  render();
});
$('#country').addEventListener('blur', render); // odaktayken ertelenen yeniden kurma (bkz. renderList)
$('#fastest').innerHTML = icon('bolt');
$('#fastest').addEventListener('click', () => ui.fastest && connectWithFeedback(store, ui.fastest, render));

$('#toggle').addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    const r = await send('setEnabled', { enabled: on });
    if (on && r && !r.ok && !r.superseded) toast(failText(r.error, 'toast.connectedNoResp', { addr: '' }), 'err', 5000);
  } catch (err) {
    render(); // kapatma, kaydı yazılamasa da yürürlüğe girer
    toast(t(err.message), 'err');
  }
});
$('#auto').addEventListener('change', (e) => run('setAutoSwitch', { value: e.target.checked }));
$('#dl').addEventListener('click', () => run('download', {}, t('toast.downloading')).catch(() => {}));
$('#recheck').addEventListener('click', () => run('test', { filter: 'alive' }, t('toast.recheck')).catch(() => {}));
$('#stop').addEventListener('click', () => run('stop'));
// Android'de popup tam ekran bir sayfadır; yönetici arkasında açılır, bu yüzden popup kapatılır.
$('#manager').addEventListener('click', () => chrome.runtime.openOptionsPage().then(() => IS_ANDROID && window.close()));
$('#ipBtn').addEventListener('click', async () => {
  const out = $('#ipOut');
  out.hidden = false;
  out.textContent = t('pop.checking');
  try {
    const r = await send('checkIp');
    const where = flag(r.countryCode) ? ` · ${flag(r.countryCode)} ${countryName({ country: r.countryCode, countryName: r.country })}${typeof r.city === 'string' && r.city ? ', ' + r.city : ''}` : '';
    // "Yalnızca bu siteler" açıkken bu IP yalnızca listedeki siteler için geçerlidir; diğerleri gerçek IP'yi görür.
    const only = Number(r.only) > 0 ? ' · ' + t('pop.onlyNote', { n: num(r.only) }) : '';
    out.textContent = t('pop.exitIp', { ip: r.ip, loc: where, ms: r.ms }) + only;
  } catch (e) {
    out.textContent = t('pop.ipFail', { err: t(e.message) });
  }
});
