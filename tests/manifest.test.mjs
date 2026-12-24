// Manifest ve yayın hattı kuralları: K6, K37, K38 ve izin listesi (bkz. docs/SECURITY.md). Kırılan testi değil kodu düzeltin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, readdirSync } from 'node:fs';
import { firefoxManifest, operaManifest } from '../tools/build-zip.mjs';

const at = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(at(p), 'utf8').replace(/\r\n/g, '\n');
const src = JSON.parse(read('../extension/manifest.json'));

// ---------------------------------------------------------------- sayfa politikası (CSP)

// "ad kaynak kaynak; …" → { ad: [kaynaklar] }
const parseCsp = (policy) =>
  Object.fromEntries(policy.split(';').map((d) => d.trim().split(/\s+/)).filter(([name]) => name).map(([name, ...sources]) => [name.toLowerCase(), sources]));

test('K6: sayfa politikası (MV3): betik yalnızca paketten; eval, satır içi betik ve uzak kaynak yok', () => {
  const policy = src.content_security_policy?.extension_pages;
  assert.equal(typeof policy, 'string', 'manifest.json: content_security_policy.extension_pages yok');
  const csp = parseCsp(policy);
  const expected = {
    'script-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    'frame-src': ["'none'"],
    'img-src': ["'self'", 'data:'],
    'font-src': ["'self'"],
    // Stil dosyaları yalnızca paketten; satır içi yalnızca style="" özniteliği (satır konumu ve çubuk genişliği için).
    // Sızan bir <style> öğesi uygulanmaz.
    'style-src': ["'self'"],
    'style-src-attr': ["'unsafe-inline'"],
  };
  for (const [name, sources] of Object.entries(expected)) assert.deepEqual(csp[name], sources, name);
  assert.ok(!/unsafe-eval/i.test(policy), "'unsafe-eval' (ve 'wasm-unsafe-eval') eklenmemeli");
  // Sonradan eklenen bir yönerge de (ör. script-src-elem https://…) politikayı gevşetemesin: paket dışı kaynak yok,
  // 'unsafe-inline' yalnızca stil özniteliğinde (style-src-attr), data: yalnızca resimde.
  for (const [name, sources] of Object.entries(csp)) {
    for (const s of sources) {
      const ok = s === "'self'" || s === "'none'" || (name === 'style-src-attr' && s === "'unsafe-inline'") || (name === 'img-src' && s === 'data:');
      assert.ok(ok, `${name} ${s}: izin verilmeyen kaynak`);
    }
  }
  // default-src ve connect-src bilerek yok: servis çalışanı aynı politikayla çalışır ve liste sitelerine, test
  // adreslerine, kullanıcının eklediği her adrese fetch atabilmelidir. İkisinden biri eklenirse indirme ve test durur.
  assert.equal(csp['default-src'], undefined, 'default-src eklenmemeli (fetch kısıtlanır)');
  assert.equal(csp['connect-src'], undefined, 'connect-src eklenmemeli (fetch kısıtlanır)');
});

test('K6: Firefox (MV2) ve Opera paketleri aynı politikayı taşır', () => {
  // MV2'de politika nesne değil düz metindir.
  assert.equal(firefoxManifest(src).content_security_policy, src.content_security_policy.extension_pages);
  assert.deepEqual(operaManifest(src).content_security_policy, src.content_security_policy);
});

// Politika satır içi betiği ve olay özniteliklerini sessizce engeller (sayfa açılır ama düğme çalışmaz);
// böyle bir kod eklenirse tarayıcıda fark edilmeden önce burada yakalanır.
test('K6: eklenti sayfaları politikaya uyar: satır içi betik, olay özniteliği, çerçeve ve uzak kaynak yok', () => {
  const dir = at('../extension/');
  const pages = readdirSync(dir).filter((f) => f.endsWith('.html'));
  assert.ok(pages.includes('manager.html') && pages.includes('popup.html'));
  for (const f of pages) {
    const html = read(`../extension/${f}`).replace(/<!--[\s\S]*?-->/g, '');
    for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(attrs, /\ssrc="[^"]+"/, `${f}: satır içi betik (script-src 'self' engeller)`);
      assert.equal(body.trim(), '', `${f}: satır içi betik (script-src 'self' engeller)`);
    }
    assert.ok(!/<[a-z][^<>]*\son[a-z]+\s*=/i.test(html), `${f}: olay özniteliği (onclick=…) engellenir; addEventListener kullanın`);
    assert.ok(!/<(?:iframe|frame|object|embed|base)\b/i.test(html), `${f}: çerçeve, nesne ya da <base> politikayla engellenir`);
    // Sayfalar yalnızca paketteki dosyaları yükler (politikanın izin verdiği tek istisna: data: resimler).
    for (const [tag, name] of html.matchAll(/<(script|link|img|audio|video|source|track)\b[^>]*>/gi)) {
      const url = /\s(?:src|href)\s*=\s*["']?\s*([^"'\s>]*)/i.exec(tag)?.[1] || '';
      const outside = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url) && !(name.toLowerCase() === 'img' && /^data:/i.test(url));
      assert.ok(!outside, `${f}: paket dışı kaynak: ${tag}`);
    }
  }
  // Betiklerin innerHTML ile ürettiği HTML için de aynı kural.
  const scripts = [...readdirSync(dir).filter((f) => f.endsWith('.js')), ...readdirSync(at('../extension/lib/')).map((f) => `lib/${f}`)];
  for (const f of scripts) {
    const m = /<[a-z][a-z0-9-]*(?=\s)[^<>\n]*\son[a-z]+\s*=\s*["'\\$]/i.exec(read(`../extension/${f}`));
    assert.equal(m, null, `${f}: üretilen HTML'de olay özniteliği (${m?.[0]}) engellenir; addEventListener kullanın`);
  }
});

// ---------------------------------------------------------------- izinler

// Listeler bugünkü hâliyle sabitlenir: yeni bir izin kullanıcıya yeni bir uyarı, mağazalara yeni bir inceleme
// demektir ve bilinçli bir karar olmalıdır (gerekçesi store/LISTING.md → İzin gerekçeleri'ne yazılır).
test('İzin listeleri değişmedi (Chrome/Edge/Opera ve Firefox)', () => {
  assert.deepEqual(src.permissions, ['proxy', 'storage', 'unlimitedStorage', 'alarms', 'webRequest', 'webRequestAuthProvider', 'declarativeNetRequestWithHostAccess', 'identity']);
  assert.deepEqual(src.optional_permissions, ['privacy']);
  assert.deepEqual(src.host_permissions, ['<all_urls>']);
  const op = operaManifest(src);
  assert.deepEqual([op.permissions, op.optional_permissions, op.host_permissions], [src.permissions, src.optional_permissions, src.host_permissions]);
  const ff = firefoxManifest(src);
  assert.deepEqual(ff.permissions, ['proxy', 'storage', 'unlimitedStorage', 'alarms', 'webRequest', 'webRequestBlocking', 'identity', '<all_urls>']);
  assert.deepEqual(ff.optional_permissions, ['privacy']);
  assert.deepEqual(ff.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'], optional: ['authenticationInfo'] });
  // Eklenti web sayfalarına betik sokmaz, dosyalarını sayfalara açmaz ve sayfalardan ileti kabul etmez.
  for (const m of [src, ff]) {
    for (const key of ['content_scripts', 'web_accessible_resources', 'externally_connectable', 'optional_host_permissions']) assert.equal(m[key], undefined, key);
  }
});

// ---------------------------------------------------------------- GitHub iş akışları
// Bağımlılıksız, girintiye dayalı küçük bir okuyucu (iş akışları 2 boşlukla girintilidir).

const workflow = (f) => read(`../.github/workflows/${f}`).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

// "anahtar:" satırının altındaki, ondan daha içeride kalan satırlar.
function block(yml, key, pad = '') {
  const m = new RegExp(`^${pad}${key}:[^\\n]*\\n((?:${pad} +[^\\n]*(?:\\n|$)| *\\n)*)`, 'm').exec(yml);
  return m ? m[1] : '';
}

const pairs = (text) => Object.fromEntries([...text.matchAll(/^ *([\w-]+): *([^\s#]+)/gm)].map((m) => [m[1], m[2]]));

function jobsOf(yml) {
  const out = {};
  let cur = null;
  for (const line of block(yml, 'jobs').split('\n')) {
    const m = /^ {2}([\w-]+):\s*$/.exec(line);
    if (m) out[(cur = m[1])] = '';
    else if (cur) out[cur] += line + '\n';
  }
  return out;
}

// İşin adımlardan önceki kısmı (if, env, permissions…) ve adımları.
const headOf = (job) => job.split(/^(?= {6}- )/m)[0];
const stepsOf = (job) => job.split(/^(?= {6}- )/m).slice(1);

// Adımın kabuk betiği: "run: komut" ya da "run: |" bloğu.
function runOf(step) {
  const lines = step.split('\n');
  const i = lines.findIndex((l) => /^\s*(?:- )?run:/.test(l));
  if (i < 0) return '';
  const [, pad, rest] = /^(\s*(?:- )?)run:\s*(.*)$/.exec(lines[i]);
  if (!/^[|>]/.test(rest)) return rest;
  const out = [];
  for (const l of lines.slice(i + 1)) {
    if (l.trim() && l.search(/\S/) <= pad.length) break;
    out.push(l);
  }
  return out.join('\n');
}

const count = (text, re) => (text.match(re) || []).length;

test('K37: iş akışları: belirteç varsayılan olarak salt okunur, yazma izni yalnızca gereken işte', () => {
  const writes = {};
  for (const f of ['ci.yml', 'release.yml']) {
    const yml = workflow(f);
    assert.deepEqual(pairs(block(yml, 'permissions')), { contents: 'read' }, `${f}: üst düzey permissions`);
    assert.ok(!/write-all/.test(yml), `${f}: write-all`);
    writes[f] = Object.entries(jobsOf(yml)).flatMap(([name, job]) =>
      Object.entries(pairs(block(headOf(job), 'permissions', '    ')))
        .filter(([, level]) => level !== 'read' && level !== 'none')
        .map(([scope, level]) => `${name}: ${scope} ${level}`),
    );
  }
  // release: etiket ve GitHub Release oluşturur; opera: hatırlatma issue'su açar. Başka hiçbir iş yazamaz.
  assert.deepEqual(writes, { 'ci.yml': [], 'release.yml': ['release: contents write', 'opera: issues write'] });
});

test('K37: iş akışları: mağaza gizli değerleri yalnızca tools/publish.mjs adımına verilir', () => {
  assert.equal(count(workflow('ci.yml'), /secrets\./g), 0, 'ci.yml gizli değer kullanmamalı (çatallardan gelen PR kodu çalışır)');
  const yml = workflow('release.yml');
  let seen = 0;
  for (const [name, job] of Object.entries(jobsOf(yml))) {
    // İş düzeyindeki env'i aynı işteki her adım ve her eylem (actions/checkout…) görür.
    assert.equal(count(headOf(job), /secrets\./g), 0, `${name}: gizli değer iş düzeyinde tanımlanmamalı`);
    for (const step of stepsOf(job)) {
      const n = count(step, /secrets\./g);
      if (!n) continue;
      seen += n;
      assert.ok(!/^\s*(?:- )?uses:/m.test(step), `${name}: gizli değer bir eyleme verilmemeli`);
      // Tek komut: publish.mjs ve bağımsız değişkenleri (başka komut, boru ya da $(…) yok).
      assert.match(runOf(step), /^node tools\/publish\.mjs (?:chrome|edge|firefox)(?: [\w"$.\/-]+)+$/, `${name}: gizli değer yalnızca publish.mjs adımında olmalı`);
    }
  }
  assert.ok(seen > 0);
  assert.equal(seen, count(yml, /secrets\./g), 'gizli değer bir adımın dışında kullanılıyor');
});

test('K37: iş akışları: betik metnine ${{ … }} gömülmez, değerler ortam değişkeniyle verilir', () => {
  for (const f of ['ci.yml', 'release.yml']) {
    const yml = workflow(f);
    const scripts = Object.values(jobsOf(yml)).flatMap(stepsOf).map(runOf).filter(Boolean);
    assert.ok(scripts.length > 0, f);
    for (const s of scripts) assert.ok(!s.includes('${{'), `${f}: ${s.trim().split('\n').find((l) => l.includes('${{'))}`);
    // Okuyucu bütün betikleri gördü mü? Dosyadaki "run:" sayısı bulunan betik sayısına eşit olmalı.
    assert.equal(count(yml, /^\s*(?:- )?run:/gm), scripts.length, `${f}: okunamayan run adımı var`);
  }
});

test('K37: iş akışları: yayın işleri yalnızca main dalında çalışır', () => {
  const jobs = jobsOf(workflow('release.yml'));
  for (const name of ['release', 'chrome', 'edge', 'firefox', 'opera']) assert.ok(jobs[name], `${name} işi yok`);
  // Yalnızca test her dalda çalışır. Elle çalıştırmada (workflow_dispatch) başka bir dal seçilirse o dalın kodu
  // yayınlanmasın, anahtar sınaması da mağaza anahtarlarını o dalın koduna vermesin.
  for (const [name, job] of Object.entries(jobs)) {
    if (name === 'test') continue;
    const cond = /^ {4}if: *(.*)$/m.exec(headOf(job))?.[1] || '';
    assert.ok(cond.includes("github.ref == 'refs/heads/main'"), `${name}: if koşulunda github.ref == 'refs/heads/main' yok (${cond || 'koşul yok'})`);
  }
});

test('iş akışları: testler ve mutasyon denetimi her gönderimde çalışır; yayın bunları bekler', () => {
  assert.match(workflow('ci.yml'), /^on:\n {2}push:\n {4}branches-ignore: \[main\]\n {2}pull_request:$/m);
  assert.match(workflow('release.yml'), /^on:\n {2}push:\n {4}branches: \[main\]$/m);
  for (const f of ['ci.yml', 'release.yml']) {
    const job = jobsOf(workflow(f)).test;
    assert.ok(job, `${f}: test işi yok`);
    // Koşula bağlanan ya da hatası yok sayılan bir adım denetimi sessizce kapatır.
    assert.ok(!/^\s*(?:- )?(?:if|continue-on-error):/m.test(job), `${f}: test işi koşulsuz olmalı, hatası yok sayılmamalı`);
    const runs = stepsOf(job).map(runOf);
    for (const cmd of ['npm test', 'npm run mutants']) assert.ok(runs.includes(cmd), `${f}: "${cmd}" adımı yok`);
  }
  const jobs = jobsOf(workflow('release.yml'));
  assert.match(headOf(jobs.release), /^ {4}needs: test$/m, 'release işi test işini beklemeli');
  for (const name of ['chrome', 'edge', 'firefox', 'opera']) assert.match(headOf(jobs[name]), /^ {4}needs: release$/m, `${name} işi release işini beklemeli`);
});

// ---------------------------------------------------------------- Chrome Web Store yükleme yoklaması

// tools/publish.mjs içe aktarılmaz (içe aktarılınca çalışır): chrome(), check() ve chromeAuth() kaynak metni ayrı bir
// bağlamda sahte fetch ile denenir. statuses: fetchStatus'un sırayla döndürdüğü durumlar (sonuncusu yinelenir).
async function publishChrome(uploadState, statuses = []) {
  const source = read('../tools/publish.mjs');
  const fn = (name) => {
    const m = new RegExp(`^async function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm').exec(source);
    assert.ok(m, `tools/publish.mjs: ${name}() bulunamadı (işlev yeniden adlandırıldıysa bu testi de güncelleyin)`);
    return m[0];
  };
  const calls = [];
  const queue = [...statuses];
  const item = { name: 'publishers/p/items/e', itemId: 'e' };
  const ctx = vm.createContext({
    env: { CWS_CLIENT_ID: 'x', CWS_CLIENT_SECRET: 'x', CWS_REFRESH_TOKEN: 'x', CWS_PUBLISHER_ID: 'p', CWS_EXTENSION_ID: 'e' },
    CWS_VARS: [],
    missing: () => [],
    sleep: async () => {},
    console: { log() {} },
    URLSearchParams,
    fetch: async (url) => {
      url = String(url);
      const kind = url.includes('oauth2.googleapis.com/token') ? 'token' : url.endsWith(':upload') ? 'upload' : url.endsWith(':fetchStatus') ? 'status' : url.endsWith(':publish') ? 'publish' : url;
      calls.push(kind);
      const body = {
        token: () => ({ access_token: 't' }),
        upload: () => ({ ...item, uploadState }),
        // Gerçek fetchStatus yanıtında uploadState alanı yoktur.
        status: () => ({ ...item, lastAsyncUploadState: queue.length > 1 ? queue.shift() : queue[0] }),
        publish: () => ({ ...item, state: 'PENDING_REVIEW' }),
      }[kind];
      if (!body) throw new Error('beklenmeyen istek: ' + url);
      return { ok: true, status: 200, text: async () => JSON.stringify(body()) };
    },
  });
  const chrome = vm.runInContext(`${fn('check')}${fn('chromeAuth')}${fn('chrome')}chrome`, ctx);
  const error = await chrome('zip').then(() => null, (e) => String(e?.message || e));
  return { calls, error };
}

test('K38: Chrome yüklemesi: paket işlenirken beklenir, yayın isteği yalnızca yükleme tamamlanınca gönderilir', async () => {
  const r = await publishChrome('IN_PROGRESS', ['IN_PROGRESS', 'IN_PROGRESS', 'SUCCEEDED']);
  assert.deepEqual(r, { calls: ['token', 'upload', 'status', 'status', 'status', 'publish'], error: null });
  // Hemen biten yüklemede yoklama yapılmaz.
  assert.deepEqual(await publishChrome('SUCCEEDED'), { calls: ['token', 'upload', 'publish'], error: null });
});

test('K38: Chrome yüklemesi: başarısız, kaydı bulunamayan, bitmeyen ya da durumu bilinmeyen yükleme yayınlanmaz', async () => {
  for (const [uploadState, statuses, polls] of [
    ['IN_PROGRESS', ['FAILED'], 1],
    ['IN_PROGRESS', ['IN_PROGRESS', 'NOT_FOUND'], 2],
    ['IN_PROGRESS', ['IN_PROGRESS'], 30], // zaman aşımı
    ['IN_PROGRESS', [null], 1], // alan hiç gelmedi
    ['FAILED', [], 0],
    [null, [], 0],
  ]) {
    const r = await publishChrome(uploadState, statuses);
    const what = `${uploadState} → ${statuses.join(', ')}`;
    assert.deepEqual(r.calls, ['token', 'upload', ...Array(polls).fill('status')], what);
    assert.match(String(r.error), /^Chrome yüklemesi/, what);
  }
});

// ---------------------------------------------------------------- K37: yayından önceki denetimler kapatılamaz, atlanamaz

// Bir iş akışının çiğnediği kurallar (docs/SECURITY.md, P1-P3).
function brokenRules(yml) {
  const steps = Object.values(jobsOf(yml)).flatMap(stepsOf);
  const scripts = steps.map(runOf).filter(Boolean);
  const events = [...block(yml, 'on').matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
  const publishing = steps.filter((s) => /^node tools\/publish\.mjs [\w"$.\/ -]+$/.test(runOf(s))).join('');
  const rules = {
    // Diğer olaylar (pull_request_target, workflow_run, issue_comment…) yabancı kodu gizli değerlerle ve yazma izniyle çalıştırır.
    tetikleyici: events.length > 0 && events.every((e) => ['push', 'pull_request', 'workflow_dispatch'].includes(e)),
    izin: /^permissions:\n {2}contents: read\n(?! )/m.test(yml) && !/write-all/.test(yml),
    'gizli değer': count(yml, /\bsecrets\b/g) === count(publishing, /\bsecrets\b/g),
    betik: scripts.length > 0 && scripts.length === count(yml, /^\s*(?:- )?run:/gm) && !scripts.some((s) => s.includes('${{')),
  };
  return Object.keys(rules).filter((name) => !rules[name]);
}

test('K37: iş akışları: klasörde yalnızca bilinen dosyalar vardır, kurallar klasördeki her dosyada geçerlidir', () => {
  const files = readdirSync(at('../.github/workflows/')).sort();
  assert.deepEqual(files, ['ci.yml', 'release.yml'], 'yeni iş akışı bilinçli bir karardır: kendi izinleri ve tetikleyicisiyle gelir');
  for (const f of files) assert.deepEqual(brokenRules(workflow(f)), [], f);
  // Denetleyen işlev, bütün kuralları çiğneyen bir dosyada hepsini bulur.
  const nightly = ['on:', '  pull_request_target:', 'permissions: write-all', 'jobs:', '  check:', '    env:', '      KEY: ${{ secrets.AMO_JWT_SECRET }}', '    steps:', '      - run: npm test && echo "${{ github.event.pull_request.title }}"', ''];
  assert.deepEqual(brokenRules(nightly.join('\n')), ['tetikleyici', 'izin', 'gizli değer', 'betik']);
});

test('K37: iş akışları: her gönderim ve her PR denetlenir (tetikleyicilerde yol, etiket ya da başka bir süzgeç yoktur)', () => {
  const on = (f) => block(workflow(f), 'on').replace(/^ *description:.*\n/gm, '').trimEnd();
  assert.equal(on('ci.yml'), '  push:\n    branches-ignore: [main]\n  pull_request:');
  assert.equal(on('release.yml'), '  push:\n    branches: [main]\n  workflow_dispatch:\n    inputs:\n      check_only:\n        type: boolean\n        default: false');
});

// release.yml'nin bir çalıştırmada koşan işleri, GitHub'ın kurallarıyla: beklenen iş başarısızsa ya da koşmadıysa bekleyen
// de koşmaz; koşulda durum işlevi (always()…) varsa bu kural kalkar. isNew: sürümün etiketi yok; fails: başarısız olan iş.
function releaseJobs({ ref = 'refs/heads/main', check_only = false, isNew = true, fails } = {}) {
  const jobs = jobsOf(workflow('release.yml'));
  const results = {};
  const result = (name) => {
    if (results[name]) return results[name];
    const key = (k) => new RegExp(`^ {4}${k}: *(.*)$`, 'm').exec(headOf(jobs[name]))?.[1] || '';
    const needs = Object.fromEntries(key('needs').split(/[\s,[\]]+/).filter(Boolean).map((n) => [n, { result: result(n), outputs: { new: String(isNew) } }]));
    const waited = Object.values(needs).map((n) => n.result);
    const status = { always: () => true, cancelled: () => false, failure: () => waited.includes('failure'), success: () => waited.every((r) => r === 'success') };
    const cond = key('if').replace(/^\$\{\{(.*)\}\}$/, '$1') || 'true';
    const runs = vm.runInNewContext(cond, { ...status, needs, github: { ref }, inputs: { check_only } }) && (/\b(always|cancelled|failure|success)\(/.test(cond) || status.success());
    return (results[name] = !runs ? 'skipped' : name === fails ? 'failure' : 'success');
  };
  return Object.keys(jobs).filter((name) => result(name) !== 'skipped').sort();
}

test('K37: iş akışları: yayın ve mağaza anahtarları yalnızca main dalında, testler geçince ve sürüm yeniyse kullanılır', () => {
  const stores = ['chrome', 'edge', 'firefox', 'opera'];
  assert.deepEqual(releaseJobs(), [...stores, 'release', 'test']);
  assert.deepEqual(releaseJobs({ fails: 'test' }), ['test']);
  assert.deepEqual(releaseJobs({ fails: 'release' }), ['release', 'test']);
  assert.deepEqual(releaseJobs({ isNew: false }), ['release', 'test']);
  assert.deepEqual(releaseJobs({ check_only: true }), ['check-credentials', 'test']);
  // "Run workflow" ile seçilen başka dal ya da etiket: o kodun publish.mjs'i anahtarları göremez.
  for (const ref of ['refs/heads/deneme', 'refs/tags/v9.9.9']) for (const check_only of [false, true]) assert.deepEqual(releaseJobs({ ref, check_only }), ['test'], ref);
});

test('K37: npm test ve npm run mutants denetimin kendisidir: sonucunu yutan ya da onu daraltan bir ek yoktur', () => {
  const { scripts } = JSON.parse(read('../package.json'));
  assert.equal(scripts.mutants, 'node tests/mutants.mjs');
  assert.match(scripts.test, /^node --test(?: tests\/[\w-]+\.test\.mjs)+$/);
});

test('K37: mutasyon denetimi yakalanmayan ya da yeri bulunamayan bir mutantta ve zaten kırık bir testte başarısız biter', async (t) => {
  const [{ spawn }, fs, { tmpdir }, path, { MUTANTS }] = await Promise.all(['node:child_process', 'node:fs', 'node:os', 'node:path', './mutants.mjs'].map((m) => import(m)));
  // Gerçek denetçi, tek satırı için kurulan küçük bir projede çalışır (adı başka bir satırın adında geçmeyen ilk satır).
  const [name, file, from, , testFile, expect] = MUTANTS.find(([n, f]) => f.startsWith('extension/') && MUTANTS.filter((m) => m[0].includes(n)).length === 1);
  const root = fs.mkdtempSync(path.join(tmpdir(), 'proxyscout-runner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // yoksa içteki node --test hiçbir test çalıştırmaz
  const exitCode = (label, source, fails) => {
    const put = (f, text) => (fs.mkdirSync(path.dirname(path.join(root, label, f)), { recursive: true }), fs.writeFileSync(path.join(root, label, f), text));
    for (const d of ['tools', 'docs', '.github']) put(d + '/x', '');
    put('package.json', '{ "type": "module" }');
    put('tests/mutants.mjs', read('./mutants.mjs'));
    put(file, source);
    put(testFile, `import { test } from 'node:test';\nimport { readFileSync } from 'node:fs';\ntest(${JSON.stringify(expect + ' (örnek)')}, () => {\n  const code = readFileSync(${JSON.stringify(file)}, 'utf8');\n  if (${fails}) throw new Error('kırıldı');\n});\n`);
    return new Promise((done) => spawn(process.execPath, ['tests/mutants.mjs', name], { cwd: path.join(root, label), env, stdio: 'ignore' }).on('close', done));
  };
  const codes = await Promise.all([
    exitCode('caught', from, `code !== ${JSON.stringify(from)}`),
    exitCode('survived', from, 'false'),
    exitCode('stale', 'başka kod', 'false'),
    exitCode('broken', from, 'true'),
  ]);
  assert.deepEqual(codes, [0, 1, 1, 1]);
});
