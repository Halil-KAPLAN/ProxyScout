// Birkaç cihaz, ortak hesap: her cihaz gerçek background.js'tir. Aynı anda tek sahte tarayıcı yaşayabildiği için dünya
// olaydan olaya ilerler: cihaz iki olay arasında uyur (MV3 çalışanı gibi), her olayda sakladığı durumla uyanır.
import { mockBrowser, EXT_ID, START } from './chrome-mock.mjs';

const copy = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class World {
  now = START;
  devices = [];
  mail = []; // yoldaki kopyalar: { to, at, version, image }
  version = 0;
  files = {}; // Google Drive'daki dosyalar: kimlik → { text, time }
  writes = []; // hesaba yazılan özetler: { t, by, to }
  wakes = 0;

  // delay: başka cihazın tarayıcı senkronuna yazdığının bu cihaza ulaşma süresi. prepare(b, user): her uyanışın başında
  // çalışır (kesinti kurmak için); drive(q): Drive isteğine hata yanıtı; shift: cihazın saati ne kadar ileride (ms).
  device(name, local, { delay = 3000, prepare, drive, shift = 0 } = {}) {
    const d = { name, local, session: {}, sync: {}, version: 0, alarms: [], busy: 0, delay, prepare, drive, shift, closed: false };
    this.devices.push(d);
    return d;
  }

  async wake(d, fn, user = false) {
    const b = await mockBrowser({ boot: false, sharedLibs: true, start: Math.max(this.now, d.busy), seed: ++this.wakes, local: d.local, session: d.session, sync: d.sync, alarms: d.alarms });
    b.clockShift = d.shift;
    for (const a of b.alarms.values()) a.scheduledTime += d.shift;
    try {
      b.oauth = () => `https://${EXT_ID}.chromiumapp.org/#access_token=t${this.wakes}&expires_in=3600&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.appdata')}`;
      b.net.on('www.googleapis.com', (q) => d.drive?.(q) ?? this.#google(b, d, q));
      d.prepare?.(b, user);
      const out = await fn?.(b);
      // Alarmlar dışında bekleyen iş kalmayana dek.
      const idle = () => [...b.clock.timers.keys()].every((id) => [...b.alarms.values()].some((a) => a.timer === id));
      for (let i = 0; i < 1200 && (!i || !idle()); i++) await b.advance(100);
      const wrote = b.storageLog.filter((l) => l.area === 'sync');
      if (wrote.length) this.#send(d, b, wrote);
      // "watch" bağlantı denetimidir: dakikada bir uyandırmasın.
      const alarms = [...b.alarms.values()].filter((a) => a.name !== 'watch').map(({ timer, ...a }) => ({ ...a, scheduledTime: a.scheduledTime - d.shift }));
      Object.assign(d, { local: b.local, session: b.session, sync: b.sync, alarms, busy: b.now });
      return out;
    } finally {
      b.close();
    }
  }

  // Tarayıcı senkronu: yazılan kopya diğer cihazlara gecikmeyle ulaşır, son yazan kazanır.
  #send(d, b, ops) {
    d.version = ++this.version;
    for (const l of ops) if (l.op === 'set') this.writes.push({ t: l.t, by: d.name, to: 'tarayıcı' });
    for (const o of this.devices) if (o !== d) this.mail.push({ to: o, at: ops.at(-1).t + o.delay, version: d.version, image: copy(b.sync) });
  }

  async #deliver({ to: d, version, image }) {
    if (d.version > version) return; // bu cihaz o arada yazmış: kopya hiç görülmeden ezilir
    const changes = {};
    for (const k of new Set([...Object.keys(d.sync), ...Object.keys(image)])) if (!same(d.sync[k], image[k])) changes[k] = { oldValue: d.sync[k], newValue: image[k] };
    Object.assign(d, { version, sync: image });
    if (Object.keys(changes).length && !d.closed) await this.wake(d, (b) => b.emit('storageChanged', changes, 'sync'));
  }

  #google(b, d, { u, method, body }) {
    const id = (/\/files\/([^/]+)/.exec(u.pathname) || [])[1];
    if (method === 'GET' && u.pathname.endsWith('/files')) {
      return { json: { files: Object.keys(this.files).sort((x, y) => this.files[y].time - this.files[x].time).map((x) => ({ id: x, modifiedTime: String(this.files[x].time) })) } };
    }
    if (method !== 'POST' && !this.files[id]) return { status: 404 };
    if (method === 'GET') return { body: this.files[id].text };
    const to = id || 'F' + (Object.keys(this.files).length + 1);
    this.files[to] = { text: method === 'PATCH' ? body : body.split('\r\n\r\n')[2].split('\r\n--')[0], time: b.now };
    this.writes.push({ t: b.now, by: d.name, to: 'Drive' });
    return { json: { id: to } };
  }

  // Kullanıcının komutu; uykudaki cihazı uyandırır.
  cmd(d, name, fields) {
    return this.wake(d, (b) => b.cmd(name, fields), true);
  }

  // Tarayıcısı kapalı duran cihaz (d.closed) ms boyunca açılır, kullanıcı ortasında fn'i yapar, sonra yine kapanır.
  async session(d, ms, fn) {
    Object.assign(d, { closed: false, session: {} });
    await this.wake(d, (b) => b.emit('startup'));
    await this.run(ms / 2);
    if (fn) await this.wake(d, fn, true);
    await this.run(ms / 2);
    Object.assign(d, { closed: true, alarms: [] });
  }

  // Dünyayı ms kadar ilerletir: alarmı ya da kopyası gelen cihaz sırayla uyanır.
  async run(ms) {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.mail.map((m) => ({ t: m.at, m })), ...this.devices.flatMap((d) => d.alarms.map((a) => ({ t: Math.max(a.scheduledTime, d.busy), d })))].reduce((a, b) => (a && a.t <= b.t ? a : b), null);
      if (!next || next.t > end) break;
      this.now = Math.max(this.now, next.t);
      if (next.m) this.mail.splice(this.mail.indexOf(next.m), 1), await this.#deliver(next.m);
      else await this.wake(next.d);
    }
    this.now = end;
  }
}
