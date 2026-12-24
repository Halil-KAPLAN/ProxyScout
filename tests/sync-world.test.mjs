// Üç cihaz (her biri gerçek background.js) rastgele, neredeyse aynı anda değişiklik yapar; ağ kesilir, çalışan yarıda
// sonlanır. Senkron kodu değişince daha çok tohumla çalıştırılır: node tests/sync-world.test.mjs 1-20
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World } from './helpers/world.mjs';
import { px, REAL_IP, START } from './helpers/chrome-mock.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;
const ROWS = [1, 2, 3, 4].map((i) => px({ host: `31.0.0.${i}`, flagTs: START - HOUR }));
const OWN = [1, 2].map((i) => px({ host: `45.0.0.${i}`, port: 8000, mine: true, source: 'manual', user: 'u', pass: 'ilk', credTs: START - HOUR, flagTs: START - HOUR }));
const VALUES = { timeout: [3000, 4000, 5000, 6000], concurrency: [20, 40, 60, 80], maxPerSource: [100, 200, 300] };
const BUILTIN = ['proxyscrape', 'usproxy', 'spys'];

const random = (seed) => {
  let s = Math.imul(seed, 2654435761) >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
};

// targets: her cihazın kullandığı hedefler [tarayıcı, Drive]; noCreds: şifre senkronu kapalı cihaz sayısı; cuts: cihaz
// başına kesinti; kill: uyanışın yarıda sonlanma olasılığı.
async function simulate(seed, { browser = true, drive = false, targets = Array(3).fill([browser, drive]), noCreds = 0, cuts = 0, kill = 0 }) {
  const r = random(seed);
  const upTo = (n) => Math.floor(r() * n);
  const pick = (a) => a[upTo(a.length)];
  const w = new World();
  let killing = kill;
  const kinds = [...(targets.some((x) => x[0]) ? ['yazılamıyor', 'okunamıyor'] : []), ...(targets.some((x) => x[1]) ? ['ağ yok', 'Drive yazmıyor', 'Drive reddediyor'] : [])];
  const devices = targets.map(([browser, drive], i) => {
    const cut = Array.from({ length: cuts }, () => ({ kind: pick(kinds), from: START + upTo(35) * MIN, ms: upTo(45) * MIN }));
    const now = (kind, t) => cut.some((c) => c.kind === kind && t >= c.from && t < c.from + c.ms);
    const sync = { deviceId: 'dev-' + 'ABC'[i], settingsTs: 0, sourcesTs: 0, keyTs: {}, srcTs: {}, srcDel: [], chrome: {}, drive: drive ? { connected: true, email: 'a@example.com' } : {} };
    const local = { markKey: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', realIp: REAL_IP, settings: { siteTest: false, geo: false, syncChrome: browser, syncCreds: i >= noCreds }, proxies: [...ROWS, ...OWN], sync };
    return Object.assign(
      w.device('ABC'[i], local, {
        delay: 1000 + upTo(20000),
        prepare(b, user) {
          if (now('yazılamıyor', b.now)) b.apiFail['storage.sync.set'] = 'QUOTA_BYTES quota exceeded';
          if (now('okunamıyor', b.now)) b.apiFail['storage.sync.get'] = 'sync down';
          if (!killing) return;
          Object.assign(b.apiDelay, { 'storage.local.set': 30, 'storage.sync.set': 150 });
          if (!user && r() < killing) b.clock.add(() => b.alive && b.kill('yarıda'), 1 + upTo(900));
        },
        drive: ({ method, entry }) => (now('ağ yok', entry.t) ? { error: 'offline' } : method === 'GET' ? null : now('Drive yazmıyor', entry.t) ? { status: 503 } : now('Drive reddediyor', entry.t) ? { status: 403 } : null),
      }),
      { creds: i >= noCreds },
    );
  });
  for (const d of devices) await w.wake(d, (b) => b.boot('startup'));

  // Öğe → son değer; her cihazın sonda gösterdiğiyle karşılaştırılır. Değişiklik cihazın kendi gösterdiğine göredir:
  // cihazda zaten duran değeri yeniden kaydetmek değişiklik sayılmaz.
  const last = {};
  const sources = (d, change) => w.wake(d, async (b) => b.cmd('saveSources', { sources: change((await b.state()).sources) }), true);
  const acts = {
    async fav(d) {
      const { id } = pick(ROWS);
      await w.cmd(d, 'fav', { ids: [id], value: (last['favori ' + id] = !d.local.proxies.find((p) => p.id === id).fav) });
    },
    async set(d) {
      const k = pick(Object.keys(VALUES));
      await w.cmd(d, 'saveSettings', { settings: { [k]: (last['ayar ' + k] = pick(VALUES[k].filter((v) => v !== d.local.settings[k]))) } });
    },
    async source(d) {
      const id = pick(BUILTIN);
      await sources(d, (list) => list.map((s) => (s.id === id ? { ...s, enabled: (last['kaynak ' + id] = !s.enabled) } : s)));
    },
    async add(d) {
      const id = 'custom-' + w.wakes;
      last['kaynak ' + id] = true;
      await sources(d, (list) => [...list, { id, name: id, custom: true, enabled: true, feeds: [{ type: 'http', url: `https://lists.example/${id}.txt` }] }]);
    },
    async remove(d) {
      await sources(d, (list) => {
        const gone = pick(list.filter((s) => s.custom).concat(null));
        if (gone) last['kaynak ' + gone.id] = false;
        return list.filter((s) => s !== gone);
      });
    },
    async password(d) {
      if (!d.creds) return acts.fav(d);
      const p = pick(OWN);
      await w.cmd(d, 'import', { text: `u:${(last['şifre ' + p.id] = 's' + w.wakes)}@${p.host}:8000`, type: 'http', test: false });
    },
  };
  for (let i = 0; i < 12; i++) {
    await w.run(r() < 0.55 ? 1000 + upTo(12000) : MIN + upTo(6 * MIN));
    await pick(Object.values(acts))(pick(devices));
  }
  await w.run(Math.max(0, START + 80 * MIN - w.now)); // bütün kesintiler bitti
  killing = 0;
  await w.run(80 * MIN);
  const quietFrom = w.now;
  await w.run(40 * MIN);

  const wrong = [];
  for (const d of devices) {
    const st = await w.wake(d, (b) => b.state());
    const row = (id) => st.proxies.find((p) => p.id === id);
    const has = {
      favori: (id) => !!row(id)?.fav,
      ayar: (k) => st.settings[k],
      kaynak: (id) => !!st.sources.find((s) => s.id === id)?.enabled,
      şifre: (id) => (d.creds ? row(id)?.pass : last['şifre ' + id]),
    };
    for (const [item, value] of Object.entries(last)) {
      const [kind, id] = item.split(' ');
      if (has[kind](id) !== value) wrong.push(`${d.name}: ${item} = ${has[kind](id)}, son değer ${value}`);
    }
  }
  return { wrong, late: w.writes.filter((x) => x.t > quietFrom).map((x) => `${x.by} → ${x.to}`) };
}

// Komut satırında tohum aralığı verildiyse o, verilmediyse sınamanın kendi tohumları kullanılır.
const [from, to = from] = (process.argv[2] || '').split('-').map(Number);
const world = (seeds, o) => async () => {
  for (const seed of from ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : seeds) {
    const { wrong, late } = await simulate(seed, o);
    assert.deepEqual([wrong, late], [[], []], `tohum ${seed}: öğenin son değeri / sessizleşmeden sonraki yazmalar`);
  }
};
test('çok cihaz, tarayıcı senkronu: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', async () => {
  await world([2, 3], { cuts: 2 })();
  await world([2, 3], { cuts: 2, noCreds: 3 })(); // şifre paylaşmayan cihazların onları tamamlamak için yazması da yok
});
test('çok cihaz, Google Drive: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([2], { browser: false, drive: true, cuts: 2 }));
test('çok cihaz, ikisi birden ve yarıda sonlanan çalışan: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([4], { drive: true, cuts: 1, kill: 0.3 }));
test('çok cihaz, ikisini birden kullanan yalnızca biri: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([2, 3], { targets: [[true, true], [true, false], [false, true]], cuts: 1 }));
test('çok cihaz, şifre senkronu ikisinde kapalı: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([2], { noCreds: 2, kill: 0.2 }));

// ---------------------------------------------------------------- K176, K177, K179: onaylar ve ayrı saatler

const member = (id, syncCreds, drive, browser = !drive) => ({
  markKey: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', realIp: REAL_IP,
  settings: { siteTest: false, geo: false, sslTest: false, autoTestAfterDownload: false, syncChrome: browser, syncCreds },
  proxies: [...ROWS, OWN[0]],
  sync: { deviceId: id, settingsTs: 0, sourcesTs: 0, keyTs: {}, srcTs: {}, srcDel: [], chrome: {}, drive: drive ? { connected: true, email: 'a@example.com' } : {} },
});
const star = (p) => (b) => b.cmd('fav', { ids: [p.id], value: true });

for (const drive of [false, true]) {
  const to = drive ? 'Google Drive' : 'tarayıcı senkronu';

  test(`K176: bir bilgisayarda yazılan şifre ve eklenen liste, araya şifre senkronu kapalı bir bilgisayarın kopyası girse de üçüncüye ulaşır (${to})`, async () => {
    const w = new World();
    const prepare = (b) => b.net.on('provider.example', { body: '46.1.0.1:9000:lu:lp\n' });
    const [a, b, c] = ['A', 'B', 'C'].map((n) => w.device(n, member('dev-' + n, n !== 'A', drive), { prepare }));
    for (const d of [a, b, c]) d.closed = true;
    for (const d of [a, b, c]) await w.session(d, 40 * MIN);
    await w.session(c, 40 * MIN, star(ROWS[2])); // herkes C'nin bir kopyasını almış olsun
    for (const d of [a, b]) await w.session(d, 40 * MIN);
    // C'de yeni şifre ve liste; C kapanır. A (şifre senkronu kapalı) onları alıp kendi kopyasını yazar, B yalnızca onu görür.
    await w.session(c, 40 * MIN, async (x) => {
      await x.cmd('saveSources', { sources: [...(await x.state()).sources, { id: 'custom-c', name: 'provider', custom: true, mine: true, enabled: true, feeds: [{ type: 'http', url: 'http://provider.example/list?key=K' }] }] });
      await x.cmd('import', { text: 'u:YENI@45.0.0.1:8000', type: 'http', test: false });
    });
    await w.session(a, 40 * MIN, star(ROWS[0]));
    for (const d of [b, c, a, b]) await w.session(d, 40 * MIN);
    const st = await w.wake(b, (x) => x.state());
    assert.deepEqual([st.proxies.find((p) => p.id === OWN[0].id).pass, st.sources.some((s) => s.id === 'custom-c')], ['YENI', true]);
  });

  test(`K176: şifre senkronu kapalı ya da açık üç bilgisayar değişiklik ulaşınca susar (${to})`, async () => {
    for (const shares of ['', 'A', 'ABC']) {
      const w = new World();
      const devices = ['A', 'B', 'C'].map((n) => w.device(n, member('dev-' + n, shares.includes(n), drive)));
      for (const d of devices) await w.wake(d, (x) => x.boot('startup')), await w.run(5 * MIN); // Drive'ı beşer dakika arayla yoklarlar
      // Her biri bir öncekinin kopyasını alıp üzerine yazar: iki öncekinin kopyasını yalnızca onun üzerinden duyar.
      await w.run(15 * MIN);
      for (const [i, d] of devices.entries()) await w.wake(d, star(ROWS[i]), true), await w.run(5.5 * MIN);
      await w.run(HOUR);
      const from = w.writes.length;
      await w.run(6 * HOUR);
      assert.equal(w.writes.slice(from).map((x) => x.by).join(''), '', `paylaşan: ${shares}`);
    }
  });

  test(`K177: saati ileride olan bir bilgisayarla da değişiklik ulaşınca karşılıklı yazma durur (${to})`, async () => {
    for (const [shares, ahead] of [['A', 6], ['A', 60], ['B', 60], ['AB', 60], ['', 60], ['AC', 60]]) {
      const w = new World();
      const names = shares === 'AC' ? 'ABC' : 'AB';
      const devices = [...names].map((n) => w.device(n, member('dev-' + n, shares.includes(n), drive), { shift: n === 'B' ? ahead * MIN : 0 }));
      for (const d of devices) await w.wake(d, (x) => x.boot('startup'));
      for (const [i, d] of devices.entries()) await w.wake(d, star(ROWS[i]), true), await w.run(10 * MIN);
      await w.run(HOUR);
      const from = w.writes.length;
      await w.run(6 * HOUR);
      assert.deepEqual(w.writes.slice(from).map((x) => x.by).join(''), '', `paylaşan: ${shares}, ${ahead} dk ileride`);
      for (const d of devices) assert.deepEqual((await w.wake(d, (x) => x.state())).proxies.filter((p) => p.fav).map((p) => p.id).sort(), ROWS.slice(0, devices.length).map((p) => p.id), d.name);
    }
  });

  test(`K179: saatleri ayrı iki bilgisayarda en son yapılan seçim geçerlidir, önceki geri gelmez (${to})`, async () => {
    for (const shift of [90, -90]) {
      const w = new World();
      const prepare = (b) => (b.net.proxies['31.0.0.4:8080'] = { delay: 50 });
      const [a, b] = ['A', 'B'].map((n) => w.device(n, member('dev-' + n, true, drive), { prepare, shift: n === 'B' ? shift * MIN : 0 }));
      for (const d of [a, b]) await w.wake(d, (x) => x.boot('startup'));
      const view = ({ settings, sources, proxies }) => {
        const row = (p) => proxies.find((x) => x.id === p.id);
        return { timeout: settings.timeout, on: sources.find((s) => s.id === 'usproxy').enabled, lists: sources.filter((s) => s.custom).map((s) => s.id), fav: row(ROWS[0]).fav, pass: row(OWN[0]).pass, status: row(ROWS[3]).status };
      };
      for (const [i, d] of [a, b, a, b, a].entries()) {
        const odd = i % 2 === 1;
        const want = { timeout: 3000 + i * 1000, on: odd, lists: odd ? [] : ['custom-' + i], fav: !odd, pass: 'P' + i, status: odd ? 'alive' : 'dead' };
        await w.wake(d, async (x) => {
          await x.cmd('saveSettings', { settings: { timeout: want.timeout } });
          const list = (await x.state()).sources.filter((s) => !s.custom).map((s) => (s.id === 'usproxy' ? { ...s, enabled: want.on } : s));
          await x.cmd('saveSources', { sources: [...list, ...want.lists.map((id) => ({ id, name: id, custom: true, enabled: true, feeds: [{ type: 'http', url: `https://lists.example/${id}.txt` }] }))] });
          await x.cmd('fav', { ids: [ROWS[0].id], value: want.fav });
          await x.cmd('import', { text: `u:${want.pass}@45.0.0.1:8000`, type: 'http', test: false });
          await x.cmd(odd ? 'test' : 'markDead', { ids: [ROWS[3].id] });
        }, true);
        await w.run(40 * MIN);
        for (const x of [a, b]) assert.deepEqual(view(await w.wake(x, (y) => y.state())), want, `${x.name}, ${i + 1}. seçim (${d.name}), saat farkı ${shift} dk`);
      }
    }
  });
}

test('K179: saatleri birbirinden sekiz dakika ayrı iki bilgisayarın yanında saati ortada bir üçüncüsü varken de hepsi aynı seçimde buluşur', async () => {
  const w = new World();
  const devices = [['A', 0, 3000], ['B', 4, 3000], ['C', -4, 3000]].map(([n, shift, delay]) => w.device(n, member('dev-' + n, true, false), { shift: shift * MIN, delay }));
  const [a, b, c] = devices;
  for (const d of devices) await w.wake(d, (x) => x.boot('startup'));
  for (const [i, d] of [c, b].entries()) await w.wake(d, star(ROWS[i]), true), await w.run(10 * MIN);
  // C, A'nın yarım dakika önceki seçimini görmeden kendininkini gönderir. A henüz bir şey göndermemiştir, C'nin saatini bilemez:
  // damgaları olduğu gibi okur, B çevirir.
  c.delay = MIN;
  await w.cmd(a, 'saveSettings', { settings: { timeout: 4000 } });
  await w.run(MIN / 2);
  await w.cmd(c, 'saveSettings', { settings: { timeout: 5000 } });
  await w.run(HOUR);
  const from = w.writes.length;
  await w.run(6 * HOUR);
  const shown = [];
  for (const d of devices) shown.push((await w.wake(d, (x) => x.state())).settings.timeout);
  assert.deepEqual([shown, w.writes.length - from], [[5000, 5000, 5000], 0]);
});

const open = async (w, d) => (Object.assign(d, { closed: false, session: {} }), await w.wake(d, (x) => x.emit('startup')), await w.run(MIN));
const close = (d) => Object.assign(d, { closed: true, alarms: [] });
const setTimeoutTo = (w, d, timeout) => w.cmd(d, 'saveSettings', { settings: { timeout } });
const timeouts = async (w, ...devices) => {
  const out = [];
  for (const d of devices) out.push((await w.wake(d, (x) => x.state())).settings.timeout);
  return out;
};

test('K186: saati bir ara yanlış olup düzelmiş bilgisayarın eski farkı unutulur: sonra yapılan seçim önce yapılana yenilmez', async () => {
  // Bir ara geride kalan B'nin ya da ileri giden A'nın saati.
  for (const [wrong, shift] of [['B', -180], ['A', 180]]) {
    const w = new World();
    const [a, b] = ['A', 'B'].map((n) => w.device(n, member('dev-' + n, true, false), { shift: n === wrong ? shift * MIN : 0 }));
    for (const d of [a, b]) await w.wake(d, (x) => x.boot('startup'));
    await w.run(3 * MIN);
    await w.wake(a, star(ROWS[0]), true); // B bunu saatler ayrıyken alır
    await w.run(20 * MIN);
    a.shift = b.shift = 0;
    await w.run(6 * HOUR);
    await setTimeoutTo(w, b, 4000);
    await w.run(30 * MIN);
    await setTimeoutTo(w, a, 5000);
    close(a); // gönderemeden
    await w.run(30 * MIN);
    await w.wake(b, star(ROWS[1]), true);
    await w.run(5 * HOUR);
    await open(w, a);
    await w.run(HOUR);
    assert.deepEqual(await timeouts(w, a, b), [5000, 5000], `${wrong} ${shift}`);
  }
});

test('K186: saati geride olan bilgisayarda art arda yapılan iki seçimin ikincisi, gönderimi başkasının üzerinden duyulmuş olsa da geçerlidir', async () => {
  const w = new World();
  const [a, b, c] = [['A', 0, 4000], ['B', 0, 3000], ['C', -180, 5000]].map(([n, shift, delay]) => w.device(n, { ...member('dev-' + n, true, false), proxies: ROWS.map((p) => ({ ...p, flagTs: 0 })) }, { shift: shift * MIN, delay }));
  for (const d of [a, b, c]) d.closed = true;
  await open(w, a), await open(w, c);
  await w.wake(a, star(ROWS[0]), true), await w.run(20 * MIN);
  await open(w, b), await w.run(10 * MIN);
  close(b);
  await w.run(150 * MIN);
  await setTimeoutTo(w, c, 4000), await w.run(20 * MIN);
  close(a);
  await open(w, b), await w.wake(b, star(ROWS[1]), true), await w.run(20 * MIN);
  await setTimeoutTo(w, c, 5000), await w.run(20 * MIN);
  close(b);
  await w.wake(c, star(ROWS[2]), true), await w.run(20 * MIN);
  await open(w, a), await w.run(20 * MIN);
  assert.deepEqual(await timeouts(w, a, c), [5000, 5000]);
});

test("K187: saati geride bir bilgisayarla iki hedefi birden kullanan üç bilgisayar, değişiklikler ulaşınca susar", async () => {
  const w = new World();
  const devices = [['A', 0], ['B', 0], ['C', -60]].map(([n, shift], i) => w.device(n, member('dev-' + n, true, true, true), { shift: shift * MIN, delay: 3000 + i * 4000 }));
  for (const d of devices) await w.wake(d, (x) => x.boot('startup')), await w.run(4 * MIN);
  for (const [i, d] of devices.entries()) await w.wake(d, star(ROWS[i]), true), await w.run(10 * MIN);
  await setTimeoutTo(w, devices[0], 5000);
  await w.run(HOUR);
  const from = w.writes.length;
  await w.run(3 * HOUR);
  assert.deepEqual(w.writes.slice(from).map((x) => x.by).join(''), '');
  assert.deepEqual(await timeouts(w, ...devices), [5000, 5000, 5000]);
});

// ---------------------------------------------------------------- K181: iki hedefi birden kullanan bilgisayar

test("K181: tarayıcı senkronunu da Google Drive'ı da kullanan bilgisayar, birinden aldığını ötekine de yazar; ulaşınca yazma durur", async () => {
  const w = new World();
  const devices = [['A', true, true], ['B', true, false], ['C', false, true], ['D', true, true]].map(([n, browser, drive], i) => w.device(n, member('dev-' + n, true, drive, browser), { delay: 3000 + i * 5000 }));
  for (const d of devices) await w.wake(d, (x) => x.boot('startup')), await w.run(3 * MIN);
  await w.run(20 * MIN);
  const [a, b, c, d] = devices;
  for (const [i, who] of [b, c, a, d, c, b].entries()) {
    const from = w.writes.length;
    const pass = 'P' + i;
    await w.wake(who, async (x) => {
      await x.cmd('fav', { ids: [ROWS[i % 4].id], value: i < 4 });
      await x.cmd('saveSettings', { settings: { timeout: 3000 + i * 1000 } });
      await x.cmd('import', { text: `u:${pass}@45.0.0.1:8000`, type: 'http', test: false });
    }, true);
    await w.run(50 * MIN);
    for (const x of devices) {
      const st = await w.wake(x, (y) => y.state());
      assert.deepEqual([st.settings.timeout, st.proxies.find((p) => p.id === ROWS[i % 4].id).fav, st.proxies.find((p) => p.id === OWN[0].id).pass], [3000 + i * 1000, i < 4, pass], `${x.name}, ${i + 1}. değişiklik (${who.name})`);
    }
    // Değişikliği yapan ikisini de kullanıyorsa öteki bilgisayarlar yazmaz; aracı gerekiyorsa hedef başına en çok bir yazma fazladandır.
    const wrote = w.writes.slice(from).map((x) => x.by + '→' + x.to);
    assert.ok(who === a || who === d ? wrote.length === 2 : wrote.length <= 3, `${i + 1}. değişiklik (${who.name}): ${wrote}`);
  }
  const from = w.writes.length;
  await w.run(6 * HOUR);
  assert.deepEqual(w.writes.slice(from).map((x) => x.by), []);
});

test('K184: listesi diske sığmayan, şifre paylaşmayan bilgisayar değişiklikleri iki hedef arasında yine taşır; eksik kopyasına karşılık verenlerle karşılıklı yazıp durmaz', async () => {
  const w = new World();
  const full = (x) => (x.apiFail['storage.local.set'] = (keys) => x.now > START + 15 * MIN && keys.split(',').includes('proxies') && 'IO error');
  const devices = [['A', true, true], ['B', true, false], ['C', false, true]].map(([n, browser, drive]) => w.device(n, member('dev-' + n, n !== 'A', drive, browser), n === 'A' ? { prepare: full } : {}));
  for (const d of devices) await w.wake(d, (x) => x.boot('startup')), await w.run(5 * MIN);
  await w.run(10 * MIN);
  for (const [i, d] of [[0, devices[1]], [1, devices[2]]]) {
    await w.wake(d, async (x) => {
      await x.cmd('fav', { ids: [ROWS[i].id], value: true });
      await x.cmd('import', { text: `u:P${i}@45.0.0.1:8000`, type: 'http', test: false });
    }, true);
  }
  await w.run(90 * MIN);
  for (const d of devices.slice(1)) assert.deepEqual((await w.wake(d, (x) => x.state())).proxies.filter((p) => p.fav).map((p) => p.id).sort(), [ROWS[0].id, ROWS[1].id], d.name);
  const from = w.writes.length;
  await w.run(3 * HOUR);
  assert.deepEqual(w.writes.slice(from).map((x) => `${x.by} → ${x.to}`), []);
});
