// Çeviri ve kaynak yapısı testleri: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { MESSAGES } from '../extension/lib/messages.js';
import { t, has, setLang, errorText, num } from '../extension/lib/i18n.js';
import { DEFAULT_SOURCES, sourceTypes, enabledTypes, sourceHome } from '../extension/lib/sources.js';
import { esc, flag, countryName, failText, typeName, createStore } from '../extension/lib/ui.js';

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

// Servis çalışanı yeniden başlayınca sayfa 500 ms sonra yeniden bağlanır. 10 saniyelik yoklama o 500 ms'nin içine
// düşerse eskiden ikinci bir canlı bağlantı açılıyor, sonraki her güncelleme iki kez uygulanıyordu.
test('createStore: yeniden bağlanmada tek canlı bağlantı kalır, bırakılan bağlantının mesajı uygulanmaz', (t) => {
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
  const store = createStore(() => {});
  const live = () => ports.filter((p) => p.live);
  const kill = (p) => {
    p.live = false;
    for (const f of p.onDisc) f();
  };
  const patch = () => ({ type: 'patch', proxies: [], removed: [], logs: [{ t: 1, level: 'info', key: 'log.disabled' }], job: null, active: {}, connecting: null, realIp: null, sync: {} });
  const deliver = (p) => p.onMsg.forEach((f) => f(patch()));

  t.mock.timers.tick(9800);
  kill(ports[0]); // çalışan durdu: 500 ms sonra yeniden bağlanılacak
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
  kill(ports[1]);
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
