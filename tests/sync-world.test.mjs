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

// noCreds: şifre senkronu kapalı cihaz sayısı; cuts: cihaz başına kesinti; kill: uyanışın yarıda sonlanma olasılığı.
async function simulate(seed, { browser = true, drive = false, noCreds = 0, cuts = 0, kill = 0 }) {
  const r = random(seed);
  const upTo = (n) => Math.floor(r() * n);
  const pick = (a) => a[upTo(a.length)];
  const w = new World();
  let killing = kill;
  const kinds = [...(browser ? ['yazılamıyor', 'okunamıyor'] : []), ...(drive ? ['ağ yok', 'Drive yazmıyor', 'Drive reddediyor'] : [])];
  const devices = [0, 1, 2].map((i) => {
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
test('çok cihaz, tarayıcı senkronu: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([2, 3], { cuts: 2 }));
test('çok cihaz, Google Drive: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([2], { browser: false, drive: true, cuts: 2 }));
test('çok cihaz, ikisi birden ve yarıda sonlanan çalışan: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([4], { drive: true, cuts: 1, kill: 0.3 }));
test('çok cihaz, şifre senkronu ikisinde kapalı: her değişiklik bütün cihazlara ulaşır, sonra yazma durur', world([2], { noCreds: 2, kill: 0.2 }));
