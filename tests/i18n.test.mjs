// Çeviri ve kaynak yapısı testleri: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { MESSAGES } from '../extension/lib/messages.js';
import { t, has, setLang, errorText, num, initLang, reloadForLang } from '../extension/lib/i18n.js';
import { DEFAULT_SETTINGS, routeScope } from '../extension/lib/settings.js';
import { DEFAULT_SOURCES, sourceTypes, enabledTypes, sourceHome } from '../extension/lib/sources.js';
import { esc, flag, countryName, failText, typeName, createStore } from '../extension/lib/ui.js';
import './helpers/chrome-mock.mjs'; // "?psmock=N" eki: her sayfa kendi modülleriyle açılır

const EXT = new URL('../extension/', import.meta.url);
const read = (f) => readFileSync(new URL(f, EXT), 'utf8');

test('TR ve EN aynı anahtarlara sahip', () => {
  const tr = Object.keys(MESSAGES.tr).sort();
  const en = Object.keys(MESSAGES.en).sort();
  assert.deepEqual(tr.filter((k) => !en.includes(k)), [], 'EN\'de eksik');
  assert.deepEqual(en.filter((k) => !tr.includes(k)), [], 'TR\'de eksik');
});

test('koddaki tüm anahtarlar sözlükte var', () => {
  const keys = new Set();
  const files = ['background.js', 'manager.js', 'popup.js', 'manager.html', 'popup.html', ...readdirSync(new URL('lib/', EXT)).map((f) => 'lib/' + f)];
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/\bt\('([a-zA-Z.]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/data-i18n(?:-html|-ph|-title)?="([a-zA-Z.]+)"/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\blog\('\w+', '([a-zA-Z.]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/new Error\('([a-z]\.[a-zA-Z]+)'\)/g)) keys.add(m[1]);
    for (const m of src.matchAll(/'(job\.[a-zA-Z]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/label: '((?:col|src)\.[a-zA-Z.]+)'/g)) keys.add(m[1]);
  }
  // Dinamik olarak birleştirilen anahtarlar ('cat.' + id gibi).
  for (const k of [...keys]) if (k.endsWith('.')) keys.delete(k);
  for (const id of ['all', 'new', 'alive', 'eliteSsl', 'ssl', 'sslUnknown', 'httpOnly', 'dead', 'fav', 'mine']) keys.add('cat.' + id);
  for (const id of ['new', 'eliteSsl', 'ssl', 'sslUnknown', 'httpOnly']) keys.add(`cat.${id}.hint`);
  keys.add('status.httpOnly');
  for (const a of ['elite', 'anonymous', 'transparent']) keys.add('anon.' + a);
  for (const s of ['new', 'alive', 'dead']) keys.add('status.' + s);
  for (const p of ['start', 'download', 'prepare', 'http', 'ssl', 'sites', 'geo']) keys.add('phase.' + p);
  for (const e of ['timeout', 'connect', 'cancelled', 'redirect', 'listRedirect', 'auth', 'invalid', 'modified', 'direct', 'slow', 'control', 'apply', 'pac']) keys.add('err.' + e);
  const missing = [...keys].filter((k) => !(k in MESSAGES.en));
  assert.deepEqual(missing, []);
  assert.ok(keys.size > 100, `beklenenden az anahtar bulundu: ${keys.size}`);
});

test('t(): parametreler, iç içe çeviri ve hata kodları', () => {
  setLang('tr');
  assert.equal(t('log.alive', { addr: '1.2.3.4:80', type: 'HTTP', anon: '@anon.elite', ms: 120 }), '1.2.3.4:80 [HTTP] çalışıyor — Elit, 120 ms');
  assert.equal(t('log.dlFail', { name: 'X', err: '@err.http:404' }), 'X: indirilemedi (HTTP 404).');
  assert.equal(errorText('timeout'), 'Zaman aşımı');
  assert.equal(errorText('Eski düz metin'), 'Eski düz metin');
  setLang('en');
  assert.equal(t('log.jobDone', { label: '@job.download', s: 5 }), 'List download finished (5s).');
  assert.equal(t('olmayan.anahtar'), 'olmayan.anahtar');
});

// Kayıt satırlarının parametreleri dışarıdan gelir (kaynak adı, hata metni). "@" ile başlayan değer anahtar sayılır:
// "@constructor" eskiden Object işlevine ulaşıp satıra "[object Object]" yazdırıyordu.
test('t(): kalıtılan üyeler anahtar ya da parametre sayılmaz', () => {
  setLang('en');
  for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    assert.equal(t(k), k);
    assert.equal(has(k), false, k);
    assert.equal(has('err.' + k), false, k);
    assert.equal(errorText(k), k);
    assert.equal(t('log.dlFail', { name: '@' + k, err: '@err.' + k }), `${k}: download failed (${k}).`);
  }
  assert.equal(has('err.timeout'), true);
  // Verilmeyen parametre boş kalır; şablondaki ad Object.prototype'tan doldurulmaz.
  assert.equal(t('log.dlFail', {}), ': download failed ().');
  assert.equal(t('log.dlFail', JSON.parse('{"__proto__":{"name":"x"}}')), ': download failed ().');
});

// Dışarıdan gelen değerler (servis yanıtı, senkron, liste) arayüze HTML olarak giremez ve çizimi durduramaz.
test('num(): yalnızca sayı biçimler; metin ya da dizi içindeki HTML sayı metnine dönüşür', () => {
  for (const lang of ['tr', 'en']) {
    setLang(lang);
    for (const bad of ['<img src=x onerror=alert(1)>', ['<b>x</b>'], { ms: 1 }, 'abc', NaN, Infinity, undefined, null, '']) {
      assert.equal(num(bad), '0', `${lang}: ${JSON.stringify(bad)}`);
    }
    assert.match(num('<b>12</b>'), /^\d+$/);
    assert.match(num(['1234567']), /^[\d.,]+$/);
  }
  setLang('tr');
  assert.equal(num(1234567), '1.234.567');
  assert.equal(num('1234'), '1.234');
  setLang('en');
  assert.equal(num(1234567), '1,234,567');
  assert.equal(num(12.5), '12.5');
});

test('esc(): & < > " ve tek tırnak kaçışlanır', () => {
  assert.equal(esc(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(esc(`<a href='x' title="y">Tom & Jerry</a>`), '&lt;a href=&#39;x&#39; title=&quot;y&quot;&gt;Tom &amp; Jerry&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(0), '0');
  assert.equal(esc(['<i>']), '&lt;i&gt;');
});

test('flag() ve countryName(): metin olmayan ülke değeri hata fırlatmaz', () => {
  setLang('en');
  for (const bad of [['US'], 5, {}, true, null, undefined, '']) {
    assert.equal(flag(bad), '', `flag(${JSON.stringify(bad)})`);
    assert.equal(countryName({ country: bad }), '', `countryName({ country: ${JSON.stringify(bad)} })`);
    assert.equal(countryName({ country: bad, countryName: ['x'] }), '');
    assert.equal(countryName(bad), '', `countryName(${JSON.stringify(bad)})`);
  }
  assert.equal(flag('<b>'), '');
  assert.equal(flag('USA'), '');
  assert.equal(flag('de'), flag('DE'));
  assert.equal([...flag('DE')].length, 2);
  assert.equal(countryName({ country: 'DE' }), 'Germany');
  // Geçersiz kod: servis adı (metinse) ya da kodun kendisi; metin olmayan ad kullanılmaz.
  assert.equal(countryName({ country: '<b>', countryName: 'Atlantis' }), 'Atlantis');
  assert.equal(countryName({ country: '<b>', countryName: ['x'] }), '<b>');
  setLang('tr');
  assert.equal(countryName({ country: 'DE' }), 'Almanya');
  assert.equal(typeName({ type: 'socks5' }), 'SOCKS5');
  for (const bad of [undefined, null, 5, ['http'], {}]) assert.equal(typeName({ type: bad }), '');
});

test('bağlantı sorunu metni: ayar hataları (control / apply / pac) ve bitmemiş doğrulama "yanıt vermiyor" diye sunulmaz', () => {
  setLang('en');
  assert.equal(failText('timeout'), '⚠ Not responding (Timed out)');
  assert.equal(failText('http:502'), '⚠ Not responding (HTTP 502)');
  assert.equal(failText('timeout', 'toast.connectedNoResp', { addr: '1.2.3.4:80' }), '1.2.3.4:80 selected but not responding (Timed out). Try another proxy.');
  for (const code of ['control', 'apply', 'pac', 'pending']) {
    assert.equal(failText(code), '⚠ ' + MESSAGES.en['err.' + code]);
    assert.equal(failText(code, 'toast.connectedNoResp', { addr: '1.2.3.4:80' }), '⚠ ' + MESSAGES.en['err.' + code]);
    setLang('tr');
    assert.equal(errorText(code), MESSAGES.tr['err.' + code]);
    setLang('en');
  }
});

// Arka plana açılan bağlantılar (sahte).
function fakePorts(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const ports = [];
  globalThis.chrome = {
    runtime: {
      connect() {
        const p = {
          live: true,
          onMsg: [],
          onDisc: [],
          onMessage: { addListener: (f) => p.onMsg.push(f) },
          onDisconnect: { addListener: (f) => p.onDisc.push(f) },
          postMessage() {
            if (!p.live) throw new Error('disconnected port');
          },
          disconnect: () => (p.live = false), // kendi ucunu kapatan tarafta onDisconnect tetiklenmez
        };
        ports.push(p);
        return p;
      },
    },
  };
  t.after(() => delete globalThis.chrome);
  return ports;
}
const portPatch = (extra) => ({ type: 'patch', proxies: [], removed: [], logs: [{ t: 1, level: 'info', key: 'log.disabled' }], job: null, active: {}, connecting: null, realIp: null, sync: {}, ...extra });
const cut = (p) => {
  p.live = false;
  for (const f of p.onDisc) f();
};

// Servis çalışanı yeniden başlayınca sayfa 500 ms sonra yeniden bağlanır. 10 saniyelik yoklama o 500 ms'nin içine
// düşerse eskiden ikinci bir canlı bağlantı açılıyor, sonraki her güncelleme iki kez uygulanıyordu.
test('createStore: yeniden bağlanmada tek canlı bağlantı kalır, bırakılan bağlantının mesajı uygulanmaz', (t) => {
  const ports = fakePorts(t);
  const store = createStore(() => {});
  const live = () => ports.filter((p) => p.live);
  const deliver = (p) => p.onMsg.forEach((f) => f(portPatch()));

  t.mock.timers.tick(9800);
  cut(ports[0]); // çalışan durdu: 500 ms sonra yeniden bağlanılacak
  t.mock.timers.tick(200); // 10. saniyedeki yoklama kopuk bağlantıya yazamaz ve hemen yeniden bağlanır
  assert.equal(live().length, 1);
  t.mock.timers.tick(1000); // bekleyen yeniden bağlanma artık iptal edilmiş olmalı
  assert.equal(ports.length, 2, 'ikinci kez bağlanılmamalı');
  assert.equal(live().length, 1);
  live().forEach(deliver);
  assert.equal(store.logs.length, 1, 'güncelleme bir kez uygulanır');
  deliver(ports[0]);
  assert.equal(store.logs.length, 1, 'bırakılan bağlantıdan gelen mesaj yok sayılır');

  // Yoklamaya denk gelmeyen yeniden başlama: 500 ms sonra tek bağlantı.
  cut(ports[1]);
  t.mock.timers.tick(499);
  assert.equal(ports.length, 2);
  t.mock.timers.tick(1);
  assert.equal(ports.length, 3);
  assert.equal(live().length, 1);

  // Bırakılmış bir bağlantının geç gelen kopma olayı yeniden bağlanma başlatmaz.
  ports[0].onDisc.forEach((f) => f());
  t.mock.timers.tick(2000);
  assert.equal(ports.length, 3);

  // 25 saniyedir yanıt yoksa yeniden bağlanılır; önceki bağlantı kapatılır.
  t.mock.timers.tick(40000);
  assert.ok(ports.length > 3);
  assert.equal(live().length, 1);
  assert.equal(live()[0], ports.at(-1));
});

test('K156: büyük listenin tamamı gelmeden sayfa listeyi sıralamaz, "En hızlısı"nı ve seçimi ilk parçadan belirlemez', (t) => {
  const ports = fakePorts(t);
  const seen = [];
  const store = createStore((c) => seen.push([c.full, c.changed, [...store.proxies.keys()].join('')]));
  const tell = (...msgs) => msgs.forEach((m) => ports.at(-1).onMsg.forEach((f) => f(m)));
  const full = (id, more) => ({ type: 'full', state: { proxies: [{ id }], settings: { a: 1 }, logs: [] }, more });
  tell(full('A', true), portPatch({ proxies: [{ id: 'B' }], logs: [], more: true }));
  assert.deepEqual([seen, store.ready], [[], false]);
  tell(portPatch({ proxies: [{ id: 'C' }], logs: [] }), portPatch({ proxies: [{ id: 'D' }] }));
  assert.deepEqual([seen, store.settings], [[[true, true, 'ABC'], [false, true, 'ABCD']], { a: 1 }]);
  // Çalışan iki parça arasında durdu: yeni bağlantıda durum baştan gelir, yarım kalan karışmaz.
  tell(full('X', true));
  cut(ports.at(-1));
  t.mock.timers.tick(500);
  tell(full('Y'));
  assert.deepEqual(seen.slice(2), [[true, true, 'Y']]);
});

test('kaynaklar: bozuk ya da eksik alanlar hata fırlatmaz', () => {
  for (const s of [{}, { feeds: [] }, { feeds: null }, { feeds: 'x' }, { feeds: [null] }, { feeds: [{}] }, { feeds: [{ url: 5 }] }, null, undefined])
    assert.equal(sourceHome(s), '', JSON.stringify(s));
  for (const url of ['http://[', 'http://', 'https://[', 'not a url', '', '//example.com/x', 'javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///C:/x.txt', 'ftp://example.com/list.txt'])
    assert.equal(sourceHome({ feeds: [{ type: 'http', url }] }), '', url);
  assert.equal(sourceHome({ feeds: [{ type: 'http', url: 'http://example.com:8080/list.txt?key=1' }] }), 'http://example.com:8080/');
  for (const s of [null, undefined, {}, { feeds: 'http' }, { feeds: 5 }, { feeds: {} }, { feeds: [null, 7, 'x', {}] }]) {
    assert.deepEqual(sourceTypes(s), [], JSON.stringify(s));
    assert.deepEqual(enabledTypes(s), [], JSON.stringify(s));
  }
  const auto = { feeds: [{ type: 'auto', url: 'https://example.com/' }] };
  assert.deepEqual(sourceTypes({ ...auto, autoTypes: 'socks5' }), ['http', 'socks4', 'socks5'], 'dizi olmayan autoTypes yok sayılır');
  assert.deepEqual(sourceTypes({ ...auto, autoTypes: ['socks5', 'x', null] }), ['socks5']);
  assert.deepEqual(enabledTypes({ ...auto, types: 'socks5' }), ['http', 'socks4', 'socks5'], 'dizi olmayan types yok sayılır');
  assert.deepEqual(enabledTypes({ ...auto, types: [null, 5, 'socks4'] }), ['socks4']);
  assert.deepEqual(sourceTypes({ feeds: [null, { type: 'socks5' }, { type: '<b>' }] }), ['socks5']);
});

test('kaynaklar: site başına tek kaynak, türler seçilebilir', () => {
  const ids = DEFAULT_SOURCES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'kaynak id\'leri benzersiz olmalı');
  const ps = DEFAULT_SOURCES.find((s) => s.id === 'proxyscrape');
  assert.deepEqual(sourceTypes(ps), ['http', 'socks4', 'socks5']);
  assert.deepEqual(enabledTypes({ ...ps, types: ['socks5'] }), ['socks5']);
  assert.deepEqual(sourceTypes(DEFAULT_SOURCES.find((s) => s.id === 'socksproxynet')), ['socks4', 'socks5']);
  assert.equal(sourceHome(DEFAULT_SOURCES.find((s) => s.id === 'monosans')), 'https://github.com/monosans/proxy-list');
  for (const s of DEFAULT_SOURCES) assert.ok(sourceTypes(s).length, s.id);
});

test('ilk kurulumda yalnızca en iyi üç kaynak açık (~500 proxy)', () => {
  assert.deepEqual(DEFAULT_SOURCES.filter((s) => s.enabled).map((s) => s.id), ['fpl', 'sslproxies', 'roosterkid']);
  assert.ok(DEFAULT_SOURCES.length >= 20, 'diğer kaynaklar listede kalır, kullanıcı açabilir');
});

test('dar ekran: Ayarlar ve Kaynaklar çark düğmesinden açılır, sürüm Ayarlar\'da görünür', () => {
  const html = read('manager.html');
  for (const id of ['btnMobileSettings', 'mTabs', 'appVersion']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /data-mview="settings"/);
  assert.match(html, /data-mview="sources"/);
  const css = read('manager.css');
  assert.match(css, /\.side-settings \{ display: none; \}/);
});

test('Kaynaklar sayfası: indirme sürerken Durdur düğmesi ve HTTPS açıklaması', () => {
  const html = read('manager.html');
  assert.ok(html.includes('id="srcStop"'));
  assert.ok(html.includes('data-i18n="src.httpsNote"'));
  const js = read('manager.js');
  assert.match(js, /\$\('#srcStop'\)\.addEventListener\('click', \(\) => run\('stop'\)\)/);
  assert.match(js, /\$\('#srcStop'\)\.hidden = !j;/);
});

test('K120: açma/kapama komutu hata verirse anahtar bilinen durumdan çizilir (kapatma, kaydı yazılamasa da yürürlüktedir)', () => {
  for (const [file, draw] of [['manager.js', 'renderHeader();'], ['popup.js', 'render();']]) {
    const [, handler] = /send\('setEnabled', \{ enabled: on \}\);([\s\S]*?)\n\}\);/.exec(read(file).replace(/\r\n/g, '\n'));
    assert.ok(handler.includes(`catch (err) {\n    ${draw}`), file);
    assert.doesNotMatch(handler, /\.checked = /, file);
  }
});

test("K124: popup ve yönetici, bağlantının yanında proxy'den geçmeyenleri de yazar", () => {
  for (const f of ['popup.js', 'manager.js']) assert.match(read(f), /const scope = routeScope\(store\.settings\);[\s\S]{0,120}\[a\.failed && failText\(a\.failed\), scope && t\(\.\.\.scope\),/, f);
  const bypass = [...DEFAULT_SETTINGS.bypass];
  assert.deepEqual([{}, DEFAULT_SETTINGS, { bypass, routeOnly: true, onlySites: [] }, { bypass, routeOnly: false, onlySites: ['a.com'] }].map(routeScope), [null, null, null, null]);
  assert.deepEqual(routeScope({ bypass: [...bypass, 'a.com'], routeOnly: true, onlySites: ['b.com', 'c.com'] }), ['conn.onlySites', { n: 2 }]);
  assert.deepEqual(routeScope({ bypass: [...bypass, 'a.com', '*.b.com'] }), ['conn.bypass', { n: 2 }]);
});

test('K125: kayıtlı dil bilinmiyorsa ya da yeni dil kaydedilemediyse sayfa durmadan yenilenmez', async (t) => {
  const names = ['chrome', 'location', 'sessionStorage'];
  const old = names.map((k) => Object.getOwnPropertyDescriptor(globalThis, k));
  t.after(() => names.forEach((k, i) => (old[i] ? Object.defineProperty(globalThis, k, old[i]) : delete globalThis[k])));
  const put = (k, value) => Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  // saved: depodaki dil; background: arka planın (denetlenmiş) dili. Sayfa yenilenmeyi bırakana dek açılır.
  const open = async (saved, background, keeps = true) => {
    const tab = new Map();
    let loads = 0;
    let again = true;
    put('chrome', { storage: { local: { get: async () => ({ settings: { lang: saved } }) } }, i18n: { getUILanguage: () => 'tr' } });
    put('sessionStorage', { getItem: (k) => tab.get(k) ?? null, removeItem: (k) => tab.delete(k), setItem: (k, v) => { if (!keeps) throw new Error('kapalı'); tab.set(k, v); } });
    put('location', { reload: () => (again = true) });
    let used;
    while (again && loads < 10) {
      again = false;
      loads++;
      used = await initLang();
      reloadForLang(background, used);
    }
    return [loads, used];
  };
  assert.deepEqual([await open('tr', 'tr'), await open(undefined, undefined)], [[1, 'tr'], [1, 'auto']]);
  assert.deepEqual(await open('de', 'auto'), [1, 'auto']); // 1.2.7'nin bir kopyadan aldığı bilinmeyen dil
  assert.deepEqual(await open('tr', 'en'), [2, 'en']); // yeni dil kaydedilemedi: sayfa yine de yeni dilde açılır
  assert.deepEqual(await open('tr', 'en', false), [1, 'tr']);
  for (const f of ['popup.js', 'manager.js']) assert.match(read(f), /if \(full && reloadForLang\(store\.settings\.lang, langSetting\)\) return;/, f);
});

test('manifest yerelleştirmesi', () => {
  const m = JSON.parse(read('manifest.json'));
  for (const l of ['en', 'tr']) {
    const msgs = JSON.parse(read(`_locales/${l}/messages.json`));
    for (const k of ['extName', 'extShort', 'extDesc']) assert.ok(msgs[k]?.message, `${l}.${k}`);
  }
  assert.equal(m.default_locale, 'en');
});

test('çalışanların alt kategorileri çakışmaz, toplamı çalışanlara eşittir; yalnız HTTP olanlar çalışan sayılmaz', async () => {
  const { CATEGORIES } = await import('../extension/lib/ui.js');
  const cat = (id) => CATEGORIES.find((c) => c.id === id);
  const subs = CATEGORIES.filter((c) => c.parent === 'alive');
  for (const anon of ['elite', 'anonymous', 'transparent'])
    for (const ssl of [true, false, null, undefined]) {
      const p = { status: 'alive', anon, ssl };
      const hits = subs.filter((c) => c.test(p, {})).map((c) => c.id);
      // HTTPS testini geçemeyen (ssl === false) hiçbir çalışan grubunda değildir, yalnızca "Yalnız HTTP"dadır.
      assert.equal(hits.length, ssl === false ? 0 : 1, `${anon}/${ssl} → ${hits}`);
      assert.equal(cat('alive').test(p, {}), ssl !== false);
      assert.equal(cat('httpOnly').test(p, {}), ssl === false);
    }
  const best = { status: 'alive', anon: 'elite', ssl: true };
  assert.deepEqual(subs.filter((c) => c.test(best, {})).map((c) => c.id), ['eliteSsl']);
  assert.equal(cat('httpOnly').parent, undefined, 'Yalnız HTTP, Çalışanlar grubunun altında değil');
});

// ---------------------------------------------------------------- K6: sayfaların HTML olarak yazdığı veri

const MARKUP = `<"'&>`; // bu karakterler yan yana yalnızca kaçışlanmadan yazılan veride kalır
const evil = (name) => name + MARKUP;
// Verilmeyen her alanı kötü niyetli bir metin olan kayıt: sonradan gösterilmeye başlanan bir alan da denenmiş olur.
const evilRecord = (fields) => new Proxy(fields, { get: (o, k) => (k in o || typeof k === 'symbol' ? o[k] : evil(k)) });

// Eklenti sayfasını sahte bir belgede gerçekten çalıştırır. html: HTML olarak, text: düz metin olarak yazılan her şey.
// webrtc: tarayıcıda yürürlükteki WebRTC ayarı (izin verilmiş); firefox: sayfa Firefox'ta açılır.
let pages = 0;
async function runPage(t, file, { stored = {}, answers = [], webrtc, firefox = false }) {
  const [html, text, els, listeners] = [[], [], new Map(), []];
  const find = (sel) => els.get(sel) || els.set(sel, element()).get(sel);
  function element() {
    const on = {};
    const own = {
      then: undefined, children: [], dataset: {}, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollTop: 0, scrollLeft: 0, scrollHeight: 0, scrollWidth: 0, clientHeight: 0, clientWidth: 0, childElementCount: 0, getBoundingClientRect: () => ({ width: 100 }),
      elements: new Proxy({}, { get: (_, k) => find('alan ' + String(k)) }), querySelector: find, closest: find, querySelectorAll: () => [],
      addEventListener: (type, f) => (on[type] ||= []).push(f),
      click: () => on.click.forEach((f) => f({ target: element(), preventDefault() {}, stopPropagation() {} })),
    };
    // Tanınmayan üye bir şey yapmayan işlevdir; insertAdjacentHTML gibi HTML alan bir işlevin aldığı metin de kaydedilir.
    return new Proxy(own, {
      get: (o, k) => (k in o ? o[k] : (...args) => void (/html/i.test(String(k)) && html.push(...args.map(String)))),
      set: (o, k, v) => ((/html$/i.test(String(k)) ? html : text).push(String(v)), (o[k] = v), true),
    });
  }
  const fakes = {
    document: Object.assign(element(), { body: element(), documentElement: element(), createElement: element, getElementById: (id) => find('#' + id) }),
    window: element(),
    location: { hash: '', reload: () => assert.fail('sayfa yeniden yüklendi') },
    localStorage: { getItem: (k) => stored[k] ?? null, setItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    ResizeObserver: class { observe() {} },
    requestAnimationFrame: (f) => void f(),
    cancelAnimationFrame() {},
    // Tek bir STUN adayı bildirir: adresi uzaktaki sunucunun yanıtıdır.
    RTCPeerConnection: class {
      createDataChannel() {}
      createOffer() {}
      setLocalDescription() {
        for (const candidate of [{ candidate: `candidate:1 1 udp 1 ${evil('stun')} 9 typ srflx` }, null]) this.onicecandidate({ candidate });
      }
      close() {}
    },
    chrome: {
      runtime: {
        connect: () => ({ onMessage: { addListener: (f) => listeners.push(f) }, onDisconnect: { addListener() {} }, disconnect() {} }),
        sendMessage: async () => answers.shift(),
        getManifest: () => ({ version: '1.0.0' }),
      },
      storage: { local: { get: async () => ({}) } },
      commands: { getAll: async () => [{ name: 'toggle-proxy', shortcut: evil('kısayol') }] },
      ...(webrtc && { privacy: { network: { webRTCIPHandlingPolicy: { get: async () => ({ value: webrtc }) } } } }),
    },
    ...(firefox && { browser: { runtime: { getBrowserInfo: async () => ({}) } } }),
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const [k, value] of Object.entries(fakes)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
    t.after(() => (old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]));
  }
  t.after(() => setLang('en'));
  await import(`../extension/${file}?psmock=${7000 + ++pages}`);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  return { html, text, tell: (msg) => (listeners.forEach((f) => f(msg)), settled()), click: (sel) => (find(sel).click(), settled()) };
}

// Arka planın sayfalara gönderdiği durum: her tür satır, kaynak, kayıt satırı ve senkron durumu bir kez geçer.
function evilState() {
  const site = `https://"'&site.example/${evil('yol')}`; // kısa adı da özel karakterlerden oluşur
  const row = (n, o) => evilRecord({ id: evil('id' + n), checking: false, fav: true, mine: true, user: '', needsAuth: false, status: 'alive', ssl: true, sites: { [site]: evilRecord({ ok: n === 1 }) }, ...o });
  const source = (n, o) => evilRecord({ id: evil('kaynak' + n), custom: true, mine: false, enabled: true, feeds: ['http', evil('tür')].map((type) => ({ type, url: `https://"'&home.example/${evil('liste')}` })), types: null, error: '', ...o });
  return {
    proxies: [row(1), row(2, { ssl: false, error: '' }), row(3, { status: 'dead' }), row(4, { status: evil('durum') }), row(5, { source: evil('kaynak1') }), row(6, { needsAuth: true })],
    settings: { ...DEFAULT_SETTINGS, lang: 'auto', siteTest: true, sites: [site] },
    sources: [source(1), source(2, { mine: true, error: evil('kaynakHatası') })],
    logs: [evilRecord({ t: 1, key: '' }), evilRecord({ t: 1, key: 'log.dlFail', params: evilRecord({}) })],
    active: { enabled: true, id: evil('id1'), failed: null, since: 1 },
    sync: { chrome: evilRecord({ enabled: true, available: true, error: evil('senkronHatası') }), drive: evilRecord({ available: true, connected: true, configured: true, error: null }) },
    connecting: null, job: null, control: '', realIp: evil('gerçekIp'),
  };
}
// Ardından gelen güncelleme: yeni kayıt satırları, süren bağlanma.
const evilPatch = () => ({ ...evilState(), type: 'patch', removed: [], connecting: evil('id2') });

for (const [file, stored, fields, use] of [
  ['manager.js', {}, ['host', 'type', 'city', 'error', 'source', 'name', 'msg', 'email', 'ip', 'ipHatası'], async (page) => {
    await page.click('#btnLog');
    await page.tell(evilPatch());
    await page.click('#btnMyIp');
    await page.click('#leakAgain');
  }],
  ['popup.js', { popupTab: 'fav' }, ['host', 'type', 'city', 'error'], (page) => page.tell(evilPatch())],
]) {
  test(`K6: listeden, senkrondan ya da bir sunucudan gelen metin sayfaya HTML olarak giremez (${file})`, async (t) => {
    const answers = [{ ok: true, data: evilRecord({ countryCode: 'DE' }) }, { ok: false, error: evil('ipHatası') }]; // iki IP sorgusunun yanıtı
    const page = await runPage(t, file, { stored, answers });
    await page.tell({ type: 'full', state: evilState() });
    await use(page);
    const raw = page.html.flatMap((h) => h.match(/.{0,60}(?:<"|"'|'&|&>).{0,20}/g) || []);
    assert.deepEqual(raw, [], file + ': HTML olarak kaçışlanmadan yazılan veri; esc(), num() ya da flag() kullanın');
    // Deneme boşa çalışmadı: bu alanlar sayfada gerçekten göründü.
    const shown = [...page.text, ...page.html].join('\n').replaceAll('&lt;&quot;&#39;&amp;&gt;', MARKUP).toLowerCase();
    assert.deepEqual(fields.filter((f) => !shown.includes(evil(f).toLowerCase())), [], file + ': sayfada görünmeyen alan');
  });
}

for (const [webrtc, firefox, shut] of [['disable_non_proxied_udp', false, true], ['proxy_only', true, true], ['disable_non_proxied_udp', true, false], ['default', false, false]])
  test(`K168: "IP'mi göster" korumanın açık olduğunu yalnızca WebRTC gerçekten kapalıysa söyler (${firefox ? 'Firefox' : 'Chrome'}: ${webrtc})`, async (t) => {
    const page = await runPage(t, 'manager.js', { answers: [{ ok: true, data: evilRecord({ countryCode: 'DE' }) }], webrtc, firefox });
    await page.tell({ type: 'full', state: evilState() });
    await page.click('#btnMyIp');
    const shown = (key) => page.html.some((h) => ['en', 'tr'].some((l) => h.includes(esc(MESSAGES[l][key].split('{')[0]))));
    assert.deepEqual([shown('leak.webrtcProtected'), shown('leak.webrtcLeak')], [shut, !shut]);
  });
