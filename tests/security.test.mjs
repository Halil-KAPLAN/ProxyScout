// docs/SECURITY.md ile testlerin birbirini tutması: gösterilen her koruma testi vardır, her K testi belgededir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { MUTANTS } from './mutants.mjs';

const at = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(at(p), 'utf8').replace(/\r\n/g, '\n');
const doc = read('../docs/SECURITY.md');
const testFiles = readdirSync(at('./')).filter((f) => f.endsWith('.test.mjs')).sort();
const ALIAS = { bg: 'background.test.mjs', pac: 'pac.test.mjs' };

// Dosyadaki test adları (döngü içinde tanımlananlar dahil) ve K önekleri ("K14", "K4/K16").
const namesOf = (file) => [...read(`./${file}`).matchAll(/^\s*test\(\s*(['"`])((?:\\.|(?!\1).)*)/gm)].map((m) => m[2].replace(/\\(.)/g, '$1'));
const prefixesOf = (file) => namesOf(file).map((n) => /^(K\d+(?:\/K\d+)*):/.exec(n)?.[1]).filter(Boolean);

test('SECURITY.md: gösterilen her koruma testi vardır (silinen ya da adı değişen test fark edilir)', () => {
  const refs = [...doc.matchAll(/`(bg|pac|tests\/[\w.-]+\.test\.mjs)`((?:[ ,]*(?:and )?K\d+(?:\/K\d+)*)+)/g)];
  assert.ok(refs.length >= 60, `belgede yalnızca ${refs.length} gönderme bulundu (biçim mi değişti?)`);
  for (const [, where, list] of refs) {
    const file = ALIAS[where] || where.replace(/^tests\//, '');
    const have = new Set(prefixesOf(file));
    for (const k of list.match(/K\d+(?:\/K\d+)*/g)) assert.ok(have.has(k), `tests/${file}: adı "${k}:" ile başlayan test yok`);
  }
  for (const [, p] of doc.matchAll(/`(tests\/[\w./-]+\.mjs)`/g)) assert.ok(existsSync(at(`../${p}`)), `${p} yok`);
  // Adıyla anılan testler: ("süre doğrusaldır…") gibi.
  const names = testFiles.flatMap(namesOf);
  const quoted = [...doc.matchAll(/\("([^"…]+)…"\)/g)].map((m) => m[1].replace(/\s+/g, ' '));
  assert.ok(quoted.length >= 5, 'adıyla anılan test göndermeleri bulunamadı');
  for (const q of quoted) assert.ok(names.some((n) => n.startsWith(q)), `adı "${q}" ile başlayan test yok`);
});

test('SECURITY.md: bulgu tablosu kesintisizdir ve her K testi tabloda bir bulguya karşılık gelir', () => {
  const rows = [...doc.matchAll(/^\| K(\d+) \| .+ \| (.+) \|$/gm)].map((m) => ({ n: +m[1], guard: m[2] }));
  assert.ok(rows.length >= 53);
  assert.deepEqual(rows.map((r) => r.n), rows.map((_, i) => i + 1));
  for (const r of rows) assert.ok(/manual|`/.test(r.guard), `K${r.n}: koruma sütunu boş`);
  const known = new Set(rows.map((r) => r.n));
  for (const f of testFiles) {
    for (const k of prefixesOf(f).flatMap((p) => p.split('/'))) assert.ok(known.has(+k.slice(1)), `tests/${f}: ${k} bulgu tablosunda yok`);
  }
});

test('mutants.mjs: her satırın geri aldığı kod yerinde durur ve onu yakalayacak test vardır (koruma sessizce düşmez)', () => {
  const seen = new Set();
  assert.ok(MUTANTS.length >= 116);
  for (const [name, file, from, to, testFile, expect] of MUTANTS) {
    assert.ok(!seen.has(name), `${name}: ad iki kez kullanılmış`);
    seen.add(name);
    assert.notEqual(from, to, name);
    const hits = read(`../${file}`).split(from).length - 1;
    assert.equal(hits, 1, `${name}: geri alınan metin ${file} içinde ${hits} kez geçiyor (tam bir kez geçmeli); satırı yeni koda göre güncelleyin`);
    const guards = namesOf(testFile.replace(/^tests\//, '')).filter((n) => n.startsWith(expect) && !/\d/.test(n[expect.length] || ''));
    assert.ok(guards.length, `${name}: ${testFile} içinde adı "${expect}" ile başlayan test yok`);
  }
});

// Doğrudan yazma, başarısız olunca yeniden denenmez, güncelleme onu beklemez ve parçalar birbirinden kopar (C6).
test('background.js: durum yalnızca save() ile yazılır (doğrudan storage.local.set eklenmez)', () => {
  const direct = [...read('../extension/background.js').matchAll(/storage\.local\.set\((\W*\w+)/g)].map((m) => m[1]);
  const allowed = ['{ markKey', '{ settings', 'Object', '{ rateConnects']; // Object: save() içindeki tek yazma
  assert.deepEqual(direct, allowed, 'yeni durum RECORDS içine eklenir, save() / trySave() ile yazılır (docs/SECURITY.md, C6)');
});

test('npm test, tests/ klasöründeki her *.test.mjs dosyasını çalıştırır', () => {
  const script = JSON.parse(read('../package.json')).scripts.test;
  const listed = script.split(/\s+/).filter((x) => x.endsWith('.test.mjs')).map((x) => x.replace(/^tests\//, '')).sort();
  assert.deepEqual(listed, testFiles);
});
