// Arka plan servisinin (extension/background.js) testleri, sahte tarayıcıda (tests/helpers/chrome-mock.mjs).

// Her test koruduğu denetim bulgusunun numarasıyla başlar (bkz. docs/SECURITY.md) ve kullanıcının göreceği sonucu
// doğrular. Bir test kırılıyorsa testi değil kodu düzeltin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mockBrowser, px, logsOf, REAL_IP, START } from './helpers/chrome-mock.mjs';
import { packForChromeSync } from '../extension/lib/sync.js';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'; // kayıtlı, kuruluma özel anahtar
const QUIET = { siteTest: false, geo: false }; // site testi ve konum sorgusu kapalı: test kısa sürer
const MIN = 60000;
const P1 = 'http://31.1.0.1:8080';
const P2 = 'http://31.1.0.2:8080';
const P3 = 'http://31.1.0.3:8080';
const OFF = { enabled: false, id: null, autoSwitch: false, since: null };
const on = (id, extra) => ({ enabled: true, id, autoSwitch: false, since: 1, ...extra });
const local = (extra = {}) => ({ markKey: TOKEN, realIp: REAL_IP, settings: QUIET, ...extra });
// Üç çalışan proxy (P1 en hızlısı).
const three = () => [px({ host: '31.1.0.1' }), px({ host: '31.1.0.2', sslMs: 500 }), px({ host: '31.1.0.3', sslMs: 700 })];
const FRESH = { status: 'new', ssl: null, anon: undefined, latency: null, sslMs: undefined };
// Sahte ağda yanıt veren proxy'ler (kimlikleriyle).
const online = (b, ...ids) => ids.forEach((id) => (b.net.proxies[id.replace(/^\w+:\/\//, '')] = {}));
const count = (lines, key) => lines.filter((l) => l.startsWith(key)).length;
const by = (st, id) => st.proxies.find((p) => p.id === id);
const checks = (b, re = /__pxc=/) => b.requests.filter((q) => re.test(q.url));
const isJudge = (u) => u.hostname === 'httpbin.org' && u.pathname !== '/ip'; // test adresi (yolu her istekte değişir)
const VERIFY = /api\.ipify\.org|icanhazip\.com|www\.wikipedia\.org/; // bağlantı doğrulamasının istekleri
const PLAIN = { id: 'custom-plain1', name: 'düz liste', custom: true, enabled: true, feeds: [{ type: 'http', url: 'http://lists.example/free.txt' }] };
const MINE = { id: 'custom-mine1', name: 'sağlayıcı', custom: true, mine: true, enabled: true, feeds: [{ type: 'http', url: 'http://Provider.Example/list.txt?key=SECRET' }] };

// ---------------------------------------------------------------- K2

test('K2: hiçbir istek kayıtlı anahtarı taşımaz; işaretler imzalıdır ve 60 saniye geçerlidir', async (t) => {
  const raw = { ...FRESH, country: undefined, city: undefined };
  const b = await mockBrowser(t, {
    local: local({
      proxies: [px({ host: '31.2.0.1', ...raw }), px({ host: '31.2.0.2', type: 'socks5', port: 1080, ...raw }), px({ host: '31.2.0.3', type: 'socks4', port: 4145, ...raw })],
      settings: { sites: ['https://www.youtube.com/'], routeOnly: true, onlySites: ['example.com'] },
    }),
  });
  online(b, 'http://31.2.0.1:8080', 'socks5://31.2.0.2:1080', 'socks4://31.2.0.3:4145');
  // Her tür istek: HTTP ve HTTPS testi, site testi, konum sorgusu, bağlantı doğrulaması, IP sorgusu, senkron.
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  assert.equal((await b.state()).job, null);
  assert.equal((await b.cmd('connect', { id: 'http://31.2.0.1:8080' })).ok, true);
  await b.cmd('checkIp', { real: true });
  await b.cmd('syncNow');
  assert.equal(b.local.markKey, TOKEN);
  // Anahtarın kendisi de, 8 karakterlik hiçbir parçası da (eski alan adı biçimi ilk 10 karakterini taşıyordu) görünmez.
  const pieces = Array.from({ length: TOKEN.length - 7 }, (_, i) => TOKEN.slice(i, i + 8));
  for (const q of b.requests) {
    const sent = q.url + JSON.stringify(q.headers) + (q.body || '');
    for (const p of pieces) assert.ok(!sent.includes(p), q.url);
  }
  assert.ok(!JSON.stringify(b.sync).includes(TOKEN) && !JSON.stringify(b.syncSnapshot()).includes(TOKEN));
  // İşaret biçimi: <son geçerlilik, 36'lık saniye> + SHA-256(anahtar + "\n" + içerik) özetinin başı.
  const mac = (text, n) => createHash('sha256').update(TOKEN + '\n' + text).digest('hex').slice(0, n);
  const seen = { c: 0, d: 0, s: 0, a: 0 };
  for (const q of b.requests) {
    const u = new URL(q.url);
    const exp = (Math.floor(q.t / 1000) + 60).toString(36);
    let m;
    if ((m = /[?&]__pxc=([0-9a-z]+)~(PROXY|SOCKS5?)~([\d.]+)~(\d+)~([0-9a-f]{16})(?:&|$)/.exec(q.url))) {
      assert.deepEqual([m[1], m[5]], [exp, mac(`c|${exp}|${u.hostname}|${m[2]}~${m[3]}~${m[4]}`, 16)], q.url);
      assert.equal(q.directive, `${m[2]} ${m[3]}:${m[4]}`);
      seen.c++;
    } else if ((m = /[?&]__pxd=([0-9a-z]+)~([0-9a-f]{16})(?:&|$)/.exec(q.url))) {
      assert.deepEqual([m[1], m[2]], [exp, mac(`d|${exp}|${u.hostname}`, 16)], q.url);
      assert.equal(q.directive, 'DIRECT');
      seen.d++;
    } else if ((m = /^pxs([0-9a-z]+)-([h45])-(\d+)-(\d+)-(\d+)-(\d+)-(\d+)-([0-9a-z]+)-([0-9a-f]{12})\.cloudflareaccess\.com$/.exec(u.hostname))) {
      assert.deepEqual([m[1], m[9]], [exp, mac(`s|${exp}|${m[2]}|${m.slice(3, 7).join('.')}|${m[7]}|${m[8]}`, 12)], q.url);
      assert.equal(q.directive.split(' ')[1], `${m.slice(3, 7).join('.')}:${m[7]}`);
      seen.s++;
    } else if ((m = /^pxa([0-9a-z]+)-([0-9a-z]+)-([0-9a-f]{12})\.cloudflareaccess\.com$/.exec(u.hostname))) {
      assert.deepEqual([m[1], m[3]], [exp, mac(`a|${exp}|${m[2]}`, 12)], q.url);
      assert.equal(q.directive, 'PROXY 31.2.0.1:8080');
      seen.a++;
    } else assert.ok(!/__px|cloudflareaccess/.test(q.url), 'tanınmayan işaret: ' + q.url);
  }
  assert.ok(seen.c >= 3 && seen.d >= 3 && seen.s >= 6 && seen.a >= 2, JSON.stringify(seen));
});

// ---------------------------------------------------------------- K4 / K16 / K20

for (const [who, take] of [['başka bir eklentinin', (b) => b.otherExtension(() => 'DIRECT')], ['kurum ilkesinin', (b) => b.policy(() => 'DIRECT')]]) {
  test(`K4/K16: proxy ayarı ${who} denetimindeyken bağlanma 'control' hatasıyla biter; doğrulama isteği yapılmaz`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
    online(b, P1, P2, P3);
    take(b);
    assert.deepEqual(await b.cmd('connect', { id: P1 }), { ok: false, error: 'control' });
    const st = await b.state();
    // Otomatik geçiş açık olsa da başka proxy denenmez: sorun proxy'de değil.
    assert.deepEqual([st.active.enabled, st.active.id, st.active.failed, st.connecting], [true, P1, 'control', null]);
    assert.equal(b.local.active.failed, 'control');
    assert.equal(b.badge.icon, 'icons/bad16.png');
    assert.equal(count(logsOf(st), 'log.controlLost'), 1);
    // Doğrulama o başka rotadan geçip "bağlandı" diyebilirdi.
    assert.deepEqual(checks(b, VERIFY), []);
  });
}

test("K4: proxy ayarı yazılamazsa bağlanma 'apply' hatasıyla biter; yazılabilince sonraki kontrol bağlantıyı doğrular", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
  online(b, P1, P2, P3);
  b.apiFail['proxy.settings.set'] = 'Invalid PAC';
  assert.deepEqual(await b.cmd('connect', { id: P1 }), { ok: false, error: 'apply' });
  let st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.failed], [P1, 'apply', 'apply']);
  assert.ok(logsOf(st).includes('log.applyFail {"err":"Invalid PAC"}'));
  assert.equal(b.badge.icon, 'icons/bad16.png');
  assert.deepEqual(checks(b, VERIFY), []);
  delete b.apiFail['proxy.settings.set'];
  await b.fireAlarm('watch');
  await b.advance(20000);
  st = await b.state();
  assert.equal(st.active.failed, null);
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080');
  assert.equal(b.badge.icon, 'icons/on16.png');
});

test('K4: bağlıyken PAC zorunludur (hata verirse istek doğrudan çıkmaz, bağlantı hatalı görünür); yalnız test için kurulan PAC zorunlu değildir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  await b.cmd('test', { ids: [P2] });
  assert.ok(await b.until(() => b.proxy.value, 5000));
  assert.equal(b.proxy.value.pacScript.mandatory, false);
  await b.advance(MIN);
  assert.equal(b.proxy.value, null);
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  assert.equal(b.proxy.value.pacScript.mandatory, true);
  b.proxy.pacBreak = 'ReferenceError: x is not defined';
  const pages = ['https://example.com/', 'https://example.org/'].map((u) => b.pageFetch(u).then(() => 'açıldı', () => 'başarısız'));
  await b.advance(100);
  assert.deepEqual(await Promise.all(pages), ['başarısız', 'başarısız']);
  assert.ok(b.requests.filter((q) => q.tabId !== -1).every((q) => q.directive === 'FAIL'));
  let st = await b.state();
  assert.deepEqual([st.active.failed, b.local.active.failed], ['pac', 'pac']);
  assert.equal(count(logsOf(st), 'log.pacError'), 1); // iki istek, tek kayıt
  // PAC bozukken yapılan kontrolün sonucu proxy'ye ait değildir: ölü işaretlenmez.
  await b.fireAlarm('watch');
  await b.advance(20000);
  st = await b.state();
  assert.deepEqual([st.active.failed, by(st, P1).status], ['pac', 'alive']);
  b.proxy.pacBreak = null;
  await b.fireAlarm('watch');
  await b.advance(20000);
  assert.equal((await b.state()).active.failed, null);
});

test('K16: bağlıyken ayarın denetimi başka bir eklentiye geçerse bağlantı hatalı görünür; geri gelince rota doğrulanıp düzelir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
  online(b, P1, P2, P3);
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  b.otherExtension(() => 'PROXY 203.0.113.99:3128');
  await b.advance(50);
  let st = await b.state();
  assert.deepEqual([st.active.failed, b.local.active.failed, st.control], ['control', 'control', 'controlled_by_other_extensions']);
  assert.equal(b.badge.icon, 'icons/bad16.png');
  // Denetim yokken kontrol hiçbir proxy'yi işaretlemez, otomatik geçiş yapılmaz.
  await b.fireAlarm('watch');
  await b.advance(20000);
  st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed], [P1, 'control']);
  assert.ok(st.proxies.every((p) => p.status === 'alive'));
  assert.deepEqual([count(logsOf(st), 'log.controlLost'), count(logsOf(st), 'log.autoSwitch')], [1, 0]);
  b.otherExtension(null);
  await b.advance(5000);
  st = await b.state();
  assert.deepEqual([st.active.failed, b.local.active.failed], [null, null]);
  assert.equal(b.badge.icon, 'icons/on16.png');
  assert.equal(checks(b, VERIFY).filter((q) => q.t > b.now - 5000).length, 3); // gerçek HTTPS doğrulaması yapıldı
});

test('K16: denetim geri geldiğinde rota doğrulanamazsa bağlantı hatalı kalır (işaret kendiliğinden kalkmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  b.otherExtension(() => 'DIRECT');
  await b.advance(50);
  assert.equal((await b.state()).active.failed, 'control');
  b.net.proxies['31.1.0.1:8080'] = { https: false }; // denetim başkasındayken proxy HTTPS taşımaz oldu
  b.otherExtension(null);
  await b.advance(30000);
  const st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.failed, b.badge.icon], [P1, 'connect', 'connect', 'icons/bad16.png']);
});

test("K16: bağlantı doğrulanırken denetim kaybedilirse sonuç 'control' olur (doğrulama istekleri proxy'den geçmiş olsa da)", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.net.proxies['31.1.0.1:8080'] = { delay: 500 };
  const reply = b.send({ cmd: 'connect', id: P1 });
  await b.advance(100);
  assert.deepEqual([(await b.state()).connecting, checks(b, VERIFY).map((q) => q.directive + ' ' + q.done)], [P1, Array(3).fill('PROXY 31.1.0.1:8080 null')]);
  b.otherExtension(() => 'DIRECT'); // doğrulama istekleri yoldayken
  await b.advance(2000);
  assert.deepEqual((await reply).data, { ok: false, error: 'control' });
  const st = await b.state();
  assert.deepEqual([st.active.failed, st.connecting, count(logsOf(st), 'log.controlLost'), count(logsOf(st), 'log.connected')], ['control', null, 1, 0]);
});

test("K16: yalnızca 'controlled_by_other_extensions' ve 'not_controllable' denetim kaybı sayılır (onChange olayı olmayan tarayıcıda da)", async () => {
  for (const reported of [undefined, 'controllable_by_this_extension']) {
    const b = await mockBrowser({ onChange: reported !== undefined, local: local({ proxies: three() }) });
    try {
      online(b, P1);
      b.proxy.levelOf = () => reported; // değeri hiç ya da başka biçimde bildiren tarayıcı (ör. mobil)
      assert.equal((await b.cmd('connect', { id: P1 })).ok, true, String(reported));
      assert.equal((await b.state()).active.failed, null);
    } finally {
      b.close();
    }
  }
});

test("K20: yalnızca liste indiren iş tarayıcının proxy ayarına dokunmaz; test PAC'i test başlarken kurulur", async (t) => {
  const b = await mockBrowser(t, { local: local({ sources: [PLAIN] }) });
  b.proxy.system = () => 'PROXY 192.0.2.10:3128'; // tarayıcının kendi (kurum) proxy'si
  online(b, 'http://192.0.2.10:3128');
  b.net.on('lists.example', { body: '45.1.1.1:8080\n45.1.1.2:8080\n', delay: 3000 });
  await b.cmd('download', { ids: [PLAIN.id], test: false });
  await b.advance(1000);
  assert.equal((await b.state()).job.phase, 'download');
  assert.equal(b.proxy.value, null);
  // İndirme sürerken proxy ayarını yeniden kuran bir işlem (ayar kaydı) de test PAC'ini kurmaz.
  await b.cmd('saveSettings', { settings: { timeout: 9000 } });
  assert.equal(b.proxy.value, null);
  await b.advance(5000);
  let st = await b.state();
  assert.deepEqual([st.job, st.proxies.length], [null, 2]);
  assert.ok(b.proxyLog.every((l) => l.op === 'clear'), JSON.stringify(b.proxyLog));
  const list = () => b.requests.filter((q) => q.url.includes('lists.example'));
  assert.deepEqual([list()[0].via, list()[0].directive, list()[0].done], ['system', 'PROXY 192.0.2.10:3128', 'ok']);
  // İndir ve test et: PAC, indirme bittikten sonra, test başlarken kurulur.
  await b.cmd('download', { ids: [PLAIN.id], test: true });
  await b.advance(1000);
  assert.equal(b.proxy.value, null);
  assert.ok(await b.until(() => b.proxy.value, 10000));
  assert.ok(b.now >= list()[1].tDone);
  assert.equal(b.proxy.value.pacScript.mandatory, false);
  await b.advance(MIN);
  st = await b.state();
  assert.deepEqual([st.job, b.proxy.value], [null, null]);
  assert.equal(checks(b).length, 2);
});

// ---------------------------------------------------------------- K5

const authLocal = () =>
  local({
    proxies: [
      px({ host: '31.5.0.1', user: 'bob', pass: 'secret' }),
      px({ host: '31.5.0.2' }),
      px({ host: 'Proxy.Example.COM', port: 7000, user: 'kate', pass: '', mine: true }), // eski sürüm büyük harfle kaydetmiş; şifre boş
      px({ host: '31.5.0.7', type: 'socks5', port: 1080 }),
      px({ host: '31.5.0.7', port: 1080, user: 'u7', pass: 'p7' }),
      px({ host: '31.5.0.8', port: 3128, user: 'act', pass: 'ive' }),
    ],
    active: on('http://31.5.0.8:3128'),
  });
const creds = (username, password) => ({ authCredentials: { username, password } });

for (const firefox of [false, true]) {
  test(`K5: tanınmayan proxy giriş isterse {} döner (tarayıcının giriş penceresi ve diğer eklentiler çalışır)${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: authLocal() });
    assert.deepEqual(await b.authAnswer({ host: 'corp-proxy.example', port: 3128 }), {}); // sistem / kurum proxy'si
    assert.deepEqual(await b.authAnswer({ host: '31.5.0.1', port: 8081 }), {}); // bilinen adres, başka port
    assert.deepEqual(await b.authAnswer({ host: 'intranet.example', port: 443, isProxy: false }), {}); // proxy değil, site
    assert.deepEqual(await b.authAnswer({ host: '31.5.0.1', port: 8080 }), creds('bob', 'secret'));
  });
}

test('K5: bilinen proxy kimlik bilgisini istek başına bir kez verir, yinelenirse iptal eder; bilgisi yoksa iptal eder', async (t) => {
  const b = await mockBrowser(t, { local: authLocal() });
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.1', port: 8080, requestId: '7' }), creds('bob', 'secret'));
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.1', port: 8080, requestId: '7' }), { cancel: true }); // şifre reddedildi: döngüye girilmez
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.1', port: 8080, requestId: '8' }), creds('bob', 'secret'));
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.2', port: 8080 }), { cancel: true }); // giriş isteyen ücretsiz proxy
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.7', port: 1080 }), creds('u7', 'p7')); // aynı adres iki kayıtta: bilgili olan
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.8', port: 3128 }), creds('act', 'ive')); // bağlı proxy
});

test('K5: alan adı büyük/küçük harf ayrılmadan karşılaştırılır; boş şifre "" olarak gönderilir', async (t) => {
  const b = await mockBrowser(t, { local: authLocal() });
  assert.deepEqual(await b.authAnswer({ host: 'proxy.example.com', port: 7000 }), creds('kate', ''));
  assert.deepEqual(await b.authAnswer({ host: 'PROXY.EXAMPLE.COM', port: 7000 }), creds('kate', ''));
});

test('K5: init bitmeden gelen giriş isteği (çalışanı bu olay uyandırdı) init bitince, liste yüklenmişken yanıtlanır', async (t) => {
  const b = await mockBrowser(t, { boot: false, local: authLocal() });
  b.apiDelay['storage.local.get'] = 200; // ilk depo okuması 200 ms sürer
  let answer = 'bekliyor';
  b.auth({ host: '31.5.0.1', port: 8080 }).then((a) => (answer = a));
  await b.advance(100);
  assert.equal(answer, 'bekliyor');
  await b.advance(400);
  assert.deepEqual(answer, creds('bob', 'secret'));
});

test('K5: init başarısız olursa giriş isteği iptal edilmez ({})', async (t) => {
  const b = await mockBrowser(t, { boot: false, local: authLocal() });
  b.apiFail['storage.local.get'] = 'depo okunamadı';
  assert.deepEqual(await b.authAnswer({ host: '31.5.0.1', port: 8080 }), {});
});

test("K108: Firefox'ta reddedilen proxy şifresi durmadan yinelenmez: istek kesilir, proxy'ye en çok birkaç deneme gider", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: authLocal() });
  const bad = await b.ffSignIn({ host: '31.5.0.1', port: 8080, pass: 'yeni şifre' });
  assert.equal(bad.end, 'cancel');
  assert.ok(bad.sent <= 6, 'gönderilen: ' + bad.sent);
  // Şifre artık Firefox'un önbelleğinde: sonraki istek eklentiye hiç sorulmadan döngüye girer, o da kesilir.
  const next = await b.ffSignIn({ host: '31.5.0.1', port: 8080, pass: 'yeni şifre' });
  assert.equal(next.end, 'cancel');
  assert.ok(next.sent <= 6, 'gönderilen: ' + next.sent);
});

test("K108: Firefox'ta doğru şifreyle hiçbir istek kesilmez (yönlendirilen istek, aynı adrese birçok istek)", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: authLocal() });
  // Aynı adrese aynı anda giden istekler: her biri bir kez 407 alır, sonra şifreyle geçer.
  for (let i = 0; i < 12; i++) {
    b.authCache = undefined;
    assert.deepEqual(await b.ffSignIn({ host: '31.5.0.1', port: 8080, pass: 'secret' }), { end: 'ok', sent: 2 });
  }
  for (let i = 0; i < 12; i++) assert.ok(!b.headers({ requestId: 'eş' + i, statusCode: 407 }).some((r) => r?.cancel));
  // Yönlendirme zinciri: aynı istek kimliği, her adreste yeni bağlantı ve yeni 407.
  b.authCache = 'secret';
  for (let i = 0; i < 12; i++) {
    assert.ok(!b.headers({ requestId: 'zincir', statusCode: 407 }).some((r) => r?.cancel));
    assert.deepEqual(await b.ffSignIn({ host: '31.5.0.1', port: 8080, pass: 'secret', requestId: 'zincir' }), { end: 'ok', sent: 1 });
  }
});

// ---------------------------------------------------------------- K6 / K7

test('K6: checkIp yalnızca doğrulanmış alanları döndürür; konum yanıtı ölçülen değerleri ezemez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1);
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  const hostile = [
    { status: 'success', countryCode: ['US'], country: '<img src=x onerror=alert(1)>', city: { x: 1 }, isp: 'x', query: '1.1.1.1', ip: '6.6.6.6', ms: '<b>', realIp: '7.7.7.7', only: 99, html: '<script>' },
    { status: 'success', countryCode: 'us', country: 'x'.repeat(500), city: 5, ip: ['6.6.6.6'] },
    [1, 2],
    null,
    'metin',
  ];
  for (const body of hostile) {
    b.net.on('ip-api.com', ({ u }) => (u.pathname.startsWith('/json/3') ? { json: body } : null));
    const r = await b.cmd('checkIp', { real: true });
    assert.deepEqual(Object.keys(r).sort(), ['city', 'country', 'countryCode', 'ip', 'ms', 'only', 'realIp'].filter((k) => r[k] !== undefined), JSON.stringify(body));
    assert.deepEqual([r.ip, typeof r.ms, r.realIp, r.only, r.countryCode, r.city], ['31.1.0.1', 'number', REAL_IP, 0, undefined, undefined]);
    assert.ok(r.country === undefined || (typeof r.country === 'string' && r.country.length <= 80));
  }
  // Düzgün yanıtın alanları gelir.
  b.net.routes.length = 0;
  assert.deepEqual(await b.cmd('checkIp'), { ip: '31.1.0.1', ms: 140, realIp: REAL_IP, countryCode: 'DE', country: 'Germany', city: 'Berlin', only: 0 });
});

test('K7: uzak yanıttaki metin olmayan ülke kodu / şehir hiçbir kayda yazılmaz', async (t) => {
  const raw = { ...FRESH, country: undefined, city: undefined };
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', ...raw }), px({ host: '31.1.0.2', ...raw })], settings: { siteTest: false } }) });
  online(b, P1, P2);
  const hostile = (q) => ({ status: 'success', countryCode: ['US'], country: ['<img src=x onerror=alert(1)>'], city: { a: 1 }, isp: 5, query: q });
  b.net.on('ip-api.com', ({ u, body, src }) => ({ json: u.pathname.startsWith('/batch') ? JSON.parse(body).map(hostile) : hostile(u.pathname.split('/')[2] || src) }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true); // bağlanırken de konum sorulur
  await b.advance(10000);
  const st = await b.state();
  assert.equal(checks(b, /ip-api\.com\/(batch|json\/3)/).length, 2);
  for (const p of [...st.proxies, ...b.local.proxies]) {
    assert.equal(p.status, 'alive');
    for (const k of ['country', 'countryName', 'city', 'isp']) assert.equal(p[k], undefined, k);
  }
  assert.deepEqual([b.badge.text, b.badge.icon], ['ON', 'icons/on16.png']);
  // Dizi olmayan / bozuk satırlı yanıt işi düşürmez.
  await b.cmd('setEnabled', { enabled: false });
  b.net.on('ip-api.com', { json: [null, 5, 'x', { status: 'success', query: {}, countryCode: 7 }] });
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const lines = await b.logs();
  assert.deepEqual([count(lines, 'log.jobError'), count(lines, 'log.jobDone')], [0, 2]);
});

test('K7: eski sürümün bozduğu kayıtlar açılışta onarılır; init tamamlanır ve komutlar çalışır', async (t) => {
  const bad = { ...px({ host: '31.1.0.1' }), country: ['US'], countryName: { a: 1 }, city: 7, isp: null };
  const b = await mockBrowser(t, {
    local: {
      markKey: TOKEN, realIp: REAL_IP, settings: 'bozuk', sources: [null, 5, { id: 'fpl', enabled: false }], active: on(P1),
      proxies: [bad, px({ host: '31.1.0.2' }), null, 'metin', { host: 'kimliksiz', port: 1, mine: true }, { id: 5, type: 'http', host: 'x', fav: true }, { id: 'http://y:1', type: 'http', host: ['y'], mine: true }],
    },
  });
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => p.id), [P1, P2]);
  for (const k of ['country', 'countryName', 'city', 'isp']) assert.equal(by(st, P1)[k], undefined, k);
  assert.deepEqual([st.settings.timeout, st.settings.syncCreds, st.sources.find((s) => s.id === 'fpl').enabled], [8000, false, false]);
  // Rozet çizildi, kayıtlı bağlantı yürürlükte.
  assert.deepEqual([b.badge.text, b.badge.icon], ['ON', 'icons/on16.png']);
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080');
  await b.advance(2000);
  assert.deepEqual(b.local.proxies.map((p) => [p.id, p.country]), [[P1, undefined], [P2, 'DE']]); // onarılan liste kaydedildi
  const ui = await b.openPort();
  await b.advance(10);
  assert.deepEqual([ui.messages[0].type, ui.messages[0].state.proxies.length], ['full', 2]);
  assert.deepEqual(await b.cmd('setEnabled', { enabled: false }), { ok: true });
  assert.equal(b.proxy.value, null);
});

test("K7: init, geç adımları hata verse de tamamlanır (alarm ve rozet API'si bozuk): proxy kapatılabilir", async (t) => {
  const b = await mockBrowser(t, { boot: false, local: local({ proxies: three(), active: on(P1) }) });
  b.apiFail['alarms.'] = 'alarms broke';
  b.apiFail['action.'] = 'badge broke';
  await b.boot();
  await b.advance(500);
  const st = await b.state();
  assert.ok(logsOf(st).includes('log.jobError {"label":"init","err":"alarms broke"}'), logsOf(st).join(' | '));
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080'); // kayıtlı bağlantı yürürlükte
  assert.deepEqual(await b.cmd('setEnabled', { enabled: false }), { ok: true });
  assert.equal(b.proxy.value, null);
});

test('K10/K28: sayfadan gelen ayarlar doğrulanarak kaydedilir (boş sayı, geçersiz adres, bozuk liste)', async (t) => {
  const b = await mockBrowser(t, { local: local() });
  await b.cmd('saveSettings', { settings: { timeout: 0, concurrency: null, sslTimeout: '', watchMinutes: 0, recheckMinutes: 2, judgeUrl: 'https://not-http.example/', bypass: ['<local>', 'Örnek.COM', 5], sites: 'yok', bilinmeyen: 1 } });
  const s = (await b.state()).settings;
  assert.deepEqual([s.timeout, s.concurrency, s.sslTimeout, s.watchMinutes, s.recheckMinutes, s.judgeUrl], [1000, 100, 10000, 1, 5, 'http://httpbin.org/get']);
  assert.deepEqual([s.bypass, 'bilinmeyen' in s, Array.isArray(s.sites)], [['<local>', 'xn--rnek-4qa.com'], false, true]);
  assert.deepEqual(b.local.settings, s);
});

// ---------------------------------------------------------------- K8

test('K8: 16 MB sınırını aşan liste gövdesi sınırda kesilir; yarım kalan satır proxy sayılmaz', async (t) => {
  const MB = 1 << 20;
  const enc = new TextEncoder();
  // 1 MB'lik parça: baş ve son metni dışında boş satırlardan oluşur.
  const chunk = (head, tail = '') => {
    const a = new Uint8Array(MB).fill(10);
    a.set(enc.encode(head));
    a.set(enc.encode(tail), MB - tail.length);
    return a;
  };
  function* body() {
    yield chunk('45.8.0.1:8080\n45.8.0.2:8080\n');
    for (let i = 1; i < 15; i++) yield chunk('');
    yield chunk('', '\n45.8.0.3:8080\n45.8.0.4:80'); // 16 MB sınırı "45.8.0.4:8080" satırının ortasına düşer
    yield chunk('80\n45.8.0.5:8080\n');
    for (let i = 17; i < 24; i++) yield chunk(`45.8.1.${i}:8080\n`);
  }
  const b = await mockBrowser(t, { local: local({ sources: [PLAIN] }) });
  b.net.on('lists.example', { chunks: body });
  await b.cmd('download', { ids: [PLAIN.id], test: false });
  await b.advance(5000);
  const st = await b.state();
  assert.equal(st.job, null);
  assert.deepEqual(st.proxies.map((p) => p.id).sort(), ['http://45.8.0.1:8080', 'http://45.8.0.2:8080', 'http://45.8.0.3:8080']);
  assert.equal(count(logsOf(st), 'log.dlTruncated {"name":"düz liste · HTTP","mb":16}'), 1);
  const q = b.requests.find((x) => x.url.includes('lists.example'));
  assert.ok(q.bodyBytes >= 16 * MB && q.bodyBytes <= 18 * MB && q.bodyCancelled, `okunan: ${q.bodyBytes}`); // gerisi indirilmedi
});

test("K8: liste 200.000 proxy'de dolar; fazlası eklenmez ve bir kez bildirilir", async (t) => {
  const b = await mockBrowser(t, { boot: false, local: local({ sources: [PLAIN] }) });
  b.local.proxies = Array.from({ length: 199998 }, (_, i) => {
    const host = `45.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
    return { id: `http://${host}:80`, type: 'http', host, port: 80, status: 'dead', country: 'DE' };
  });
  await b.boot();
  await b.advance(100);
  b.net.on('lists.example', '46.0.0.1:8080\n46.0.0.2:8080\n46.0.0.3:8080\n46.0.0.4:8080\n46.0.0.5:8080\n');
  await b.cmd('download', { ids: [PLAIN.id], test: false });
  await b.advance(5000);
  assert.equal(b.local.proxies.length, 200000);
  assert.deepEqual(b.local.proxies.slice(-2).map((p) => p.id), ['http://46.0.0.1:8080', 'http://46.0.0.2:8080']);
  const lines = await b.logs();
  assert.equal(count(lines, 'log.listFull {"max":200000}'), 1);
  assert.ok(lines.includes('log.dlFound {"name":"düz liste · HTTP","n":5,"fresh":2}'));
});

test('K8: gövdesi hiç bitmeyen yanıt zaman aşımıyla kesilir (iş asılı kalmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })], settings: { ...QUIET, sslTest: false, timeout: 3000 } }) });
  b.net.proxies['31.1.0.1:8080'] = { https: false };
  // Proxy başlıkları ve gövdenin başını yollar, gerisi hiç gelmez.
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' ? null : { chunks: ['{"origin":"31.1.0.1"'], hang: true }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(30000);
  const st = await b.state();
  assert.deepEqual([st.job, by(st, P1).status, by(st, P1).error], [null, 'dead', 'timeout']);
  assert.deepEqual(checks(b).map((q) => [q.status, q.tDone - q.t]), [[200, 140], [200, 140]]); // yanıt başladı; çalışan proxy iki kez denendi
});

// ---------------------------------------------------------------- K11 / K12

test('K11: çalışan gönderim alarmıyla uyandığında açılıştaki alma gönderimi yutmaz', async (t) => {
  const b = await mockBrowser(t, { boot: false, local: local({ proxies: [px({ host: '31.1.0.1', fav: true })], sync: { deviceId: 'dev-A', settingsTs: 0, sourcesTs: 0, chrome: {}, drive: {} } }) });
  await b.fireAlarm('syncPush'); // uyuyan çalışan bu olayla başlar: açılış alması ve alarmın gönderimi aynı anda istenir
  await b.advance(5000);
  assert.deepEqual([b.boots.length, b.sync.pxs_meta?.device, b.syncSnapshot()?.proxies.length], [1, 'dev-A', 1]);
  assert.ok(b.local.sync.chrome.lastPush > 0 && b.local.sync.chrome.lastCheck > 0);
});

test('K11: aynı anda gelen senkron istekleri düşürülmez (hepsi bir gönderim tamamlandıktan sonra yanıtlanır)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', fav: true })] }) });
  const writes = () => b.apiLog.filter((a) => a.api === 'storage.sync.set').length;
  b.apiDelay['storage.sync.set'] = 300;
  const replies = [b.send({ cmd: 'syncNow' }), b.send({ cmd: 'syncNow' })];
  await b.advance(100); // ilk gönderim sürüyor
  replies.push(b.send({ cmd: 'syncNow' }));
  await b.advance(5000);
  for (const r of await Promise.all(replies)) assert.ok(r.ok && r.data.chrome.lastPush > 0, JSON.stringify(r));
  assert.ok(writes() >= 2 && writes() <= 3, String(writes())); // süren işin ardından gelen istek ayrıca çalışır (sırada bekleyenler birleşebilir)
  assert.equal(b.sync.pxs_meta.count, 1);
});

test('K12: çalışan yeniden başladığında alarmlar yeniden kurulmaz (geri sayım baştan başlamaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ settings: { ...QUIET, recheckMinutes: 30 } }) });
  const due = Object.fromEntries([...b.alarms.values()].map((a) => [a.name, a.scheduledTime]));
  assert.deepEqual(Object.keys(due).sort(), ['mineRefresh', 'recheck', 'syncPull', 'watch']);
  // MV3 servis çalışanı sık sık sonlanıp yeniden başlar: 10 dakikada 12 kez.
  for (let i = 0; i < 12; i++) {
    await b.advance(50000);
    await b.restart();
  }
  assert.deepEqual(b.alarmLog.filter((l) => l.op !== 'fire').map((l) => l.op + ' ' + l.name), ['create syncPull', 'create watch', 'create recheck', 'create mineRefresh']);
  assert.deepEqual([b.alarms.get('syncPull').scheduledTime, b.alarms.get('recheck').scheduledTime], [due.syncPull, due.recheck]);
  await b.advance(6 * MIN);
  assert.deepEqual(b.alarmLog.filter((l) => l.op === 'fire' && l.name === 'syncPull').map((l) => l.t), [due.syncPull]); // 15. dakikada çaldı
  // Aralığı değişen alarm yeniden kurulur, kapatılan silinir.
  await b.cmd('saveSettings', { settings: { watchMinutes: 5, recheckMinutes: 0 } });
  assert.deepEqual([b.alarms.get('watch').periodInMinutes, b.alarms.has('recheck'), b.alarms.get('syncPull').periodInMinutes], [5, false, 15]);
});

test('K12: açılıştaki alma her uyanışta yinelenmez; son yoklama (başarısız olsa da) 14 dakikadan eskiyse yapılır', async (t) => {
  const pulls = (x) => x.apiLog.filter((a) => a.api === 'storage.sync.get').length;
  const b = await mockBrowser(t, { local: local() });
  assert.equal(pulls(b), 1); // hiç yoklanmamış: ilk açılışta alınır
  for (let i = 0; i < 5; i++) {
    await b.advance(MIN);
    await b.restart();
  }
  assert.equal(pulls(b), 1);
  await b.advance(11 * MIN); // 15 dakikalık alarm
  assert.equal(pulls(b), 2);
  await b.restart();
  assert.equal(pulls(b), 2);
  b.close();
  for (const [ago, want] of [[13, 0], [15, 1]]) {
    const c = await mockBrowser({ local: local({ sync: { deviceId: 'dev-A', chrome: { lastCheck: START - ago * MIN }, drive: {} } }) });
    try {
      assert.equal(pulls(c), want, `${ago} dk önce yoklanmış`);
    } finally {
      c.close();
    }
  }
  // Başarısız yoklama da sayılır: her uyanışta yeniden denenmez.
  const d = await mockBrowser(t, { boot: false, local: local() });
  d.apiFail['storage.sync.get'] = 'sync down';
  await d.boot();
  await d.advance(100);
  assert.ok(d.local.sync.chrome.lastCheck >= START && d.local.sync.chrome.error === 'sync down');
  await d.restart();
  assert.equal(pulls(d), 1);
});

test('K12: bir saat boyunca (çalışan boşta sonlanıp alarmlarla uyanırken) uzak kopya yalnızca ~15 dakikada bir yoklanır', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local() });
  await b.advance(60 * MIN);
  const pulls = b.apiLog.filter((a) => a.api === 'storage.sync.get').map((a) => Math.round((a.t - START) / MIN));
  assert.ok(b.boots.length > 30 && b.kills.length > 30, `${b.boots.length} başlatma`); // 2 dakikalık alarm her seferinde uyandırdı
  assert.ok(pulls.length >= 4 && pulls.length <= 6, pulls.join());
  for (let i = 1; i < pulls.length; i++) assert.ok(pulls[i] - pulls[i - 1] >= 14, pulls.join());
  assert.deepEqual(b.alarmLog.filter((l) => l.op !== 'fire').map((l) => l.op + ' ' + l.name), ['create syncPull', 'create watch', 'create mineRefresh']);
  assert.equal(b.alarmLog.filter((l) => l.op === 'fire' && l.name === 'syncPull').length, 4);
});

test('K12: bir aralıktan uzağa kurulu kalmış alarm (sistem saati geri alınmış) yeniden kurulur', async (t) => {
  const b = await mockBrowser(t, { local: local() });
  const names = ['syncPull', 'watch', 'mineRefresh'];
  for (const n of names) b.alarms.get(n).scheduledTime = b.now + 400 * 24 * 60 * MIN;
  const from = b.alarmLog.length;
  await b.restart();
  assert.deepEqual(b.alarmLog.slice(from).filter((l) => l.op !== 'fire').map((l) => l.op + ' ' + l.name), names.map((n) => 'replace ' + n));
  assert.deepEqual(names.map((n) => Math.round((b.alarms.get(n).scheduledTime - b.now) / MIN)), [15, 2, 1]);
});

// ---------------------------------------------------------------- K10

// Saati bir süre ileride kalmış cihaz: damgaları ve "son gönderim / yoklama" anları ileridedir. Düzeltilmezse saat
// düzelince de o tarihe dek hiç göndermez, hiç almaz ve her birleştirmeyi kazanır.
test('K10: saati ileride kalmış kurulum açılışta damgalarını düzeltir; senkron yeniden alır ve gönderir', async (t) => {
  const FUTURE = START + 400 * 24 * 60 * MIN;
  // Başka bir cihazın (saati doğru) hesaptaki özeti.
  const realNow = Date.now;
  Date.now = () => START - 5 * MIN;
  let remote;
  try {
    remote = await packForChromeSync({ proxies: [px({ host: '31.9.9.9', fav: true, flagTs: START - 5 * MIN })], settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, device: 'dev-B', creds: false });
  } finally {
    Date.now = realNow;
  }
  const stuck = { seenTs: FUTURE, lastPush: FUTURE, lastPull: FUTURE, lastCheck: FUTURE };
  const b = await mockBrowser(t, {
    sync: remote.items,
    local: local({
      proxies: [px({ host: '31.1.0.1', fav: true, flagTs: FUTURE, lastCheck: FUTURE })],
      sync: { deviceId: 'dev-A', settingsTs: FUTURE, sourcesTs: FUTURE, keyTs: { timeout: FUTURE }, srcTs: { fpl: FUTURE }, srcDel: [['custom-x', FUTURE]], chrome: stuck, drive: {} },
    }),
  });
  // Açılışta düzeltilir ve kaydedilir; gönderim alarmı da yakına kurulur.
  const sy = b.local.sync;
  assert.deepEqual([sy.settingsTs, sy.sourcesTs, sy.keyTs.timeout, sy.srcTs.fpl, sy.srcDel[0][1], sy.chrome.seenTs].map((x) => x <= b.now), Array(6).fill(true));
  assert.ok(b.alarms.get('syncPush').scheduledTime <= b.now + 3 * MIN);
  await b.advance(3 * MIN);
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => p.host).sort(), ['31.1.0.1', '31.9.9.9']); // diğer cihazın özeti alındı
  assert.ok(by(st, P1).lastCheck <= b.now && by(st, P1).flagTs <= b.now);
  const snap = b.syncSnapshot();
  assert.deepEqual([b.sync.pxs_meta.device, snap.proxies.length, snap.ts <= b.now, snap.settingsTs <= b.now], ['dev-A', 2, true, true]);
  assert.ok(b.local.sync.chrome.lastPush <= b.now && b.local.sync.chrome.lastPush > START);
});

// ---------------------------------------------------------------- K13 / K14 / K33

test('K13: canlılık kontrolü sürerken proxy kapatılırsa kontrolün sonucu hiçbir şeyi değiştirmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P2, P3);
  b.net.proxies['31.1.0.1:8080'] = { hang: true }; // kontrol zaman aşımına dek sürer
  await b.fireAlarm('watch');
  await b.advance(1000);
  assert.deepEqual(await b.cmd('setEnabled', { enabled: false }), { ok: true });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.active.enabled, st.active.failed ?? null, b.local.active.enabled, b.proxy.value], [false, null, false, null]);
  // PAC'siz giden denemeler sağlam adayları "doğrudan" diye ölü işaretlemez; kapatılan proxy yeniden açılmaz.
  assert.deepEqual(st.proxies.map((p) => [p.status, p.fail]), [['alive', 0], ['alive', 0], ['alive', 0]]);
  assert.deepEqual([count(logsOf(st), 'log.watchFail'), count(logsOf(st), 'log.autoSwitch')], [0, 0]);
});

test('K13: canlılık kontrolü sürerken başka bir proxy seçilirse yeni seçim ezilmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P2, P3);
  b.net.proxies['31.1.0.1:8080'] = { hang: true };
  await b.fireAlarm('watch');
  await b.advance(1000);
  assert.equal((await b.cmd('connect', { id: P2 })).ok, true);
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.active.enabled, st.active.id, st.active.failed, b.local.active.id], [true, P2, null, P2]);
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.2:8080');
  assert.deepEqual([by(st, P1).status, count(logsOf(st), 'log.watchFail'), count(logsOf(st), 'log.autoSwitch')], ['alive', 0, 0]);
});

test('K14: ağ kesikken hiçbir proxy ölü işaretlenmez, geçiş yapılmaz; uyarı kesinti başına bir kez yazılır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P1, P2, P3);
  b.net.up = false;
  for (let i = 0; i < 4; i++) {
    await b.fireAlarm('watch');
    await b.advance(30000);
  }
  let st = await b.state();
  assert.deepEqual(st.proxies.map((p) => [p.status, p.fail]), [['alive', 0], ['alive', 0], ['alive', 0]]);
  assert.deepEqual([st.active.id, st.active.failed ?? null, count(logsOf(st), 'log.watchNetDown')], [P1, null, 1]);
  // Ağ geldi, proxy gerçekten ölü: işaretlenir ve geçilir.
  b.net.up = true;
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  await b.fireAlarm('watch');
  await b.advance(30000);
  st = await b.state();
  assert.deepEqual([st.active.enabled, st.active.id, st.active.failed ?? null, by(st, P1).status], [true, P2, null, 'dead']);
  b.net.up = false;
  await b.fireAlarm('watch');
  await b.advance(30000);
  assert.equal(count(await b.logs(), 'log.watchNetDown'), 2); // yeni kesinti yeniden bildirilir
});

test('K14: çalışan proxy tek hatayla ölü sayılmaz, hemen bir kez daha denenir; iki hata tek test sayılır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })], active: on(P1) }) });
  online(b, P1, P2, P3, 'http://31.1.0.4:8080');
  // Canlılık kontrolü: test sunucusuna ilk deneme düşer, ikincisi geçer.
  let fail = 1;
  b.net.on((url) => /__pxc=[^&]*~31\.1\.0\.1~/.test(url), () => (fail-- > 0 ? { error: 'proxy' } : null));
  await b.fireAlarm('watch');
  await b.advance(5000);
  let st = await b.state();
  assert.deepEqual([by(st, P1).status, by(st, P1).fail, st.active.failed ?? null, count(logsOf(st), 'log.watchFail'), checks(b).length], ['alive', 0, null, 0, 2]);
  // Test işi: çalışan proxy yeniden denenir, yeni proxy denenmez.
  b.net.proxies['31.1.0.2:8080'].failNext = 1;
  b.net.proxies['31.1.0.4:8080'].failNext = 1;
  await b.cmd('test', { ids: [P2, 'http://31.1.0.4:8080'] });
  await b.advance(30000);
  st = await b.state();
  assert.deepEqual([st.job, by(st, P2).status, by(st, P2).fail, by(st, 'http://31.1.0.4:8080').status], [null, 'alive', 0, 'dead']);
  assert.deepEqual([checks(b, /__pxc=[^&]*~31\.1\.0\.2~/).length, checks(b, /__pxc=[^&]*~31\.1\.0\.4~/).length], [2, 1]);
  // Denemelerin hepsi düşerse ölü; hata sayacı bir artar.
  b.net.proxies['31.1.0.1:8080'].dead = true;
  await b.fireAlarm('watch');
  await b.advance(5000);
  st = await b.state();
  assert.deepEqual([by(st, P1).status, by(st, P1).fail, st.active.failed, count(logsOf(st), 'log.watchFail')], ['dead', 1, 'connect', 1]);
});

const marks = (st) => st.proxies.map((p) => [p.status, p.fail, !!p.checking].join()).join(' ');

test('K14: test sunucusu hiç yanıt vermiyorsa (doğrudan da, proxy üzerinden de) hiçbir proxy ölü işaretlenmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  online(b, P1, P2, P3, 'http://31.1.0.4:8080');
  b.net.on('httpbin.org', { status: 503, body: '<html>503 Service Temporarily Unavailable</html>' });
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, marks(st)], [null, 'alive,0,false alive,0,false alive,0,false new,0,false']);
  assert.ok(logsOf(st).includes('log.judgeIndirect {"judge":"httpbin.org"}'));
  assert.ok(logsOf(st).includes('log.judgeUnsure {"judge":"httpbin.org","n":4}'));
  assert.ok(logsOf(st).includes('log.result {"alive":0,"dead":0}'));
});

test('K14: test sunucusu test sürerken düşerse hiçbir proxy ölü işaretlenmez (baştaki yoklama kanıt sayılmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  online(b, P1, P2, P3, 'http://31.1.0.4:8080');
  // Test başındaki doğrudan yoklama geçer; ardından sunucu herkese (proxy'lerden gelen isteklere de) 503 verir.
  let probes = 0;
  b.net.on('httpbin.org', (q) => (isJudge(q.u) && (q.directive !== 'DIRECT' || probes++ > 0) ? { status: 503, body: 'down' } : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, marks(st)], [null, 'alive,0,false alive,0,false alive,0,false new,0,false']);
  assert.deepEqual([count(logsOf(st), 'log.judgeUnsure'), count(logsOf(st), 'log.judgeIndirect'), count(logsOf(st), 'log.judgeLost')], [1, 0, 0]);
});

test("K14: test sunucusuna yalnızca doğrudan ulaşılamıyorsa test yapılır; ölü proxy, yanıt veren proxy'ler kanıt sayılarak işaretlenir", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  online(b, P1, P2, 'http://31.1.0.4:8080');
  b.net.proxies['31.1.0.3:8080'] = { dead: true };
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' ? { status: 503, body: 'blocked' } : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  let st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.status).join()], [null, 'alive,alive,dead,alive']);
  assert.deepEqual([count(logsOf(st), 'log.judgeIndirect'), count(logsOf(st), 'log.judgeUnsure'), count(logsOf(st), 'log.judgeLost')], [1, 0, 0]);
  // Yalnızca ölü proxy yeniden denenir: listede bilinen çalışan proxy'ler tanık olur.
  b.requests.length = 0;
  await b.cmd('test', { ids: [P3] });
  await b.advance(MIN);
  st = await b.state();
  assert.deepEqual([st.job, by(st, P3).status, by(st, P3).fail, count(logsOf(st), 'log.judgeUnsure')], [null, 'dead', 2, 0]);
  assert.ok(checks(b, /__pxc=[^&]*~31\.1\.0\.[124]~/).length >= 1);
});

test('K14: kanıtsız sonuçlar art arda sürerse test durur (kesintide liste boşuna taranmaz); hiçbir proxy işaretlenmez', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => px({ host: `31.20.${i >> 8}.${i & 255}`, ...FRESH }));
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), ...many] }) });
  online(b, P1, P2, P3);
  b.net.up = false;
  await b.cmd('test', { filter: 'all' });
  await b.advance(6000);
  assert.equal((await b.state()).job, null); // olumsuz karar hatırlanır: kesinti birkaç saniyede anlaşılır
  await b.advance(3 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.status === 'dead' || p.fail || p.checking).length], [null, 0]);
  assert.deepEqual([count(logsOf(st), 'log.judgeLost'), count(logsOf(st), 'log.jobStopped'), count(logsOf(st), 'log.judgeUnsure')], [1, 1, 0]);
  assert.ok(checks(b).length < 453 * 2);
});

test('K14: çalışan proxy, başarısızlığından önce gelmiş kanıtla ölü işaretlenmez (kanıt sonuçtan sonra aranır)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.2' })], settings: { ...QUIET, sslTest: false, timeout: 3000 } }) });
  b.net.proxies['31.1.0.1:8080'] = { delay: 2500 }; // üçüncü saniyeye doğru yanıt verir: o anki kanıt
  b.net.proxies['31.1.0.2:8080'] = { hang: true }; // iki deneme: altıncı saniyede zaman aşımı
  await b.cmd('test', { filter: 'all' });
  await b.advance(4000);
  assert.equal(by(await b.state(), P1).checking ?? false, false); // P1 yanıtladı
  b.net.up = false; // kanıttan sonra, sonuçtan önce ağ kesilir
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, marks(st)], [null, 'alive,0,false alive,0,false']);
  assert.equal(count(logsOf(st), 'log.judgeUnsure {"judge":"httpbin.org","n":1}'), 1);
});

test('K14: test sürerken ağ kesilirse sıradaki (hemen hata veren) proxy\'ler az önceki kanıtla toplu hâlde ölü işaretlenmez', async (t) => {
  const hosts = Array.from({ length: 60 }, (_, i) => `31.2.0.${i + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, concurrency: 10 } }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = { delay: 500 };
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => checks(b).filter((q) => q.done === 'ok').length >= 10, 10000)); // ilk on proxy yanıt verdi
  b.net.up = false;
  await b.advance(MIN);
  const st = await b.state();
  const n = (s) => st.proxies.filter((p) => p.status === s).length;
  // Kesinti anında yolda olanlar yanıtını aldı; sonrakiler denendi ama sonuçları yazılmadı.
  assert.deepEqual([st.job, n('alive'), n('dead'), n('new')], [null, 20, 0, 40]);
  assert.equal(count(logsOf(st), 'log.judgeUnsure {"judge":"httpbin.org","n":40}'), 1);
});

test('K14: kesinti bitince test sürer: yanıt veren bir proxy olumsuz kararı kaldırır, sonraki ölü proxy işaretlenir', async (t) => {
  const hosts = Array.from({ length: 11 }, (_, i) => `31.2.0.${i + 1}`);
  const b = await mockBrowser(t, { boot: false, local: local({ proxies: hosts.map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, concurrency: 5, timeout: 1000 } }) });
  // İlk beşi kesintide denenir; altıncı çalışır, sonraki dördü yanıt vermez, sonuncusu bağlantıyı reddeder.
  b.net.proxies['31.2.0.6:8080'] = {};
  for (const h of hosts.slice(6, 10)) b.net.proxies[h + ':8080'] = { hang: true };
  await b.boot();
  await b.advance(100);
  b.net.up = false;
  await b.cmd('test', { filter: 'all' });
  await b.advance(1000);
  b.net.up = true; // olumsuz karar verilmeden önce ağ geri gelir
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.status[0]).join('')], [null, 'nnnnnaddddd']);
  assert.equal(count(logsOf(st), 'log.judgeUnsure {"judge":"httpbin.org","n":5}'), 1);
});

test('K14: HTTPS aşamasında ağ kesilirse proxy "yalnız HTTP" diye işaretlenmez (HTTPS durumu olduğu gibi kalır)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.2', ...FRESH })], settings: { ...QUIET, timeout: 3000 } }) });
  online(b, P1);
  b.net.proxies['31.1.0.2:8080'] = { hang: true }; // HTTP aşamasını üçüncü saniyeye dek açık tutar
  await b.cmd('test', { filter: 'all' });
  await b.advance(2000);
  b.net.up = false; // HTTPS aşaması başlamadan ağ kesilir
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, by(st, P1).status, by(st, P1).ssl, by(st, P1).sslError ?? null], [null, 'alive', true, null]);
  assert.ok(checks(b, /cdn-cgi\/trace/).length > 0); // HTTPS denemesi yapıldı, sonucu yazılmadı
});

test('K14: site aşamasında ağ kesilirse eski site sonuçları yerinde kalır', async (t) => {
  const b = await mockBrowser(t, { local: siteLocal({ proxies: [...siteLocal().proxies, px({ host: '31.1.0.3', ...FRESH })], settings: { geo: false, sslTest: false, sites: [YT, SHOP], timeout: 3000 } }) });
  online(b, P1, P2);
  b.net.proxies['31.1.0.3:8080'] = { hang: true }; // HTTP aşamasını üçüncü saniyeye dek açık tutar
  await b.cmd('test', { filter: 'all' });
  await b.advance(2000);
  b.net.up = false; // site aşaması başlamadan ağ kesilir
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, by(st, P1).sites, by(st, P2).sites], [null, { [YT]: { ok: true, ms: 111 }, [SHOP]: { ok: true, ms: 222 } }, undefined]);
  assert.ok(b.requests.some((q) => q.url.startsWith(YT) && q.t > START + 2000)); // siteler denendi, sonucu yazılmadı
});

test('K14: çalışan proxy tek bir 5xx yanıtıyla ölü sayılmaz (bir kez daha denenir); çalışmayan proxy yeniden denenmez', async (t) => {
  const P4 = 'http://31.1.0.4:8080';
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  online(b, P1, P2, P3, P4);
  // Proxy'nin kendi geçici hatası: her proxy'den geçen ilk istek 502 alır. Sunucu doğrudan yanıt veriyor.
  const hit = new Set();
  b.net.on('httpbin.org', (q) => (q.directive !== 'DIRECT' && !hit.has(q.directive) ? (hit.add(q.directive), { status: 502, body: 'Bad Gateway' }) : null));
  await b.cmd('test', { ids: [P2, P4] });
  await b.advance(30000);
  const st = await b.state();
  assert.deepEqual([st.job, by(st, P2).status, by(st, P2).fail, by(st, P4).status, by(st, P4).error], [null, 'alive', 0, 'dead', 'http:502']);
  assert.deepEqual([checks(b, /__pxc=[^&]*~31\.1\.0\.2~/).length, checks(b, /__pxc=[^&]*~31\.1\.0\.4~/).length], [2, 1]);
  assert.deepEqual([count(logsOf(st), 'log.judgeLost'), count(logsOf(st), 'log.judgeUnsure')], [0, 0]);
});

test('K33: bağlanma doğrulamasının düşürdüğü hata yalnızca aynı doğrulamayla kalkar (düz HTTP kontrolü yeşile çeviremez)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.net.proxies['31.1.0.1:8080'] = { https: false }; // test sunucusuna (HTTP) yanıt verir, HTTPS taşımaz
  assert.deepEqual(await b.cmd('connect', { id: P1 }), { ok: false, error: 'connect' });
  for (let i = 0; i < 2; i++) {
    await b.fireAlarm('watch');
    await b.advance(30000);
  }
  let st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.failed, b.badge.icon], [P1, 'connect', 'connect', 'icons/bad16.png']);
  assert.deepEqual(checks(b), []); // zayıf kontrol hiç yapılmadı
  b.net.proxies['31.1.0.1:8080'] = {};
  await b.fireAlarm('watch');
  await b.advance(30000);
  st = await b.state();
  assert.deepEqual([st.active.failed, by(st, P1).ssl, b.badge.icon], [null, true, 'icons/on16.png']);
});

test("K33: proxy hatası olayı ölü proxy'yi 5 saniyede bir yoklatmaz (kontrol sürerken ve sonraki 60 saniyede yok sayılır)", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) }); // P1 sahte ağda yok: ölü
  b.pageFetch('https://example.com/').catch(() => {}); // kullanıcının açılmayan sayfası → onProxyError
  await b.advance(110000);
  let st = await b.state();
  // Tek kontrol (iki deneme ve bağlantı doğrulaması); kontrolün kendi başarısız istekleri yenisini başlatmadı.
  assert.deepEqual([checks(b).length, checks(b, VERIFY).length], [2, 3]);
  assert.deepEqual([by(st, P1).status, by(st, P1).fail, st.active.failed, count(logsOf(st), 'log.watchFail')], ['dead', 1, 'connect', 1]);
  // Bekleme bittikten sonraki hata yeniden kontrol ettirir (kayıtlı hata var: bağlantı doğrulamasıyla).
  b.pageFetch('https://example.com/').catch(() => {});
  await b.advance(8000);
  st = await b.state();
  assert.deepEqual([checks(b).length, checks(b, VERIFY).length, count(logsOf(st), 'log.watchFail')], [2, 6, 2]);
});

// ---------------------------------------------------------------- K15 / K17 / K18 / K40

test('K15: "Ölüleri sil" ve Sil bağlı proxy\'yi silmez (bağlantı sessizce kapanıp trafik doğrudan çıkmaz)', async (t) => {
  const b = await mockBrowser(t, {
    local: local({ proxies: [px({ host: '31.1.0.1', status: 'dead', error: 'connect' }), px({ host: '31.1.0.2', status: 'dead' }), px({ host: '31.1.0.3' })], active: on(P1, { failed: 'connect' }) }),
  });
  assert.equal(await b.cmd('purge', { mode: 'dead' }), 1);
  let st = await b.state();
  assert.deepEqual(st.proxies.map((p) => p.id), [P1, P3]);
  assert.equal(await b.cmd('delete', { ids: [P1, P3] }), 1);
  st = await b.state();
  assert.deepEqual([st.proxies.map((p) => p.id), st.active.enabled, st.active.id], [[P1], true, P1]);
  assert.equal(count(logsOf(st), 'log.activeKept'), 1);
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080');
  await b.advance(2000);
  assert.deepEqual([b.local.proxies.map((p) => p.id), b.local.active.enabled], [[P1], true]);
  // Önce kapatılırsa silinebilir.
  await b.cmd('setEnabled', { enabled: false });
  assert.equal(await b.cmd('delete', { ids: [P1] }), 1);
});

test("K17: Durdur, HTTPS testi yapılmamış SOCKS proxy'sini HTTPS destekli saymaz", async (t) => {
  const S5 = 'socks5://31.1.0.5:1080';
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.5', type: 'socks5', port: 1080, ...FRESH }), px({ host: '31.1.0.1', ...FRESH })] }) });
  online(b, S5);
  b.net.proxies['31.1.0.1:8080'] = { hang: true }; // HTTP aşaması bu proxy yüzünden sürer
  await b.cmd('test', { filter: 'all' });
  await b.advance(2000);
  let st = await b.state();
  assert.deepEqual([st.job.phase, by(st, S5).status], ['http', 'alive']);
  await b.cmd('stop');
  await b.advance(1000);
  st = await b.state();
  assert.deepEqual([st.job, by(st, S5).status, by(st, S5).ssl ?? null, by(st, P1).status], [null, 'alive', null, 'new']);
  assert.equal(count(logsOf(st), 'log.jobStopped'), 1);
  // HTTPS testi kapalıyken (ve iş durdurulmadan) SOCKS proxy'si HTTPS destekli sayılır.
  await b.cmd('saveSettings', { settings: { sslTest: false } });
  await b.cmd('test', { ids: [S5] });
  await b.advance(MIN);
  assert.equal(by(await b.state(), S5).ssl, true);
});

test('K18: anonimliği bilinmeyen proxy en iyi aday seçiminde elit ve şeffaf olanların önüne geçmez', async (t) => {
  const b = await mockBrowser(t, {
    local: local({ proxies: [px({ host: '31.1.0.1', anon: undefined, sslMs: 50 }), px({ host: '31.1.0.2', anon: 'elite', sslMs: 300 }), px({ host: '31.1.0.3', anon: 'transparent', sslMs: 100 })], active: { ...OFF, autoSwitch: true } }),
  });
  online(b, P1, P3);
  b.net.proxies['31.1.0.2:8080'] = { https: false };
  // Son bağlanılan yok: en iyi aday (elit) seçilir; doğrulamayı geçemeyince sıradaki (şeffaf), en son bilinmeyen.
  const r = await b.cmd('connect', { id: P2 });
  assert.deepEqual([r.ok, r.switchedTo], [true, P3]);
  await b.cmd('setEnabled', { enabled: false });
  b.net.proxies['31.1.0.2:8080'] = {};
  b.local.active = OFF;
  await b.restart();
  await b.emit('command', 'toggle-proxy'); // klavye kısayolu: son bağlanılan yoksa en iyi aday
  await b.advance(5000);
  const st = await b.state();
  assert.deepEqual([st.active.enabled, st.active.id, st.active.failed], [true, P2, null]);
});

test('K31: IPv6 çıkış adresi yanıtın "ip=" satırından okunur (aynı yanıttaki tarayıcı sürümü IP sanılmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), settings: { ...QUIET, routeOnly: true, onlySites: ['example.com'] } }) });
  online(b, P1, P2);
  b.net.proxies['31.1.0.1:8080'].exit = '2001:db8::7';
  assert.equal((await b.cmd('connect', { id: P1 })).ip, '2001:db8::7');
  assert.equal(by(await b.state(), P1).exitIp, '2001:db8::7');
  assert.equal((await b.cmd('checkIp')).ip, '2001:db8::7');
  // IP'ye benzemeyen "ip=" satırı çıkış adresi sayılmaz: bağlantı doğrulanmış görünmez.
  b.net.proxies['31.1.0.2:8080'].exit = '<b>1.2.3.4</b>';
  assert.deepEqual(await b.cmd('connect', { id: P2 }), { ok: false, error: 'invalid' });
});

test('K40: Durdur yalnızca işin kendi isteklerini iptal eder (aynı anda süren IP sorgusu tamamlanır)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', ...FRESH }), px({ host: '31.1.0.2', ...FRESH })] }) });
  b.net.proxies['31.1.0.1:8080'] = b.net.proxies['31.1.0.2:8080'] = { hang: true };
  b.net.on('api.ipify.org', { body: REAL_IP + '\n', delay: 3000 });
  await b.cmd('test', { filter: 'all' });
  await b.advance(1000);
  assert.equal((await b.state()).job.phase, 'http');
  const ip = b.send({ cmd: 'checkIp' }); // işin dışında
  await b.advance(500);
  await b.cmd('stop');
  await b.advance(500);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.status + (p.checking ? '*' : '')).join()], [null, 'new,new']); // asılı istekler iptal edildi
  assert.deepEqual(checks(b).map((q) => q.done), ['aborted', 'aborted']);
  await b.advance(5000);
  assert.deepEqual([(await ip).data?.ip, checks(b, /api\.ipify\.org/).map((q) => q.done).join()], [REAL_IP, 'ok']);
});

// ---------------------------------------------------------------- K19

const YT = 'https://www.youtube.com/';
const SHOP = 'https://shop.example.com:8443/';
const siteLocal = (extra) =>
  local({
    proxies: [px({ host: '31.1.0.1', ...FRESH, sites: { [YT]: { ok: true, ms: 111 }, [SHOP]: { ok: true, ms: 222 } } }), px({ host: '31.1.0.2', ...FRESH })],
    settings: { geo: false, sslTest: false, sites: [YT, SHOP] },
    ...extra,
  });
const hostMaps = (b) => b.proxyLog.filter((l) => l.op === 'set' && Object.keys(l.hostMap || {}).length).map((l) => Object.keys(l.hostMap).sort().join());

test("K19: site testi haritası alan adıyla (portsuz) kurulur: portlu site de denenen proxy'den geçer", async (t) => {
  const b = await mockBrowser(t, { local: siteLocal() });
  online(b, P1, P2);
  b.net.on('shop.example.com', { redirect: 'https://giris.example.com/' }); // yönlendirme izlenmez; site açık sayılır
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.equal(st.job, null);
  assert.deepEqual(hostMaps(b), ['shop.example.com,www.youtube.com', 'shop.example.com,www.youtube.com']);
  assert.deepEqual(b.requests.filter((q) => q.url.includes('giris.example.com')), []);
  for (const site of [SHOP, YT]) assert.deepEqual(b.requests.filter((q) => q.url.startsWith(site)).map((q) => q.directive).sort(), ['PROXY 31.1.0.1:8080', 'PROXY 31.1.0.2:8080'], site);
  assert.deepEqual([by(st, P1).sites[SHOP], by(st, P2).sites[YT]], [{ ok: true, ms: 140 }, { ok: true, ms: 140 }]);
  assert.equal(count(logsOf(st), 'log.siteSkipOpen'), 0);
  assert.deepEqual(b.pac(), null); // iş bitince PAC kalkar
});

test("K19: Chromium'da o an bir sekmede açık olan site bu turda denenmez; eski sonucu yerinde kalır", async (t) => {
  const b = await mockBrowser(t, { local: siteLocal(), tabs: [{ id: 1, url: YT + 'watch?v=abc' }, { id: 2, url: 'chrome://newtab/' }, { id: 3 }] });
  online(b, P1, P2);
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  let st = await b.state();
  assert.deepEqual(hostMaps(b), ['shop.example.com', 'shop.example.com']);
  assert.deepEqual(b.requests.filter((q) => q.url.startsWith(YT)), []); // kullanıcının oturumu denenen proxy'lerden geçmedi
  assert.equal(count(logsOf(st), 'log.siteSkipOpen {"sites":"YouTube"}'), 1);
  assert.deepEqual([by(st, P1).sites[YT], by(st, P1).sites[SHOP], by(st, P2).sites], [{ ok: true, ms: 111 }, { ok: true, ms: 140 }, { [SHOP]: { ok: true, ms: 140 } }]);
  // Bütün siteler açıksa aşama atlanır; sekmeler okunamazsa bütün siteler denenir.
  b.tabs.push({ id: 4, pendingUrl: 'https://shop.example.com:8443/sepet' });
  b.proxyLog.length = 0;
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  st = await b.state();
  assert.deepEqual([st.job, hostMaps(b), count(logsOf(st), 'log.sitesStart')], [null, [], 1]);
  b.apiFail['tabs.query'] = 'tabs';
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  assert.deepEqual(hostMaps(b), ['shop.example.com,www.youtube.com', 'shop.example.com,www.youtube.com']);
});

test("K19: Firefox'ta site testi haritası yalnızca eklentinin kendi isteklerine uygulanır (sekmesiz her isteğe değil)", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: siteLocal({ active: on(P1) }), tabs: [{ id: 1, url: YT }] });
  online(b, P1, P2);
  // Sekmesiz (tabId -1) istekler yalnızca eklentinin değildir: başka bir eklentinin arka planı ve sitenin kendi servis
  // çalışanı da öyledir. Eklenti siteyi yoklarken dinleyiciye sorulur: aynı siteye giden her biri nereye gider?
  const foreign = (originUrl) => b.ffRequest({ url: YT + 'x', tabId: -1, originUrl, documentUrl: originUrl });
  let asked = null;
  b.net.on('www.youtube.com', () => void (asked ||= Promise.all([
    b.ffRequest(YT + 'watch', 5),
    b.ffRequest(YT + 'probe', -1),
    foreign('moz-extension://11111111-2222-3333-4444-555555555555/_generated_background_page.html'),
    foreign(YT + 'sw.js'),
    b.ffRequest({ url: YT + 'x', tabId: -1 }),
  ])));
  await b.cmd('test', { ids: [P2] });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.equal(st.job, null);
  const [tab, own, ...others] = await asked;
  const active = [{ type: 'http', host: '31.1.0.1', port: 8080 }, null];
  assert.deepEqual(tab, active); // sekme bağlı proxy'de kalır
  assert.deepEqual(own, [{ type: 'http', host: '31.1.0.2', port: 8080 }, null]); // eklentinin isteği denenen proxy'den
  assert.deepEqual(others, [active, active, active]); // başka eklenti, servis çalışanı, kaynağı bilinmeyen istek
  assert.deepEqual([count(logsOf(st), 'log.siteSkipOpen'), by(st, P2).sites[YT].ok], [0, true]); // Firefox'ta açık sekme atlanmaz
  assert.deepEqual(b.proxyLog, []); // Firefox'ta proxy.settings kullanılmaz
});

// Test isteklerinin işaretini test sunucusu, denenen proxy ve (HTTP olduğu için) ağdaki herkes görür; 60 sn geçerlidir.
test("K2/K35: Firefox'ta işaretler ve doğrudan listesi yalnızca eklentinin kendi isteklerine uygulanır", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: mineLocal({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.2' })], active: on(P1) }) });
  online(b, P1, P2);
  const active = [{ type: 'http', host: '31.1.0.1', port: 8080 }, null];
  const other = (url) => b.ffRequest({ url, tabId: -1, originUrl: 'moz-extension://11111111-2222-3333-4444-555555555555/bg.html' });
  // İndirme sürerken sağlayıcının alan adı: eklentinin isteği doğrudan, sekme ve başka eklenti bağlı proxy'den.
  b.net.on('provider.example', { body: '45.1.1.1:8000:user1:pw1\n', delay: 3000 });
  await b.cmd('download', { ids: [MINE.id], test: false });
  await b.advance(100);
  const list = 'http://provider.example/list.txt?key=SECRET';
  assert.deepEqual([await b.ffRequest(list, -1), await b.ffRequest(list, 3), await other(list)], [{ type: 'direct' }, active, active]);
  await b.advance(5000);
  assert.deepEqual([(await b.state()).job, await b.ffRequest(list, -1)], [null, active]); // indirme bitti: kural kalktı
  // Görülen işaretler: eklentinin kendi isteğinde geçerlidir, bir sekmenin ya da başka eklentinin isteğinde yok sayılır.
  await b.cmd('test', { ids: [P2] });
  await b.advance(1000);
  const viaP2 = checks(b).at(-1).url;
  const direct = b.requests.findLast((q) => /__pxd=/.test(q.url)).url;
  assert.deepEqual([await b.ffRequest(viaP2, -1), await b.ffRequest(direct, -1)], [[{ type: 'http', host: '31.1.0.2', port: 8080 }, null], { type: 'direct' }]);
  for (const ask of [(u) => b.ffRequest(u, 3), other]) assert.deepEqual([await ask(viaP2), await ask(direct)], [active, active]);
});

// ---------------------------------------------------------------- K25

const credLocal = (extra) =>
  local({
    proxies: [px({ host: '31.1.0.1', mine: true, user: 'bob', pass: 'secret', source: 'manual' }), px({ host: '31.1.0.2' })],
    sources: [{ ...MINE, enabled: false }, { ...PLAIN, enabled: false }],
    ...extra,
  });
const customIds = (snap) => snap.sources.filter((s) => s.custom).map((s) => s.id);

test('K25: şifre senkronu kapalıyken özete kullanıcı adı / şifre ve "Benim proxy\'lerim" kaynağı yazılmaz', async (t) => {
  const b = await mockBrowser(t, { local: credLocal() });
  await b.cmd('syncNow');
  let snap = b.syncSnapshot();
  assert.deepEqual([snap.proxies.map((r) => r.length), customIds(snap)], [[16, 16], [PLAIN.id]]);
  assert.ok(!/SECRET|secret|bob/.test(JSON.stringify(snap)));
  assert.ok(!('syncCreds' in snap.settings) && !('syncChrome' in snap.settings)); // cihaza özgü ayarlar taşınmaz
  // Kullanıcı açarsa yazılır.
  await b.cmd('saveSettings', { settings: { syncCreds: true } });
  await b.cmd('syncNow');
  snap = b.syncSnapshot();
  assert.deepEqual(snap.proxies.find((r) => r[1] === '31.1.0.1').slice(16, 18), ['bob', 'secret']);
  assert.deepEqual([customIds(snap), snap.sources.find((s) => s.id === MINE.id).feeds[0].url], [[MINE.id, PLAIN.id], MINE.feeds[0].url]);
});

test('K25: Firefox\'ta şifre senkronu açık olsa da "kimlik doğrulama bilgisi" veri izni yoksa şifreler yazılmaz', async (t) => {
  for (const [granted, len] of [[[], 16], [['authenticationInfo'], 19]]) {
    const b = await mockBrowser({ firefox: true, dataCollection: granted, local: credLocal({ settings: { ...QUIET, syncCreds: true } }) });
    try {
      await b.cmd('syncNow');
      assert.deepEqual([b.syncSnapshot().proxies.find((r) => r[1] === '31.1.0.1').length, customIds(b.syncSnapshot()).includes(MINE.id)], [len, len > 16]);
    } finally {
      b.close();
    }
  }
});

test('K25: tarayıcı senkronu kapatılınca hesaptaki kopya silinir (süren gönderim bittikten sonra); sonra hiçbir şey yazılmaz', async (t) => {
  const b = await mockBrowser(t, { sync: { foreign_key: 'başkasının' }, local: credLocal() });
  b.apiDelay['storage.sync.set'] = 500;
  const push = b.send({ cmd: 'syncNow' });
  await b.advance(100); // gönderim sürerken kapatılır
  const off = b.send({ cmd: 'saveSettings', settings: { syncChrome: false } });
  await b.advance(5000);
  assert.ok((await push).ok && (await off).ok);
  const st = await b.state();
  assert.deepEqual(Object.keys(b.sync), ['foreign_key']);
  assert.deepEqual([b.local.sync.chrome, st.sync.chrome.enabled], [{}, false]);
  const lines = logsOf(st).filter((l) => /^log\.sync(Pushed|Removed)/.test(l));
  assert.deepEqual(lines, ['log.syncPushed {"target":"Chrome","n":2}', 'log.syncRemoved {"target":"Chrome"}']);
  await b.cmd('syncNow');
  await b.fireAlarm('syncPush');
  await b.advance(5000);
  assert.deepEqual(Object.keys(b.sync), ['foreign_key']);
});

test("K25: chrome.storage.sync'i olmayan tarayıcıda (Opera) senkron hedefi yoktur; ayar kapatılınca hata oluşmaz", async (t) => {
  const b = await mockBrowser(t, { browserSync: false, local: credLocal() });
  let st = await b.state();
  assert.deepEqual([st.sync.chrome.available, st.sync.chrome.enabled], [false, false]);
  await b.cmd('syncNow');
  await b.cmd('saveSettings', { settings: { syncChrome: false } });
  st = await b.state();
  assert.deepEqual([st.settings.syncChrome, count(logsOf(st), 'log.sync'), b.alarms.has('syncPush')], [false, 0, false]);
});

test('K25: syncCreds kararı: yeni kurulumda kapalı, daha önce senkrona yazmış kurulumda açık; bir kez verilir ve kaydedilir', async () => {
  const cases = [
    ['yeni kurulum', {}, false],
    ['hiç göndermemiş', { settings: { lang: 'tr' }, sync: { deviceId: 'd', settingsTs: 5, sourcesTs: 0, chrome: { lastCheck: START }, drive: {} } }, false],
    ['tarayıcı senkronuna göndermiş', { settings: { lang: 'tr' }, sync: { deviceId: 'd', settingsTs: 5, sourcesTs: 0, chrome: { lastPush: 9, lastCheck: START }, drive: {} } }, true],
    ["Drive'a göndermiş", { sync: { deviceId: 'd', settingsTs: 5, sourcesTs: 0, chrome: { lastCheck: START }, drive: { lastPush: 9 } } }, true],
  ];
  for (const [title, stored, want] of cases) {
    const b = await mockBrowser({ local: stored });
    try {
      assert.deepEqual([(await b.state()).settings.syncCreds, b.local.settings], [want, { ...stored.settings, syncCreds: want }], title);
      // Sonradan (şifresiz) bir gönderim yapılmış olsa da karar yeniden verilmez.
      b.local.sync.chrome.lastPush = START;
      await b.restart();
      assert.equal((await b.state()).settings.syncCreds, want, title);
    } finally {
      b.close();
    }
  }
});

// Sahte Google Drive (appDataFolder): dosyalar bellekte tutulur.
function fakeDrive(b, files) {
  const d = { files, log: [], revoked: [], seq: 0 };
  b.net.on('oauth2.googleapis.com', (q) => (d.revoked.push(q.url), { json: {} }));
  b.net.on('www.googleapis.com', ({ u, method, body }) => {
    const id = (/\/files\/([^/]+)/.exec(u.pathname) || [])[1];
    d.log.push(`${method} ${u.pathname}`);
    if (method === 'DELETE') return d.files[id] ? (delete d.files[id], { status: 204 }) : { status: 404 };
    if (method === 'PATCH') return d.files[id] ? ((d.files[id] = JSON.parse(body)), { json: { id } }) : { status: 404 };
    if (method === 'POST') return (d.files['N' + ++d.seq] = JSON.parse(body.split('\r\n\r\n')[2].split('\r\n--')[0])), { json: { id: 'N' + d.seq } };
    if (u.searchParams.get('alt') === 'media') return d.files[id] ? { json: d.files[id] } : { status: 404 };
    return { json: { files: Object.keys(d.files).map((x) => ({ id: x, modifiedTime: 'x' })) } };
  });
  return d;
}

test('K25: Drive bağlantısı kaldırılınca Drive\'daki dosya silinir, anahtar geri alınır; sonra kendiliğinden yeniden yetki alınmaz', async (t) => {
  const remote = { v: 1, ts: 5, device: 'dev-B', settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, proxies: [] };
  const b = await mockBrowser(t, {
    boot: false,
    session: { driveToken: { token: 'tok', exp: START + 24 * 60 * MIN } },
    local: credLocal({ settings: { ...QUIET, syncChrome: false }, sync: { deviceId: 'dev-A', settingsTs: 0, sourcesTs: 0, chrome: {}, drive: { connected: true, email: 'a@example.com', fileId: 'F1' } } }),
  });
  const drv = fakeDrive(b, { F1: remote, KOPYA: { ...remote, device: 'dev-C' } });
  await b.boot();
  await b.advance(2000);
  await b.cmd('syncNow');
  assert.deepEqual([drv.files.F1.device, drv.files.F1.proxies.map((r) => r.length)], ['dev-A', [16, 16]]); // şifresiz yazıldı
  const view = await b.cmd('driveDisconnect');
  const st = await b.state();
  assert.deepEqual([view.drive.connected ?? false, drv.files, b.local.sync.drive, 'driveToken' in b.session], [false, {}, {}, false]);
  assert.deepEqual(drv.revoked.map((u) => new URL(u).searchParams.get('token')), ['tok']);
  assert.ok(logsOf(st).includes('log.syncRemoved {"target":"Google Drive"}') && logsOf(st).includes('log.driveDisconnected'));
  drv.log.length = 0;
  await b.fireAlarm('syncPull');
  await b.fireAlarm('syncPush');
  await b.advance(5000);
  assert.deepEqual([drv.log, b.authFlows], [[], []]);
});

// ---------------------------------------------------------------- K35

const mineLocal = (extra) => local({ proxies: [px({ host: '31.1.0.1' })], sources: [MINE, PLAIN], settings: { ...QUIET, sslTest: false, autoTestAfterDownload: false }, ...extra });
const lists = (b, pw = 'pw1') => {
  b.net.on('provider.example', () => `user1:${pw}@45.1.1.1:8000\n45.1.1.2:8000:user2:pw2\n`);
  b.net.on('lists.example', '46.1.1.1:3128\n');
};
const routeOf = (b, host, from = 0) => b.requests.slice(from).filter((q) => q.url.toLowerCase().includes(host)).map((q) => q.directive);

test("K35: bağlıyken \"Benim proxy'lerim\" liste adresi doğrudan istenir (müşteri anahtarı bağlı proxy'den geçmez)", async (t) => {
  const b = await mockBrowser(t, { local: mineLocal({ active: on(P1) }) });
  online(b, P1);
  lists(b);
  await b.cmd('download', { ids: [MINE.id, PLAIN.id], test: false });
  await b.advance(20);
  assert.deepEqual(b.pac().direct, ['provider.example']); // iş sürerken PAC'te
  await b.advance(2000);
  let st = await b.state();
  assert.equal(st.job, null);
  assert.deepEqual([routeOf(b, 'provider.example'), routeOf(b, 'lists.example')], [['DIRECT'], ['PROXY 31.1.0.1:8080']]);
  assert.deepEqual(b.pac().direct, []); // iş bitince sıfırlanır
  assert.deepEqual(st.proxies.filter((p) => p.mine).map((p) => [p.host, p.user, p.pass]), [['45.1.1.1', 'user1', 'pw1'], ['45.1.1.2', 'user2', 'pw2']]);
  // Saatlik yenileme de doğrudan gider; sağlayıcıda değişen şifre yeni damgasıyla kaydedilir.
  const before = by(st, 'http://45.1.1.1:8000').credTs;
  const n = b.requests.length;
  lists(b, 'YENİ');
  await b.advance(5000);
  await b.fireAlarm('mineRefresh');
  await b.advance(3000);
  st = await b.state();
  assert.deepEqual(routeOf(b, 'provider.example', n), ['DIRECT']);
  assert.ok(by(st, 'http://45.1.1.1:8000').pass === 'YENİ' && by(st, 'http://45.1.1.1:8000').credTs > before);
});

test('K35: indirme sürerken bağlanılırsa da sağlayıcı adresi doğrudan kalır', async (t) => {
  const b = await mockBrowser(t, { local: mineLocal() });
  online(b, P1);
  b.net.on('provider.example', { body: '45.1.1.1:8000:user1:pw1\n', delay: 3000 }); // yavaş sağlayıcı
  await b.cmd('download', { ids: [MINE.id], test: false });
  await b.advance(100);
  assert.equal(b.proxy.value, null); // yalnızca indirme: PAC yok
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  assert.deepEqual([b.pac().direct, b.route('http://provider.example/list.txt?key=SECRET').directive], [['provider.example'], 'DIRECT']);
  await b.advance(5000);
  assert.deepEqual([(await b.state()).job, b.pac().direct, b.route('http://provider.example/x').directive], [null, [], 'PROXY 31.1.0.1:8080']);
});

// Doğrudan kuralı alan adının tamamını (Chromium'da sekmeleri de) kapsar: yalnızca indirme sürerken yürürlükte kalır.
test('K35: doğrudan kuralı indirme bitince kalkar (ardından gelen test boyunca sürmez)', async (t) => {
  const b = await mockBrowser(t, { local: mineLocal({ active: on(P1) }) });
  online(b, P1);
  lists(b);
  for (const hp of ['45.1.1.1:8000', '45.1.1.2:8000']) b.net.proxies[hp] = { hang: true }; // test uzun sürsün
  await b.cmd('download', { ids: [MINE.id], test: true });
  await b.advance(20);
  assert.deepEqual(b.pac().direct, ['provider.example']);
  await b.advance(2000);
  assert.deepEqual([(await b.state()).job?.phase, b.pac().direct, b.route('http://provider.example/x').directive], ['http', [], 'PROXY 31.1.0.1:8080']);
  await b.cmd('stop');
  await b.advance(2000);
  assert.equal((await b.state()).job, null);
});

// Yönlendirmenin hedefi doğrudan listesinde değildir: izlenseydi müşteri anahtarı bağlı (ücretsiz) proxy'den geçerdi.
test('K35: bağlıyken "Benim proxy\'lerim" liste adresinin yönlendirmesi izlenmez; proxy kapalıyken izlenir', async (t) => {
  const b = await mockBrowser(t, { local: mineLocal({ active: on(P1) }) });
  online(b, P1);
  b.net.on('provider.example', { redirect: 'http://cdn.example/list.txt?key=SECRET' });
  b.net.on('cdn.example', '45.1.1.1:8000:user1:pw1\n');
  const mine = (st) => st.sources.find((s) => s.id === MINE.id);
  await b.cmd('download', { ids: [MINE.id], test: false });
  await b.advance(3000);
  let st = await b.state();
  assert.deepEqual([st.job, routeOf(b, 'provider.example'), routeOf(b, 'cdn.example')], [null, ['DIRECT'], []]); // hedef hiç istenmedi
  assert.deepEqual([mine(st).error, st.proxies.filter((p) => p.mine).length], ['listRedirect', 0]);
  assert.ok(logsOf(st).some((l) => l.startsWith('log.dlFail') && l.includes('"@err.listRedirect"')));
  await b.cmd('setEnabled', { enabled: false });
  const n = b.requests.length;
  await b.cmd('download', { ids: [MINE.id], test: false });
  await b.advance(3000);
  st = await b.state();
  assert.deepEqual([routeOf(b, 'provider.example', n), routeOf(b, 'cdn.example', n)], [['DIRECT'], ['DIRECT']]);
  assert.deepEqual([mine(st).error, st.proxies.filter((p) => p.mine).map((p) => p.host)], [null, ['45.1.1.1']]);
});

// ---------------------------------------------------------------- K36

test("K36: Firefox dinleyicisi proxy'li kararı [bilgi, null] olarak döndürür (tarayıcıda tanımlı proxy'ye geçilmez)", async (t) => {
  const S5 = 'socks5://31.1.0.5:1080';
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.5', type: 'socks5', port: 1080, user: 'su', pass: 'sp' })], active: on(P1) }) });
  online(b, P1, S5);
  const http = [{ type: 'http', host: '31.1.0.1', port: 8080 }, null];
  assert.deepEqual(await b.ffRequest('https://example.com/x', 7), http); // sekme
  assert.deepEqual(await b.ffRequest('wss://chat.example.com/s', -1), http); // eklentinin kendi isteği
  assert.deepEqual(await b.ffRequest('http://localhost:3000/', 7), { type: 'direct' }); // atlama listesi
  assert.deepEqual(await b.ffRequest('about:blank', 7), { type: 'direct' });
  // SOCKS5 proxy'sinde kimlik bilgisi de eklenir.
  assert.equal((await b.cmd('connect', { id: S5 })).ok, true);
  assert.deepEqual(await b.ffRequest('https://example.com/', 4), [{ type: 'socks', host: '31.1.0.5', port: 1080, proxyDNS: true, username: 'su', password: 'sp' }, null]);
  assert.deepEqual(b.requests.filter((q) => VERIFY.test(q.url)).map((q) => q.directive), Array(3).fill('SOCKS5 31.1.0.5:1080'));
  await b.cmd('setEnabled', { enabled: false });
  assert.deepEqual(await b.ffRequest('https://example.com/x', 7), { type: 'direct' });
  assert.deepEqual(b.proxyLog, []);
});

test('K36: Firefox dinleyicisi hata verirse proxy açıkken istek kara deliğe gider, kapalıyken doğrudan', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1) }) });
  const boom = { tabId: 3, get url() { throw new Error('boom'); } };
  assert.deepEqual(await b.ffRequest(boom), [{ type: 'http', host: '0.0.0.0', port: 9 }, null]);
  await b.cmd('setEnabled', { enabled: false });
  assert.deepEqual(await b.ffRequest(boom), { type: 'direct' });
});

// ---------------------------------------------------------------- K43 / K44

test('K43: 1.2.7 anahtarı (adreslerde açıkta gitmişti) yükseltmede kullanılmaz ve silinir; onunla imzalanan işaretler geçmez', async (t) => {
  const OLD = 'ffeeddccbbaa99887766554433221100';
  const b = await mockBrowser(t, { local: { token: OLD, realIp: REAL_IP, settings: QUIET, proxies: three(), active: on(P1) } });
  const key = b.local.markKey;
  assert.ok(/^[0-9a-f]{32}$/.test(key) && key !== OLD, key);
  assert.equal('token' in b.local, false);
  const exp = (Math.floor(b.now / 1000) + 60).toString(36);
  const mac = (k, text) => createHash('sha256').update(k + '\n' + text).digest('hex').slice(0, 16);
  const pxd = (k) => `http://example.com/?__pxd=${exp}~${mac(k, `d|${exp}|example.com`)}`;
  const pxc = (k) => `http://example.com/?__pxc=${exp}~PROXY~203.0.113.66~8080~${mac(k, `c|${exp}|example.com|PROXY~203.0.113.66~8080`)}`;
  // Eski anahtarı görmüş bir sunucunun üreteceği işaretler sıradan istek gibi bağlı proxy'den geçer.
  assert.deepEqual([b.route(pxd(OLD)).directive, b.route(pxc(OLD)).directive], ['PROXY 31.1.0.1:8080', 'PROXY 31.1.0.1:8080']);
  assert.deepEqual([b.route(pxd(key)).directive, b.route(pxc(key)).directive], ['DIRECT', 'PROXY 203.0.113.66:8080']);
  await b.restart();
  assert.equal(b.local.markKey, key); // yeni anahtar kalıcıdır
  // Biçimi bozuk kayıtlı anahtar da yenilenir.
  b.local.markKey = 'kısa';
  await b.restart();
  assert.ok(/^[0-9a-f]{32}$/.test(b.local.markKey) && b.local.markKey !== key);
});

test('K44: yükseltmede listelerden gelmiş özel ağ adresli kayıtlar atılır; kullanıcının kendi kayıtları, favoriler ve bağlı proxy kalır', async (t) => {
  const b = await mockBrowser(t, {
    local: local({
      proxies: [
        px({ host: '31.1.0.1' }),
        px({ host: '10.0.0.5' }), px({ host: '192.168.1.9' }), px({ host: '127.0.0.1' }), px({ host: '08.8.8.8' }), px({ host: 'intranet.example' }), // listelerden gelmiş
        px({ host: '10.0.0.6', mine: true }), px({ host: 'Proxy.Corp.Example', mine: true }), px({ host: '192.168.1.10', fav: true }), // kullanıcının
        px({ host: '10.0.0.7' }), // bağlı
      ],
      active: on('http://10.0.0.7:8080'),
    }),
  });
  const kept = ['10.0.0.6', '10.0.0.7', '192.168.1.10', '31.1.0.1', 'Proxy.Corp.Example'];
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => p.host).sort(), kept);
  assert.deepEqual([count(logsOf(st), 'log.purged {"n":5}'), st.active.enabled, st.active.id], [1, true, 'http://10.0.0.7:8080']);
  await b.advance(5000);
  assert.deepEqual(b.local.proxies.map((p) => p.host).sort(), kept); // kalıcı
  // Atılan adresler bir daha yoklanmaz.
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  assert.deepEqual(b.requests.filter((q) => /~(10\.0\.0\.5|192\.168\.1\.9|127\.0\.0\.1|08\.8\.8\.8|intranet\.example)~/.test(q.url)), []);
});

// ---------------------------------------------------------------- K45 / K46 / K47

test('K45: canlılık kontrolü uzun zaman aşımıyla da tamamlanır: çalışan, kontrolün ortasında boşta sayılıp sonlandırılmaz', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: three(), settings: { ...QUIET, timeout: 20000 }, active: on(P1, { autoSwitch: true }) }) });
  online(b, P2, P3);
  b.net.proxies['31.1.0.1:8080'] = { hang: true }; // bağlı proxy yanıt vermiyor: iki deneme 40 sn sürer
  const t0 = b.now;
  await b.fireAlarm('watch');
  await b.advance(60000);
  assert.deepEqual(b.kills.filter((k) => k.t < t0 + 45000), []);
  assert.deepEqual([b.local.active.id, b.local.active.failed ?? null, b.local.proxies.find((p) => p.id === P1).status], [P2, null, 'dead']);
});

test("K46: test sunucusuna doğrudan ulaşılamasa da ölen bağlı proxy fark edilir (yanıt veren başka bir proxy kanıttır) ve geçiş yapılır", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P2, P3);
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' ? { status: 503, body: 'blocked' } : null));
  await b.fireAlarm('watch');
  await b.advance(30000);
  const st = await b.state();
  assert.deepEqual([by(st, P1).status, st.active.id, st.active.failed ?? null], ['dead', P2, null]);
  assert.deepEqual([count(logsOf(st), 'log.watchNetDown'), count(logsOf(st), 'log.autoSwitch {')], [0, 1]);
});

test('K47: otomatik geçiş adayı gerçek doğrulamayla bağlar: HTTPS taşımayan aday seçilmez (yeşil ikon göstermez)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P3);
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.proxies['31.1.0.2:8080'] = { https: false }; // test sunucusuna (HTTP) yanıt verir, HTTPS taşımaz
  await b.fireAlarm('watch');
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed ?? null, by(st, P2).status, by(st, P2).ssl, by(st, P1).status], [P3, null, 'alive', false, 'dead']);
  assert.deepEqual(logsOf(st).filter((l) => l.startsWith('log.autoSwitch')), ['log.autoSwitch {"from":"31.1.0.1:8080","to":"31.1.0.3:8080"}']);
  assert.deepEqual([b.route('https://example.com/').directive, b.badge.icon, b.local.active.id], ['PROXY 31.1.0.3:8080', 'icons/on16.png', P3]);
});

test("K47: adayların hiçbiri doğrulanamazsa son denenen değil, kullanıcının proxy'si (hatasıyla) etkin kalır", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.proxies['31.1.0.2:8080'] = b.net.proxies['31.1.0.3:8080'] = { https: false };
  await b.fireAlarm('watch');
  await b.advance(MIN); // sıradaki alarmdan önce
  const st = await b.state();
  assert.deepEqual([st.active.enabled, st.active.id, st.active.failed, b.local.active.id, b.local.active.failed, st.connecting], [true, P1, 'connect', P1, 'connect', null]);
  assert.deepEqual([by(st, P2).ssl, by(st, P3).ssl, count(logsOf(st), 'log.autoSwitchNone'), count(logsOf(st), 'log.autoSwitch {')], [false, false, 1, 0]);
  assert.deepEqual([b.route('https://example.com/').directive, b.badge.icon], ['PROXY 31.1.0.1:8080', 'icons/bad16.png']);
});

// ---------------------------------------------------------------- K49 / K50 / K51 / K52

// Başka bir cihazın tarayıcı senkronuna yazdığı özet (sanal saatle damgalanır).
async function remotePack(proxies) {
  const realNow = Date.now;
  Date.now = () => START;
  try {
    return (await packForChromeSync({ proxies, settings: {}, settingsTs: 0, sources: [], sourcesTs: 0, device: 'dev-B', creds: false })).items;
  } finally {
    Date.now = realNow;
  }
}

test('K49: liste doluyken elle içe aktarma ve senkron yeni kayıt eklemez; var olan kayıt yine güncellenir', async (t) => {
  const remote = await remotePack([px({ host: '31.9.9.8', fav: true, flagTs: START }), px({ host: '31.9.9.9', fav: true, flagTs: START })]);
  const b = await mockBrowser(t, { boot: false, sync: remote, local: local({ sync: { deviceId: 'dev-A', settingsTs: 0, sourcesTs: 0, chrome: { lastCheck: START - 6 * MIN }, drive: {} } }) });
  b.local.proxies = Array.from({ length: 199999 }, (_, i) => {
    const host = `45.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
    return { id: `http://${host}:80`, type: 'http', host, port: 80, status: 'dead', country: 'DE' };
  });
  await b.boot();
  await b.advance(100);
  // Bir satır listede var, üçü yeni: yalnızca biri sığar.
  assert.equal(await b.cmd('import', { text: '45.0.0.0:80\n46.0.0.1:8080\n46.0.0.2:8080\n46.0.0.3:8080', type: 'http', test: false }), 2);
  const lines = await b.logs();
  assert.deepEqual([count(lines, 'log.listFull {"max":200000}'), count(lines, 'log.imported {"n":2}')], [1, 1]);
  await b.fireAlarm('syncPull'); // hesaptaki özette iki yeni kayıt var
  await b.advance(5000);
  assert.ok(b.apiLog.some((a) => a.api === 'storage.sync.get'));
  assert.equal(b.local.proxies.length, 200000);
  assert.deepEqual(b.local.proxies.filter((p) => /^(46\.|31\.9\.)/.test(p.host)).map((p) => p.host), ['46.0.0.1']);
  assert.equal(b.local.proxies.find((p) => p.host === '45.0.0.0').mine, true);
});

test('K50: yönlendirmeyi değiştiren ayar, süren senkron işini beklemeden uygulanır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  b.apiDelay['storage.sync.set'] = 60000; // gönderim bir dakika sürüyor
  const push = b.send({ cmd: 'syncNow' });
  await b.advance(100);
  assert.equal(b.route('https://banka.example/').directive, 'PROXY 31.1.0.1:8080');
  const save = b.send({ cmd: 'saveSettings', settings: { bypass: ['banka.example'], syncChrome: false } });
  await b.advance(2000);
  // Atlama listesi hemen yürürlükte; hesaptaki kopyanın silinmesi gönderimin bitmesini bekler.
  assert.deepEqual([b.route('https://banka.example/').directive, (await b.state()).settings.bypass], ['DIRECT', ['banka.example']]);
  await b.advance(2 * MIN);
  assert.ok((await push).ok && (await save).ok);
  assert.deepEqual(Object.keys(b.sync), []);
});

test('K50: başka cihazdan gelen değişiklik, süren senkron işiyle iç içe işlenmez (sıraya girer)', async (t) => {
  const remote = await remotePack([px({ host: '31.9.9.9', fav: true, flagTs: START })]);
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', fav: true })] }) });
  b.apiDelay['storage.sync.set'] = 3000;
  const push = b.send({ cmd: 'syncNow' });
  assert.ok(await b.until(() => b.apiLog.some((a) => a.api === 'storage.sync.set'), 5000));
  const t0 = b.now;
  await b.emit('storageChanged', { pxs_meta: { newValue: remote.pxs_meta } }, 'sync');
  await b.advance(2000); // gönderim sürüyor
  assert.deepEqual(b.apiLog.filter((a) => a.t > t0 && a.api.startsWith('storage.sync.get')), []);
  await b.advance(10000);
  assert.ok((await push).ok);
  assert.ok(b.apiLog.some((a) => a.t >= t0 + 3000 - 1 && a.api.startsWith('storage.sync.get')));
});

test('K51: hazırlık sırasında Durdur: sıradaki IP sorgusu ve test sunucusu yoklaması yapılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  b.net.on('httpbin.org', (q) => (q.u.pathname === '/ip' ? { hang: true } : null)); // gerçek IP sorgusu asılı
  await b.cmd('test', { filter: 'all' });
  await b.advance(1000);
  assert.equal((await b.state()).job.phase, 'prepare');
  b.requests.length = 0;
  await b.cmd('stop');
  await b.advance(5000);
  const st = await b.state();
  assert.deepEqual([st.job, count(logsOf(st), 'log.jobStopped'), count(logsOf(st), 'log.judgeIndirect')], [null, 1, 0]);
  assert.deepEqual(b.requests.map((q) => q.url), []);
});

test('K51: test sürerken ayarın denetimi başka bir eklentiye geçerse iş durur; o andan sonra hiçbir sonuç yazılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  for (const hp of ['31.1.0.1:8080', '31.1.0.2:8080', '31.1.0.3:8080']) b.net.proxies[hp] = { delay: 2000 };
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => checks(b).length === 3, 10000));
  b.otherExtension(() => 'DIRECT'); // yoldaki ve sonraki istekler artık denenen proxy'lerden geçmez
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, marks(st), st.proxies.map((p) => p.ssl).join()], [null, 'alive,0,false alive,0,false alive,0,false', 'true,true,true']);
  assert.deepEqual([count(logsOf(st), 'log.applyFail {"err":"@err.control"}'), count(logsOf(st), 'log.jobStopped')], [1, 1]);
  assert.deepEqual(checks(b, /cdn-cgi\/trace/), []); // HTTPS aşamasına geçilmedi
});

test('K51: site testi sürerken denetim kaybedilirse aşama durur; yoldaki sonuç yazılmaz', async (t) => {
  const b = await mockBrowser(t, { local: siteLocal() });
  online(b, P1, P2);
  b.net.on('www.youtube.com', { body: 'ok', delay: 3000 });
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => b.requests.some((q) => q.url.startsWith(YT)), MIN));
  const before = JSON.stringify(by(await b.state(), P1).sites);
  b.otherExtension(() => 'DIRECT');
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, JSON.stringify(by(st, P1).sites), by(st, P2).sites], [null, before, undefined]);
  assert.equal(count(logsOf(st), 'log.applyFail {"err":"@err.control"}'), 1);
});

test("K51: site testi haritası yazılamazsa iş durur; sıradaki proxy'ye öncekinin haritasıyla sonuç yazılmaz", async (t) => {
  const b = await mockBrowser(t, { local: siteLocal() });
  online(b, P1, P2);
  b.net.on('www.youtube.com', { body: 'ok', delay: 3000 });
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => b.requests.some((q) => q.url.startsWith(YT)), MIN)); // ilk proxy'nin siteleri deneniyor
  b.apiFail['proxy.settings.set'] = 'yazılamadı'; // sıradaki proxy'nin haritası kurulamayacak
  await b.advance(2 * MIN);
  delete b.apiFail['proxy.settings.set'];
  const st = await b.state();
  const tried = b.requests.filter((q) => q.url.startsWith(YT) || q.url.startsWith(SHOP)).map((q) => q.directive);
  assert.deepEqual([st.job, new Set(tried).size, st.proxies.filter((p) => p.sitesTs).length], [null, 1, 1]);
  assert.deepEqual([count(logsOf(st), 'log.applyFail {"err":"yazılamadı"}') > 0, count(logsOf(st), 'log.jobStopped')], [true, 1]);
});

test('K45: uzun süren senkron gönderimi boyunca çalışan boşta sayılıp sonlandırılmaz (gönderim yarıda kalmaz)', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: [px({ host: '31.1.0.1', fav: true })] }) });
  b.apiDelay['storage.sync.set'] = 45000;
  const t0 = b.now;
  const push = b.send({ cmd: 'syncNow' });
  await b.advance(50000);
  assert.deepEqual(b.kills.filter((k) => k.t > t0), []);
  assert.ok((await push).ok && b.local.sync.chrome.lastPush > t0);
});

test('K52: depolama açılışta geçici olarak okunamazsa yeniden denenir; init tamamlanır', async (t) => {
  const b = await mockBrowser(t, { boot: false, local: local({ proxies: three(), active: on(P1) }) });
  b.apiFail['storage.local.get'] = 'IO error';
  const reply = b.send({ cmd: 'state' });
  await b.advance(600); // iki deneme başarısız
  delete b.apiFail['storage.local.get'];
  await b.advance(5000);
  const r = await reply;
  assert.deepEqual([r.ok, r.data.proxies.length, r.data.active.id], [true, 3, P1]);
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080');
  assert.ok(b.apiLog.filter((a) => a.api.startsWith('storage.local.get')).length >= 3);
});

// ---------------------------------------------------------------- K54

// Giriş sayfası gösteren ağ (otel, kafe): her düz HTTP isteği 200 ile sayfayı alır, proxy'lere ulaşılamaz.
const PORTAL = { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><head><meta http-equiv="refresh" content="0; url=http://portal.hotel.example/login"></head><body>Sign in. Your address: 203.0.113.50</body></html>' };
// Ağ sessizce kesilir: o andan sonra başlayan hiçbir istek yanıt almaz (zaman aşımına dek asılı kalır).
const silence = (b) => {
  b.net.on(() => true, { hang: true });
  for (const hp of Object.keys(b.net.proxies)) b.net.proxies[hp] = { hang: true };
};

test('K54: giriş sayfası gösteren ağda (her isteğe 200) hiçbir proxy ölü işaretlenmez; sayfadaki adres gerçek IP sanılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ realIp: null, proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  b.net.on(() => true, PORTAL); // hiçbir proxy sahte ağda yok: ulaşılamıyor
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, marks(st)], [null, 'alive,0,false alive,0,false alive,0,false new,0,false']);
  assert.deepEqual([count(logsOf(st), 'log.judgeIndirect'), count(logsOf(st), 'log.noRealIp'), b.local.realIp ?? null], [1, 1, null]);
});

test('K54: HTTPS aşamasında giriş sayfası çıkarsa proxy "yalnız HTTP" diye işaretlenmez', async (t) => {
  const hosts = Array.from({ length: 6 }, (_, i) => `31.9.0.${i + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host, ssl: true })) }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = {};
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => checks(b, /cdn-cgi\/trace/).length > 0, MIN)); // HTTPS aşaması başladı
  for (const h of hosts) delete b.net.proxies[h + ':8080'];
  b.net.on(() => true, PORTAL);
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.ssl).join()], [null, hosts.map(() => true).join()]);
});

test('K54: giriş sayfası gösteren ağda canlılık kontrolü bağlı proxy\'yi ve geçiş adaylarını ölü işaretlemez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.on(() => true, PORTAL);
  for (let i = 0; i < 2; i++) {
    await b.fireAlarm('watch');
    await b.advance(MIN);
  }
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => [p.status, p.fail]), [['alive', 0], ['alive', 0], ['alive', 0]]);
  assert.deepEqual([st.active.id, st.active.failed ?? null, count(logsOf(st), 'log.watchNetDown'), count(logsOf(st), 'log.watchFail')], [P1, null, 1, 0]);
});

// ---------------------------------------------------------------- K55

test('K55: Durdur yeni istek başlatmaz (yarıda kesilen yoklama tanık proxy\'lere sorulmaz); iş hemen biter', async (t) => {
  const P4 = 'http://31.1.0.4:8080';
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })], settings: { ...QUIET, sslTest: false } }) });
  for (const hp of ['31.1.0.1:8080', '31.1.0.2:8080', '31.1.0.3:8080']) b.net.proxies[hp] = { delay: 3000 }; // tanık olabilecek proxy'ler
  // Test sunucusunun doğrudan yanıtı yavaş (1,2 sn): Durdur geldiğinde yoklama yoldadır.
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' && isJudge(q.u) ? { json: { origin: REAL_IP, headers: {} }, delay: 1200 } : null));
  await b.cmd('test', { ids: [P4] }); // P4 sahte ağda yok: hemen bağlantı hatası
  assert.ok(await b.until(() => checks(b).length >= 1, 20000));
  await b.advance(300);
  const n = b.requests.length;
  await b.cmd('stop');
  await b.advance(100);
  assert.equal((await b.state()).job, null);
  await b.advance(10000);
  assert.deepEqual(b.requests.slice(n).map((q) => q.url), []);
});

test('K55: yoklamalar arasındaki beklemede gelen Durdur beklenmez: iş hemen biter, ardından istek çıkmaz', async (t) => {
  const hosts = Array.from({ length: 10 }, (_, i) => `31.2.0.${i + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, concurrency: 5 } }) });
  await b.cmd('test', { filter: 'all' }); // hiçbiri sahte ağda yok: her deneme hemen hata verir
  assert.ok(await b.until(() => checks(b).length >= 10, 20000)); // ikinci beşli: sıradaki yoklama bir saniye bekliyor
  await b.advance(100);
  silence(b); // kullanıcı, ağ takıldığı için Durdur'a basıyor
  const n = b.requests.length;
  await b.cmd('stop');
  await b.advance(100);
  assert.equal((await b.state()).job, null);
  await b.advance(15000);
  assert.deepEqual(b.requests.slice(n).map((q) => q.url), []);
});

test('K55: iş bittikten sonra onun adına istek çıkmaz (geç kalan tanık yoklaması yapılmaz)', async (t) => {
  const [P4, P5] = ['http://31.1.0.4:8080', 'http://31.1.0.5:8080'];
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH }), px({ host: '31.1.0.5', ...FRESH })], settings: { ...QUIET, sslTest: false } }) });
  online(b, P1, P2, P3);
  b.net.proxies['31.1.0.5:8080'] = { delay: 400 };
  // Test sunucusuna doğrudan ulaşılamıyor: yoklama zaman aşımına dek asılı kalır, kanıtı P5'in yanıtı verir.
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' && isJudge(q.u) ? { hang: true } : null));
  await b.cmd('test', { ids: [P4, P5] });
  assert.ok(await b.until(() => checks(b).length >= 2, 20000));
  await b.advance(1000);
  const st = await b.state();
  assert.deepEqual([st.job, by(st, P4).status, by(st, P5).status, b.proxy.value], [null, 'dead', 'alive', null]);
  // Yolda kalan yoklama da iş bitince kesilir.
  assert.deepEqual(b.requests.filter((q) => !q.done).map((q) => q.url), []);
  const n = b.requests.length;
  await b.advance(15000);
  assert.deepEqual(b.requests.slice(n).map((q) => q.url), []);
  assert.deepEqual(checks(b, /__pxc=[^&]*~31\.1\.0\.[123]~/), []); // tanıklara hiç sorulmadı
});

test('K55: konum aşamasında Durdur beklenmez (iki sorgu arasındaki 4 saniye dahil) ve "ülke bilgisi alınamadı" uyarısı yazılmaz', async (t) => {
  const hosts = Array.from({ length: 150 }, (_, i) => `31.3.0.${i + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host, country: undefined, city: undefined })), settings: { siteTest: false, sslTest: false, geo: true } }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = {};
  for (const mode of ['istek yolda', 'sorgular arası bekleme']) {
    b.net.routes.length = 0;
    if (mode === 'istek yolda') b.net.on(/ip-api\.com\/batch/, { hang: true });
    b.requests.length = 0;
    await b.cmd('test', { filter: 'all' });
    assert.ok(await b.until(() => b.requests.some((q) => q.url.includes('ip-api.com/batch') && (mode === 'istek yolda' || q.done)), MIN), mode);
    await b.advance(500);
    assert.equal((await b.state()).job.phase, 'geo', mode);
    await b.cmd('stop');
    await b.advance(100);
    const st = await b.state();
    assert.deepEqual([st.job, count(logsOf(st), 'log.geoFail')], [null, 0], mode);
  }
});

test('K55: site aşamasında Durdur\'dan sonra sonuç yazılmaz', async (t) => {
  const b = await mockBrowser(t, {
    local: local({ proxies: [px({ host: '31.11.0.1', ssl: true, sslMs: 100 }), px({ host: '31.11.0.2', ssl: true, sslMs: 200 })], settings: { geo: false, sslTest: false, siteTest: true, sites: [YT] } }),
  });
  // İkisi de test sunucusuna yanıt verir, HTTPS taşımaz: her site denemesi düşer, sonuç kanıt beklenirken yazılır.
  b.net.proxies['31.11.0.1:8080'] = { https: false };
  b.net.proxies['31.11.0.2:8080'] = { https: false };
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => b.requests.filter((q) => q.url.startsWith(YT)).length >= 4, MIN)); // ikinci adayın iki denemesi de yapıldı
  await b.advance(100);
  const tStop = b.now;
  await b.cmd('stop');
  await b.advance(5000);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.sitesTs > tStop).length], [null, 0]);
});

// ---------------------------------------------------------------- K56

// Başkasının rotası doğrudansa çalışan proxy'ler "doğrudan" diye ölü, bir proxy ise ulaşılamayanlar canlı görünürdü.
for (const other of ['DIRECT', 'PROXY 203.0.113.9:3128']) {
  test(`K56: denetim iş sürerken bir an bile başka bir eklentiye geçtiyse (geri gelse de) sonuç yazılmaz, iş durur (${other})`, async (t) => {
    const fresh = other !== 'DIRECT';
    const b = await mockBrowser(t, { local: local({ proxies: fresh ? three().map((p) => ({ ...p, ...FRESH })) : three(), settings: { ...QUIET, sslTest: false } }) });
    if (fresh) b.net.proxies['203.0.113.9:3128'] = {};
    else online(b, P1, P2, P3);
    b.net.latency = 600; // her yanıt 0,6 sn sürer
    await b.cmd('test', { filter: 'all' });
    assert.ok(await b.until(() => b.requests.some((q) => isJudge(new URL(q.url))), 20000)); // hazırlığın son yoklaması yolda
    await b.advance(300);
    b.otherExtension(() => other);
    await b.advance(600); // denemeler bu sırada, başkasının rotasından çıkardı
    b.otherExtension(null); // yanıtlar gelmeden denetim geri gelir
    await b.advance(MIN);
    const st = await b.state();
    assert.deepEqual([st.job, st.proxies.map((p) => [p.status, p.fail].join()).join(' ')], [null, fresh ? 'new,0 new,0 new,0' : 'alive,0 alive,0 alive,0']);
    assert.deepEqual([count(logsOf(st), 'log.applyFail {"err":"@err.control"}'), count(logsOf(st), 'log.jobStopped'), checks(b).length], [1, 1, 0]);
  });
}

// İkinci deneme kanıt beklendiği için geç çıkar: o sırada denetim başkasındaysa başkasının rotasından gider.
for (const other of ['DIRECT', 'PROXY 203.0.113.9:3128']) {
  test(`K56: ikinci deneme denetim başkasındayken çıktıysa, yanıtı denetim geri geldikten sonra gelse de sonuç yazılmaz (${other})`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: three(), settings: { ...QUIET, sslTest: false } }) });
    b.net.proxies['203.0.113.9:3128'] = {};
    // DIRECT: P1 çalışır, ilk denemesi bir kez düşer. Proxy: P1 çalışmıyor (sahte ağda yok), başkasının proxy'si yanıt verir.
    if (other === 'DIRECT') b.net.proxies['31.1.0.1:8080'] = { failNext: 1 };
    b.net.latency = 600;
    const record = (st) => JSON.stringify(['status', 'ok', 'fail', 'error', 'lastCheck', 'exitIp'].map((k) => by(st, P1)[k] ?? null));
    const before = record(await b.state());
    await b.cmd('test', { ids: [P1] });
    assert.ok(await b.until(() => checks(b).length >= 1, 20000)); // ilk deneme çıktı, hemen düşer; kanıt yoklaması yolda
    await b.advance(300);
    b.otherExtension(() => other);
    await b.advance(600);
    assert.deepEqual(checks(b).map((q) => q.via), ['pac', 'other-extension']); // ikinci deneme başkasının rotasından çıktı
    b.otherExtension(null); // yanıt gelmeden denetim geri gelir
    await b.advance(MIN);
    const st = await b.state();
    assert.deepEqual([st.job, record(st)], [null, before]);
    assert.deepEqual([count(logsOf(st), 'log.applyFail {"err":"@err.control"}'), count(logsOf(st), 'log.jobStopped')], [1, 1]);
  });
}

test('K56: denetim başkasındayken okunan adres gerçek IP diye kaydedilmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  b.net.proxies['203.0.113.9:3128'] = {}; // başka bir eklentinin (VPN) proxy'si
  // İlk IP servisi hata verir; ikincisi sorulmadan denetim başka bir eklentiye geçer.
  b.net.on('httpbin.org', (q) => (q.u.pathname === '/ip' ? { status: 500, body: 'x', delay: 1000 } : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(500);
  b.otherExtension(() => 'PROXY 203.0.113.9:3128');
  await b.advance(MIN);
  assert.deepEqual([(await b.state()).job, b.local.realIp], [null, REAL_IP]);
  // İş dışında (IP sorgusu) da öyle.
  const r = await b.cmd('checkIp', { real: true });
  assert.deepEqual([r.ip, r.realIp, b.local.realIp], ['203.0.113.9', REAL_IP, REAL_IP]);
});

// ---------------------------------------------------------------- K57

const VPN = () => 'PROXY 9.9.9.9:3128'; // başka bir eklentinin kendi (çalışan) proxy'si
const watchTicks = async (b, n, ms = 2 * MIN) => {
  for (let i = 0; i < n; i++) {
    await b.fireAlarm('watch');
    await b.advance(ms);
  }
};

for (const route of [() => 'DIRECT', VPN]) {
  test(`K57: canlılık kontrolü sürerken kaybedilen denetim, kontrolün sonucuyla silinmez: bağlantı yeşile dönmez, proxy'ler ölü işaretlenmez (${route()})`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
    online(b, P2, P3);
    b.net.proxies['9.9.9.9:3128'] = {};
    b.net.proxies['31.1.0.1:8080'] = { delay: 3000 };
    await b.fireAlarm('watch');
    await b.advance(500);
    b.otherExtension(route); // düz kontrol yoldayken
    await b.advance(20000);
    await watchTicks(b, 3);
    const st = await b.state();
    assert.deepEqual([st.control, st.active.id, st.active.failed, b.local.active.failed, b.badge.icon], ['controlled_by_other_extensions', P1, 'control', 'control', 'icons/bad16.png']);
    assert.deepEqual(st.proxies.map((p) => [p.status, p.fail]), [['alive', 0], ['alive', 0], ['alive', 0]]);
  });
}

test('K57: denetim geri gelip doğrulama sürerken yeniden kaybedilirse bağlantı hatalı kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  b.net.proxies['9.9.9.9:3128'] = {};
  b.net.proxies['31.1.0.1:8080'] = { delay: 1500 };
  b.otherExtension(VPN);
  await b.advance(1000);
  assert.equal((await b.state()).active.failed, 'control');
  b.otherExtension(null); // bırakıldı: rota yeniden doğrulanmaya başlar
  await b.advance(800);
  b.otherExtension(VPN); // doğrulama yoldayken geri alındı
  await b.advance(30000);
  await watchTicks(b, 3);
  const st = await b.state();
  assert.deepEqual([st.control, st.active.failed, b.badge.icon, b.route('https://example.com/').via], ['controlled_by_other_extensions', 'control', 'icons/bad16.png', 'other-extension']);
});

test('K57: bağlanma, konum sorgusu sürerken kaybedilen denetimi de görür (yanıt "bağlandı" olmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', city: undefined })] }) });
  online(b, P1);
  b.net.proxies['9.9.9.9:3128'] = {};
  b.net.on('ip-api.com', () => ({ delay: 5000, json: { status: 'success', country: 'Germany', countryCode: 'DE', city: 'Berlin', isp: 'x', query: '31.1.0.1' } }));
  let reply;
  b.send({ cmd: 'connect', id: P1 }).then((r) => (reply = r));
  assert.ok(await b.until(() => b.requests.some((q) => /ip-api\.com\/json/.test(q.url)), 30000)); // doğrulama geçti, konum sorgusu yolda
  b.otherExtension(VPN);
  await b.advance(10000);
  const st = await b.state();
  assert.deepEqual([reply?.data, st.active.failed, b.local.active.failed, b.badge.icon, by(st, P1).city], [{ ok: false, error: 'control' }, 'control', 'control', 'icons/bad16.png', undefined]);
});

test('K57: denetim kontrol sırasında gidip geldiyse sonuç sayılmaz; rota hemen yeniden doğrulanır', async (t) => {
  // Yolda olan: proxy'den geçen istek (denetim gidince kesilir) ya da kanıt için doğrudan sorulan test sunucusu.
  for (const way of ['proxy', 'DIRECT']) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
    b.net.proxies['9.9.9.9:3128'] = {};
    b.net.proxies['31.1.0.1:8080'] = way === 'proxy' ? { delay: 3000 } : { failNext: 1 };
    b.net.on((url, u) => isJudge(u), (q) => (way === q.directive ? { json: { origin: REAL_IP, headers: {} }, delay: 3000 } : null));
    await b.fireAlarm('watch');
    await b.advance(500);
    b.otherExtension(VPN);
    await b.advance(500);
    b.otherExtension(null); // düz kontrol hâlâ yolda
    await b.advance(1500);
    assert.equal((await b.state()).active.failed, 'control'); // dinleyicinin işareti, süren kontrol yüzünden kalkmadı
    await b.advance(30000); // sıradaki alarmı beklemeden
    const st = await b.state();
    assert.deepEqual([st.active.failed ?? null, b.badge.icon, checks(b, VERIFY).length > 0], [null, 'icons/on16.png', true]);
    await b.close();
  }
});

// ---------------------------------------------------------------- K58

test('K58: yeniden test sırasında ağ 12 saniye sessizce kesilirse çalışan proxy\'ler ölü işaretlenmez (ikinci deneme kanıttan sonra yapılır)', async (t) => {
  const hosts = Array.from({ length: 20 }, (_, i) => `31.8.0.${i + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host })), settings: { ...QUIET, sslTest: false } }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = {};
  // Kesinti ilk denemelerle başlar: 12 saniye boyunca başlayan hiçbir istek yanıt almaz.
  let from = null;
  b.net.on(() => true, (q) => {
    if (from == null && /__pxc=/.test(q.url)) from = b.now;
    return from != null && b.now < from + 12000 ? { hang: true } : null;
  });
  await b.cmd('test', { filter: 'alive' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.status === 'dead' || p.fail).length], [null, 0]);
});

test('K58: geçiş adayları denenirken ağ kesilirse aday ölü ya da "yalnız HTTP" diye işaretlenmez; kullanıcının proxy\'si etkin kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.proxies['31.1.0.2:8080'] = { delay: 3000 }; // ilk adayın denemesi yoldayken ağ kesilir
  b.net.proxies['31.1.0.3:8080'] = {};
  await b.fireAlarm('watch');
  assert.ok(await b.until(() => checks(b, /__pxc=[^&]*~31\.1\.0\.2~/).length > 0, 20000));
  await b.advance(500);
  b.net.up = false;
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => [p.status, p.ssl]), [['dead', true], ['alive', true], ['alive', true]]);
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.id, count(logsOf(st), 'log.watchNetDown'), count(logsOf(st), 'log.autoSwitchNone')], [P1, 'connect', P1, 1, 0]);
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080');
});

test('K58: geçiş adayının denemesi ağ kesintisine denk gelirse aday ölü işaretlenmez; kullanıcının proxy\'si etkin kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  online(b, P2, P3);
  // Kesinti ilk adayın denemesiyle başlar: o andan sonra hiçbir istek yanıt almaz.
  let down = false;
  b.net.on(() => true, (q) => ((down ||= /__pxc=[^&]*~31\.1\.0\.[23]~/.test(q.url)) ? { hang: true } : null));
  await b.fireAlarm('watch');
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([down, st.proxies.map((p) => [p.status, p.fail].join()).join(' ')], [true, 'dead,1 alive,0 alive,0']);
  assert.deepEqual([st.active.id, st.active.failed, count(logsOf(st), 'log.watchNetDown'), count(logsOf(st), 'log.autoSwitchNone')], [P1, 'connect', 1, 0]);
});

test('K58: HTTPS aşamasında ağ sessizce kesilip geri gelirse HTTPS\'i çalışan proxy "yalnız HTTP" diye işaretlenmez (kanıttan sonra yeniden denenir)', async (t) => {
  const hosts = Array.from({ length: 6 }, (_, i) => `31.9.1.${i + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host })) }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = {};
  // Kesinti HTTPS aşamasının ilk isteğiyle başlar, 9 saniye sürer: istekler 10. saniyede zaman aşımına uğrar, ağ o sırada gelmiştir.
  let from = null;
  b.net.on(() => true, (q) => {
    if (from == null && /cdn-cgi\/trace/.test(q.url)) from = b.now;
    return from != null && b.now < from + 9000 ? { hang: true } : null;
  });
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, from != null, st.proxies.map((p) => p.ssl).join()], [null, true, hosts.map(() => true).join()]);
});

// ---------------------------------------------------------------- K59

test('K59: HTTPS aşamasında ağ kesilirse kanıtsız sonuçlar art arda sürünce test durur (liste boşuna taranmaz)', async (t) => {
  const hosts = Array.from({ length: 900 }, (_, i) => `31.4.${i >> 7}.${(i & 127) + 1}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host })), settings: { ...QUIET, concurrency: 100 } }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = {};
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => checks(b, /cdn-cgi\/trace/).length > 0, 5 * MIN)); // HTTPS aşaması başladı
  silence(b);
  const n = b.requests.length;
  await b.advance(10 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.ssl !== true).length, count(logsOf(st), 'log.judgeLost'), count(logsOf(st), 'log.jobStopped')], [null, 0, 1, 1]);
  assert.ok(b.requests.slice(n).filter((q) => /cdn-cgi\/trace/.test(q.url)).length < 650); // kesintiye en çok 400 kanıtsız sonuç ve yoldakiler
});

test('K59: site aşamasında ağ kesilirse iş (ve PAC\'teki site haritası) dakikalarca sürmez', async (t) => {
  const hosts = Array.from({ length: 30 }, (_, i) => `31.5.0.${i + 1}`);
  const sites = [YT, 'https://discord.com/', 'https://www.google.com/'];
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host })), settings: { geo: false, sslTest: false, siteTest: true, sites } }) });
  for (const h of hosts) b.net.proxies[h + ':8080'] = {};
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => b.requests.some((q) => q.url.startsWith(YT)), 5 * MIN)); // site aşaması başladı
  silence(b);
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, Object.keys(b.pac()?.hostMap || {}).length, count(logsOf(st), 'log.judgeLost')], [null, 0, 1]);
  assert.ok(st.proxies.filter((p) => p.sitesTs).length <= 1); // kesinti anında yolda olan aday
});

// ---------------------------------------------------------------- K60

test('K60: saatlik "Benim proxy\'lerim" yenilemesi başka bir işin arkasında sıraya girince de proxy kapalıyken test yapmaz, PAC kurmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', ...FRESH })], sources: [MINE] }) });
  b.net.proxies['31.1.0.1:8080'] = { hang: true };
  b.net.on('provider.example', '45.1.1.1:8000:user1:pw1\n45.1.1.2:8000:user2:pw2\n');
  await b.cmd('test', { ids: [P1] }); // kullanıcının işi: proxy yanıt vermediği için sekiz saniye sürer
  await b.advance(2000);
  await b.fireAlarm('mineRefresh');
  const list = (q) => q.url.toLowerCase().includes('provider.example');
  assert.ok(await b.until(() => b.requests.some((q) => list(q) && q.done), MIN));
  const from = b.requests.find(list).t;
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.mine).map((p) => p.status).join(), checks(b, /__pxc=[^&]*~45\.1\.1\./).length], [null, 'new,new', 0]);
  assert.deepEqual(b.proxyLog.filter((l) => l.op === 'set' && l.t >= from), []);
  // Kullanıcının eklediği kaynak sıraya girdiyse test edilir.
  await b.cmd('test', { ids: [P1] });
  await b.advance(2000);
  b.net.on('provider2.example', '45.2.2.1:8000\n');
  await b.cmd('saveSources', { sources: [{ ...MINE, id: 'custom-mine2', feeds: [{ type: 'http', url: 'http://provider2.example/list.txt' }] }, MINE] });
  await b.advance(MIN);
  assert.equal(checks(b, /__pxc=[^&]*~45\.2\.2\.1~/).length, 1);
});

// ---------------------------------------------------------------- K61

test('K61: indirme durdurulunca indirilmemiş kaynakların son sonucu olduğu gibi kalır; yarıda kesilen liste hata sayılmaz', async (t) => {
  const sources = Array.from({ length: 12 }, (_, i) => ({ id: `custom-s${i}`, name: `liste ${i}`, custom: true, enabled: true, lastFetch: START - 3600000, lastCount: 500, lastNew: 5, feeds: [{ type: 'http', url: `http://lists${i}.example/http.txt` }] }));
  const b = await mockBrowser(t, { local: local({ proxies: [], sources }) });
  b.net.on(/lists\d+\.example/, () => ({ body: '31.12.0.1:8080\n', delay: 3000 })); // yavaş liste sunucuları
  await b.cmd('download', { ids: sources.map((s) => s.id), test: false });
  await b.advance(500); // altı liste yolda, altısı hiç istenmedi
  await b.cmd('stop');
  await b.advance(5000);
  const st = await b.state();
  const mine = st.sources.filter((s) => s.id.startsWith('custom-s'));
  assert.deepEqual([st.job, mine.map((s) => [s.lastCount, s.lastNew, s.lastFetch - START].join()).join(' ')], [null, mine.map(() => '500,5,-3600000').join(' ')]);
  assert.deepEqual([count(logsOf(st), 'log.dlFail'), mine.filter((s) => s.failed || s.error).length], [0, 0]);
});

// ---------------------------------------------------------------- K62

for (const firefox of [false, true]) {
  test(`K62: bağlanırken durum kaydedilemezse bağlanılmaz: "bağlı" görünüp trafik doğrudan çıkmaz${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: local({ proxies: three(), realIp: null }) });
    online(b, P1, P2);
    b.apiFail['storage.local.set'] = 'IO error';
    const r = await b.call('connect', { id: P1 });
    delete b.apiFail['storage.local.set'];
    await b.advance(2000);
    let st = await b.state();
    assert.deepEqual([r.ok, r.error, st.active.enabled, st.connecting, b.badge.icon], [false, 'IO error', false, null, 'icons/off16.png']);
    assert.equal(firefox ? (await b.ffRequest('https://example.com/', 1)).type : b.route('https://example.com/').via, firefox ? 'direct' : 'system');
    // Bağlıyken başka bir proxy'ye geçiş kaydedilemezse eski bağlantı (durumu ve rotasıyla) yerinde kalır.
    assert.equal((await b.cmd('connect', { id: P2 })).ok, true);
    await b.advance(100);
    b.apiFail['storage.local.set'] = 'IO error';
    assert.equal((await b.call('connect', { id: P1 })).ok, false);
    delete b.apiFail['storage.local.set'];
    await b.advance(2000);
    st = await b.state();
    assert.deepEqual([st.active.enabled, st.active.id, st.active.failed ?? null, b.badge.icon], [true, P2, null, 'icons/on16.png']);
    if (!firefox) assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.2:8080');
  });
}

test('K62: kapatma, durum kaydedilemese de yürürlüğe girer ("kapalı" görünürken trafik proxy\'den geçmeyi sürdürmez); hata bildirilir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  assert.equal(b.route('https://example.com/').directive, 'PROXY 31.1.0.1:8080');
  b.apiFail['storage.local.set'] = 'IO error';
  const r = await b.call('setEnabled', { enabled: false });
  assert.equal(b.local.active.enabled, true);
  delete b.apiFail['storage.local.set'];
  await b.advance(2000);
  const st = await b.state();
  assert.deepEqual([r.ok, r.error, st.active.enabled, b.route('https://example.com/').via, b.badge.icon], [false, 'IO error', false, 'system', 'icons/off16.png']);
  // Kayıt sonradan yeniden denenir: tarayıcı yeniden açılınca proxy kendiliğinden geri gelmez.
  assert.equal(b.local.active.enabled, false);
  await b.restart();
  assert.deepEqual([(await b.state()).active.enabled, b.route('https://example.com/').via], [false, 'system']);
});

// ---------------------------------------------------------------- K63

test('K63: geçiş adayı denenirken silinirse canlılık kontrolü hata vermez; kullanıcının proxy\'si etkin kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.proxies['31.1.0.2:8080'] = { https: false }; // doğrulamayı geçemez: etkin kayıt olarak kalabilirdi
  b.net.proxies['31.1.0.3:8080'] = { delay: 3000 };
  await b.fireAlarm('watch');
  assert.ok(await b.until(() => checks(b, /__pxc=[^&]*~31\.1\.0\.3~/).length > 0, MIN)); // ikinci aday deneniyor
  await b.cmd('delete', { ids: [P3] });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.id, count(logsOf(st), 'log.autoSwitchNone'), st.proxies.length], [P1, 'connect', P1, 1, 2]);
  assert.deepEqual([b.route('https://example.com/').directive, b.errors], ['PROXY 31.1.0.1:8080', []]);
});

test('K63: Bağlan komutunun denediği aday o sırada silinirse yanıt doğrulama sonucudur; kullanıcının seçtiği proxy etkin kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
  b.net.proxies['31.1.0.1:8080'] = { https: false };
  b.net.proxies['31.1.0.2:8080'] = { https: false, delay: 2000 };
  let reply;
  b.send({ cmd: 'connect', id: P1 }).then((r) => (reply = r));
  assert.ok(await b.until(() => b.local.active?.id === P2, MIN)); // sıradaki aday (P2) doğrulanıyor
  await b.cmd('delete', { ids: [P3] });
  assert.ok(await b.until(() => reply !== undefined, 2 * MIN));
  await b.advance(5000);
  const st = await b.state();
  assert.deepEqual([reply, st.active.id, st.active.failed, b.route('https://example.com/').directive], [{ ok: true, data: { ok: false, error: 'connect' } }, P1, 'connect', 'PROXY 31.1.0.1:8080']);
});

// ---------------------------------------------------------------- K64

test('K64: bağlantı doğrulanırken tarayıcı kapanırsa açılışta "bağlı" görünmez; rota hemen yeniden doğrulanır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.net.proxies['31.1.0.1:8080'] = { hang: true };
  b.send({ cmd: 'connect', id: P1 });
  await b.advance(500);
  assert.deepEqual([(await b.state()).connecting, b.local.active.failed], [P1, 'pending']);
  await b.restart();
  assert.deepEqual([(await b.state()).active.failed, b.badge.icon], ['pending', 'icons/wait16.png']);
  await b.advance(20000); // sıradaki alarmı beklemeden
  let st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.failed, b.badge.icon, checks(b).length], [P1, 'timeout', 'timeout', 'icons/bad16.png', 0]);
  // Doğrulama geçince "doğrulanmadı" işareti kalkar; kayıtta da kalmaz.
  online(b, P2);
  assert.equal((await b.cmd('connect', { id: P2 })).ok, true);
  await b.advance(100);
  assert.deepEqual([b.local.active.id, b.local.active.failed ?? null], [P2, null]);
});

test('K64: otomatik geçiş bir adayı doğrularken tarayıcı kapanırsa aday açılışta doğrulanmadan "bağlı" görünmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.proxies['31.1.0.2:8080'] = { https: false, delay: 2000 }; // aday: test sunucusuna yanıt verir, HTTPS taşımaz
  await b.fireAlarm('watch');
  assert.ok(await b.until(() => b.local.active?.id === P2 && b.badge.icon === 'icons/wait16.png', MIN)); // aday doğrulanıyor
  await b.restart();
  await watchTicks(b, 3, MIN);
  const st = await b.state();
  assert.ok(st.active.failed && b.badge.icon !== 'icons/on16.png', JSON.stringify(st.active));
});

// ---------------------------------------------------------------- K65

test('K65: sorun tarayıcının proxy ayarındaysa araç çubuğu ipucu proxy\'yi suçlamaz ("yanıt vermiyor" demez), nedeni yazar', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1), settings: { ...QUIET, lang: 'en' } }) });
  online(b, P1, P2, P3);
  assert.equal(b.badge.title, 'ProxyScout — Connected: 31.1.0.1:8080');
  b.otherExtension(VPN);
  await b.advance(500);
  assert.deepEqual([(await b.state()).active.failed, b.badge.title], ['control', 'ProxyScout — Proxy settings are controlled by another extension or a policy']);
  // Proxy'nin kendisi yanıt vermiyorsa ipucu bunu söylemeyi sürdürür.
  b.otherExtension(null);
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.active.failed, b.badge.title], ['connect', 'ProxyScout — 31.1.0.1:8080 is not responding']);
});

// ---------------------------------------------------------------- K78

test('K78: otomatik geçiş adayı denenirken kayıt yazılamazsa son denenen aday etkin kalmaz; kullanıcının proxy\'si (hatasıyla) etkin kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  b.net.proxies['31.1.0.2:8080'] = { https: false }; // doğrulamayı geçemez: etkin kayıt olarak kalabilirdi
  b.net.proxies['31.1.0.3:8080'] = { delay: 3000 };
  await b.fireAlarm('watch');
  assert.ok(await b.until(() => checks(b, /__pxc=[^&]*~31\.1\.0\.3~/).length > 0, MIN)); // ikinci aday deneniyor
  b.apiFail['storage.local.set'] = (keys) => keys === 'active' && 'IO error'; // etkin kayıt yazılamıyor
  await b.advance(MIN);
  let st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.route('https://example.com/').directive], [P1, 'connect', 'PROXY 31.1.0.1:8080']);
  assert.ok(count(logsOf(st), 'log.jobError {"label":"active"') >= 1);
  assert.deepEqual([count(logsOf(st), 'log.autoSwitch '), b.errors], [0, []]);
  // Kayıt yeniden yazılabildiğinde saklanan bağlantı da kullanıcının proxy'sidir (çalışan aday kalmadı).
  assert.equal(b.local.active.id, P2);
  delete b.apiFail['storage.local.set'];
  b.net.proxies['31.1.0.3:8080'] = { dead: true };
  await b.fireAlarm('watch');
  await b.advance(2 * MIN);
  st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed, b.local.active.id, b.local.active.failed], [P1, 'connect', P1, 'connect']);
});

test('K78: Bağlan komutunun denediği adayın kaydı yazılamazsa komut hata vermez; kullanıcının seçtiği proxy etkin kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
  b.net.proxies['31.1.0.1:8080'] = { https: false };
  b.net.proxies['31.1.0.2:8080'] = { https: false, delay: 2000 };
  let reply;
  b.send({ cmd: 'connect', id: P1 }).then((r) => (reply = r));
  assert.ok(await b.until(() => b.local.active?.id === P2, MIN)); // sıradaki aday (P2) doğrulanıyor
  b.apiFail['storage.local.set'] = (keys) => keys === 'active' && 'IO error'; // üçüncü adaya geçişin ilk kaydı yazılamayacak
  assert.ok(await b.until(() => reply !== undefined, 2 * MIN));
  await b.advance(5000);
  const st = await b.state();
  assert.deepEqual([reply, st.active.id, st.active.failed, b.route('https://example.com/').directive], [{ ok: true, data: { ok: false, error: 'connect' } }, P1, 'connect', 'PROXY 31.1.0.1:8080']);
  assert.deepEqual(b.errors, []);
});

// ---------------------------------------------------------------- K79

test('K79: Firefox\'ta proxy bağlıyken gelen eklenti güncellemesi bekletilir (yeniden başlarken istekler doğrudan çıkardı); proxy kapatılınca kurulur', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  await b.update('9.9.9');
  // Güncelleme geldiği anda ve sonrasında sayfa istekleri proxy'den geçer: eklenti yeniden başlamaz.
  const asked = [];
  for (let i = 0; i < 20; i++) {
    asked.push(b.ffRequest('https://example.com/', 1));
    await b.advance(5);
  }
  await b.advance(5000);
  const seen = (await Promise.all(asked)).map((r) => JSON.stringify(r));
  assert.deepEqual([...new Set(seen)], [JSON.stringify([{ type: 'http', host: '31.1.0.1', port: 8080 }, null])]);
  await b.advance(10 * MIN);
  assert.deepEqual([b.reloads.length, b.version, (await b.state()).active.enabled], [0, '0.0.0', true]);
  assert.equal(count(await b.logs(), 'log.updateHeld'), 1); // her denetim turunda yinelenmez
  // Proxy kapatılınca (trafik zaten doğrudan) sonraki denetim turunda kurulur; kapalı durum yeniden başlamada korunur.
  await b.cmd('setEnabled', { enabled: false });
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, b.version, (await b.state()).active.enabled, b.errors], [1, '9.9.9', false, []]);
});

test('K79: Firefox\'ta proxy kapalıyken ve iş yokken gelen güncelleme hemen kurulur; süren test bitene dek bekler', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  await b.update('9.9.8');
  await b.advance(5000);
  assert.deepEqual([b.reloads.length, b.version], [1, '9.9.8']);
  // Test sürerken gelen güncelleme işi yarıda kesmez.
  b.net.proxies['31.1.0.3:8080'] = { delay: 20000 };
  await b.cmd('test', { ids: [P1, P2, P3] });
  await b.advance(3000);
  assert.ok((await b.state()).job);
  await b.update('9.9.9');
  await b.advance(5000);
  assert.deepEqual([b.reloads.length, !!(await b.state()).job], [1, true]);
  assert.ok(await b.until(() => b.reloads.length === 2, 10 * MIN));
  await b.advance(5000);
  // İşin sonuçları yeniden başlamadan önce kaydedilmiştir.
  assert.deepEqual([b.version, (await b.state()).proxies.map((p) => p.status)], ['9.9.9', ['alive', 'alive', 'dead']]);
});

test('K79: kapatma kaydı yazılamadıysa bekleyen güncelleme kurulmaz (yeniden başlayan eklenti proxy\'yi geri açardı)', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  await b.update('9.9.9');
  b.apiFail['storage.local.set'] = (keys) => keys === 'active' && 'IO error';
  await b.call('setEnabled', { enabled: false });
  await b.advance(10 * MIN);
  assert.deepEqual([b.reloads.length, b.local.active.enabled, (await b.state()).active.enabled], [0, true, false]);
  // Kayıt yazılabildiğinde, başka bir kaydı (15 dakikada bir gelen senkron yoklaması) beklemeden kurulur.
  delete b.apiFail['storage.local.set'];
  await b.advance(4 * MIN);
  assert.deepEqual([b.reloads.length, b.version, b.local.active.enabled], [1, '9.9.9', false]);
  b.errors.length = 0; // yazılamayan kaydın bildirimi bu testin konusu değil
});

test('K79: ProxyScout sayfası açıkken bekleyen güncelleme kurulmaz (yeniden başlayan eklenti sayfayı kullanıcının önünde keserdi); sayfa kapanınca kurulur', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  const page = await b.openPort();
  await b.update('9.9.9');
  await b.advance(10 * MIN);
  assert.deepEqual([b.reloads.length, count(await b.logs(), 'log.updateHeld')], [0, 1]);
  page.disconnect();
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, b.version], [1, '9.9.9']);
});

test('K79: bekleyen güncelleme kurulmadan önce son değişiklik kaydedilir: yeniden başlamada kaybolmaz', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  await b.cmd('fav', { ids: [P1], value: true });
  await b.update('9.9.9');
  await b.advance(5000);
  assert.deepEqual([b.reloads.length, (await b.state()).proxies.find((p) => p.id === P1).fav], [1, true]);
});

test("K79: Chrome'da güncelleme olayı dinlenmez: Chrome'un kendi güncelleme akışı değişmez", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  assert.deepEqual(await b.emit('updateAvailable', { version: '9.9.9' }), []);
  await b.advance(5 * MIN);
  assert.equal(b.reloads.length, 0);
});

test("K79: kapatma kaydı yazılırken gelen denetim turu güncellemeyi kurmaz (kayıt bitmeden yeniden başlayan eklenti proxy'yi geri açardı)", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  await b.update('9.9.9');
  await b.advance(1000);
  b.apiDelay['storage.local.set'] = 3000;
  b.send({ cmd: 'setEnabled', enabled: false });
  await b.advance(100);
  await b.fireAlarm('watch');
  await b.advance(1000);
  assert.deepEqual([b.reloads.length, b.local.active.enabled], [0, true]); // kayıt hâlâ yazılıyor
  delete b.apiDelay['storage.local.set'];
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, b.version, b.local.active.enabled, b.errors], [1, '9.9.9', false, []]);
});

test('K79: yazılamamış bir Otomatik Geçiş değişikliği varken bekleyen güncelleme kurulmaz (değişiklik yeniden başlamada kaybolurdu)', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  b.apiFail['storage.local.set'] = (keys) => keys === 'active' && 'IO error';
  await b.call('setAutoSwitch', { value: true });
  await b.update('9.9.9');
  await b.advance(10 * MIN);
  assert.deepEqual([b.reloads.length, (await b.state()).active.autoSwitch], [0, true]);
  delete b.apiFail['storage.local.set'];
  await b.advance(10 * MIN);
  assert.deepEqual([b.reloads.length, b.version, (await b.state()).active.autoSwitch, b.errors], [1, '9.9.9', true, []]);
});

test('K79: bağlanma sürerken (kaydı henüz yazılmamışken) gelen güncelleme kurulmaz', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  online(b, P1);
  b.apiDelay['storage.local.set'] = 3000;
  b.send({ cmd: 'connect', id: P1 });
  await b.advance(100);
  await b.update('9.9.9');
  await b.advance(1000);
  assert.deepEqual([b.reloads.length, b.local.active?.enabled ?? false], [0, false]); // kayıt hâlâ yazılıyor
  delete b.apiDelay['storage.local.set'];
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, (await b.state()).active.enabled, b.errors], [0, true, []]);
});

// ---------------------------------------------------------------- K80

for (const [what, act] of [
  ['Otomatik Geçiş', (b) => b.cmd('setAutoSwitch', { value: true })],
  ['Sil', (b) => b.cmd('delete', { ids: [P3] })],
  ['Ölüleri sil', (b) => b.cmd('purge', { mode: 'dead' })],
]) {
  test(`K80: bağlantı doğrulanırken gelen komut (${what}) kayıttaki "doğrulanmadı" işaretini silmez: o sırada kapanan tarayıcı açılışta "bağlı" görünmez`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.9', status: 'dead' })] }) });
    b.net.proxies['31.1.0.1:8080'] = { hang: true }; // yanıt vermiyor: doğrulama sürer
    b.send({ cmd: 'connect', id: P1 });
    await b.advance(500);
    await act(b);
    await b.advance(200);
    assert.deepEqual([(await b.state()).connecting, b.local.active.id, b.local.active.failed], [P1, P1, 'pending']);
    await b.restart();
    assert.deepEqual([(await b.state()).active.failed, b.badge.icon], ['pending', 'icons/wait16.png']);
  });
}

// ---------------------------------------------------------------- K81

// Depolama, içinde bu anahtar olan kayıtları (en çok n kez) geri çevirir.
const refuse = (b, key, n = Infinity) => {
  let left = n;
  b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes(key) && left-- > 0 && 'IO error';
};
const accept = (b) => delete b.apiFail['storage.local.set'];

test('K81: kaydedilemeyen değişiklik unutulmaz: depolama düzelince yazılır, o ana dek çalışan boşta sonlandırılmaz', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: three() }) });
  refuse(b, 'proxies');
  await b.cmd('fav', { ids: [P1], value: true });
  await b.advance(2 * MIN);
  assert.deepEqual([b.kills.length, count(await b.logs(), 'log.saveFail')], [0, 1]); // uyarı her denemede yinelenmez
  accept(b);
  await b.advance(MIN);
  assert.equal(b.local.proxies.find((p) => p.id === P1).fav, true);
  await b.advance(2 * MIN);
  assert.ok(b.kills.length > 0); // yazılınca çalışan bırakılır
});

test('K81: depolama hiç düzelmezse çalışan sonsuza dek ayakta tutulmaz', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: three() }) });
  refuse(b, 'proxies');
  await b.cmd('fav', { ids: [P1], value: true });
  await b.advance(5 * MIN);
  assert.equal(b.kills.length, 0);
  await b.advance(10 * MIN);
  assert.ok(b.kills.length > 0);
});

for (const [what, msg, seen] of [
  ['ayar', { cmd: 'saveSettings', settings: { bypass: ['intranet.example'] } }, (d) => [d.settings.bypass?.length, d.sync?.keyTs?.bypass > 0]],
  ['kaynak', { cmd: 'saveSources', sources: [PLAIN] }, (d) => [d.sources?.filter((s) => s.id === PLAIN.id).length, d.sync?.srcTs?.[PLAIN.id] > 0]],
]) {
  test(`K81: zaman damgası değişiklikle (${what}) tek yazmada saklanır: arada sonlanan çalışan, senkronda değişikliği eski göstermez`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    b.apiDelay['storage.local.set'] = 1000;
    b.send(msg);
    await b.advance(1010); // ilk yazma bitti
    b.kill();
    assert.deepEqual(seen(b.local), [1, true]);
  });
}

for (const firefox of [false, true]) {
  test(`K81: kapatma kaydı yazılamazsa yazılana dek yeniden denenir: proxy kendiliğinden geri açılmaz${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, idleKill: !firefox, local: local({ proxies: three(), active: on(P1) }) });
    online(b, P1);
    refuse(b, 'active');
    assert.equal((await b.call('setEnabled', { enabled: false })).ok, false);
    await b.advance(3 * MIN);
    assert.deepEqual([(await b.state()).active.enabled, b.local.active.enabled], [false, true]);
    accept(b);
    await b.advance(5 * MIN);
    await b.restart();
    assert.deepEqual([(await b.state()).active.enabled, b.local.active.enabled], [false, false]);
  });
}

test('K81: işin son kaydı yazılamazsa sonuçlar kaybolmaz ve işi bekleyenler (sıradaki liste yenilemesi) yine çalışır', async (t) => {
  const settings = { ...QUIET, sslTest: false, autoTestAfterDownload: false };
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', ...FRESH }), px({ host: '31.1.0.2', ...FRESH })], sources: [MINE], settings }) });
  online(b, P1, P2);
  b.net.on('provider.example', '45.1.1.1:8000:user1:pw1\n');
  refuse(b, 'proxies', 1);
  await b.cmd('test', { filter: 'all' });
  await b.fireAlarm('mineRefresh'); // saatlik yenileme işin arkasında bekler
  await b.advance(20000);
  const st = await b.state();
  assert.deepEqual([st.job, count(logsOf(st), 'log.jobDone'), b.requests.filter((q) => /provider\.example/i.test(q.url)).length], [null, 2, 1]);
  assert.deepEqual(b.local.proxies.map((p) => p.status), ['alive', 'alive', 'new']);
});

test('K81: kaydedilemeyen ayar da yürürlüğe girer: sayfada görünen ile uygulanan rota ayrışmaz; hata bildirilir, kayıt yeniden denenir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  const page = await b.openPort();
  refuse(b, 'settings');
  const r = await b.call('saveSettings', { settings: { bypass: ['intranet.example'] } });
  const shown = page.messages.filter((m) => m.type === 'full').pop().state.settings.bypass;
  assert.deepEqual([r.ok, r.error, shown, b.route('https://intranet.example/').directive], [false, 'IO error', ['intranet.example'], 'DIRECT']);
  accept(b);
  await b.advance(5000);
  assert.deepEqual(b.local.settings.bypass, ['intranet.example']);
});

test('K81: kaydedilemeyen kaynak listesi sayfada ve arka planda aynıdır; hata bildirilir, kayıt yeniden denenir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  const page = await b.openPort();
  refuse(b, 'sources');
  const { sources } = await b.state();
  for (const [cmd, fields, has] of [['saveSources', { sources: [PLAIN, ...sources] }, true], ['resetSources', {}, false]]) {
    const r = await b.call(cmd, fields);
    const shown = page.messages.filter((m) => m.type === 'full').pop().state.sources.some((s) => s.id === PLAIN.id);
    assert.deepEqual([r.ok, r.error, shown, (await b.state()).sources.some((s) => s.id === PLAIN.id)], [false, 'IO error', has, has]);
    if (!has) continue;
    accept(b);
    await b.advance(5000);
    assert.ok(b.local.sources.some((s) => s.id === PLAIN.id));
    refuse(b, 'sources');
  }
  accept(b);
  await b.advance(5000);
  assert.ok(!b.local.sources.some((s) => s.id === PLAIN.id));
});

// ---------------------------------------------------------------- K82

test('K82: kaydedilemeyen değişiklik varken bekleyen güncelleme kurulmaz (değişiklik yeniden başlamada kaybolurdu); yazılınca kurulur', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  const page = await b.openPort();
  await b.update('9.9.9');
  refuse(b, 'proxies');
  await b.cmd('fav', { ids: [P1], value: true });
  page.disconnect();
  await b.advance(10 * MIN);
  assert.equal(b.reloads.length, 0);
  accept(b);
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, b.version, by(await b.state(), P1).fav], [1, '9.9.9', true]);
});

for (const [what, msg] of [
  ['liste', { cmd: 'fav', ids: [P1], value: true }],
  ['ayar', { cmd: 'saveSettings', settings: { timeout: 9000 } }],
]) {
  test(`K82: kayıt (${what}) yazılmaktayken bekleyen güncelleme kurulmaz`, async (t) => {
    const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
    const page = await b.openPort();
    await b.update('9.9.9');
    b.apiDelay['storage.local.set'] = 3000; // yavaş disk
    b.send(msg);
    page.disconnect();
    await b.advance(1500);
    await b.fireAlarm('watch');
    await b.advance(1000);
    assert.equal(b.reloads.length, 0);
    delete b.apiDelay['storage.local.set'];
    await b.advance(5 * MIN);
    assert.deepEqual([b.reloads.length, b.version], [1, '9.9.9']);
  });
}

test('K82: biten işin son kaydı yazılmaktayken bekleyen güncelleme kurulmaz', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  online(b, P1, P2);
  await b.cmd('test', { filter: 'all' });
  await b.advance(300);
  await b.update('9.9.9');
  b.apiDelay['storage.local.set'] = 3000;
  for (let i = 0; i < 500 && (await b.state()).job; i++) await b.advance(10);
  assert.ok(!(await b.state()).job);
  await b.fireAlarm('watch');
  await b.advance(1000);
  assert.equal(b.reloads.length, 0);
  delete b.apiDelay['storage.local.set'];
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, (await b.state()).proxies.map((p) => p.status)], [1, ['alive', 'alive', 'dead']]);
});

test('K82: açılıp hemen kapatılan proxy, kayıtları yazılmaktayken kurulan bir güncellemeyle geri açılmaz', async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three() }) });
  online(b, P1);
  const page = await b.openPort();
  await b.update('9.9.9');
  page.disconnect();
  b.apiDelay['storage.local.set'] = 3000;
  await b.emit('command', 'toggle-proxy');
  await b.advance(100);
  await b.emit('command', 'toggle-proxy');
  // Açmanın kaydı bitmek üzereyken ve biter bitmez (kapatmanınki hâlâ yazılırken) yoklanır.
  for (const ms of [2890, 60]) {
    await b.advance(ms);
    await b.fireAlarm('watch');
  }
  await b.advance(40);
  assert.equal(b.reloads.length, 0);
  delete b.apiDelay['storage.local.set'];
  await b.advance(5 * MIN);
  assert.deepEqual([b.reloads.length, (await b.state()).active.enabled, b.local.active.enabled], [1, false, false]);
});

// ---------------------------------------------------------------- K83

test('K83: kapatma kaydı yazılamamışken başka bir proxy\'ye bağlanma da kaydedilemezse kullanıcının kapattığı proxy geri açılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1, P2);
  refuse(b, 'active');
  await b.call('setEnabled', { enabled: false });
  const r = await b.call('connect', { id: P2 });
  await b.advance(500);
  const st = await b.state();
  assert.deepEqual([r.ok, r.error, st.active.enabled, b.route('https://example.com/').via, b.badge.icon], [false, 'IO error', false, 'system', 'icons/off16.png']);
});

test('K83: Bağlan bir adayı kaydederken proxy kapatılırsa, o kayıt düşse de proxy kapalı kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
  b.net.proxies['31.1.0.1:8080'] = { https: false };
  b.net.proxies['31.1.0.2:8080'] = { https: false, delay: 2000 };
  const page = await b.openPort();
  let reply;
  b.send({ cmd: 'connect', id: P1 }).then((r) => (reply = r));
  assert.ok(await b.until(() => b.local.active?.id === P2, MIN)); // ilk aday (P2) doğrulanıyor
  refuse(b, 'active');
  b.apiDelay['storage.local.set'] = 500;
  assert.ok(await b.until(() => page.messages.some((m) => m.connecting === P3), MIN)); // ikinci adayın kaydı yazılıyor
  await b.call('setEnabled', { enabled: false });
  assert.ok(await b.until(() => reply !== undefined, 2 * MIN));
  await b.advance(5000);
  assert.deepEqual([(await b.state()).active.enabled, b.route('https://example.com/').via], [false, 'system']);
});

for (const [what, proxy, failed, icon] of [
  ['yanıt veren proxy bağlı görünür', { delay: 2500 }, null, 'on'],
  ['yanıt vermeyen proxy bağlı görünmez', { hang: true }, 'timeout', 'bad'],
]) {
  test(`K83: ikinci Bağlan kaydedilemezse, doğrulanmakta olan ilk bağlantı yarım kalmaz: hemen yeniden doğrulanır (${what})`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: three(), settings: { ...QUIET, watchMinutes: 60 } }) });
    online(b, P2);
    b.net.proxies['31.1.0.1:8080'] = proxy;
    b.send({ cmd: 'connect', id: P1 });
    await b.advance(200); // P1 doğrulanıyor
    refuse(b, 'active', 1);
    const r = await b.call('connect', { id: P2 });
    await b.advance(MIN);
    const st = await b.state();
    assert.deepEqual([r.ok, st.active.id, st.active.failed, b.badge.icon, b.route('https://example.com/').directive], [false, P1, failed, `icons/${icon}16.png`, 'PROXY 31.1.0.1:8080']);
  });
}

test('K83: kaydedilemeyen bağlanma, o sırada açılan Otomatik Geçişi geri kapatmaz ve o sırada silinen proxy\'ye geri dönmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1, P2);
  refuse(b, 'active');
  b.apiDelay['storage.local.set'] = 500;
  let reply;
  b.send({ cmd: 'connect', id: P2 }).then((r) => (reply = r));
  await b.advance(100);
  b.send({ cmd: 'setAutoSwitch', value: true });
  b.send({ cmd: 'delete', ids: [P1] }); // artık bağlı olan değil: silinebilir
  assert.ok(await b.until(() => reply !== undefined, MIN));
  const st = await b.state();
  assert.deepEqual([reply.ok, st.active.autoSwitch, st.active.enabled, st.active.id, b.route('https://example.com/').via, b.badge.icon], [false, true, false, null, 'system', 'icons/off16.png']);
});

// ---------------------------------------------------------------- K84

test('K84: kapatma, kaydının yazılmasını beklemeden yürürlüğe girer: "kapalı" görünürken istekler proxy\'den geçmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  b.apiDelay['storage.local.set'] = 3000; // yavaş disk
  b.send({ cmd: 'setEnabled', enabled: false });
  await b.advance(500);
  assert.deepEqual([(await b.state()).active.enabled, b.local.active.enabled, b.route('https://example.com/').via], [false, true, 'system']);
});

// ---------------------------------------------------------------- K85

test('K85: bağlanırken bir an başka eklentiye geçen denetim geri gelmişse rota hemen yeniden doğrulanır (sıradaki yoklama beklenmez)', async (t) => {
  // Yolda olan: proxy'den geçen doğrulama (denetim gidince kesilir) ya da doğrudan sorulan konum.
  for (const slow of ['doğrulama', 'konum']) {
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', city: undefined })], settings: { ...QUIET, watchMinutes: 60 } }) });
    b.net.proxies['9.9.9.9:3128'] = {};
    b.net.proxies['31.1.0.1:8080'] = slow === 'doğrulama' ? { delay: 3000 } : {};
    b.net.on('ip-api.com', () => ({ delay: slow === 'konum' ? 5000 : 0, json: { status: 'success', country: 'Germany', countryCode: 'DE', city: 'Berlin', isp: 'x', query: '31.1.0.1' } }));
    let reply;
    b.send({ cmd: 'connect', id: P1 }).then((r) => (reply = r));
    if (slow === 'konum') assert.ok(await b.until(() => b.requests.some((q) => /ip-api\.com\/json/.test(q.url)), 30000));
    await b.advance(500);
    b.otherExtension(VPN);
    await b.advance(500);
    b.otherExtension(null);
    await b.advance(30000);
    assert.deepEqual([reply.data.error, (await b.state()).active.failed, b.badge.icon], ['control', null, 'icons/on16.png'], slow);
    await b.close();
  }
});

test('K85: iş sürerken gidip gelen denetimin işareti, iş bitince hemen yeniden doğrulanır (sıradaki yoklama beklenmez)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1), sources: [PLAIN], settings: { ...QUIET, watchMinutes: 60 } }) });
  online(b, P1);
  b.net.on('lists.example', { body: '45.9.0.1:80\n', delay: 5000 });
  await b.cmd('download', { ids: [PLAIN.id], test: false });
  await b.advance(500);
  b.otherExtension(VPN);
  await b.advance(500);
  b.otherExtension(null);
  await b.advance(1000);
  assert.deepEqual([!!(await b.state()).job, (await b.state()).active.failed], [true, 'control']);
  await b.advance(30000);
  assert.deepEqual([(await b.state()).job, (await b.state()).active.failed, b.badge.icon], [null, null, 'icons/on16.png']);
});

// ---------------------------------------------------------------- K86

test('K86: yeni eklenen proxy\'ye bağlanılırken liste de kaydedilir: hemen ardından kapanan tarayıcı açılınca bağlantı sürer', async (t) => {
  // Listenin kendi kaydı 100 ms sonradır: bağlanma onu beklemez, önce listeyi yazar.
  for (const ms of [50, 600]) {
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.2' })] }) });
    online(b, P1);
    b.send({ cmd: 'import', text: '31.1.0.1:8080', type: 'http', test: false });
    await b.advance(10);
    b.send({ cmd: 'connect', id: P1 });
    await b.advance(ms);
    b.kill('browser closed');
    // Bağlantı kaydındaki satır (K185) tek başına yetmez: listenin kendisi de diskte olmalıdır.
    assert.deepEqual([b.local.active.id, b.local.proxies.some((p) => p.id === P1)], [P1, true], String(ms));
    await b.boot('start');
    await b.advance(5000);
    const st = await b.state();
    assert.deepEqual([st.active.enabled, st.active.id, b.route('https://example.com/').directive], [true, P1, 'PROXY 31.1.0.1:8080'], String(ms));
    await b.close();
  }
});

for (const firefox of [false, true]) {
  test(`K86: kayıtlı bağlantının proxy'si listede yoksa bağlantı kayıtta da kapatılır: adres yeniden eklenince proxy kendiliğinden açılmaz${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: local({ proxies: [px({ host: '31.1.0.2' })], active: on(P1) }) });
    online(b, P1);
    const st = await b.state();
    assert.deepEqual([st.active.enabled, b.local.active.enabled, count(logsOf(st), 'log.activeMissing')], [false, false, 1]);
    await b.cmd('import', { text: '31.1.0.1:8080', type: 'http', test: false });
    await b.advance(3000);
    await b.restart();
    await b.advance(5000);
    assert.deepEqual([(await b.state()).active.enabled, b.badge.icon], [false, 'icons/off16.png']);
  });
}

// ---------------------------------------------------------------- K185

test("K185: satırı diske sığmayan bir proxy'ye kurulan bağlantı, eklenti yeniden başlayınca da sürer: sayfalar kendiliğinden doğrudan açılmaya başlamaz", async (t) => {
  const NEW = 'http://31.9.9.9:8080';
  for (const firefox of [false, true]) {
    for (const how of ['elle', 'yazılırken', 'otomatik geçiş']) {
      const name = `${how}, firefox: ${firefox}`;
      const auto = how === 'otomatik geçiş';
      const b = await mockBrowser(t, { firefox, idleKill: !firefox, local: local({ proxies: [px({ host: '31.1.0.1' })], ...(auto && { active: { ...on(P1), autoSwitch: true } }) }) });
      b.net.proxies = { '31.1.0.1:8080': {}, '31.9.9.9:8080': { auth: 'u:p' } };
      b.apiDelay['storage.local.set'] = 300;
      b.apiFail['storage.local.set'] = (keys) => keys.split(',').includes('proxies') && 'IO error'; // küçük kayıtlar sığıyor
      await b.cmd('import', { text: 'http://u:p@31.9.9.9:8080', type: 'http', test: auto });
      if (how === 'yazılırken') await b.advance(150); // liste o sırada yazılıyor; sonra geri çevrilecek
      if (auto) {
        assert.ok(await b.until(async () => !(await b.state()).job && by(await b.state(), NEW).status === 'alive', 5 * MIN), name);
        b.net.proxies['31.1.0.1:8080'] = { dead: true };
        assert.ok(await b.until(() => b.local.active.id === NEW && !b.local.active.failed, 30 * MIN), name);
      } else assert.equal((await b.cmd('connect', { id: NEW })).ok, true, name);
      await b.advance(20 * MIN);
      if (firefox) await b.restart();
      await b.advance(10 * MIN);
      let st = await b.state();
      assert.deepEqual([await visit(b), st.active.enabled, st.active.id, b.badge.icon], [[200, 'PROXY 31.9.9.9:8080'], true, NEW, 'icons/on16.png'], name);
      assert.ok(b.local.proxies.every((p) => p.id !== NEW), name); // satır gerçekten listede yok
      // Kapatılınca proxy'nin bilgileri bağlantı kaydında kalmaz; kapatılan bağlantı da silinen proxy de geri gelmez.
      await b.cmd('setEnabled', { enabled: false });
      assert.deepEqual([b.local.active.enabled, 'row' in b.local.active, 'row' in st.active], [false, false, false], name);
      await b.cmd('delete', { ids: [NEW] });
      await b.advance(10 * MIN);
      await b.restart();
      st = await b.state();
      assert.deepEqual([st.active.enabled, !!by(st, NEW)], [false, false], name);
      await b.close();
    }
  }
});

// ---------------------------------------------------------------- K87

const sites = (hosts, extra) => local({ proxies: hosts.map((host, i) => px({ host, sslMs: 100 * (i + 1) })), settings: { geo: false, sslTest: false, siteTest: true, sites: [YT] }, ...extra });
const pacWrites = (b) => b.apiLog.filter((a) => a.api === 'proxy.settings.set').length;
const asked = (b, start) => b.requests.filter((q) => q.url.toLowerCase().startsWith(start));

for (const [round, status, before] of [['ilk tur', 200, 1], ['açılmayan sitelerin ikinci turu', 503, 4]]) {
  test(`K87: site haritası yazılırken gelen Durdur'dan sonra istek başlamaz, iş hemen biter (${round})`, async (t) => {
    const b = await mockBrowser(t, { local: sites(['31.11.0.1', '31.11.0.2']) });
    online(b, 'http://31.11.0.1:8080', 'http://31.11.0.2:8080');
    b.net.on('www.youtube.com', { status, body: 'x', delay: 3000 });
    await b.cmd('test', { filter: 'all' });
    assert.ok(await b.until(() => asked(b, YT).length >= before, 5 * MIN));
    const n = pacWrites(b);
    assert.ok(await b.until(() => pacWrites(b) > n, 5 * MIN)); // sıradaki proxy'nin haritası yazılıyor
    const sent = b.requests.length;
    b.send({ cmd: 'stop' });
    await b.advance(200);
    assert.deepEqual([(await b.state()).job, b.requests.slice(sent).map((q) => q.url), b.pac()], [null, [], null]);
  });
}

// ---------------------------------------------------------------- K88

// Beş deneme aynı anda sürer; hepsi hemen düşer ve doğrudan yoklamanın kanıtıyla yazılır. Hemen ardından düşen
// altıncısı kanıtı bekler (saniyede bir sorulur): denetim tam o sırada başka bir eklentiye geçer.
for (const [phase, settings, sent, untouched] of [
  ['HTTP', { ...QUIET, sslTest: false, concurrency: 5 }, /__pxc=[^&]*~31\.12\.0\.6~/, (p) => [p.status, 'new']],
  ['HTTPS', { ...QUIET, sslTest: true, concurrency: 5 }, /-31-12-0-6-/, (p) => [p.ssl, null]],
]) {
  test(`K88: kanıt beklenirken denetim kaybedilirse sonuç yazılmaz, iş durur (${phase} aşaması)`, async (t) => {
    const hosts = [1, 2, 3, 4, 5, 6].map((n) => '31.12.0.' + n);
    const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host, ...FRESH })), settings }) });
    if (phase === 'HTTPS') for (const h of hosts) b.net.proxies[h + ':8080'] = { https: false };
    b.net.proxies['9.9.9.9:3128'] = {};
    await b.cmd('test', { filter: 'all' });
    assert.ok(await b.until(() => b.requests.some((q) => sent.test(q.url) && q.done), MIN));
    await b.advance(200);
    const last = (st) => untouched(by(st, 'http://31.12.0.6:8080'));
    let st = await b.state();
    assert.deepEqual([!!st.job, last(st)[0]], [true, last(st)[1]]); // altıncı kanıt bekliyor
    b.otherExtension(VPN);
    await b.advance(MIN);
    st = await b.state();
    assert.deepEqual([st.job, last(st)[0], count(logsOf(st), 'log.applyFail')], [null, last(st)[1], 1]);
  });
}

test('K88: kanıt beklenirken denetim kaybedilirse sonuç yazılmaz, iş durur (site aşaması)', async (t) => {
  const b = await mockBrowser(t, { local: sites(['31.11.0.1', '31.11.0.2']) });
  online(b, 'http://31.11.0.1:8080', 'http://31.11.0.2:8080', 'http://9.9.9.9:3128');
  b.net.on('www.youtube.com', { status: 403, body: 'x' });
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => asked(b, YT).filter((q) => /31\.11\.0\.2/.test(q.directive) && q.done).length === 2, MIN));
  await b.advance(100);
  let st = await b.state();
  assert.deepEqual([!!st.job, by(st, 'http://31.11.0.2:8080').sites], [true, undefined]); // ikinci proxy kanıt bekliyor
  b.otherExtension(VPN);
  await b.advance(MIN);
  st = await b.state();
  assert.deepEqual([st.job, by(st, 'http://31.11.0.2:8080').sites, count(logsOf(st), 'log.applyFail')], [null, undefined, 1]);
});

// ---------------------------------------------------------------- K89

test('K89: bağlandıktan sonraki site yoklaması, başka bir eklentinin rotasından çıkan isteğin sonucunu yazmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), settings: { geo: false, siteTest: true, sites: [YT] } }) });
  online(b, P1, 'http://9.9.9.9:3128');
  b.net.on('www.youtube.com', (q) => (/31\.1\.0\.1:8080/.test(q.directive) ? { status: 503, body: 'x', delay: 3000 } : 'ok'));
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  await b.advance(1000);
  b.otherExtension(VPN);
  await b.advance(MIN);
  assert.deepEqual([by(await b.state(), P1).sites, asked(b, YT).length], [undefined, 1]);
});

for (const firefox of [false, true]) {
  test(`K89: bağlandıktan hemen sonra başlatılan test, bağlı proxy'nin site sonucunu değiştirmez${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: local({ proxies: three(), settings: { geo: false, sslTest: false, siteTest: true, sites: [YT] } }) });
    online(b, P1, P2);
    // YouTube P1'den açılmaz; P2'den açılır (yavaş): denenen P2'nin haritası P1'in ikinci yoklamasını da kapsar.
    b.net.on('www.youtube.com', (q) => (/31\.1\.0\.1:8080/.test(q.directive) ? { status: 503, body: 'x', delay: 3000 } : { body: 'ok', delay: 4000 }));
    await b.cmd('connect', { id: P1 });
    await b.cmd('test', { ids: [P2] });
    await b.advance(MIN);
    const st = await b.state();
    assert.deepEqual([st.job, by(st, P1).sites, by(st, P2).sites[YT].ok], [null, undefined, true]);
  });
}

test('K89: bağlandıktan sonra yalnızca proxy\'den geçen siteler yoklanır; atlama listesindeki sitenin eski sonucu yerinde kalır', async (t) => {
  const N = 'https://www.netflix.com/';
  const old = { ok: false, err: 'http:403' };
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', sites: { [YT]: old, 'https://removed.example/': old } })], settings: { geo: false, siteTest: true, sites: [YT, N], bypass: ['*.youtube.com'] } }) });
  online(b, P1);
  await b.cmd('connect', { id: P1 });
  await b.advance(5000);
  const got = by(await b.state(), P1).sites;
  assert.deepEqual([asked(b, YT).length, Object.keys(got).sort(), got[YT], got[N].ok], [0, [N, YT].sort(), old, true]);
});

test('K89: bağlandıktan hemen sonra ağ kesilirse site sonuçları "açılmıyor" diye yazılmaz; ağ çalışırken açılmayan site yazılır', async (t) => {
  const old = { ok: true, ms: 90 };
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', sites: { [YT]: old } })], settings: { geo: false, siteTest: true, sites: [YT] } }) });
  online(b, P1);
  b.net.on('www.youtube.com', { status: 503, body: 'x', delay: 1000 });
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  b.net.up = false;
  await b.advance(MIN);
  assert.deepEqual(by(await b.state(), P1).sites, { [YT]: old });
  b.net.up = true;
  await b.cmd('connect', { id: P1 });
  await b.advance(MIN);
  assert.equal(by(await b.state(), P1).sites[YT].err, 'http:503');
});

// ---------------------------------------------------------------- K90

for (const firefox of [false, true]) {
  test(`K90: indirme sürerken bağlanılırsa "Benim proxy'lerim" adresinin yönlendirmesi de proxy'den geçmez (müşteri anahtarı)${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: local({ proxies: three(), sources: [MINE], settings: { ...QUIET, autoTestAfterDownload: false } }) });
    online(b, P1);
    let to = 'http://cdn.example/list.txt?key=SECRET';
    b.net.on('provider.example', () => (to ? { redirect: to, delay: 3000 } : { body: '45.1.1.1:8000:user1:pw1\n', delay: 3000 }));
    b.net.on('cdn.example', '45.1.1.2:8000:user1:pw1\n');
    await b.cmd('download', { ids: [MINE.id], test: false }); // proxy kapalı: yönlendirme izlenir
    await b.advance(100);
    assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
    await b.advance(10000);
    let st = await b.state();
    assert.deepEqual([asked(b, 'http://cdn.example/').filter((q) => q.directive !== 'DIRECT').length, st.job], [0, null]);
    assert.ok(logsOf(st).some((l) => l.startsWith('log.dlFail') && l.includes('listRedirect')), JSON.stringify(logsOf(st)));
    // Yönlendirmeyen adresin indirmesi bağlanmayla yarıda kalmaz.
    to = null;
    await b.cmd('setEnabled', { enabled: false });
    await b.cmd('download', { ids: [MINE.id], test: false });
    await b.advance(100);
    await b.cmd('connect', { id: P1 });
    await b.advance(10000);
    st = await b.state();
    assert.ok(st.proxies.some((p) => p.host === '45.1.1.1'));
    assert.deepEqual([...new Set(asked(b, 'http://provider.example/').map((q) => q.directive))], ['DIRECT']);
  });
}

test('K90: doğrudan kuralı kurulamazsa "Benim proxy\'lerim" listesi bağlı proxy üzerinden istenmez; diğer listeler iner', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1), sources: [MINE, PLAIN], settings: { ...QUIET, autoTestAfterDownload: false } }) });
  online(b, P1);
  b.net.on('provider.example', '45.1.1.1:8000:user1:pw1\n');
  b.net.on('lists.example', '45.9.0.1:80\n');
  b.apiFail['proxy.settings.set'] = 'boom';
  await b.cmd('download', { ids: [MINE.id, PLAIN.id], test: false });
  await b.advance(5000);
  delete b.apiFail['proxy.settings.set'];
  const st = await b.state();
  assert.deepEqual([asked(b, 'http://provider.example/').length, st.proxies.some((p) => p.host === '45.9.0.1')], [0, true]);
  assert.equal(st.sources.find((s) => s.id === MINE.id).error, 'apply');
});

// ---------------------------------------------------------------- K101: Chrome'un hiç göndermediği istekler

// Chromium, 500/503/509 yanıtı veren adrese (sorgusuz) giden eklenti isteklerini bir süre göndermez; JavaScript bunu
// bağlantı hatası olarak görür. Bu yanıtları test sunucusu değil, denenen proxy'ler de verir (b.unsent: gönderilmeyenler).
const range = (net, n) => Array.from({ length: n }, (_, i) => `${net}.${i + 1}`);
const HTTPBIN = (u) => u.pathname === '/get' || /^\/anything\/\w+$/.test(u.pathname);
const judgeFarm = async (t, { judgeUrl, serves = HTTPBIN, bad, good, settings, badFirst, order, ...opts }) => {
  const hosts = order || badFirst ? order || [...bad, ...good] : [...bad, ...good].map((_, i, all) => all[(i * 7) % all.length]);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, concurrency: 10, ...(judgeUrl && { judgeUrl }), ...settings } }), ...opts });
  online(b, ...hosts.map((h) => `http://${h}:8080`));
  for (const h of good) b.net.proxies[h + ':8080'].delay = 300;
  b.net.on(judgeUrl ? 'judge.example' : 'httpbin.org', (q) => {
    if (q.proxy && bad.includes(q.directive.replace(/^PROXY |:8080$/g, ''))) return { status: 503, body: 'busy' };
    if (q.u.pathname === '/ip') return null;
    return serves(q.u) ? { json: { origin: q.src, headers: { Host: q.u.host } } } : { status: 404, body: 'not found' };
  });
  return b;
};
const states = (st, hosts) => [...new Set(hosts.map((h) => { const p = by(st, `http://${h}:8080`); return p.error ? p.status + ' ' + p.error : p.status; }))].sort();

const AZENV = { judgeUrl: 'http://judge.example/azenv.php', serves: (u) => u.pathname === '/azenv.php' };
for (const [name, farm, refuses] of [
  ['varsayılan test adresi', { badFirst: true }, 60],
  ['httpbin uyumlu özel adres', { badFirst: true, judgeUrl: 'http://judge.example/get?x=1' }, 60],
  ['başka türden özel adres', AZENV, 12],
]) {
  test(`K101: 503 yanıtı veren proxy'ler yüzünden çalışan proxy'ler hiç denenmeden ölü yazılmaz (${name})`, async (t) => {
    const bad = range('31.21.0', refuses);
    const good = range('31.22.0', 40);
    const b = await judgeFarm(t, { ...farm, bad, good });
    await b.cmd('test', { filter: 'all' });
    await b.advance(20 * MIN);
    const st = await b.state();
    assert.deepEqual([states(st, good), states(st, bad), b.unsent.length, st.job], [['alive'], ['dead http:503'], 0, null]);
  });
}

test('K101: test adresi uzun süre kapalı kalırsa kalan proxy\'lerin durumu değişmez, nedeni yazılır; kapalı süre geçince test yapılır', async (t) => {
  const bad = range('31.21.0', 30);
  const good = range('31.22.0', 30);
  const b = await judgeFarm(t, { ...AZENV, bad, good, badFirst: true });
  await b.cmd('test', { filter: 'all' });
  await b.advance(20 * MIN);
  let st = await b.state();
  assert.ok(states(st, good).includes('new') && !states(st, good).some((s) => s.startsWith('dead')), JSON.stringify(states(st, good)));
  assert.deepEqual([st.job, count(logsOf(st), 'log.judgeHeld'), count(logsOf(st), 'log.judgeUnsure'), b.unsent.length], [null, 1, 0, 0]);
  await b.advance(20 * MIN);
  await b.cmd('test', { ids: good.map((h) => `http://${h}:8080`) });
  await b.advance(5 * MIN);
  st = await b.state();
  assert.deepEqual([states(st, good), st.job], [['alive'], null]);
});

test('K101: gönderilmeyen deneme, o sırada başka bir proxy yanıt verse de (kanıt varken) ölü yazılmaz', async (t) => {
  const bad = range('31.21.0', 30);
  const good = range('31.22.0', 30);
  // İlk 35 istek birlikte çıkar: 503'ler hemen, beş çalışan proxy'nin yanıtı 1-4 sn sonra gelir; kalanlar gönderilemez.
  const b = await judgeFarm(t, { ...AZENV, bad, good, order: [...good.slice(0, 5), ...bad, ...good.slice(5)], settings: { concurrency: 35 } });
  good.slice(0, 5).forEach((h, i) => (b.net.proxies[h + ':8080'].delay = 1000 + 700 * i));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([states(st, good.slice(0, 5)), states(st, good.slice(5)), states(st, bad), st.job], [['alive'], ['new'], ['dead http:503'], null]);
});

test("K101: httpbin uyumlu görünen (/get) ama başka yolu tanımayan test sunucusu da kullanılabilir", async (t) => {
  const b = await judgeFarm(t, { judgeUrl: 'http://judge.example/get', serves: (u) => u.pathname === '/get', bad: range('31.21.0', 3), good: range('31.22.0', 20) });
  await b.cmd('test', { filter: 'all' });
  await b.advance(5 * MIN);
  const st = await b.state();
  assert.deepEqual([states(st, range('31.22.0', 20)), states(st, range('31.21.0', 3)), st.job], [['alive'], ['dead http:503'], null]);
});

test("K101: Firefox'ta böyle bir sınır yoktur: test beklemez, her proxy'nin sonucu yazılır", async (t) => {
  const bad = range('31.21.0', 30);
  const good = range('31.22.0', 30);
  const b = await judgeFarm(t, { ...AZENV, bad, good, badFirst: true, firefox: true });
  await b.cmd('test', { filter: 'all' });
  await b.advance(15000);
  const st = await b.state();
  assert.deepEqual([states(st, good), states(st, bad), st.job], [['alive'], ['dead http:503'], null]);
});

test("K101: art arda 503 veren liste adresi: Chrome'un göndermediği istek \"bağlantı hatası\" diye gösterilmez", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), sources: [PLAIN], settings: { ...QUIET, autoTestAfterDownload: false } }) });
  b.net.on('lists.example', { status: 503, body: 'x' });
  const errors = [];
  for (let i = 0; i < 6; i++) {
    await b.cmd('download', { ids: [PLAIN.id], test: false });
    assert.ok(await b.until(() => b.requests.length + b.unsent.length > i, MIN));
    await b.advance(400);
    errors.push((await b.state()).sources.find((s) => s.id === PLAIN.id).error);
  }
  assert.ok(b.unsent.length > 0);
  assert.deepEqual([...new Set(errors)].sort(), ['held', 'http:503']);
});

test('K101: Chrome test adresine istek göndermiyorken bağlı proxy hatalı sayılmaz, "ağ kesildi" de yazılmaz', async (t) => {
  const good = range('31.22.0', 3);
  const b = await judgeFarm(t, { ...AZENV, bad: range('31.21.0', 30), good, badFirst: true, settings: { concurrency: 40 } });
  const id = `http://${good[0]}:8080`;
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN); // 30 tane 503: test adresi 15 dakika kapalı
  await b.cmd('connect', { id });
  await b.cmd('setAutoSwitch', { value: true });
  const n = b.requests.length;
  for (let i = 0; i < 3; i++) await b.fireAlarm('watch'), await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([b.requests.slice(n).filter((q) => q.url.includes('judge.example')).length, b.unsent.length], [0, 0]);
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, id).status, count(logsOf(st), 'log.watchNetDown'), count(logsOf(st), 'log.watchFail')], [id, null, 'alive', 0, 0]);
});

// ---------------------------------------------------------------- K102: site testinde gönderilmeyen istekler

// Test edilen site (AMZ) proxy'lerin çoğuna 503 verir, sonuncularda açılır; ikinci site (SLOW) her denemeyi 4 sn sürdürür.
const AMZ = 'https://www.amazon.com/';
const SLOW = 'https://discord.com/';
const shop = async (t, { refuses = 14, opens = 6, sites: old, status = (i) => (i < refuses ? 503 : 200), slow = () => 4000, site = AMZ, ...opts } = {}) => {
  const hosts = range('31.23.0', refuses + opens);
  const nth = (q) => hosts.indexOf(q.directive.replace(/^PROXY |:8080$/g, ''));
  const b = await mockBrowser(t, { local: sites(hosts, { proxies: hosts.map((host, i) => px({ host, sslMs: 100 * (i + 1), ...(old && { sites: old }) })), settings: { geo: false, sslTest: false, siteTest: true, sites: [site, SLOW] } }), ...opts });
  const ids = hosts.map((h) => `http://${h}:8080`);
  online(b, ...ids);
  b.net.on(new URL(site).hostname, (q) => ({ status: status(nth(q)), body: 'x' }));
  b.net.on('discord.com', (q) => ({ body: 'ok', delay: slow(nth(q)) }));
  return { b, refused: ids.slice(0, refuses), opened: ids.slice(refuses) };
};
const siteStates = (st, ids, u) => [...new Set(ids.map((id) => { const r = by(st, id).sites?.[u]; return !r ? 'yok' : r.ok ? 'açıldı' : r.err; }))].sort();

test('K102: Chrome 503 yanıtlarından sonra siteye istek göndermeyince site "açılmıyor" yazılmaz; alınamayan sonuç bildirilir', async (t) => {
  const { b, refused, opened } = await shop(t);
  await b.cmd('test', { filter: 'all' });
  await b.advance(20 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, siteStates(st, refused, AMZ).filter((s) => s !== 'yok'), siteStates(st, opened, AMZ).filter((s) => !['yok', 'açıldı'].includes(s))], [null, ['http:503'], []]);
  assert.deepEqual([siteStates(st, [...refused, ...opened], SLOW), b.unsent.length, count(logsOf(st), 'log.siteHeld')], [['açıldı'], 0, 1]);
});

test('K102: gönderilmeyen isteğin eski site sonucu yerinde kalır', async (t) => {
  const { b, opened } = await shop(t, { sites: { [AMZ]: { ok: true, ms: 90 } } });
  await b.cmd('test', { filter: 'all' });
  await b.advance(20 * MIN);
  assert.deepEqual(siteStates(await b.state(), opened, AMZ), ['açıldı']);
});

test('K102: çalışan yeniden başladıktan sonra da (sayfa açıkken Chrome sınırı sürer) gönderilmeyen istek "açılmıyor" yazılmaz', async (t) => {
  const { b, opened } = await shop(t);
  await b.openPort();
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => asked(b, AMZ).filter((q) => q.done).length >= 13, 5 * MIN)); // sınır artık 20 saniye
  b.kill();
  await b.cmd('test', { ids: opened });
  await b.advance(15000);
  assert.ok(b.unsent.length > 0);
  assert.deepEqual(siteStates(await b.state(), opened, AMZ), ['yok']);
  await b.advance(20 * MIN);
  assert.equal((await b.state()).job, null);
});

test('K102: gönderilmeyen istek, adresi bağlantı denetiminde de kullanılan bir sitede de "açılmıyor" yazılmaz', async (t) => {
  const { b, opened } = await shop(t, { site: 'https://www.wikipedia.org/' });
  await b.openPort();
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => asked(b, 'https://www.wikipedia.org/').filter((q) => q.done).length >= 13, 5 * MIN));
  b.kill();
  await b.cmd('test', { ids: opened });
  await b.advance(15000);
  assert.ok(b.unsent.length > 0);
  assert.deepEqual(siteStates(await b.state(), opened, 'https://www.wikipedia.org/'), ['yok']);
});

test('K102: ilk turda gönderilemeyen istek, süre geçince ikinci turda yapılır ve sonucu yazılır', async (t) => {
  // 9.-12. proxy'ler sınır sürerken sıraya gelir (ikinci site hemen yanıt verir); sonrakiler yavaştır, sınır o sırada biter.
  const { b, opened } = await shop(t, { refuses: 8, opens: 12, status: (i) => (i < 8 ? 503 : i === 9 ? 403 : 200), slow: (i) => (i < 8 || i > 11 ? 4000 : 50) });
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => asked(b, SLOW).filter((q) => q.done).length >= 14, 5 * MIN));
  assert.deepEqual(siteStates(await b.state(), opened.slice(0, 4), AMZ), ['yok']);
  await b.advance(20 * MIN);
  const st = await b.state();
  assert.deepEqual([opened.map((id) => siteStates(st, [id], AMZ)[0]).join(' '), st.job], ['açıldı http:403' + ' açıldı'.repeat(10), null]);
});

test('K102: bağlandıktan sonraki site yoklamasında gönderilmeyen istek eski sonucu değiştirmez', async (t) => {
  const { b, opened } = await shop(t, { sites: { [AMZ]: { ok: true, ms: 90 } } });
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => asked(b, AMZ).filter((q) => q.done).length >= 13, 5 * MIN)); // sınır artık 20 saniye
  await b.cmd('stop');
  await b.cmd('connect', { id: opened[0] });
  await b.advance(15000);
  const p = by(await b.state(), opened[0]);
  assert.deepEqual([p.sites[AMZ], p.sites[SLOW].ok, asked(b, AMZ).filter((q) => q.t > b.now - 15000).length], [{ ok: true, ms: 90 }, true, 0]);
});

// ---------------------------------------------------------------- K103

test('K103: test adresindeki "#" bölümü proxy işaretini gizlemez; proxy\'ler doğrudan bağlantıyla "çalışıyor" görünmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ realIp: null, proxies: [px({ host: '31.1.0.4', ...FRESH }), px({ host: '31.1.0.5', ...FRESH })], settings: { ...QUIET, sslTest: false, judgeUrl: 'http://judge.example/azenv.php?lang=en#top' } }) });
  online(b, 'http://31.1.0.4:8080');
  b.net.on('/ip', null);
  b.net.on('ip-api.com', { status: 500, body: 'x' });
  b.net.on('judge.example', (q) => ({ json: { origin: q.src, headers: {} } }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => p.status).sort(), ['alive', 'dead']);
  assert.deepEqual([...new Set(checks(b).map((q) => q.directive))].sort(), ['PROXY 31.1.0.4:8080', 'PROXY 31.1.0.5:8080']);
});

// ---------------------------------------------------------------- K104

test('K104: Vikipedi\'nin kendi kesintisi (5xx) bağlantıyı hatalı göstermez ve adayları "yalnız HTTP" diye işaretlemez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P2, P3); // bağlı P1 ölmüş
  b.net.on('www.wikipedia.org', { status: 503, body: 'upstream connect error' });
  await b.fireAlarm('watch');
  await b.advance(MIN);
  let st = await b.state();
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).status, by(st, P2).ssl, by(st, P3).ssl], [P2, null, 'dead', true, true]);
  // Art arda bağlanmalar: Chrome o siteye bir süre istek göndermez; bu da proxy hakkında bir şey söylemez.
  for (const id of [P3, P2, P3, P2, P3]) assert.deepEqual([(await b.cmd('connect', { id })).ok, id], [true, id]);
  assert.ok(b.unsent.length > 0);
  // Sayfanın yerine gelen başka her yanıt yine başarısızlıktır: proxy sıradan bir siteyi açamıyor.
  for (const answer of [{ status: 403, body: 'x' }, 'kısa']) {
    b.net.on('www.wikipedia.org', answer);
    await b.advance(20 * MIN);
    st = await b.cmd('connect', { id: P2 });
    assert.deepEqual([st.ok, st.error], [false, 'invalid']);
  }
});

// ---------------------------------------------------------------- K109

for (const job of [false, true]) {
  test(`K109: listede yapılan değişiklik hemen kaydedilir: ardından kapanan tarayıcı onu geri almaz (${job ? 'test sürerken' : 'boştayken'})`, async (t) => {
    const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', status: 'dead' }), px({ host: '31.1.0.5', ...FRESH })] }) });
    online(b, P1);
    b.net.proxies['31.1.0.5:8080'] = { hang: true };
    if (job) await b.cmd('test', { ids: [P1, 'http://31.1.0.5:8080'] }); // P1'in sonucu kayıt bekler
    await b.advance(500);
    const row = (id) => b.local.proxies.find((p) => p.id === id);
    const steps = [
      ['fav', { ids: [P1], value: true }, () => row(P1).fav === true],
      ['markDead', { ids: [P2] }, () => row(P2).status === 'dead'],
      ['delete', { ids: [P3] }, () => !row(P3)],
      ['purge', { mode: 'dead' }, () => !row('http://31.1.0.4:8080')],
      ['import', { text: '45.9.9.9:8080', type: 'http' }, () => !!row('http://45.9.9.9:8080')],
    ];
    for (const [cmd, fields, kept] of steps) {
      await b.cmd(cmd, fields);
      await b.advance(300);
      assert.ok(kept(), cmd);
    }
    assert.equal(!!(await b.state()).job, job);
  });
}

// ---------------------------------------------------------------- K110: doğrulama adreslerinin rotası

const WIKI = 'https://www.wikipedia.org/';
const TESTED = 'http://31.5.0.1:8080';
const wikiTest = { geo: false, siteTest: true, sites: [WIKI] };
// Site testini başlatır: harita, Vikipedi'yi denenen proxy'ye yönlendirir (o da yanıt vermez).
async function mapWiki(b) {
  b.net.on(WIKI, (q) => (q.directive.includes('31.5.0.1:') ? { hang: true } : null));
  await b.cmd('test', { ids: [TESTED] });
  assert.ok(await b.until(() => b.requests.some((q) => q.url === WIKI), MIN));
}
// IP servislerinden başka adres açmayan proxy.
const onlyIpServices = (b, hp) => b.net.on(/^https:\/\/(?!api\.ipify|icanhazip)/, (q) => (q.directive === 'PROXY ' + hp ? { error: 'proxy' } : null));

for (const firefox of [false, true]) {
  test(`K110: site testi sürerken bağlanılan proxy, denenen proxy'nin site sonucuyla değerlendirilmez${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, local: local({ proxies: [...three(), px({ host: '31.5.0.1' })], settings: wikiTest }) });
    online(b, P1, P2, TESTED);
    onlyIpServices(b, '31.1.0.2:8080');
    await mapWiki(b);
    const good = await b.cmd('connect', { id: P1 });
    assert.deepEqual([good.ok, good.ip], [true, '31.1.0.1']);
    b.net.on(WIKI, 'w'.repeat(6000)); // denenen proxy siteyi açıyor
    assert.equal((await b.cmd('connect', { id: P2 })).ok, false);
    assert.equal((await b.state()).job?.phase, 'sites');
  });
}

test('K110: doğrulama adresleri atlama listesindeyse çalışan proxy bağlanır, başka adres açmayan proxy bağlanmış sayılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), settings: { ...QUIET, bypass: ['*.org'] } }) });
  online(b, P1, P2);
  onlyIpServices(b, '31.1.0.2:8080');
  const good = await b.cmd('connect', { id: P1 });
  assert.deepEqual([good.ok, good.ip], [true, '31.1.0.1']);
  assert.equal((await b.cmd('connect', { id: P2 })).ok, false);
  // Gerçek IP bilinmiyorken doğrudan gelen yanıt çıkış adresi sanılırdı.
  assert.deepEqual(b.requests.filter((q) => /ipify|wikipedia/.test(q.url)), []);
});

test('K110: doğrulama sürerken rotası değişen adresin yanıtı sayılmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1);
  b.net.on(WIKI, { status: 403, body: 'x', delay: 3000 });
  const answer = b.send({ cmd: 'connect', id: P1 });
  await b.advance(1000);
  b.send({ cmd: 'saveSettings', settings: { bypass: ['www.wikipedia.org'] } });
  await b.advance(5000);
  assert.equal((await answer).data.ok, true);
});

test('K110: "IP\'mi göster", IP servisi atlama listesinde olsa da çıkış adresini gösterir; yanıt vermeyen proxy bağlıyken gerçek adresi göstermez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1), settings: { ...QUIET, bypass: ['*.org'] } }) });
  online(b, P1);
  assert.equal((await b.cmd('checkIp')).ip, '31.1.0.1');
  delete b.net.proxies['31.1.0.1:8080'];
  assert.deepEqual([(await b.call('checkIp')).error], ['e.ipFailed']);
  await b.cmd('setEnabled', { enabled: false });
  assert.equal((await b.cmd('checkIp')).ip, REAL_IP);
});

// ---------------------------------------------------------------- K111: tanıklar

const onlyViaProxy = (b) => b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' ? { hang: true } : null)); // test sunucusuna doğrudan ulaşılamıyor
const row = (n, o) => px({ host: '31.2.0.' + n, sslMs: 100 * n, ...o });
const id = (n) => `http://31.2.0.${n}:8080`;

test('K111: listedeki en iyi üç proxy ölmüş olsa da ölen bağlı proxy fark edilir ve geçiş yapılır (kanıt hep aynı üçünden aranmaz)', async (t) => {
  // Yanıt vermediği bilinen bağlantı için her kontrolde yalnız bir kez kanıt aranır.
  for (const failed of [null, 'timeout']) {
    const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: [px({ host: '31.1.0.1' }), ...[1, 2, 3, 4, 5, 6].map((n) => row(n))], active: on(P1, { autoSwitch: true, failed }) }) });
    onlyViaProxy(b);
    online(b, id(4), id(5), id(6)); // bağlı proxy ve en iyi üçü ölmüş
    await b.advance(60 * MIN);
    const st = await b.state();
    assert.deepEqual([[id(4), id(5), id(6)].includes(st.active.id), st.active.failed || null, by(st, P1).status], [true, null, failed ? 'alive' : 'dead'], String(failed));
    await b.close();
  }
});

test('K111: testte son yanıt veren üç proxy ölürse kanıt diğer proxy\'lerden aranır: ölü proxy\'lerin sonucu yazılır', async (t) => {
  const dead = Array.from({ length: 12 }, (_, i) => row(20 + i, FRESH));
  const b = await mockBrowser(t, { local: local({ proxies: [...[1, 2, 3].map((n) => row(n, FRESH)), ...dead, row(4), row(5)], settings: { ...QUIET, sslTest: false, concurrency: 5 } }) });
  onlyViaProxy(b);
  online(b, id(1), id(2), id(3), id(4), id(5));
  b.net.on('httpbin.org', (q) => (/31\.2\.0\.[123]:/.test(q.directive) ? ((b.net.proxies[q.directive.slice(6)] = { dead: true }), null) : null)); // bir yanıttan sonra ölürler
  await b.cmd('test', { filter: 'new' });
  await b.advance(3 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, dead.filter((p) => by(st, p.id).status !== 'dead').length], [null, 0]);
});

test('K111: düz HTTP yanıtı veren tek aday HTTPS taşımıyorsa bu ağ kesintisi sayılmaz: aday "yalnız HTTP" diye işaretlenir', async (t) => {
  // Doğrudan yol baştan kapalıdır ya da bağlı proxy'nin öldüğü görüldükten sonra, sıra adaya gelince kapanır (aday o zaman
  // tanık olarak hiç sorulmamıştır).
  for (const late of [false, true]) {
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), row(1)], active: on(P1, { autoSwitch: true }) }) });
    const reached = () => b.requests.some((q) => q.directive === 'PROXY 31.2.0.1:8080');
    b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' && (!late || reached()) ? { hang: true } : null));
    b.net.proxies['31.2.0.1:8080'] = { https: false };
    await b.fireAlarm('watch');
    await b.advance(100000);
    const st = await b.state();
    assert.deepEqual([st.active.id, !!st.active.failed, by(st, P1).status, by(st, id(1)).status, by(st, id(1)).ssl, count(logsOf(st), 'log.watchNetDown')], [P1, true, 'dead', 'alive', false, 0], String(late));
    await b.close();
  }
});

// ---------------------------------------------------------------- K112: bağlı proxy'nin HTTPS'i

const TRACE = /^https:\/\/px[as][^/]*\.cloudflareaccess\.com\//;
const watch = async (b) => (await b.fireAlarm('watch'), await b.advance(100000), b.state()); // iki dakikalık alarmdan önce biter

test("K112: HTTPS'i geçirmez olan bağlı proxy yeşil kalmaz: geçiş yapılır, proxy \"yalnız HTTP\" diye işaretlenir", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P1, P2, P3);
  let st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null, b.requests.filter((q) => TRACE.test(q.url)).length], [P1, null, 1]); // çalışırken tek HTTPS isteği
  b.net.proxies['31.1.0.1:8080'].https = false;
  st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).status, by(st, P1).ssl], [P2, null, 'alive', false]);
});

test("K112: Otomatik geçiş kapalıyken HTTPS'i geçirmeyen bağlı proxy hatalı görünür; HTTPS geri gelince hata kalkar", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1, P2, P3);
  b.net.proxies['31.1.0.1:8080'].https = false;
  let st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed, by(st, P1).ssl], [P1, 'connect', false]);
  delete b.net.proxies['31.1.0.1:8080'].https;
  st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).ssl], [P1, null, true]);
});

test("K112: HTTPS'i geçirip düz HTTP test isteğini reddeden (403) bağlı proxy ölü sayılmaz, geçiş yapılmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P1, P2, P3);
  b.net.on((url, u) => isJudge(u), (q) => (q.directive.includes('31.1.0.1:') ? { status: 403, body: 'x' } : null));
  for (let i = 0; i < 3; i++) {
    const st = await watch(b);
    assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).status, by(st, P1).ssl], [P1, null, 'alive', true]);
    assert.equal(count(logsOf(st), 'log.watchNetDown'), 0); // ağ kesik sanıldığı için değil
  }
});

test('K112: tek HTTPS hatası ya da yalnızca denetim adresinin kesintisi bağlı proxy\'yi hatalı göstermez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P1, P2, P3);
  b.net.on('cloudflareaccess.com', { status: 503, body: 'x' });
  for (let i = 0; i < 4; i++) {
    const st = await watch(b);
    assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).ssl], [P1, null, true]);
    assert.equal(count(logsOf(st), 'log.watchNetDown'), 0);
  }
});

test('K112: test sunucusu herkese kapalıyken ölen bağlı proxy de fark edilir ve geçiş yapılır; diğer proxy\'ler ölü işaretlenmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
  online(b, P1, P2, P3);
  b.net.on('httpbin.org', { status: 502, body: 'x' });
  let st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).status], [P1, null, 'alive']);
  delete b.net.proxies['31.1.0.1:8080'];
  st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, P1).status, by(st, P2).status, by(st, P3).status], [P2, null, 'dead', 'alive', 'alive']);
});

test('K112: Chrome test adresine istek göndermiyorken ölen bağlı proxy de fark edilir ve geçiş yapılır; ölçülemeyen proxy ölü yazılmaz', async (t) => {
  const good = range('31.22.0', 3);
  const b = await judgeFarm(t, { ...AZENV, bad: range('31.21.0', 30), good, badFirst: true, settings: { concurrency: 40 } });
  const [first, ...rest] = good.map((h) => `http://${h}:8080`);
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN); // test adresi 15 dakika kapalı
  await b.cmd('connect', { id: first });
  await b.cmd('setAutoSwitch', { value: true });
  b.net.proxies[good[0] + ':8080'] = { dead: true };
  const st = await watch(b);
  assert.deepEqual([rest.includes(st.active.id), st.active.failed || null], [true, null]);
  assert.deepEqual(good.map((h) => by(st, `http://${h}:8080`).status), ['alive', 'alive', 'alive']);
  assert.ok(st.logs.some((l) => l.key === 'log.watchFail' && l.params.err === '@err.connect'));
});

// ---------------------------------------------------------------- K113: iş sürerken denetim

const slowJob = (n) => Array.from({ length: n }, (_, i) => px({ host: `31.3.${i >> 8}.${i & 255}`, ...FRESH })); // hepsi yanıtsız: 8 sn'de düşer

test('K113: bir test sürerken ölen bağlı proxy de birkaç dakikada fark edilir ve geçiş yapılır; test sürer', async (t) => {
  const list = slowJob(1500);
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: [...three(), ...list], active: on(P1, { autoSwitch: true }), settings: { ...QUIET, concurrency: 10 } }) });
  online(b, P1, P2, P3);
  for (const p of list) b.net.proxies[p.host + ':8080'] = { hang: true };
  await b.cmd('test', { filter: 'new' });
  await b.advance(30000);
  delete b.net.proxies['31.1.0.1:8080'];
  await b.advance(4 * MIN);
  const st = await b.state();
  assert.deepEqual([!!st.job, st.active.id, st.active.failed || null, by(st, P1).status], [true, P2, null, 'dead']);
  await b.cmd('stop');
});

test('K113: bir test sürerken çalışan bağlı proxy hatalı görünmez, geçiş yapılmaz', async (t) => {
  const list = slowJob(1500);
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: [...three(), ...list], active: on(P1, { autoSwitch: true }), settings: { ...QUIET, concurrency: 10 } }) });
  online(b, P1, P2, P3);
  for (const [i, p] of list.entries()) b.net.proxies[p.host + ':8080'] = i % 3 ? { hang: true } : {};
  await b.cmd('test', { filter: 'new' });
  await b.advance(10 * MIN);
  const st = await b.state();
  assert.deepEqual([!!st.job, st.active.id, st.active.failed || null, by(st, P1).status, count(logsOf(st), 'log.watchFail')], [true, P1, null, 'alive', 0]);
  await b.cmd('stop');
});

// ---------------------------------------------------------------- K114: arama sürerken kapatılan Otomatik geçiş

test('K114: Otomatik geçiş aday ararken kapatılırsa arama durur: kullanıcının proxy\'si hatasıyla etkin kalır', async (t) => {
  // P2'ye sıra gelince: yanıt vermiyor (aday denenirken kapatılır) ya da HTTPS'i takılıyor (doğrulanırken kapatılır;
  // doğrulama biter bitmez dönülür, sıradaki aday denenmez).
  for (const p2 of [{ hang: true }, { https: 'hang' }]) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
    if (p2.https) b.net.proxies['31.1.0.3:8080'] = { hang: true };
    else online(b, P3);
    b.net.proxies['31.1.0.2:8080'] = p2.https ? {} : p2;
    if (p2.https) b.net.on((url, u) => u.protocol === 'https:', (q) => (q.directive.includes('31.1.0.2:') ? { hang: true } : null));
    await b.fireAlarm('watch');
    await b.until(() => b.requests.some((q) => q.directive.includes('31.1.0.2:') && q.t >= b.now - 1000 && (p2.https ? q.url.startsWith('https:') && !q.url.includes('pxs') : true)), 60000);
    await b.advance(500);
    await b.cmd('setAutoSwitch', { value: false });
    await b.advance(p2.https ? 12500 : 100000);
    const st = await b.state();
    assert.deepEqual([st.active.id, st.active.failed, b.route('https://example.com/').directive], [P1, 'connect', 'PROXY 31.1.0.1:8080']);
    assert.deepEqual(st.logs.map((l) => l.key).filter((k) => /^log\.autoSwitch(None)?$/.test(k)), []);
    await b.close();
  }
});

test('K114: bağlanırken yanıt vermeyen proxy\'nin yerine aday aranırken Otomatik geçiş kapatılırsa başka proxy\'ye geçilmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch: true } }) });
  online(b, P3);
  b.net.proxies['31.1.0.2:8080'] = { hang: true }; // ilk aday doğrulanırken takılır
  const answer = b.send({ cmd: 'connect', id: P1 });
  await b.advance(3000);
  assert.equal((await b.state()).connecting, P2);
  await b.cmd('setAutoSwitch', { value: false });
  await b.advance(100000);
  const st = await b.state();
  assert.deepEqual([(await answer).data.ok, st.active.id, st.active.failed, st.connecting ?? null], [false, P1, 'connect', null]);
});

// ---------------------------------------------------------------- K115: değişen sistem saati

test('K115: test sürerken sistem saati geri alınırsa test durmaz; ölü proxy\'lerin sonucu yazılır', async (t) => {
  const list = Array.from({ length: 300 }, (_, i) => px({ host: `31.3.${i >> 8}.${i & 255}`, ...(i % 3 ? FRESH : {}) }));
  const b = await mockBrowser(t, { local: local({ proxies: list, settings: { ...QUIET, sslTest: true, concurrency: 50 } }) });
  for (const [i, p] of list.entries()) b.net.proxies[p.host + ':8080'] = i % 20 ? { hang: true } : { https: i % 40 > 0 };
  await b.cmd('test', { filter: 'all' });
  await b.advance(20000);
  b.clockShift = -60 * MIN;
  await b.advance(4 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, list.filter((p) => by(st, p.id).status === 'dead').length], [null, 285]);
  const s = logsOf(st).find((l) => l.startsWith('log.jobDone')).match(/"s":(-?\d+)/)[1];
  assert.ok(+s > 0 && +s < 300, 'süre: ' + s);
});

test('K115: sistem saati geri alındıktan sonra da ölen bağlı proxy, açılmayan sayfayla hemen fark edilir', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1, P2, P3);
  await b.fireAlarm('watch');
  await b.advance(5000);
  b.clockShift = -60 * MIN;
  delete b.net.proxies['31.1.0.1:8080'];
  await b.advance(MIN);
  b.pageFetch('https://example.com/').catch(() => {});
  await b.advance(30000);
  assert.equal((await b.state()).active.failed, 'connect');
});

// ---------------------------------------------------------------- K116: yanıtı kendisi yazan proxy, kararsız test sunucusu

const range16 = (n) => Array.from({ length: n }, (_, i) => `31.${40 + (i >> 5)}.0.${i & 31}`);
const LIAR = '66.66.66.66';

test("K116: test sunucusu kapalıyken yanıtı kendisi yazan tek bir proxy, HTTPS'i geçiren proxy'leri ölü göstermez", async (t) => {
  for (const down of [{ status: 503, body: 'x' }, { status: 502, body: 'x' }, { hang: true }]) {
    const good = range16(40);
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: LIAR, ...FRESH }), ...good.map((host) => px({ host }))], settings: { ...QUIET, sslTest: true, concurrency: 10 } }) });
    for (const h of [LIAR, ...good]) b.net.proxies[h + ':8080'] = {};
    b.net.on('httpbin.org', (q) => (q.directive.includes(LIAR) ? { body: JSON.stringify({ origin: LIAR, headers: {} }) } : down));
    await b.cmd('test', { filter: 'all' });
    await b.advance(10 * MIN);
    const st = await b.state();
    assert.deepEqual([st.job, st.proxies.filter((p) => p.status === 'dead').map((p) => p.host)], [null, []], JSON.stringify(down));
    await b.close();
  }
});

test('K116: test sunucusu isteklerin bir kısmına 503 verirken 503 yanıtı proxy\'ye yazılmaz: yenisi yeni, çalışanı çalışır kalır', async (t) => {
  const good = range16(100);
  const fresh = range16(200).slice(100);
  // Çalışanların yarısının HTTPS durumu bilinmiyor: onlar için ikinci görüş yoktur.
  const b = await mockBrowser(t, { local: local({ proxies: [...good.map((host, i) => px({ host, ssl: i % 2 ? true : null })), ...fresh.map((host) => px({ host, ...FRESH }))], settings: { ...QUIET, sslTest: false, concurrency: 10 } }) });
  for (const h of [...good, ...fresh]) b.net.proxies[h + ':8080'] = {};
  let n = 0;
  b.net.on('httpbin.org', () => (n++ % 5 < 3 ? { status: 503, body: 'x' } : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(10 * MIN);
  const st = await b.state();
  const dead = st.proxies.filter((p) => p.status === 'dead');
  assert.deepEqual([st.job, dead.length], [null, 0], dead.map((p) => p.host + ' ' + p.error).join(', '));
  assert.ok(st.proxies.some((p) => p.status === 'new') && logsOf(st).some((l) => l.startsWith('log.judgeUnsure')));
});

test('K116: HTTPS yanıtı test sunucusunun çalıştığını göstermez: sunucu düştükten sonra denenen yeni proxy ölü yazılmaz', async (t) => {
  const fresh = Array.from({ length: 8 }, (_, i) => px({ host: '31.4.0.' + (i + 1), ...FRESH }));
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), ...fresh], settings: { ...QUIET, sslTest: false, concurrency: 5 } }) });
  online(b, P1, ...fresh.map((p) => p.id));
  // Sunucu, P1'in ilk hatasından sonraki doğrudan yoklamayı yanıtlayıp düşer. P1'in ikinci denemesi 8 sn sonra biter:
  // HTTPS'i geçtiği için çalışıyordur; o sırada başlamış olan denemelere kanıt olmaz.
  let direct = 0;
  let first = 0;
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' ? (direct++ < 3 ? null : { hang: true }) : q.directive.includes('31.1.0.1:') && !first++ ? { error: 'proxy' } : { hang: true }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(3 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, by(st, P1).status, by(st, P1).exitIp], [null, 'alive', '31.1.0.1']);
  assert.deepEqual(fresh.map((p) => by(st, p.id).status), [...Array(4).fill('dead'), ...Array(4).fill('new')]);
});

// ---------------------------------------------------------------- K117: kullanıcının IP adresi değişti

const NEW_IP = '81.2.69.142';
const noLookup = (b) => b.net.on('http://httpbin.org/ip', (q) => (q.directive === 'DIRECT' ? { hang: true } : null)).on('ip-api.com', (q) => (q.directive === 'DIRECT' ? { hang: true } : null));

test('K117: kullanıcının IP adresi değişince gerçek adresi ileten proxy "Anonim" görünmez (canlılık kontrolünde ve geçiş adaylarında)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', anon: 'transparent' }), px({ host: '31.1.0.2', anon: 'transparent' })], active: on(P1, { autoSwitch: true }) }) });
  for (const id of [P1, P2]) b.net.proxies[id.slice(7)] = { anon: 'transparent' };
  b.net.realIp = NEW_IP; // başka bir ağ ya da sağlayıcının verdiği yeni adres
  await watch(b);
  const seen = by(await b.state(), P1).anon;
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  await watch(b);
  const st = await b.state();
  assert.deepEqual([seen, st.active.id, by(st, P2).anon], ['transparent', P2, 'transparent']);
});

test('K117: gerçek IP okunamayan testte etiket iyileşmez, yabancı adres ileten yeni proxy şeffaf sayılır; günlük eski adresi göstermez', async (t) => {
  const N1 = 'http://31.1.0.4:8080';
  const N2 = 'http://31.1.0.5:8080';
  const WAS = 'http://31.1.0.6:8080';
  const rows = [px({ host: '31.1.0.6', anon: 'transparent' }), px({ host: '31.1.0.1', anon: 'transparent' }), px({ host: '31.1.0.2', anon: 'anonymous' }), px({ host: '31.1.0.3', anon: 'elite' }), px({ host: '31.1.0.4', ...FRESH }), px({ host: '31.1.0.5', ...FRESH })];
  const b = await mockBrowser(t, { local: local({ proxies: rows, settings: { ...QUIET, sslTest: false } }) });
  b.net.proxies['31.1.0.1:8080'] = b.net.proxies['31.1.0.4:8080'] = { anon: 'transparent' };
  b.net.proxies['31.1.0.2:8080'] = { anon: 'anonymous' };
  online(b, P3, N2, WAS);
  b.net.realIp = NEW_IP;
  b.net.on(() => true, (q) => (q.directive === 'DIRECT' ? { hang: true } : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([P1, P2, P3, N1, N2, WAS].map((id) => by(st, id).anon), ['transparent', 'anonymous', 'elite', 'transparent', 'elite', 'transparent']);
  assert.deepEqual([st.job, count(logsOf(st), 'log.realIp'), count(logsOf(st), 'log.noRealIp')], [null, 0, 1]);
});

test('K117: gerçek IP bilindiğinde etiket yine iyileşebilir; adres testin ortasında değişse de yeni adresi ileten proxy şeffaf kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', anon: 'transparent' }), px({ host: '31.1.0.2', anon: 'transparent' }), px({ host: '31.1.0.3' })], settings: { ...QUIET, sslTest: false, concurrency: 5 } }) });
  online(b, P1);
  b.net.proxies['31.1.0.2:8080'] = { anon: 'transparent', delay: 5000 };
  b.net.proxies['31.1.0.3:8080'] = { dead: true };
  let direct = 0;
  // Adres servisleri yanıtlandıktan ve ilk yoklamadan sonra ağ değişir; P3'ün hatası yeni bir doğrudan yoklama getirir.
  b.net.on('httpbin.org', (q) => (q.directive === 'DIRECT' && direct++ === 1 && (b.net.realIp = NEW_IP), null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([P1, P2, P3].map((id) => [by(st, id).status, by(st, id).anon]), [['alive', 'elite'], ['alive', 'transparent'], ['dead', 'elite']]);
  assert.equal(b.local.realIp, NEW_IP);
});

// ---------------------------------------------------------------- K118: kullanıcının kendi hattı

// Hattın kapasitesi süren indirmelere eşit bölünür; hiçbiri kendi proxy'sinin taşıdığından (KB/sn) hızlı inmez.
function sharedLine(b, mbit, speed) {
  const live = new Set();
  const seen = { peak: 0, started: 0 };
  b.clock.add(() => {
    let left = mbit * 6250; // 50 ms'de inen bayt
    const list = [...live].sort((x, y) => x.speed - y.speed);
    list.forEach((d, i) => {
      const n = Math.floor(Math.min(d.left, d.speed * 51.2, left / (list.length - i)));
      left -= n;
      d.left -= n;
      if (n) d.c.enqueue(new Uint8Array(n).fill(97));
      if (!d.left) d.c.close(), live.delete(d);
    });
  }, 50, { every: true });
  b.net.on(/\.cloudflareaccess\.com\/$/, '<script type="module" src="/assets/index-abc.js"></script>');
  b.net.on(/\.cloudflareaccess\.com\/assets\//, (q) => {
    let d;
    const body = new ReadableStream({ start: (c) => void live.add((d = { c, left: 256 * 1024, speed: speed(q.directive) })), cancel: () => void live.delete(d) });
    seen.started++;
    seen.peak = Math.max(seen.peak, live.size);
    q.signal?.addEventListener('abort', () => live.delete(d) && d.c.error(new DOMException('aborted', 'AbortError')));
    return { response: new Response(body, { status: 206 }) };
  });
  return seen;
}
const loaded = async (t, mbit, n = 120) => {
  const list = Array.from({ length: n }, (_, i) => px({ host: '31.7.0.' + i, ...FRESH }));
  const b = await mockBrowser(t, { local: local({ proxies: list, settings: QUIET }) });
  online(b, ...list.map((p) => p.id));
  const line = sharedLine(b, mbit, (d) => (/\.0\.[0-3]:/.test(d) ? 10 : 300)); // ilk dördü gerçekten yavaş
  await b.cmd('test', { filter: 'all' });
  return { b, line };
};

test('K118: kullanıcının hattı yavaşken iyi proxy\'ler "çok yavaş" damgası yemez; kendisi yavaş olan yine yer', async (t) => {
  const { b } = await loaded(t, 8);
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.ssl !== true).map((p) => p.host + ' ' + p.sslError)], [null, [0, 1, 2, 3].map((i) => `31.7.0.${i} slow`)]);
});

test('K118: hızlı hatta sayfa yükü denemeleri yine yüzer yüzer yapılır (test uzamaz)', async (t) => {
  const { b, line } = await loaded(t, 200, 250);
  await b.advance(16000);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.ssl === true).length, line.peak > 60], [null, 246, true], JSON.stringify(line));
});

test('K118: hat sırası bekleyen denemeler Durdur\'u bekletmez; durdurulan testin sırasından yeni istek çıkmaz', async (t) => {
  const { b, line } = await loaded(t, 8);
  await b.advance(3000);
  assert.equal((await b.state()).job.phase, 'ssl');
  await b.cmd('stop');
  const before = line.started;
  await b.advance(100);
  assert.deepEqual([(await b.state()).job, line.started - before], [null, 0]);
});

// ---------------------------------------------------------------- K121: işaretin yeniden kullanılması

test('K121: bağlı proxy, canlılık kontrolünde gördüğü işaretle modemin, yerel ağın ya da başka bir sitenin yerine geçemez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1, P2, P3);
  await b.cmd('test', { ids: [P2] });
  await watch(b);
  const marks = checks(b).map((q) => /__pxc=[^&]+/.exec(q.url)[0]);
  assert.ok(marks.some((m) => m.includes('31.1.0.1')) && marks.some((m) => m.includes('31.1.0.2')), marks.join(' '));
  for (const q of checks(b)) {
    const m = /__pxc=[^&]+/.exec(q.url)[0];
    b.clockShift = q.t - b.now; // işaret 60 sn geçerlidir: üretildiği anın saatiyle denenir
    assert.equal(b.route(`http://httpbin.org/get?${m}`).directive, q.directive);
    for (const h of ['192.168.1.1', 'intranet', 'nas.local']) assert.equal(b.route(`http://${h}/?${m}`).directive, 'DIRECT', h);
    assert.equal(b.route(`http://page.attacker.example/id=42?${m}`).directive, 'PROXY 31.1.0.1:8080');
  }
  b.clockShift = 0;
});

// ---------------------------------------------------------------- K123: tarayıcının ileti sınırı

test('K123: liste ne kadar büyük olursa olsun sayfalar durumu alır: satırlar tarayıcının ileti sınırına takılmayacak parçalarla gider', async (t) => {
  const hosts = Array.from({ length: 12000 }, (_, i) => `31.${50 + (i >> 16)}.${(i >> 8) & 255}.${i & 255}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host })), active: on(`http://${hosts[0]}:8080`) }) });
  b.messageLimit = 3 << 20; // 12.000 satır tek iletiye sığmaz
  // Açılan sayfa, tek iletide yollansa hiçbir şey almazdı. Sayfanın yaptığı gibi birleştirilir (lib/ui.js createStore).
  const shown = (page) => {
    const rows = new Map();
    for (const m of page.messages) {
      if (m.type === 'full') rows.clear();
      for (const p of (m.type === 'full' ? m.state.proxies : m.proxies) || []) rows.set(p.id, p);
      for (const id of m.removed || []) rows.delete(id);
    }
    return rows;
  };
  const page = await b.openPort();
  await b.advance(1000);
  assert.deepEqual([page.messages[0].type, page.messages[0].state.active.enabled, shown(page).size], ['full', true, 12000]);
  // Tüm satırları değiştiren bir güncelleme ve tüm durumun yeniden yollanması da öyle.
  await b.cmd('markDead', { ids: hosts.slice(1).map((h) => `http://${h}:8080`) });
  await b.advance(1000);
  assert.equal([...shown(page).values()].filter((p) => p.status === 'dead').length, 11999);
  await b.cmd('saveSettings', { settings: { timeout: 9000 } });
  await b.advance(1000);
  assert.deepEqual([page.messages.findLast((m) => m.type === 'full').state.settings.timeout, shown(page).size, b.errors.length], [9000, 12000, 0]);
});

// ---------------------------------------------------------------- K126-K127: listenin ve proxy'nin söyledikleri

test("K126: ülke ve şehir, proxy'nin kendi söylediği adrese göre değil HTTPS testinde okunan çıkış adresine göre yazılır", async (t) => {
  const geo = { '8.8.8.8': ['US', 'Ashburn'], '81.2.69.142': ['GB', 'London'], '81.2.69.143': ['GB', 'Leeds'] };
  const old = { country: 'US', city: 'Ashburn', isp: 'x', exitIp: '8.8.8.8' };
  const fresh = { ...FRESH, country: undefined, city: undefined };
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', ...fresh }), px({ host: '31.1.0.2', ...old }), px({ host: '31.1.0.3', ...fresh })], settings: { ...QUIET, geo: true, siteTest: false } }) });
  b.net.proxies = { '31.1.0.1:8080': { exit: '81.2.69.142' }, '31.1.0.2:8080': { exit: '81.2.69.142' }, '31.1.0.3:8080': { exit: '81.2.69.143' } };
  // İlk ikisi düz HTTP yanıtını kendisi yazar ve çıkış adresi diye başkasınınkini söyler.
  b.net.on('httpbin.org', (q) => (/31\.1\.0\.[12]:/.test(q.directive) ? { json: { origin: '8.8.8.8', headers: {} } } : null));
  b.net.on('ip-api.com', ({ body }) => ({ json: JSON.parse(body).map((query) => ({ status: 'success', query, countryCode: geo[query][0], country: 'x', city: geo[query][1], isp: 'y' })) }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([P1, P2, P3].map((x) => [by(st, x).ssl, by(st, x).exitIp, by(st, x).country, by(st, x).city].join(' ')), ['true 81.2.69.142 GB London', 'true 81.2.69.142 GB London', 'true 81.2.69.143 GB Leeds']);
});

test("K126: bağlı proxy'nin düz HTTP yanıtında söylediği adres, HTTPS ile okunanın yerini almaz; adresi değişmiş proxy'ye bağlanınca konumu yeniden bulunur", async (t) => {
  for (const known of [true, false]) {
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', country: 'US', city: 'Ashburn', isp: 'x', exitIp: '8.8.8.8' })] }) });
    b.net.proxies['31.1.0.1:8080'] = { exit: '81.2.69.142' };
    b.net.on('httpbin.org', (q) => (q.proxy ? { json: { origin: '8.8.8.8', headers: {} } } : null));
    b.net.on('ip-api.com', ({ u }) => ({ json: known && u.pathname.endsWith('/81.2.69.142') ? { status: 'success', countryCode: 'GB', country: 'x', city: 'London', isp: 'y' } : { status: 'fail' } }));
    await b.call('connect', { id: P1 });
    await b.advance(11 * MIN);
    const p = by(await b.state(), P1);
    assert.deepEqual([p.exitIp, p.city, p.country, b.badge.text], known ? ['81.2.69.142', 'London', 'GB', 'GB'] : ['81.2.69.142', undefined, undefined, 'ON']);
    await b.close();
  }
});

test("K127: genel bir liste testi tek bir adresin binlerce portuna yöneltemez; \"Benim proxy'lerim\" listesi sınırsızdır", async (t) => {
  const ports = (host, n) => Array.from({ length: n }, (_, i) => host + ':' + (10000 + i)).join('\n');
  const feeds = (host) => [{ type: 'http', url: `http://${host}/h.txt` }, { type: 'socks5', url: `http://${host}/s.txt` }];
  const src = (id, extra) => ({ id, name: id, custom: true, enabled: true, feeds: feeds(id + '.example'), ...extra });
  const b = await mockBrowser(t, { local: local({ sources: [src('custom-a'), src('custom-b', { mine: true })], settings: { ...QUIET, autoTestAfterDownload: false } }) });
  b.net.on('custom-a.example', ({ u }) => ({ body: ports('31.9.9.9', 300) + (u.pathname === '/h.txt' ? '\n31.9.9.8:80' : '') }));
  b.net.on('custom-b.example', { body: ports('31.8.8.8', 120) });
  await b.cmd('download', { ids: ['custom-a', 'custom-b'] });
  await b.advance(MIN);
  const n = Object.groupBy((await b.state()).proxies, (p) => p.host);
  assert.deepEqual([n['31.9.9.9'].length, n['31.9.9.8'].length, n['31.8.8.8'].length], [50, 1, 240]);
});

// ---------------------------------------------------------------- K128: Windows oturumu isteyen proxy

test("K128: Firefox'ta Windows oturumu (NTLM, Negotiate) isteyen bir proxy'ye oturum bilgisi gitmez: sınanırken de bağlıyken de", async (t) => {
  for (const asks of ['NTLM', 'Negotiate\nNTLM', 'Basic realm="x"\nntlm']) {
    // Şifresi listede olan proxy de böyle isteyebilir.
    const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [px({ host: '31.1.0.1', user: 'u', pass: 'p' }), px({ host: '31.1.0.2' })] }) });
    b.net.proxies = { '31.1.0.1:8080': { signIn: asks }, '31.1.0.2:8080': {} };
    await b.cmd('test', { filter: 'all' });
    await b.advance(MIN);
    let st = await b.state();
    assert.deepEqual([st.job, by(st, P1).status, by(st, P1).error, by(st, P2).status, b.signedIn.length], [null, 'dead', 'auth', 'alive', 0], asks);
    const r = await b.cmd('connect', { id: P1 });
    assert.deepEqual([r.ok, r.error, b.signedIn.length], [false, 'auth', 0], asks);
    // Tarayıcının kendi istekleri eklentiye görünmez, kesilemez: böyle isteyen proxy'ye hiç gönderilmezler.
    const own = () => b.pageFetch('https://firefox.settings.services.mozilla.com/', { tabId: -1 }).catch(() => {});
    await Promise.all([own(), b.pageFetch('https://example.com/').catch(() => {}), b.advance(1000)]);
    assert.deepEqual([...new Set(b.requests.slice(-2).map((q) => q.directive))], ['PROXY 0.0.0.0:9'], asks);
    // Tarayıcı bu bağlantıyla yeniden açılınca da.
    await b.restart();
    await Promise.all([own(), b.advance(1000)]);
    assert.deepEqual([b.requests.findLast((q) => q.url.includes('mozilla')).directive, b.signedIn.length], ['PROXY 0.0.0.0:9', 0], asks);
    // Proxy artık istemiyorsa (denetimin kendi isteği geçer) sayfalar yeniden ondan geçer.
    b.net.proxies['31.1.0.1:8080'] = {};
    await watch(b);
    await Promise.all([b.pageFetch('https://example.org/'), b.advance(1000)]);
    st = await b.state();
    assert.deepEqual([st.active.failed || null, b.requests.findLast((q) => q.url.includes('example.org')).directive], [null, 'PROXY 31.1.0.1:8080'], asks);
    await b.close();
  }
});

test("K128: Firefox'ta kullanıcının kendi tarayıcı ayarındaki proxy (kurum ağı) Windows oturumunu isteyebilir: o istek kesilmez", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  const ask = async (host) => (await Promise.all(b.headers({ requestId: 'x' + host, statusCode: 407, proxyInfo: host && { host, port: 8080, type: 'http' }, responseHeaders: [{ name: 'proxy-authenticate', value: 'Negotiate' }] }))).some((r) => r?.cancel);
  assert.deepEqual([await ask('proxy.kurum.example'), await ask(null), await ask('31.1.0.1')], [false, false, true]);
});

// ---------------------------------------------------------------- K13 / K15 / K16 / K31 / K33 / K36: bağlı proxy ve rotası

test('K15: bağlı proxy\'ye "Tüm listeyi temizle", "Ölülere taşı" ve saatlik liste yenilemesi de dokunmaz (bağlantı kesilip trafik doğrudan çıkmaz)', async (t) => {
  const mine = [1, 2, 3, 4].map((n) => px({ host: '45.1.1.' + n, port: 8000, mine: true, flagTs: 1, source: MINE.id }));
  const [M1, M2, M3, M4] = mine.map((p) => p.id);
  const b = await mockBrowser(t, { local: mineLocal({ proxies: [...three(), ...mine], active: on(P1) }) });
  online(b, P1, M1);
  // rest: komuttan sonra listede "çalışan" kalması gereken satırlar.
  const kept = async (id, rest) => {
    await b.advance(2000);
    const st = await b.state();
    assert.deepEqual([st.active.enabled, st.active.id, b.route('https://example.com/').directive, b.badge.icon], [true, id, 'PROXY ' + id.slice(7), 'icons/on16.png']);
    assert.deepEqual(st.proxies.filter((p) => p.status === 'alive').map((p) => p.id), rest);
  };
  await b.cmd('markDead', { ids: [P1, P2] });
  await kept(P1, [P1, P3, M1, M2, M3, M4]);
  await b.cmd('purge', { mode: 'all' });
  await kept(P1, [P1, M1, M2, M3, M4]);
  assert.equal((await b.cmd('connect', { id: M1 })).ok, true);
  b.net.on('provider.example', '45.1.1.3:8000\n45.1.1.4:8000\n'); // bağlı proxy de sağlayıcının listesinden çıkmış
  await b.fireAlarm('mineRefresh');
  await kept(M1, [P1, M1, M3, M4]);
  await b.restart();
  await kept(M1, [P1, M1, M3, M4]);
});

test('K36: Firefox açılırken (kayıtlı durum daha okunmamışken) yüklenen sayfalar da bağlı proxy\'den geçer, siteler gerçek IP\'yi görmez', async (t) => {
  const b = await mockBrowser(t, { firefox: true, boot: false, local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  const seen = []; // sitelerin gördüğü adresler
  b.net.on(/^https?:\/\/(news|mail)\.example\//, (q) => (seen.push(q.src), 'ok'));
  b.apiDelay['storage.local.get'] = 150;
  await b.boot('startup');
  for (const u of ['https://news.example/', 'http://mail.example/']) b.pageFetch(u).catch(() => {});
  await b.advance(2000);
  assert.deepEqual(seen, ['31.1.0.1', '31.1.0.1']);
});

test('K16: tarayıcı, proxy ayarı başkasındayken ya da yazılamazken açılırsa bağlantı hatalı görünür, sonraki kontrolde de yeşile dönmez; ayar alınınca düzelir', async (t) => {
  for (const [error, take, release] of [
    ['control', (b) => (b.proxy.other = () => 'DIRECT'), (b) => b.otherExtension(null)],
    ['control', (b) => (b.proxy.policy = () => 'DIRECT'), (b) => b.policy(null)],
    ['apply', (b) => (b.apiFail['proxy.settings.set'] = 'Invalid PAC'), (b) => delete b.apiFail['proxy.settings.set']],
  ]) {
    // Gerçek IP bilinmiyor: doğrudan çıkan bir doğrulama isteğinin yanıtı proxy'nin çıkış adresi sanılırdı.
    const b = await mockBrowser(t, { boot: false, local: local({ realIp: null, proxies: three(), active: on(P1) }) });
    online(b, P1);
    take(b);
    await b.boot('startup');
    await b.advance(2000);
    const shown = (st) => [st.active.id, st.active.failed ?? null, b.local.active.failed ?? null, b.badge.icon, b.route('https://example.com/').directive];
    assert.deepEqual(shown(await b.state()), [P1, error, error, 'icons/bad16.png', 'DIRECT']);
    assert.deepEqual(shown(await watch(b)), [P1, error, error, 'icons/bad16.png', 'DIRECT']);
    release(b);
    assert.deepEqual(shown(await watch(b)), [P1, null, null, 'icons/on16.png', 'PROXY 31.1.0.1:8080']);
    await b.close();
  }
});

test('K31: siteye gerçek IP\'yi gösteren proxy testten "çalışan", yalnız HTTPS\'te gösteren de "HTTPS destekli" çıkmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three().map((p) => ({ ...p, ...FRESH })) }) });
  online(b, P2, P3);
  b.net.proxies['31.1.0.1:8080'] = { exit: REAL_IP };
  b.net.on(TRACE, (q) => (q.directive.includes('31.1.0.2:') ? `ip=${REAL_IP}\n` : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, ...st.proxies.map((p) => [p.status, p.error ?? null, p.ssl ?? null, p.sslError ?? null].join())], [null, 'dead,direct,,', 'alive,,false,direct', 'alive,,true,']);
});

test('K31: siteye gerçek IP\'yi gösteren proxy bağlı görünmez ("yalnızca bu siteler" açıkken de; gerçek IP yeniden başlamada unutulmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ realIp: null, proxies: three() }) });
  online(b, P1, P2, P3);
  await b.cmd('test', { ids: [P3] }); // gerçek IP burada öğrenilir
  await b.advance(MIN);
  await b.restart();
  const shown = async () => (await b.advance(1000), [(await b.state()).active.failed, b.local.active.failed, b.badge.icon]);
  const direct = ['direct', 'direct', 'icons/bad16.png'];
  b.net.proxies['31.1.0.2:8080'].exit = REAL_IP;
  for (const settings of [{}, { routeOnly: true, onlySites: ['example.com'] }]) {
    await b.cmd('saveSettings', { settings });
    assert.deepEqual(await b.cmd('connect', { id: P2 }), { ok: false, error: 'direct' });
    assert.deepEqual(await shown(), direct);
  }
  // Bağlıyken bozulan proxy'yi canlılık kontrolü fark eder.
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  b.net.proxies['31.1.0.1:8080'].exit = REAL_IP;
  await watch(b);
  assert.deepEqual(await shown(), direct);
});

test('K13: bağlanma sürerken başka bir proxy seçilirse ilkinin sonucu ona yazılmaz (site açamayan proxy bağlı görünmez)', async (t) => {
  // İlk bağlanma doğrulama yanıtlarını (iki proxy aynı adresten çıkar: konum sorulmaz), ikinci turda konumu beklerken.
  for (const [delay, city] of [[4000, 'Berlin'], [100, undefined]]) {
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', city, exitIp: '31.1.0.2' }), px({ host: '31.1.0.2' })] }) });
    b.net.proxies['31.1.0.1:8080'] = { delay };
    online(b, P2);
    b.net.on('ip-api.com', { delay: 4000 });
    b.net.on(WIKI, (q) => (q.directive.includes('31.1.0.2:') ? { hang: true } : null));
    b.send({ cmd: 'connect', id: P1 });
    await b.advance(1000);
    b.send({ cmd: 'connect', id: P2 });
    const shown = (st) => [st.active.id, st.connecting, st.active.failed ?? null, b.local.active.failed, b.badge.icon];
    await b.advance(6000);
    assert.deepEqual(shown(await b.state()), [P2, P2, null, 'pending', 'icons/wait16.png']);
    await b.advance(10000);
    assert.deepEqual(shown(await b.state()), [P2, null, 'timeout', 'timeout', 'icons/bad16.png']);
    await b.close();
  }
});

test('K33: doğrulama sürerken gelen canlılık kontrolü sonucu değiştirmez (site açamayan proxy daha zayıf kontrolle yeşile dönmez)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.net.proxies['31.1.0.1:8080'] = { delay: 3000 };
  b.net.on(WIKI, (q) => (q.directive.includes('31.1.0.1:') ? { hang: true } : null));
  const answer = b.send({ cmd: 'connect', id: P1 });
  await b.advance(10000);
  await b.fireAlarm('watch'); // yanıtları doğrulamanın sonucundan sonra gelirdi
  await b.advance(20000);
  assert.deepEqual((await answer).data, { ok: false, error: 'timeout' });
  assert.deepEqual([(await b.state()).active.failed, b.local.active.failed, b.badge.icon], ['timeout', 'timeout', 'icons/bad16.png']);
});

// ---------------------------------------------------------------- Testin gözden kaçan yolları: reddedilen ayar, HTTPS aşaması, doğrudan sorgular, geçiş adayı

test('K51: tarayıcı proxy ayarını reddederse test yapılmaz: çalışan proxy ölü yazılmaz, neden günlüğe geçer', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  online(b, P1, P2, P3, 'http://31.1.0.4:8080');
  const rows = (st) => st.proxies.map((p) => [p.status, p.ssl, p.lastCheck, p.ok, p.fail].join());
  const before = rows(await b.state());
  b.apiFail['proxy.settings.set'] = 'ayar reddedildi';
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  let st = await b.state();
  // Denenen proxy'den geçmeyen istek kullanıcının kendi adresinden çıkardı.
  assert.deepEqual([st.job, rows(st), checks(b).length, count(logsOf(st), 'log.applyFail {"err":"ayar reddedildi"}') > 0], [null, before, 0, true]);
  delete b.apiFail['proxy.settings.set'];
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.status + p.ssl)], [null, Array(4).fill('alivetrue')]);
});

test('K17: yalnızca testin tamamını geçen proxy HTTPS destekli sayılır: sayfa yükünü taşıyamayan ya da her ikinci bağlantıyı düşüren "yalnız HTTP" kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three().map((p) => ({ ...p, ...FRESH })) }) });
  online(b, P1, P2, P3);
  sharedLine(b, 200, () => 300);
  let n = 0;
  b.net.on(/\.cloudflareaccess\.com\/assets\//, (q) => (q.directive.includes('31.1.0.2') ? { status: 206, body: 'x'.repeat(20 * 1024) } : null)); // yanıt 20 KB'de kesilir
  b.net.on(/\/cdn-cgi\/trace$/, (q) => (q.directive.includes('31.1.0.3') && n++ % 2 ? { error: 'proxy' } : null));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([st.job, ...[P1, P2, P3].map((id) => by(st, id).ssl)], [null, true, false, false]);
  assert.deepEqual([by(st, P1).kbps > 0, by(st, P2).sslError], [true, 'slow']);
});

test('K14: sayfa yükü testi sürerken ağ susarsa hiçbir proxy "yalnız HTTP" diye işaretlenmez (HTTPS durumu olduğu gibi kalır)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: '31.1.0.4', ...FRESH })] }) });
  online(b, P1, P2, P3, 'http://31.1.0.4:8080');
  sharedLine(b, 200, () => 300);
  b.net.on(/\.cloudflareaccess\.com\/assets\//, () => (silence(b), { hang: true }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(2 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.ssl), checks(b, /\/assets\//).length > 0], [null, [true, true, true, null], true]);
});

test('K55: HTTPS aşamasında Durdur beklenmez: yanıtı gelmeyen bağlantı da sayfa yükü indirmesi de hemen kesilir, proxy ayarı geri verilir', async (t) => {
  for (const step of ['/cdn-cgi/trace', '/', '/assets/index-abc.js']) {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    online(b, P1, P2, P3);
    sharedLine(b, 200, () => 300);
    b.net.on('cloudflareaccess.com', (q) => (q.u.pathname === step ? { hang: true } : null));
    await b.cmd('test', { filter: 'all' });
    assert.ok(await b.until(() => b.requests.some((q) => TRACE.test(q.url) && q.url.endsWith(step)), MIN), step);
    await b.advance(1000);
    await b.cmd('stop');
    await b.advance(100);
    const st = await b.state();
    assert.deepEqual([!st.job, !b.pac(), b.requests.filter((q) => !q.done).length, st.proxies.map((p) => p.ssl).join()], [true, true, 0, 'true,true,true'], step);
    await b.close();
  }
});

test("K149: konum sorguları bağlı proxy'den geçmez: o ne çalışan proxy'lerin adreslerini görür ne de gösterilen şehri yazar", async (t) => {
  const bare = { country: undefined, city: undefined };
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.2', ...FRESH, ...bare }), px({ host: '31.1.0.3', ...bare })], active: on(P1), settings: { siteTest: false } }) });
  online(b, P1, P2, P3);
  // Sorgu düz HTTP'dir: içinden geçtiği proxy yanıtı kendisi yazabilir.
  const fake = (query) => ({ status: 'success', countryCode: 'US', country: 'USA', city: 'Sahte', query });
  b.net.on('ip-api.com', (q) => (q.directive === 'DIRECT' ? null : { json: q.u.pathname === '/batch' ? JSON.parse(q.body).map(fake) : fake(q.src) }));
  await b.cmd('test', { ids: [P2] });
  await b.advance(MIN);
  await b.cmd('connect', { id: P3 });
  const shown = await b.cmd('checkIp');
  const st = await b.state();
  assert.deepEqual([by(st, P2).city, by(st, P3).city, shown.city], ['Berlin', 'Berlin', 'Berlin']);
  assert.deepEqual([...new Set(checks(b, /ip-api\.com/).map((q) => q.directive))], ['DIRECT']);
});

test("K103: portlu test adresinde de işaretler geçerlidir: ölü proxy bağlı proxy'nin yanıtıyla çalışır görünmez, ölen bağlı proxy fark edilir", async (t) => {
  const P4 = 'http://31.1.0.4:8080';
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.4', ...FRESH })], active: on(P1), settings: { ...QUIET, judgeUrl: 'http://judge.example:8080/get' } }) });
  online(b, P1);
  b.net.on('judge.example', (q) => ({ json: { origin: q.src, headers: {} } }));
  await b.cmd('test', { ids: [P4] });
  await b.advance(MIN);
  assert.equal(by(await b.state(), P4).status, 'dead');
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  // Başka çalışan proxy yok: kanıtı yalnızca test sunucusunun doğrudan yoklanması verebilir.
  const st = await watch(b);
  assert.deepEqual([st.active.failed, b.badge.icon], ['connect', 'icons/bad16.png']);
});

test("K19: site testi biter bitmez denenen siteler yine bağlı proxy'den geçer (işin sonu beklenmez)", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' }), px({ host: '31.1.0.2', ...FRESH, country: undefined, city: undefined })], active: on(P1), settings: { sslTest: false, sites: [YT] } }) });
  online(b, P1, P2);
  b.net.on(/ip-api\.com\/batch/, { json: [], delay: 5000 }); // site testinden sonra konum sorgusu işi sürdürür
  await b.cmd('test', { ids: [P2] });
  assert.ok(await b.until(() => checks(b, /ip-api\.com\/batch/).length > 0, MIN));
  assert.deepEqual([!!(await b.state()).job, [...new Set(asked(b, YT).map((q) => q.directive))]], [true, ['PROXY 31.1.0.2:8080']]);
  assert.equal(b.route(YT + 'watch?v=1').directive, 'PROXY 31.1.0.1:8080');
});

test('K65: otomatik geçişte tarayıcı proxy ayarını reddederse çalışan adaylar "yalnız HTTP" diye işaretlenmez: arama durur, ipucu nedeni yazar', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }), settings: { ...QUIET, lang: 'en' } }) });
  online(b, P2, P3); // bağlı P1 ölmüş
  b.apiFail['proxy.settings.set'] = 'ayar reddedildi';
  let st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed, b.badge.title], [P1, 'apply', 'ProxyScout — The proxy setting could not be applied']);
  assert.deepEqual([P2, P3].map((id) => by(st, id).status + by(st, id).ssl), ['alivetrue', 'alivetrue']);
  delete b.apiFail['proxy.settings.set'];
  st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null], [P2, null]);
});

test('K14: tek bir isteği düşen geçiş adayı ölü sayılmaz: bir kez daha denenir ve ona geçilir', async (t) => {
  const OWN = 'http://own.example.net:8080'; // alan adlı proxy: düz HTTP denemesinin yerine geçecek HTTPS denemesi yoktur
  const b = await mockBrowser(t, { local: local({ proxies: [...three(), px({ host: 'own.example.net', mine: true, sslMs: 100 })], active: on(P1, { autoSwitch: true }) }) });
  online(b, P2, P3);
  b.net.proxies['own.example.net:8080'] = { failNext: 1, exit: '31.9.9.9' };
  const st = await watch(b);
  assert.deepEqual([st.active.id, st.active.failed || null, by(st, OWN).status], [OWN, null, 'alive']);
  assert.equal(b.route('https://example.com/').directive, 'PROXY own.example.net:8080');
});

// ---------------------------------------------------------------- "Benim proxy'lerim" listeleri ve kullanıcının kendi kayıtları

// Adreslerden biri bile bağlı (ücretsiz) proxy'den geçse müşteri anahtarı ve listedeki şifreler onun eline geçerdi.
for (const firefox of [false, true]) {
  test(`K35: bağlıyken "Benim proxy'lerim" listesinin portlu ve ikinci adresi de doğrudan istenir (müşteri anahtarı bağlı proxy'den geçmez)${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const paid = { ...MINE, feeds: [{ type: 'http', url: 'http://provider.example:8080/http.txt?key=SECRET' }, { type: 'socks5', url: 'http://socks.example/socks5.txt?key=SECRET' }] };
    const b = await mockBrowser(t, { firefox, local: mineLocal({ sources: [paid], active: on(P1) }) });
    online(b, P1);
    b.net.on('provider.example', '45.1.1.1:8000:user1:pw1\n').on('socks.example', '45.1.1.2:1080:user2:pw2\n');
    await b.cmd('download', { ids: [paid.id], test: false });
    await b.advance(3000);
    assert.deepEqual(b.requests.filter((q) => q.url.includes('SECRET')).map((q) => q.directive), ['DIRECT', 'DIRECT']);
    assert.deepEqual((await b.state()).proxies.filter((p) => p.mine).map((p) => p.id), ['http://45.1.1.1:8000', 'socks5://45.1.1.2:1080']);
  });
}

// Eksik okunmuş liste, "sağlayıcı bu adresleri çıkardı" demek değildir.
test('K61: eksik ya da bozuk inen "Benim proxy\'lerim" listesi hiçbir proxy\'yi silmez, araya yabancı kayıt sokmaz', async (t) => {
  const some = (net, n) => Array.from({ length: n }, (_, i) => `45.${net}.1.${i + 1}:8000\n`).join('');
  for (const [what, full, later, settings] of [
    ['iki adresten biri 502 veriyor', { http: some(1, 5), socks5: some(2, 4) }, { socks5: { status: 502 } }],
    ['yanıt boş', { http: some(1, 3) }, { http: '' }],
    ['yanıt bir hata metni', { http: some(1, 3) }, { http: 'Limit 1000 reached' }],
    ['liste 16 MB sınırında kesiliyor', { http: some(1, 3) }, { http: { chunks: () => [some(1, 2), '#'.repeat(17 << 20), '\n' + some(1, 3)] } }],
    ['liste, kaynak başına sınırdan uzun', { http: some(1, 6) }, {}, { maxPerSource: 3 }],
  ]) {
    const source = { ...MINE, feeds: Object.keys(full).map((type) => ({ type, url: `http://provider.example/${type}` })) };
    const b = await mockBrowser(t, { local: mineLocal({ proxies: [], sources: [source], settings: { ...QUIET, autoTestAfterDownload: false, ...settings } }) });
    let answers = full;
    b.net.on('provider.example', (q) => answers[q.u.pathname.slice(1)]);
    const want = Object.entries(full).flatMap(([type, body]) => body.trim().split('\n').map((hp) => `${type}://${hp}`)).sort();
    for (let i = 0; i < 3; i++) {
      await b.fireAlarm('mineRefresh'); // saatlik yenileme: ilki tam iner, sonrakiler eksik
      await b.advance(5000);
      assert.deepEqual([what, i, (await b.state()).proxies.map((p) => p.id).sort()], [what, i, want]);
      answers = { ...full, ...later };
    }
    await b.close();
  }
});

test('K70: sağlayıcının listesinden çıkan favori ve elle eklenmiş proxy silinmez; yalnızca listeden gelmiş olan silinir', async (t) => {
  const b = await mockBrowser(t, { local: mineLocal({ proxies: [], sources: [MINE] }) });
  const ip = (n) => `http://45.1.1.${n}:8000`;
  const refresh = async (...ns) => {
    b.net.on('provider.example', ns.map((n) => `45.1.1.${n}:8000\n`).join(''));
    await b.fireAlarm('mineRefresh');
    await b.advance(5000);
  };
  await b.cmd('import', { text: '45.1.1.9:8000', type: 'http' });
  await refresh(1, 2, 3, 9);
  await b.cmd('fav', { ids: [ip(1)], value: true });
  await refresh(3, 4);
  await b.restart();
  const st = await b.state();
  assert.deepEqual(st.proxies.map((p) => p.id).sort(), [ip(1), ip(3), ip(4), ip(9)]);
  assert.deepEqual([by(st, ip(9)).source, by(st, ip(9)).mine], ['manual', true]);
});

test('K15: "Tüm ölüleri sil" ve "Tüm listeyi temizle" favorilere ve kullanıcının kendi proxy\'lerine dokunmaz', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', status: 'dead', fav: true }), px({ host: '31.1.0.2', status: 'dead', source: 'manual', mine: true }), px({ host: '31.1.0.3', status: 'dead' }), px({ host: '31.1.0.4' })] }) });
  for (const [mode, left] of [['dead', [P1, P2, 'http://31.1.0.4:8080']], ['all', [P1, P2]]]) {
    const n = await b.cmd('purge', { mode });
    await b.advance(1000);
    await b.restart();
    assert.deepEqual([mode, n, (await b.state()).proxies.map((p) => p.id)], [mode, 1, left]);
  }
});

// Yazma başladıktan sonra gelen değişiklik o yazmada yoktur: "kaydedildi" sayılırsa ekranda durur, sonraki açılışta yoktur.
test('K81: liste yavaş yazılırken yapılan ikinci değişiklik de kaydedilir (yeniden açılınca kaybolmaz)', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.apiDelay['storage.local.set'] = 400;
  let value = false;
  for (const wait of [150, 300, 450]) {
    value = !value;
    await b.cmd('fav', { ids: [P1], value });
    await b.advance(wait);
    await b.cmd('fav', { ids: [P2], value });
    await b.advance(5000);
    await b.restart();
    assert.deepEqual([wait, ...(await b.state()).proxies.map((p) => !!p.fav)], [wait, value, value, false]);
  }
});

test('K81: yazılamayan ayar ve kaynak, yeniden denenirken de zaman damgasıyla birlikte yazılır (arada kapanan tarayıcı değişikliği senkronda eski göstermez)', async (t) => {
  for (const [cmd, fields, saved] of [
    ['saveSettings', { settings: { timeout: 5000 } }, (d) => [d.settings.timeout === 5000, d.sync?.keyTs?.timeout > 0]],
    ['saveSources', { sources: [PLAIN] }, (d) => [!!d.sources?.some((s) => s.id === PLAIN.id), d.sync?.srcTs?.[PLAIN.id] > 0]],
  ]) {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    refuse(b, 'sync', 4);
    assert.equal((await b.call(cmd, fields)).ok, false);
    for (let i = 0; i < 200; i++) {
      const [value, stamp] = saved(b.local);
      assert.equal(value, stamp, `${cmd}, ${i * 100} ms`);
      await b.advance(100);
    }
    assert.deepEqual(saved(b.local), [true, true], cmd);
    await b.close();
  }
});

test('K64: test sürerken kapanan tarayıcı açılınca hiçbir proxy "test ediliyor" görünmez; biten sonuçlar durur', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three().map((p) => ({ ...p, ...FRESH })), settings: { ...QUIET, timeout: 30000 } }) });
  online(b, P1);
  for (const id of [P2, P3]) b.net.proxies[id.slice(7)] = { hang: true };
  await b.cmd('test', { filter: 'all' });
  assert.ok(await b.until(() => b.local.proxies.some((p) => p.status === 'alive'), 25000));
  assert.deepEqual((await b.state()).proxies.map((p) => !!p.checking), [false, true, true]);
  await b.restart();
  const st = await b.state();
  assert.deepEqual([st.job, ...st.proxies.map((p) => [p.status, !!p.checking])], [null, ['alive', false], ['new', false], ['new', false]]);
});

// ---------------------------------------------------------------- eski sürümün kayıtları

test('K30: eski sürümün 0 diye kaydettiği zaman aşımı açılışta düzelir: çalışan proxy\'ler testte çalışır bulunur', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three().map((p) => ({ ...p, ...FRESH })), settings: { ...QUIET, timeout: 0, watchMinutes: 0, bypass: ['https://Intranet.Example/start'] } }) });
  online(b, P1, P2, P3);
  const { timeout, watchMinutes, bypass } = (await b.state()).settings;
  assert.deepEqual([timeout, watchMinutes, bypass], [1000, 1, ['intranet.example']]);
  await b.cmd('test', { filter: 'all' });
  await b.advance(30000);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.map((p) => p.status)], [null, ['alive', 'alive', 'alive']]);
});

test('K10: hazır listenin kayıtlı eski adresi güncellemeden sonra kullanılmaz; kullanıcının seçimi ve son indirme bilgisi korunur', async (t) => {
  const { DEFAULT_SOURCES } = await import('../extension/lib/sources.js');
  const old = (id, extra) => ({ id, name: 'eski ad', enabled: true, feeds: [{ type: 'http', url: 'http://moved.example/old.txt' }], ...extra });
  const sources = [old('sslproxies', { lastFetch: START - MIN, lastCount: 7 }), old('fpl', { enabled: false }), old('roosterkid', { types: ['socks4'] })];
  const b = await mockBrowser(t, { local: local({ sources }) });
  const st = await b.state();
  assert.deepEqual(st.sources.map((s) => [s.id, s.name, s.feeds]), DEFAULT_SOURCES.map((s) => [s.id, s.name, s.feeds]));
  const [ssl, fpl, rooster] = sources.map((s) => st.sources.find((x) => x.id === s.id));
  assert.deepEqual([ssl.lastFetch, ssl.lastCount, fpl.enabled, rooster.types], [START - MIN, 7, false, ['socks4']]);
  await b.cmd('download', { ids: ['sslproxies'], test: false });
  await b.advance(5000);
  assert.deepEqual(b.requests.map((q) => q.url).filter((u) => /^http/.test(u)), DEFAULT_SOURCES.find((s) => s.id === 'sslproxies').feeds.map((f) => f.url));
});

// ---------------------------------------------------------------- K147: WebRTC koruması

const rtcLocal = (extra) => local({ proxies: three(), settings: { ...QUIET, webrtcProtect: true }, ...extra });
const rtcShut = (firefox) => (firefox ? 'proxy_only' : 'disable_non_proxied_udp'); // WebRTC proxy'yi atlayamaz (K168)

for (const firefox of [false, true]) {
  test(`K168: WebRTC koruması açıkken gerçek IP'yi ne proxy'den açılan sayfa, ne içindeki boş çerçeve, ne de bağlanmadan önce açılmış sekme görür${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const b = await mockBrowser(t, { firefox, privacy: true, local: rtcLocal() });
    online(b, P1);
    const seen = () => ['page', 'frame', 'early'].filter(b.rtcShows);
    assert.deepEqual(seen(), ['page', 'frame', 'early']);
    await b.cmd('connect', { id: P1 });
    await b.advance(100);
    assert.deepEqual(seen(), []);
    assert.equal(count(await b.logs(), 'log.webrtcFail'), 0);
  });
}

for (const firefox of [false, true]) {
  test(`K147: açılan WebRTC koruması proxy bağlı olduğu sürece yürürlüktedir, proxy kapanınca tarayıcının ayarı geri verilir${firefox ? ' (Firefox)' : ''}`, async (t) => {
    const RTC_SHUT = rtcShut(firefox);
    const b = await mockBrowser(t, { firefox, privacy: true, local: rtcLocal() });
    online(b, P1, P2, P3);
    const after = async (cmd, args) => (await b.cmd(cmd, args), await b.advance(100), b.webrtc);
    // Bağlantı yokken, test sürerken de, tarayıcının ayarına dokunulmaz.
    await b.cmd('test', { ids: [P2] });
    assert.ok(await b.until(() => checks(b).length, 5000));
    assert.equal(b.webrtc, null);
    await b.advance(MIN);
    assert.equal(await after('connect', { id: P1 }), RTC_SHUT);
    await b.restart();
    assert.equal(b.webrtc, RTC_SHUT);
    assert.equal(await after('connect', { id: P2 }), RTC_SHUT);
    assert.equal(await after('setEnabled', { enabled: false }), null);
    assert.equal(await after('setEnabled', { enabled: true }), RTC_SHUT);
    // Bağlıyken kapatılan ya da açılan koruma hemen uygulanır; kapalıyken bağlanmak ayara dokunmaz.
    assert.equal(await after('saveSettings', { settings: { webrtcProtect: false } }), null);
    assert.equal(await after('connect', { id: P1 }), null);
    assert.equal(await after('saveSettings', { settings: { webrtcProtect: true } }), RTC_SHUT);
    // Çalışan, ayarı geri veremeden durduysa açılışta geri verir.
    await after('setEnabled', { enabled: false });
    b.webrtc = RTC_SHUT;
    await b.restart();
    assert.equal(b.webrtc, null);
  });
}

test('K147: tarayıcı WebRTC ayarını yazamazsa bu kayda düşer, sonraki rota değişikliğinde yeniden denenir', async (t) => {
  const b = await mockBrowser(t, { privacy: true, local: rtcLocal() });
  online(b, P1, P2, P3);
  // Koruma açılırken de geri verilirken de: [reddedilen değişiklik, sonraki değişiklik, beklenen ayar]
  for (const [first, next, want] of [
    [['connect', { id: P1 }], ['connect', { id: P2 }], rtcShut(false)],
    [['setEnabled', { enabled: false }], ['saveSettings', { settings: { bypass: ['a.example'] } }], null],
  ]) {
    const [was, fails] = [b.webrtc, count(await b.logs(), 'log.webrtcFail')];
    b.apiFail['privacy.webrtc'] = 'tarayıcı reddetti';
    await b.cmd(...first);
    await b.advance(100);
    assert.deepEqual([b.webrtc, count(await b.logs(), 'log.webrtcFail') > fails], [was, true]);
    delete b.apiFail['privacy.webrtc'];
    await b.cmd(...next);
    await b.advance(100);
    assert.equal(b.webrtc, want);
  }
});

test('K147: "privacy" izni yokken bağlantı çalışır; izin verilince, geri alınıp yeniden verilince de koruma uygulanır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  for (const id of [P1, P2]) {
    b.privacy = false;
    b.webrtc = null;
    assert.equal((await b.cmd('connect', { id })).ok, true);
    assert.equal(count(await b.logs(), 'log.webrtcFail'), 0);
    b.privacy = true; // kullanıcı korumayı açtı: sayfa önce izni ister, sonra ayarı kaydeder
    await b.cmd('saveSettings', { settings: { webrtcProtect: true } });
    await b.advance(100);
    assert.equal(b.webrtc, rtcShut(false));
  }
});

// ---------------------------------------------------------------- K5 / K24: Firefox'ta SOCKS5 kimlik bilgisi

// Firefox'un bir sekme isteğine eklediği kimlik bilgisi: [port, kullanıcı adı, şifre].
const socksSignIn = async (b) => (([i]) => [i.port, i.username, i.password])(await b.ffRequest('https://example.com/', 1));

test("K5: Firefox'ta SOCKS5 proxy'sine yalnızca kendi kimlik bilgisi gider, aynı sunucunun başka portununki gitmez", async (t) => {
  // Sağlayıcı aynı sunucunun her portunu başka bir müşteriye satar; sonuncusu şifresizdir.
  const ports = [[1081, 'müşteri-a', 'şifre-a'], [1082, 'müşteri-b', 'şifre-b'], [1083, undefined, undefined]];
  const list = ports.map(([port, user, pass]) => px({ host: '31.6.0.1', type: 'socks5', port, mine: true, user, pass }));
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: list }) });
  online(b, ...list.map((p) => p.id));
  for (const [i, p] of list.entries()) {
    assert.equal((await b.cmd('connect', { id: p.id })).ok, true);
    assert.deepEqual(await socksSignIn(b), ports[i]);
  }
});

test("K24: Firefox'ta bağlı SOCKS5 proxy'sinin yeni şifresi, elle eklenince de listesi yenilenince de hemen kullanılır", async (t) => {
  const own = px({ host: '31.6.0.1', type: 'socks5', port: 1080, mine: true, source: MINE.id, user: 'u1', pass: 'eski' });
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [own], sources: [MINE], active: on(own.id) }) });
  online(b, own.id);
  assert.deepEqual(await socksSignIn(b), [1080, 'u1', 'eski']);
  await b.cmd('import', { text: 'socks5://u1:yeni@31.6.0.1:1080', type: 'http', test: false });
  assert.deepEqual(await socksSignIn(b), [1080, 'u1', 'yeni']);
  b.net.on('provider.example', 'socks5://u2:listeden@31.6.0.1:1080\n');
  await b.cmd('download', { ids: [MINE.id], test: false });
  await b.advance(5000);
  assert.deepEqual([(await b.state()).job, await socksSignIn(b)], [null, [1080, 'u2', 'listeden']]);
});

// ---------------------------------------------------------------- K26: gizlilik politikası çerez gönderilmediğini söyler

test('K26: eklentinin istekleri tarayıcının çerezlerini taşımaz: liste indirme, testin bütün aşamaları, bağlanma, IP sorgusu ve canlılık kontrolü', async (t) => {
  const b = await mockBrowser(t, { local: local({ sources: [PLAIN, MINE], settings: { sites: ['https://www.youtube.com/'] } }) });
  b.net.on('lists.example', '31.1.0.1:8080\n31.1.0.2:8080\n');
  b.net.on('provider.example', '45.1.1.1:8000:user1:pw1\n');
  online(b, P1, P2);
  sharedLine(b, 200, () => 300);
  await b.cmd('download', { test: true });
  await b.advance(2 * MIN);
  const [st, tested] = [await b.state(), b.requests.length];
  assert.deepEqual([st.job, by(st, P1).ssl, by(st, P1).sites['https://www.youtube.com/'].ok], [null, true, true]);
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  await b.cmd('checkIp', { real: true });
  const connected = b.requests.length;
  await b.fireAlarm('watch');
  await b.advance(20000);
  // Her türden istek gerçekten yapıldı: listeler, gerçek IP, HTTP testi, HTTPS testi, sayfa yükü, site testi, konum; bağlantı; kontrol.
  const sent = (from, to, re) => b.requests.slice(from, to).some((q) => re.test(q.url));
  for (const re of [/lists\.example/, /provider\.example/i, /__pxd=/, /__pxc=/, /\/cdn-cgi\/trace/, /\/assets\//, /www\.youtube\.com/, /ip-api\.com/]) assert.ok(sent(0, tested, re), 'testte yapılmadı: ' + re);
  assert.ok(sent(tested, connected, VERIFY) && sent(connected, undefined, /__pxc=/));
  // Eklentinin kendi dosyaları (ülke veritabanı) ağa çıkmaz.
  assert.deepEqual(b.requests.filter((q) => q.via !== 'extension' && q.credentials !== 'omit').map((q) => q.url), []);
});

// ---------------------------------------------------------------- K141–K143: depolama sorunundan sonraki kayıtlar

test('K141: depolama düzeldikten sonra yapılan değişiklik uzun yeniden deneme aralığını beklemez; başka bir kayıt başarılı olunca bekleyenler de yazılır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), settings: { ...QUIET, syncChrome: false } }) });
  const saved = (id) => !!b.local.proxies.find((p) => p.id === id)?.fav;
  const outage = async (id) => {
    refuse(b, 'proxies');
    await b.cmd('fav', { ids: [id], value: true });
    await b.advance(8 * MIN); // denemelerin arası bir dakikaya çıktı
    accept(b);
    assert.equal(saved(id), false);
  };
  await outage(P1);
  await b.cmd('fav', { ids: [P2], value: true });
  await b.advance(1500);
  assert.deepEqual([saved(P1), saved(P2)], [true, true]);
  await outage(P3);
  await b.cmd('saveSettings', { settings: { timeout: 5000 } });
  await b.advance(500);
  assert.equal(saved(P3), true);
});

test('K141: depolama düzelmedikçe art arda gelen değişiklikler yeniden denemeyi ne sıklaştırır ne de hep erteler', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  refuse(b, 'proxies');
  const tries = () => b.apiLog.filter((a) => a.api === 'storage.local.set').length;
  for (let i = 0; i < 120; i++) {
    await b.cmd('fav', { ids: [P1], value: i % 2 === 0 });
    await b.advance(500);
  }
  assert.ok(tries() > 10 && tries() < 70, String(tries()));
  accept(b);
  await b.advance(1500);
  assert.equal(b.local.proxies.find((p) => p.id === P1).fav, false);
});

test('K142: kurulumda yazılamayan "şifre senkronu kapalı" kararı unutulmaz: sonraki açılışlarda kendiliğinden açılmaz', async (t) => {
  const b = await mockBrowser(t, { boot: false, local: {} });
  refuse(b, 'settings');
  await b.boot();
  await b.advance(500);
  accept(b);
  await b.cmd('import', { text: 'u:p@45.1.1.1:8000', type: 'http', test: false });
  await b.cmd('syncNow');
  await b.advance(MIN);
  await b.restart();
  await b.cmd('syncNow');
  assert.deepEqual([(await b.state()).settings.syncCreds, b.syncSnapshot().proxies[0].includes('p')], [false, false]);
});

test('K143: birlikte yazılması gereken parçalar bir kez geri çevrilince de birlikte yazılır: başka cihazdan gelen ayar, damgasından ayrı kaydedilmez', async (t) => {
  const { DEFAULT_SETTINGS } = await import('../extension/lib/settings.js');
  const { packForChromeSync } = await import('../extension/lib/sync.js');
  const b = await mockBrowser(t, { local: local({ proxies: three(), sync: { deviceId: 'dev-A', settingsTs: 0, sourcesTs: 0, keyTs: {}, srcTs: {}, srcDel: [], chrome: { lastCheck: START }, drive: {} } }) });
  const at = b.now;
  const { items } = await packForChromeSync({ proxies: [px({ host: '31.9.9.9', fav: true, flagTs: at })], settings: { ...DEFAULT_SETTINGS, timeout: 5000 }, keyTs: { timeout: at }, settingsTs: at, sources: [], sourcesTs: 0, creds: false, device: 'dev-B' });
  refuse(b, 'settings', 3);
  Object.assign(b.sync, items);
  await b.emit('storageChanged', { pxs_meta: { newValue: items.pxs_meta } }, 'sync');
  const parts = () => [b.local.settings.timeout === 5000, b.local.sync.keyTs.timeout === at, b.local.sync.chrome.seen?.length === 1, b.local.proxies.length === 4];
  for (let i = 0; i < 400; i++) {
    if (i === 20) b.send({ cmd: 'fav', ids: [P1], value: true }); // araya giren kayıt da onları ayırmaz
    assert.equal(new Set(parts()).size, 1, `${i * 25} ms: ${parts()}`);
    await b.advance(25);
  }
  assert.deepEqual(parts(), [true, true, true, true]);
});

test('K143: ayar ile damgası, ilk kayıtları henüz sürerken başlayan başka bir kayıtta da ayrılmaz (arada kapanan tarayıcı eski değeri diğer cihazlara yeni diye göndermez)', async (t) => {
  for (const [cmd, fields, saved] of [
    ['saveSettings', { settings: { timeout: 5000 } }, (d) => [d.settings.timeout === 5000, d.sync?.keyTs?.timeout > 0]],
    ['saveSources', { sources: [PLAIN] }, (d) => [!!d.sources?.some((s) => s.id === PLAIN.id), d.sync?.srcTs?.[PLAIN.id] > 0]],
  ]) {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    b.apiDelay['storage.local.set'] = 400;
    refuse(b, cmd === 'saveSettings' ? 'settings' : 'sources', 1);
    b.send({ cmd, ...fields });
    await b.advance(200);
    b.send(cmd === 'saveSettings' ? { cmd: 'saveSources', sources: [] } : { cmd: 'saveSettings', settings: { concurrency: 77 } });
    await b.advance(500); // ilki geri çevrildi, ikincisi yazıldı
    await b.restart();
    const [value, stamp] = saved(b.local);
    assert.equal(value, stamp, cmd);
    await b.close();
  }
});

test('K143: "kapalı" kaydı büyük listeye bağlanmaz: liste yazılamazken kapatılan proxy, tarayıcı kapanıp açılınca kapalı kalır', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1, P2, P3);
  refuse(b, 'proxies'); // disk dolmak üzere: büyük kayıt sığmıyor
  await b.call('connect', { id: P1 });
  await b.advance(1000);
  const full = b.apiFail['storage.local.set'];
  let left = 1; // "kapalı" kaydı da bir kez geri çevriliyor
  b.apiFail['storage.local.set'] = (keys) => full(keys) || (keys.includes('active') && left-- > 0 && 'IO error');
  await b.call('setEnabled', { enabled: false });
  await b.advance(MIN);
  await b.restart();
  assert.deepEqual([(await b.state()).active.enabled, b.route('https://example.com/').directive], [false, 'DIRECT']);
});

// ---------------------------------------------------------------- K150, K151

test('K150: iki adresli "Benim proxy\'lerim" listesinin bir adresi boş ya da hata metniyle yanıt verirse o adresin proxy\'leri silinmez', async (t) => {
  const some = (net, n) => Array.from({ length: n }, (_, i) => `45.${net}.1.${i + 1}:8000\n`).join('');
  for (const answer of ['', 'Limit 1000 reached']) {
    const source = { ...MINE, feeds: ['http', 'socks5'].map((type) => ({ type, url: `http://provider.example/${type}` })) };
    const b = await mockBrowser(t, { local: mineLocal({ proxies: [], sources: [source], settings: { ...QUIET, autoTestAfterDownload: false } }) });
    const full = { http: some(1, 5), socks5: some(2, 4) };
    let answers = full;
    b.net.on('provider.example', (q) => answers[q.u.pathname.slice(1)]);
    const refresh = async (a) => {
      answers = a;
      await b.fireAlarm('mineRefresh');
      await b.advance(5000);
      return Object.values(Object.groupBy((await b.state()).proxies, (p) => p.type)).map((x) => x.length);
    };
    assert.deepEqual([await refresh(full), await refresh({ ...full, socks5: answer }), await refresh({ ...full, socks5: answer })], [[5, 4], [5, 4], [5, 4]], answer);
    // İki adres de proxy verince listeden çıkan silinir.
    assert.deepEqual(await refresh({ http: some(1, 5), socks5: some(2, 3) }), [5, 3]);
    await b.close();
  }
});

test('K151: proxy art arda kapatılıp açılınca WebRTC koruması son duruma uyar, tarayıcı önceki yazmayı bitirmemiş olsa da', async (t) => {
  for (const connected of [true, false]) {
    const b = await mockBrowser(t, { privacy: true, local: local({ proxies: three(), settings: { ...QUIET, webrtcProtect: true }, active: connected ? on(P1) : { ...OFF, id: P1 } }) });
    online(b, P1);
    await b.advance(1000);
    const right = b.webrtc;
    assert.equal(right, connected ? rtcShut(false) : null);
    b.apiDelay['privacy.webrtc'] = 300;
    b.send({ cmd: 'setEnabled', enabled: !connected });
    await b.advance(200);
    b.send({ cmd: 'setEnabled', enabled: connected });
    await b.advance(5000);
    assert.deepEqual([(await b.state()).active.enabled, b.webrtc], [connected, right]);
    await b.close();
  }
});

// ---------------------------------------------------------------- K153: sırasını bekleyen deneme

test('K153: deneme sırasını beklerken (Chrome\'un beklettiği adres) ağ kesilirse çalışan yeni proxy "ölü" yazılmaz', async (t) => {
  const range = (net, n) => Array.from({ length: n }, (_, i) => `${net}.${i + 1}`);
  const [bad, good] = [range('31.21.0', 15), range('31.22.0', 130)];
  const b = await mockBrowser(t, { local: local({ proxies: [...bad, ...good].map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, judgeUrl: 'http://judge.example/azenv.php' } }) });
  // Bozuk proxy'lerin 503 yanıtları adresi 40 saniye kapattırır; o sırada süren denemeler 1-5 saniyede yanıt alır.
  good.forEach((h, i) => (b.net.proxies[h + ':8080'] = { delay: 1000 + 50 * i }));
  for (const h of bad) b.net.proxies[h + ':8080'] = {};
  b.net.on('judge.example', (q) => (bad.some((h) => q.directive.includes(h + ':')) ? { status: 503, body: 'busy' } : { json: { origin: q.src, headers: {} } }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(20000);
  assert.ok((await b.state()).proxies.some((p) => p.checking));
  b.net.up = false;
  await b.advance(5 * MIN);
  const st = await b.state();
  assert.deepEqual(st.proxies.filter((p) => p.status === 'dead' && good.includes(p.host)).map((p) => p.host), []);
});

test('K153: deneme sırasını beklerken test sunucusu herkese başka bir yanıt vermeye başlarsa çalışan yeni proxy "ölü" yazılmaz', async (t) => {
  const range = (net, n) => Array.from({ length: n }, (_, i) => `${net}.${i + 1}`);
  const [bad, good] = [range('31.21.0', 15), range('31.22.0', 130)];
  for (const [what, answer] of [['yönlendirme', { redirect: 'https://judge.example/bakim' }], ['404', { status: 404, body: 'x' }], ['web sayfası', { body: '<html>Bakımdayız</html>' }]]) {
    const b = await mockBrowser(t, { local: local({ proxies: [...bad, ...good].map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, judgeUrl: 'http://judge.example/azenv.php' } }) });
    good.forEach((h, i) => (b.net.proxies[h + ':8080'] = { delay: 1000 + 50 * i }));
    for (const h of bad) b.net.proxies[h + ':8080'] = {};
    let changed = false;
    b.net.on('judge.example', (q) => (bad.some((h) => q.directive.includes(h + ':')) ? { status: 503, body: 'busy' } : changed ? answer : { json: { origin: q.src, headers: {} } }));
    await b.cmd('test', { filter: 'all' });
    await b.advance(20000);
    assert.ok((await b.state()).proxies.some((p) => p.checking), what);
    changed = true;
    await b.advance(20 * MIN);
    const st = await b.state();
    assert.deepEqual([st.job, st.proxies.filter((p) => p.status === 'dead' && good.includes(p.host)).length], [null, 0], what);
    await b.close();
  }
});

test('K153: sayfa yükü denemesi hat sırasını beklerken ağ kesilirse proxy "yalnız HTTP" yazılmaz', async (t) => {
  const { b } = await loaded(t, 8);
  const done = async () => (await b.state()).proxies.filter((p) => p.ssl === true).length;
  while ((await done()) < 5) await b.advance(500);
  b.net.up = false;
  await b.advance(5 * MIN);
  assert.deepEqual((await b.state()).proxies.filter((p) => p.ssl === false && p.sslError !== 'slow').map((p) => p.host + ' ' + p.sslError), []);
});

test('K153: hat sırasını beklerken her iki sunucu da hata vermeye başlarsa sayfa yükü denemesi proxy\'yi "yalnız HTTP" yazmaz', async (t) => {
  const { b } = await loaded(t, 8);
  const done = async () => (await b.state()).proxies.filter((p) => p.ssl === true).length;
  while ((await done()) < 5) await b.advance(500);
  b.net.on(/cloudflareaccess\.com\/assets\//, { status: 503, body: 'x' }).on('httpbin.org', { status: 503, body: 'x' });
  await b.advance(5 * MIN);
  assert.deepEqual((await b.state()).proxies.filter((p) => p.ssl === false && !/\.0\.[0-3]$/.test(p.host)).map((p) => p.host + ' ' + p.sslError), []);
});

// ---------------------------------------------------------------- K154: yalnızca IPv6 çıkışı olan proxy

test('K154: çıkışı yalnızca IPv6 olan proxy\'ye bağlanılabilir; "IP\'mi göster" de adresi yazar', async (t) => {
  const EXIT = '2001:db8::5';
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })] }) });
  b.net.proxies['31.1.0.1:8080'] = { exit: EXIT };
  for (const h of ['httpbin.org', 'api.ipify.org']) b.net.on(h, (q) => (q.proxy ? { error: 'proxy' } : null)); // IPv6 adresi olmayan siteler
  const r = await b.cmd('connect', { id: P1 });
  assert.deepEqual([r.ok, r.ip, (await b.state()).active.failed ?? null], [true, EXIT, null]);
  await b.advance(10 * MIN);
  assert.deepEqual([(await b.state()).active.failed ?? null, by(await b.state(), P1).status], [null, 'alive']);
  assert.equal((await b.cmd('checkIp')).ip, EXIT);
});

test('K154: IPv4 çıkışı da olan proxy\'nin adresi IPv4 yazılır; IPv6 yanıtı önce gelse de siteye gerçek adresi gösteren proxy bağlı görünmez', async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })], realIp: REAL_IP }) });
  online(b, P1);
  let v4 = '203.0.113.9';
  b.net.on('api.ipify.org', () => ({ body: v4, delay: 800 }));
  b.net.on('icanhazip.com', () => ({ body: '2001:db8::5\n', delay: 50 }));
  assert.deepEqual((({ ok, ip }) => ({ ok, ip }))(await b.cmd('connect', { id: P1 })), { ok: true, ip: v4 });
  v4 = REAL_IP;
  assert.deepEqual((({ ok, error }) => ({ ok, error }))(await b.cmd('connect', { id: P1 })), { ok: false, error: 'direct' });
});

// ---------------------------------------------------------------- K155 / K158 / K159: şifre ve oturum isteyen yanıtlar

// Bağlı proxy'den geçen bir sayfa: [yanıtın durumu (düştüyse null), rotası].
const visit = async (b, url = 'https://example.com/') => {
  const [r] = await Promise.all([b.pageFetch(url).then((x) => x.status, () => null), b.advance(1000)]);
  return [r, b.requests.findLast((q) => q.url === url).directive];
};
const HOLE = 'PROXY 0.0.0.0:9';

test("K155: bağlı proxy'nin şifresi düzeltilince sayfalar da bağlantı kartı da hemen düzelir; bir sonraki denetim beklenmez", async (t) => {
  for (const firefox of [true, false]) {
    // Şifre bu cihaza hiç gelmemiş (senkron onu taşımaz) ya da sağlayıcı onu değiştirmiş; kullanıcı doğrusunu içe aktarır.
    for (const [what, row] of [['eksik', { needsAuth: true }], ['eski', { user: 'u', pass: 'old' }]]) {
      const b = await mockBrowser(t, { firefox, local: local({ proxies: [px({ host: '31.1.0.1', mine: true, ...row })], settings: { ...QUIET, watchMinutes: 60 } }) });
      b.net.proxies = { '31.1.0.1:8080': { auth: 'u:new' } };
      assert.deepEqual((({ ok, error }) => ({ ok, error }))(await b.cmd('connect', { id: P1 })), { ok: false, error: 'auth' }, what);
      assert.equal((await visit(b))[0], null, what);
      await b.cmd('import', { text: 'http://u:new@31.1.0.1:8080', type: 'http', test: false });
      assert.deepEqual(await visit(b), [200, 'PROXY 31.1.0.1:8080'], what);
      await b.advance(5000);
      const st = await b.state();
      assert.deepEqual([st.active.failed, b.badge.icon], [null, 'icons/on16.png'], what);
      await b.close();
    }
  }
});

test("K155: Firefox, şifresi reddedilen proxy'ye bağlıyken yeniden açılınca sayfalar ilk zamanlanmış denetimi beklemez", async (t) => {
  const row = px({ host: '31.1.0.1', mine: true, user: 'u', pass: 'p' });
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: [row], settings: { ...QUIET, watchMinutes: 60 } }) });
  b.net.proxies = { '31.1.0.1:8080': { auth: 'başka:şifre' } };
  assert.equal((await b.cmd('connect', { id: P1 })).error, 'auth');
  b.net.proxies = { '31.1.0.1:8080': { auth: 'u:p' } }; // bu arada sağlayıcı şifreyi kabul etmeye başlamış
  await b.restart();
  await b.advance(5000);
  assert.deepEqual([await visit(b), (await b.state()).active.failed], [[200, 'PROXY 31.1.0.1:8080'], null]);
});

test("K183: Firefox, şifresi reddedilen proxy'ye bağlıyken yeniden açılınca sayfalar, proxy onları kabul eder etmez açılır; bir sonraki denetim beklenmez", async (t) => {
  const [OLD, NEW, NONE] = ['u:old', 'u:new', 'başka:şifre'].map((auth) => ({ '31.1.0.1:8080': { auth } }));
  // [proxy'nin yeniden açılmadan önce, açılışta ve sonra kabul ettiği şifre, sayfanın en geç açılacağı saniye]
  for (const [what, before, start, after, late] of [
    ['sağlayıcı yeniden kabul ediyor', NONE, NONE, OLD, 0],
    ['yeni şifre listeden geliyor', NEW, NEW, NEW, 0],
    ['ağ tarayıcıdan sonra geliyor', NONE, null, OLD, 75],
  ]) {
    const row = px({ host: '31.1.0.1', mine: true, source: MINE.id, user: 'u', pass: 'old' });
    const b = await mockBrowser(t, { firefox: true, local: local({ sources: [MINE], proxies: [row], settings: { ...QUIET, watchMinutes: 60, autoTestAfterDownload: false } }) });
    let list = 'u:old@31.1.0.1:8080';
    b.net.on('provider.example', () => ({ body: list }));
    b.net.proxies = before;
    assert.equal((await b.cmd('connect', { id: P1 })).error, 'auth', what);
    if (start) b.net.proxies = start;
    else b.net.up = false;
    await b.restart();
    await b.advance(10000);
    if (after === NEW) list = 'u:new@31.1.0.1:8080';
    await b.advance(MIN); // liste, açılıştan bir dakika sonra yenilenir
    b.net.proxies = after;
    b.net.up = true;
    const t0 = b.now;
    let seen;
    while ((seen = await visit(b))[0] === null && b.now - t0 < 5 * MIN) await b.advance(4000);
    assert.deepEqual([seen, b.now - t0 <= 1000 + late * 1000], [[200, 'PROXY 31.1.0.1:8080'], true], `${what}: ${(b.now - t0) / 1000} sn`);
    await b.close();
  }
});

test("K183: bağlı proxy'nin yeni şifresi kullanıcının listesinden ya da süren bir denetim sırasında gelince de bağlantı kartı hemen düzelir", async (t) => {
  for (const firefox of [true, false]) {
    // Sayı: denetim başladıktan kaç ms sonra içe aktarıldığı (eski şifre o arada reddedilmiş olabilir).
    for (const how of ['liste', 5, 50, 75, 100, 125]) {
      const list = how === 'liste';
      const row = px({ host: '31.1.0.1', mine: true, ...(list && { source: MINE.id }), user: 'u', pass: 'old' });
      const b = await mockBrowser(t, { firefox, local: local({ ...(list && { sources: [MINE] }), proxies: [row], settings: { ...QUIET, watchMinutes: 60, autoTestAfterDownload: false } }) });
      b.net.on('provider.example', { body: 'u:new@31.1.0.1:8080' });
      b.net.proxies = { '31.1.0.1:8080': { auth: 'u:new' } };
      assert.equal((await b.cmd('connect', { id: P1 })).error, 'auth');
      if (list) await b.cmd('download', { ids: [MINE.id], test: false });
      else {
        const check = b.fireAlarm('watch');
        await b.advance(how);
        await b.cmd('import', { text: 'http://u:new@31.1.0.1:8080', type: 'http', test: false });
        await check;
      }
      await b.advance(5000);
      const st = await b.state();
      assert.deepEqual([st.active.failed || null, b.badge.icon], [null, 'icons/on16.png'], `${how}, firefox: ${firefox}`);
      await b.close();
    }
  }
});

test("K158: Firefox'ta bir site 407 ile Windows oturumu isterse yalnızca o istek kesilir; bağlı proxy'nin sayfaları açılmaya devam eder", async (t) => {
  const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1), settings: { ...QUIET, watchMinutes: 60 } }) });
  online(b, P1);
  b.net.on('evil.example', { status: 407, headers: { 'Proxy-Authenticate': 'NTLM' } });
  for (const url of ['http://evil.example/', 'https://evil.example/']) {
    assert.deepEqual([await visit(b, url), await visit(b), b.signedIn.length], [[null, 'PROXY 31.1.0.1:8080'], [200, 'PROXY 31.1.0.1:8080'], 0], url);
  }
  // Liste sunucusu da bir sitedir: isteği eklentinin kendisi yapsa da yanıtı proxy'nin sayılmaz.
  b.net.on('lists.example', { status: 407, headers: { 'Proxy-Authenticate': 'NTLM' } });
  await b.cmd('saveSources', { sources: [PLAIN] });
  await b.cmd('download', { ids: [PLAIN.id], test: false });
  await b.advance(1000);
  assert.deepEqual([checks(b, /lists\.example/).at(-1).directive, await visit(b), b.signedIn.length], ['PROXY 31.1.0.1:8080', [200, 'PROXY 31.1.0.1:8080'], 0]);
  // Site ne kadar sık yanıt verirse versin bağlantı dakikada en çok bir kez denetlenir, sonucu da değişmez.
  await b.advance(2 * MIN);
  const from = b.requests.length;
  for (let i = 0; i < 20; i++) await visit(b, 'http://evil.example/');
  const asked = b.requests.slice(from).filter((q) => isJudge(new URL(q.url)) && q.directive === 'PROXY 31.1.0.1:8080').length;
  assert.deepEqual([asked, (await b.state()).active.failed || null], [1, null]);
});

test("K158: Firefox'ta bağlı proxy'nin kendisi bir sayfada Windows oturumu isterse ona hiçbir istek gönderilmez ve bağlantı birkaç saniyede düşmüş görünür", async (t) => {
  for (const url of ['https://example.org/', 'http://example.org/']) {
    const b = await mockBrowser(t, { firefox: true, local: local({ proxies: three(), active: on(P1), settings: { ...QUIET, watchMinutes: 60 } }) });
    b.net.proxies = { '31.1.0.1:8080': { signIn: 'NTLM' } };
    assert.equal((await visit(b, url))[0], null, url);
    // HTTPS'te tüneli kurmayan yanıt kesin olarak proxy'nindir; düz HTTP'de bunu denetimin kendi isteği gösterir.
    if (url.startsWith('https:')) assert.equal((await visit(b))[1], HOLE);
    await b.advance(10000);
    assert.deepEqual([(await b.state()).active.failed, (await visit(b))[1], b.signedIn.length], ['auth', HOLE, 0], url);
    await b.close();
  }
});

test("K159: şifresi eksik ya da yanlış proxy sınanırken de ona bağlanırken de 'kimlik doğrulama istiyor' görünür, 'bağlantı kurulamadı' değil", async (t) => {
  for (const firefox of [true, false]) {
    const rows = [px({ host: '31.1.0.1', ...FRESH }), px({ host: '31.1.0.2', ...FRESH, user: 'u', pass: 'yanlış' }), px({ host: '31.1.0.3', ...FRESH, user: 'u', pass: 'doğru' }), px({ host: '31.1.0.4', needsAuth: false })];
    const b = await mockBrowser(t, { firefox, local: local({ proxies: rows }) });
    for (const p of rows) b.net.proxies[`${p.host}:8080`] = { auth: 'u:doğru' };
    await b.cmd('test', { filter: 'all' });
    await b.advance(MIN);
    const st = await b.state();
    assert.deepEqual([st.job, ...rows.map(({ id }) => [by(st, id).status, by(st, id).error ?? null, by(st, id).needsAuth])], [
      null, ['dead', 'auth', undefined], ['dead', 'auth', undefined], ['alive', null, undefined],
      ['alive', null, true], // başka cihazda çalışan, şifresi buraya gelmemiş satır: durumu kalır
    ], `firefox: ${firefox}`);
    for (const [id, error] of [[P1, 'auth'], [P2, 'auth'], [P3, undefined]]) assert.equal((await b.cmd('connect', { id })).error, error, `${id}, firefox: ${firefox}`);
    await b.close();
  }
});

// ---------------------------------------------------------------- K160: sessiz kesinti ve bağlı proxy

test('K160: yarım dakikalık sessiz bir ağ kesintisi çalışan bağlı proxy\'ye yazılmaz: ölü işaretlenmez, başka proxy\'ye geçilmez', async (t) => {
  // İkinci satır: bağlantı daha önce hatalı görünmüş; o denetim de tek bir bakışla karar vermez.
  for (const [failed, seconds] of [[null, [15, 20, 25, 30, 35]], ['connect', [8, 12, 16, 20]]]) {
    for (const s of seconds) {
      const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true, failed }) }) });
      online(b, P1, P2, P3);
      const end = b.now + s * 1000;
      // Kesintide giden istek kaybolur: TCP onu 1, 3, 7 ve 15 sn sonra yineler, ağ gelmişse o zaman geçer.
      const wait = () => (b.now >= end ? 0 : [1000, 3000, 7000, 15000].find((x) => b.now + x >= end) ?? Infinity);
      Object.defineProperty(b.net, 'latency', { get: () => 40 + (wait() === Infinity ? 0 : wait()) });
      b.net.on(() => wait() === Infinity, { hang: true });
      await b.fireAlarm('watch');
      await b.advance(s * 1000 + 40000);
      const st = await b.state();
      assert.deepEqual([st.active.id, by(st, P1).status, count(logsOf(st), 'log.watchFail')], [P1, 'alive', 0], `${s} sn, önceki hata: ${failed}`);
      await b.close();
    }
  }
});

// ---------------------------------------------------------------- K161: test sunucusu kapalıyken geçiş

test('K161: test sunucusu herkese kapalıyken Otomatik geçiş ilk ölü adayda takılmaz: çalışan proxy\'ye ulaşır, ölçülemeyen aday ölü yazılmaz', async (t) => {
  const GATE = 'http://gate.provider.example:8080';
  const row = (host, sslMs) => px({ host, sslMs, mine: true }); // alan adlı proxy yalnızca kullanıcının kendisininkidir
  const few = (second) => [row('31.1.0.1', 300), row(second, 400), row('31.1.0.3', 900)];
  const many = [row('31.1.0.1', 300), ...Array.from({ length: 12 }, (_, i) => row('31.4.0.' + (i + 1), 400 + i)), row('31.1.0.3', 900)];
  for (const [what, list, up, want, nth] of [
    ['sıradaki aday da ölü', few('31.1.0.2'), [P3], P3],
    // Tanık olarak sorulan istek de aday denemesi de olabilir: tek bir HTTPS hatası adayı elemez.
    ...[1, 2, 3].map((n) => [`çalışan sıradaki adayın ${n}. HTTPS isteği düşüyor`, few('31.1.0.2'), [P2, P3], P2, n]),
    ['sıradaki aday alan adlı ve ölü', few('gate.provider.example'), [P3], P3],
    ['sıradaki aday alan adlı ve çalışıyor', few('gate.provider.example'), [GATE, P3], GATE],
    ['en iyi 12 aday ölü', many, [P3], P3],
  ]) {
    for (const [how, answer] of [['503', { status: 503, body: 'x' }], ['yanıt yok', { hang: true }]]) {
      const b = await mockBrowser(t, { local: local({ proxies: list, active: on(P1, { autoSwitch: true }) }) });
      online(b, ...up);
      if (up.includes(GATE)) b.net.proxies['gate.provider.example:8080'].exit = '31.9.9.9';
      b.net.on('httpbin.org', answer);
      let asked = 0;
      if (nth) b.net.on('cloudflareaccess.com', (q) => (q.directive.includes('31.1.0.2:') && ++asked === nth ? { error: 'proxy' } : null));
      for (let i = 0; i < 10 && (await b.state()).active.id !== want; i++) await b.advance(MIN);
      await b.advance(5000);
      const st = await b.state();
      const dead = st.proxies.filter((p) => p.id !== P1 && p.status === 'dead').length;
      assert.deepEqual([st.active.id, st.active.failed || null, dead], [want, null, 0], `${what}, test sunucusu: ${how}`);
      await b.close();
    }
  }
});

// ---------------------------------------------------------------- K162: isteklerin bir kısmına 5xx veren test sunucusu

test("K162: test sunucusu isteklerin bir kısmına 503 verirken ilk kez sınanan çalışan proxy'ler ölü yazılmaz; ilk üçünden sonrakiler bir kez daha denenir", async (t) => {
  for (const firefox of [false, true]) {
    const good = range16(300);
    const b = await mockBrowser(t, { firefox, local: local({ proxies: good.map((host) => px({ host, ...FRESH })), settings: { ...QUIET, sslTest: false, concurrency: 20 } }) });
    online(b, ...good.map((h) => `http://${h}:8080`));
    const first = new Set(); // on proxy'den birinin ilk isteği 503 alır
    b.net.on('httpbin.org', (q) => (q.proxy && !first.has(q.directive) && first.add(q.directive).size % 10 === 3 ? { status: 503, body: 'x' } : null));
    await b.cmd('test', { filter: 'all' });
    await b.advance(5 * MIN);
    const st = await b.state();
    assert.deepEqual([st.job, st.proxies.filter((p) => p.status === 'dead').length, st.proxies.filter((p) => p.status === 'alive').length], [null, 3, 297], `firefox: ${firefox}`);
    await b.close();
  }
});

test('K162: yolu tanınmayan özel test adresinde yeni proxy yine bir kez denenir (her fazladan 5xx Chrome\'da bütün testi bekletir)', async (t) => {
  const [bad, good] = [range('31.21.0', 12), range('31.22.0', 40)];
  const b = await judgeFarm(t, { ...AZENV, bad, good });
  await b.cmd('test', { filter: 'all' });
  await b.advance(20 * MIN);
  const st = await b.state();
  assert.deepEqual([states(st, good), states(st, bad)], [['alive'], ['dead http:503']]);
  for (const h of bad) assert.equal(checks(b, new RegExp(`~${h.replaceAll('.', '\\.')}~`)).length, 1, h);
});

// ---------------------------------------------------------------- K163: bağlı proxy'nin ölçülmüş hızı

test("K163: test sunucusu kapalıyken bağlı proxy'nin ölçülmüş hızı silinmez (kart, liste ve diğer cihazlar hızsız kalmaz)", async (t) => {
  for (const down of [{ error: 'proxy' }, { status: 503, body: 'x' }, { hang: true }]) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
    online(b, P1, P2, P3);
    b.net.on('httpbin.org', (q) => (q.directive.includes('31.1.0.1:') ? down : null));
    for (let i = 0; i < 2; i++) await watch(b);
    const p = by(await b.state(), P1);
    assert.deepEqual([p.status, p.latency > 0, p.sslMs > 0], ['alive', true, true], JSON.stringify(down));
    await b.close();
  }
});

// ---------------------------------------------------------------- K164: test sunucusunun doğruladığı gerçek IP

test('K164: adres servisleri yanıt vermese de test sunucusu kayıtlı gerçek IP\'yi doğruladıysa o bilinir: etiketler iyileşir, günlük "okunamadı" demez', async (t) => {
  const b = await mockBrowser(t, { local: local({ realIp: REAL_IP, proxies: [px({ host: '31.1.0.1', anon: 'transparent' }), px({ host: '31.1.0.4', ...FRESH })], settings: { ...QUIET, sslTest: false } }) });
  noLookup(b);
  online(b, P1);
  b.net.proxies['31.1.0.4:8080'] = { anon: 'anonymous' };
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  const st = await b.state();
  assert.deepEqual([by(st, P1).anon, by(st, 'http://31.1.0.4:8080').anon, count(logsOf(st), 'log.realIp'), count(logsOf(st), 'log.noRealIp')], ['elite', 'anonymous', 1, 0]);
});

// ---------------------------------------------------------------- K165: ülke dosyası okunurken basılan "kapat"

test('K165: bağlantı denemesi biterken basılan "kapat" geri alınmaz: ülke dosyası okunurken de kapalı kalır, başka proxy\'ye geçilmez', async (t) => {
  for (const autoSwitch of [true, false]) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: { ...OFF, autoSwitch } }) });
    b.fileMs = 500; // çalışan yeni başlamış: dosya ilk kez okunur
    online(b, P2, P3);
    let reply;
    b.send({ cmd: 'connect', id: P1 }).then((r) => (reply = r)); // ölü proxy
    assert.ok(await b.until(() => b.requests.some((q) => /ipv4-country/.test(q.url)), 30000));
    await b.advance(100);
    await b.cmd('setEnabled', { enabled: false });
    await b.advance(30000);
    const st = await b.state();
    assert.deepEqual([reply?.data?.superseded, st.active.enabled, st.active.failed ?? null, b.badge.icon, b.route('https://example.com/').directive], [true, false, null, 'icons/off16.png', 'DIRECT'], `otomatik geçiş: ${autoSwitch}`);
    await b.close();
  }
});

// ---------------------------------------------------------------- K166: geri verilen izin

test('K166: "privacy" izni geri alınıp yeniden verilince WebRTC koruması bağlıyken kendiliğinden yeniden uygulanır', async (t) => {
  // late: izin, geri alındığı bildirilmeden yeniden verildi.
  for (const [firefox, late] of [[true, false], [true, true], [false, false]]) {
    const b = await mockBrowser(t, { firefox, privacy: true, local: rtcLocal({ active: on(P1) }) });
    online(b, P1);
    await b.advance(1000);
    assert.equal(b.webrtc, rtcShut(firefox));
    // Tarayıcı, izniyle birlikte eklentinin yazdığı ayarı da bırakır.
    b.privacy = late;
    b.webrtc = null;
    await b.emit('permRemoved', { permissions: ['privacy'], origins: [] });
    if (!late) await b.advance(1000);
    b.privacy = true;
    await b.emit('permAdded', { permissions: ['privacy'], origins: [] });
    await b.advance(1000);
    assert.equal(b.webrtc, rtcShut(firefox), `firefox: ${firefox}, late: ${late}`);
    assert.equal(count(await b.logs(), 'log.webrtcFail'), 0);
    // Bağlı değilken verilen izin bir şey değiştirmez.
    await b.cmd('setEnabled', { enabled: false });
    await b.emit('permAdded', { permissions: ['privacy'], origins: [] });
    await b.advance(1000);
    assert.equal(b.webrtc, null);
    await b.close();
  }
});

// ---------------------------------------------------------------- K167: kullanıcının bir listesinden ötekine geçen proxy

test("K167: bir 'Benim proxy'lerim' listesinden ötekine geçen proxy silinip yeniden eklenmez: test sonucu ve son seçim kalır; iki listeden de çıkan silinir", async (t) => {
  const own = (id) => ({ id, name: id, custom: true, mine: true, enabled: true, feeds: [{ type: 'http', url: `http://prov.example/${id}.txt` }] });
  const [A, B] = [own('custom-a'), own('custom-b')];
  const ips = (from, n) => Array.from({ length: n }, (_, i) => `31.9.0.${from + i}:8080`);
  const MOVED = 'http://31.9.0.1:8080';
  for (const [what, sources] of [['ilk listeden ikinciye', [A, B]], ['ikinci listeden ilke', [B, A]]]) {
    const b = await mockBrowser(t, { local: local({ sources, settings: { ...QUIET, autoTestAfterDownload: false } }) });
    const lists = { 'custom-a': ips(1, 6), 'custom-b': ips(10, 6) };
    b.net.on('prov.example', (q) => lists[q.u.pathname.slice(1, -4)].join('\n'));
    const refresh = async () => (await b.cmd('download', { ids: ['custom-a', 'custom-b'], test: false }), await b.advance(20000), b.state());
    await refresh();
    online(b, MOVED);
    assert.equal((await b.cmd('connect', { id: MOVED })).ok, true);
    await b.cmd('setEnabled', { enabled: false });
    lists['custom-b'].push(lists['custom-a'].shift()); // sağlayıcı adresi öteki listeye taşır
    let st = await refresh();
    assert.deepEqual([st.active.id, by(st, MOVED)?.source, by(st, MOVED)?.status, st.proxies.length], [MOVED, 'custom-b', 'alive', 12], what);
    lists['custom-b'].pop();
    st = await refresh();
    assert.deepEqual([by(st, MOVED), st.proxies.length], [undefined, 11], what);
    await b.close();
  }
});

// ---------------------------------------------------------------- K156: parça parça gelen liste

test('K156: parçalar hâlinde yollanan durumun son parçası dışındakiler, devamı geleceğini söyler', async (t) => {
  const hosts = Array.from({ length: 12000 }, (_, i) => `31.${50 + (i >> 16)}.${(i >> 8) & 255}.${i & 255}`);
  const b = await mockBrowser(t, { local: local({ proxies: hosts.map((host) => px({ host })) }) });
  const page = await b.openPort();
  await b.advance(1000);
  assert.deepEqual(page.messages.map((m) => [m.type, !!m.more]), [['full', true], ['patch', true], ['patch', false]]);
  // Satırları güncelleyen iletiler tek tek uygulanır.
  page.messages.length = 0;
  await b.cmd('markDead', { ids: hosts.map((h) => `http://${h}:8080`) });
  await b.advance(1000);
  assert.deepEqual([page.messages.length > 2, page.messages.some((m) => m.more)], [true, false]);
});

// ---------------------------------------------------------------- K170, K172: süren depolama sorunu

test('K170: depolama iki dakika yazmazken art arda yapılan değişiklikler ayakta kalma süresini tüketmez: hiçbiri yitmez, kapatılan proxy geri açılmaz', async (t) => {
  const b = await mockBrowser(t, { idleKill: true, local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  b.apiFail['storage.local.set'] = 'IO error';
  await b.call('setEnabled', { enabled: false });
  for (let i = 1; i <= 15; i++) await b.cmd('fav', { ids: [P2], value: i % 2 === 1 }), await b.advance(5000);
  await b.advance(45000);
  accept(b);
  await b.advance(2 * MIN);
  await b.restart();
  const st = await b.state();
  assert.deepEqual([st.active.enabled, by(st, P2).fav, b.route('https://example.com/').directive], [false, true, 'DIRECT']);
});

test('K172: test sürerken bir kez yazılamayan liste, depolama düzelince aralıksız yeniden yazılmaz', async (t) => {
  const rows = Array.from({ length: 600 }, (_, i) => px({ host: `45.1.${i >> 8}.${i & 255}`, status: 'new', lastCheck: 0 }));
  const b = await mockBrowser(t, { local: local({ proxies: rows, settings: { ...QUIET, sslTest: false, concurrency: 20, syncChrome: false } }) });
  rows.forEach((p, i) => (b.net.proxies[`${p.host}:8080`] = { delay: 500 + (i * 37) % 2500 }));
  b.apiDelay['storage.local.set'] = 300;
  refuse(b, 'proxies', 1);
  await b.cmd('test', { filter: 'all' });
  await b.advance(45000);
  const st = await b.state();
  assert.ok(st.job && count(logsOf(st), 'log.saveFail') === 1);
  const writes = b.apiLog.filter((a) => a.api === 'storage.local.set' && a.detail.split(',').includes('proxies')).length;
  assert.ok(writes > 4 && writes < 12, String(writes)); // süren işte 8 saniyede bir
});

// ---------------------------------------------------------------- K182: açık kalan bağlantılar

// Tarayıcı, yanıt aldığı bağlantıyı 5 dakika açık tutar: art arda gelen isteklerin o süreye düşen en büyük sayısı.
function openPeak(b) {
  const at = b.requests.filter((q) => !/^DIRECT/.test(q.directive)).map((q) => q.t);
  let from = 0;
  return at.reduce((peak, t, i) => {
    while (at[from] <= t - 5 * MIN) from++;
    return Math.max(peak, i - from + 1);
  }, 0);
}
const crowd = async (t) => {
  const list = Array.from({ length: 1700 }, (_, i) => px({ host: `31.8.${i >> 8}.${i & 255}`, ...FRESH }));
  const b = await mockBrowser(t, { local: local({ proxies: list, settings: { ...QUIET, concurrency: 20 } }) });
  online(b, ...list.map((p) => p.id));
  await b.cmd('test', { filter: 'all' });
  await b.advance(4 * MIN);
  return b;
};

test('K182: binlerce çalışan proxy\'nin testi, açık kalan bağlantılarla tarayıcıyı ve bilgisayarı ağdan düşürmez: ara verip kaldığı yerden sürer', async (t) => {
  const b = await crowd(t);
  let st = await b.state();
  assert.deepEqual([st.job?.phase, count(logsOf(st), 'log.connsFull')], ['ssl', 1]);
  await b.advance(6 * MIN);
  st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.ssl === true).length, count(logsOf(st), 'log.connsFull')], [null, 1700, 1]);
  assert.ok(openPeak(b) < 6200, String(openPeak(b)));
});

test('K182: bağlantıyı yanıtından sonra kapatan adreslerle dolu liste testi iki dakikadan çok bekletmez', async (t) => {
  const list = Array.from({ length: 6300 }, (_, i) => px({ host: `31.9.${i >> 8}.${i & 255}`, ...FRESH }));
  const b = await mockBrowser(t, { local: local({ proxies: list, settings: QUIET }) });
  online(b, ...list.map((p) => p.id));
  b.net.on((url, u) => isJudge(u), (q) => (/^DIRECT/.test(q.directive) ? null : { status: 403, headers: { connection: 'close' }, body: 'x' }));
  await b.cmd('test', { filter: 'all' });
  await b.advance(MIN);
  assert.ok((await b.state()).job?.done < 6200, JSON.stringify((await b.state()).job));
  await b.advance(1.5 * MIN);
  const st = await b.state();
  assert.deepEqual([st.job, st.proxies.filter((p) => p.status === 'dead').length], [null, 6300]);
});

test('K182: bağlantıların kapanmasını bekleyen test Durdur ile hemen biter', async (t) => {
  const b = await crowd(t);
  assert.equal((await b.state()).job?.phase, 'ssl');
  const before = b.requests.length;
  await b.cmd('stop');
  await b.advance(100);
  assert.deepEqual([(await b.state()).job, b.requests.length - before], [null, 0]);
});

// ---------------------------------------------------------------- K188–K192: Chrome'da Windows oturumu isteyen proxy

// Eklentiye ve kurallarına görünmeyen istek: başka bir eklentinin, Edge'in kendisinin, Web Mağazası'nın.
const unseen = async (b, url = 'https://edge.example/') => (await Promise.all([b.pageFetch(url, { tabId: -1, unseen: true }).catch(() => {}), b.advance(1000)]), b.requests.findLast((q) => q.url === url).directive);

test("K188: Chrome'da Windows oturumu (NTLM, Negotiate) isteyen bir proxy'ye oturum bilgisi gitmez: sınanırken de bağlıyken de", async (t) => {
  for (const asks of ['NTLM', 'Negotiate', 'Basic realm="x"\nntlm']) {
    const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', user: 'u', pass: 'p' }), px({ host: '31.1.0.2' })] }) });
    b.net.proxies = { '31.1.0.1:8080': { signIn: asks }, '31.1.0.2:8080': {} };
    await b.cmd('test', { filter: 'all' });
    await b.advance(MIN);
    const st = await b.state();
    assert.deepEqual([st.job, by(st, P1).status, by(st, P1).error, by(st, P2).status, b.signedIn.length], [null, 'dead', 'auth', 'alive', 0], asks);
    const r = await b.cmd('connect', { id: P1 });
    assert.deepEqual([r.ok, r.error, (await visit(b))[0], (await visit(b, 'http://example.com/'))[0], b.signedIn.length], [false, 'auth', null, null, 0], asks);
    await b.close();
  }
  // Bağlıyken istemeye başlayan proxy: sayfaların istekleri ilk andan kesilir, sonraki denetim nedenini gösterir.
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  assert.equal((await visit(b))[0], 200);
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  assert.deepEqual([(await visit(b))[0], (await visit(b, 'http://example.com/'))[0]], [null, null]);
  assert.deepEqual([(await watch(b)).active.failed, b.signedIn.length], ['auth', 0]);
});

test('K188: koruma, proxy ayarından önce kurulur ve ondan sonra kalkar; kurulamazsa kayda yazılır, bağlantı engellenmez', async (t) => {
  let b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1);
  await b.cmd('connect', { id: P1 });
  await b.cmd('setEnabled', { enabled: false });
  const ops = b.proxyLog.map((x) => x.op).filter((x, i, a) => x !== a[i - 1]);
  assert.deepEqual([ops.slice(-4), b.proxy.value, b.rules], [['rule', 'set', 'clear', 'no rule'], null, []]);
  await b.close();
  b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1);
  b.apiFail['declarativeNetRequest.updateDynamicRules'] = 'Internal error.';
  assert.equal((await b.cmd('connect', { id: P1 })).ok, true);
  assert.equal(count(await b.logs(), 'log.guardFail'), 1);
  // Sonraki denetim yeniden dener.
  b.apiFail = {};
  await watch(b);
  await b.cmd('connect', { id: P1 });
  assert.equal(b.rules.length, 1);
});

test('K188: bağlanırken hemen kapatılan bağlantı ne proxy ayarını ne de korumayı geride bırakır', async (t) => {
  for (const ms of [1, 5, 20, 60]) {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    online(b, P1);
    b.apiDelay['declarativeNetRequest'] = 30;
    b.send({ cmd: 'connect', id: P1 });
    await b.advance(ms);
    b.send({ cmd: 'setEnabled', enabled: false });
    await b.advance(20000);
    assert.deepEqual([b.proxy.value, b.rules, (await b.state()).active.enabled], [null, [], false], `${ms} ms`);
    await b.close();
  }
  // Çalışan, ayarı bıraktıktan hemen sonra durdurulduysa kalan kuralı sonraki açılış kaldırır.
  const b = await mockBrowser(t, { rules: [{ id: 1, action: { type: 'block' }, condition: {} }], local: local({ proxies: three() }) });
  assert.deepEqual(b.rules, []);
});

test("K189: ProxyScout kapalıyken ya da proxy ayarı başkasındayken kurumun proxy'si Windows oturumunu isteyebilir: o istek kesilmez", async (t) => {
  const firm = () => 'PROXY 10.0.0.8:8080';
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1);
  b.net.proxies['10.0.0.8:8080'] = { signIn: 'Negotiate' };
  b.proxy.system = firm;
  const signs = async () => { const n = b.signedIn.length; await visit(b); return b.signedIn.length - n; };
  assert.equal(await signs(), 1, 'hiç bağlanmadan');
  await b.cmd('connect', { id: P1 });
  assert.equal(await signs(), 0, 'bağlıyken');
  await b.cmd('setEnabled', { enabled: false });
  assert.equal(await signs(), 1, 'kapatınca');
  await b.cmd('connect', { id: P1 });
  for (const take of [b.policy, b.otherExtension]) {
    take(firm);
    await b.advance(1000);
    assert.equal(await signs(), 1, 'denetim başkasındayken');
    // Çalışan her uyanışında kuralı bir an bile kurmaz.
    const from = b.proxyLog.length;
    await b.restart();
    await b.advance(1000);
    assert.deepEqual([b.proxyLog.slice(from).filter((x) => x.op === 'rule').length, await signs()], [0, 1]);
    take(null);
    await b.advance(1000);
    assert.equal(b.rules.length, 1, 'denetim geri gelince');
  }
});

test("K190: başlık koşulunu tanımayan ya da yok sayan Chromium'da koruma sayfaları engellemez", async (t) => {
  // 116–121 koşulu tanımaz; 122–127 kabul edip uygulamaz: kural orada bütün istekleri keserdi.
  for (const chromium of [116, 121, 122, 127]) {
    const b = await mockBrowser(t, { chromium, local: local({ proxies: three() }) });
    online(b, P1);
    assert.equal((await b.cmd('connect', { id: P1 })).ok, true, String(chromium));
    assert.deepEqual([(await visit(b))[0], b.rules, count(await b.logs(), 'log.guardFail')], [200, [], 0], String(chromium));
    await b.close();
  }
});

test("K191: Chrome'da Windows oturumu istediği anlaşılan proxy'ye, eklentinin göremediği istekler de gitmez; tarayıcı yeniden açılırken de", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  assert.equal(await unseen(b), 'PROXY 31.1.0.1:8080');
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  assert.equal((await watch(b)).active.failed, 'auth');
  assert.deepEqual([await unseen(b), b.signedIn.length], [HOLE, 0]);
  // Kayıtlı proxy ayarı tarayıcı açılırken, eklenti ve kuralı yüklenmeden önce yürürlüğe girer.
  b.kill();
  assert.deepEqual([await unseen(b), b.signedIn.length], [HOLE, 0]);
  await b.restart();
  assert.deepEqual([await unseen(b), (await watch(b)).active.failed, b.signedIn.length], [HOLE, 'auth', 0]);
  // Aynı proxy'ye yeniden bağlanmak da ona yol açmaz.
  b.send({ cmd: 'connect', id: P1 });
  await b.advance(20);
  assert.deepEqual([(await b.state()).connecting, await unseen(b), b.signedIn.length], [P1, HOLE, 0]);
  await b.advance(20000);
  // Bir denetime hiç yanıt vermemesi de.
  b.net.proxies['31.1.0.1:8080'] = { dead: true };
  assert.equal((await watch(b)).active.failed, 'connect');
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  assert.deepEqual([await unseen(b), b.signedIn.length], [HOLE, 0]);
  // Proxy artık istemiyorsa sonraki denetim sayfaları yeniden ondan geçirir; başka proxy'ye bağlanınca hiç beklenmez.
  b.net.proxies['31.1.0.1:8080'] = {};
  assert.equal((await watch(b)).active.failed || null, null);
  assert.deepEqual([await unseen(b), (await visit(b))[0]], ['PROXY 31.1.0.1:8080', 200]);
  b.net.proxies = { '31.1.0.1:8080': { signIn: 'NTLM' }, '31.1.0.2:8080': {} };
  await b.cmd('connect', { id: P1 });
  assert.equal(await unseen(b), HOLE);
  const from = b.requests.length;
  b.net.proxies['31.1.0.2:8080'] = { delay: 3000 };
  b.send({ cmd: 'connect', id: P2 });
  await b.advance(20);
  assert.deepEqual([(await b.state()).connecting, b.route('https://edge.example/').directive], [P2, 'PROXY 31.1.0.2:8080']);
  await b.advance(20000);
  b.net.proxies['31.1.0.2:8080'] = {};
  assert.ok(b.requests.slice(from).some((q) => q.url.startsWith('https://www.wikipedia.org/')), 'yeni proxy sıradan bir siteyle de doğrulanır');
  assert.deepEqual([await unseen(b), b.signedIn.length], ['PROXY 31.1.0.2:8080', 0]);
});

test("K191: Chrome'da yalnızca şifre isteyen proxy ya da 407 veren bir site sayfaları kesmez", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', user: 'u', pass: 'eski' }), px({ host: '31.1.0.2' })], active: on(P2) }) });
  online(b, P2);
  b.net.on('evil.example', { status: 407, headers: { 'Proxy-Authenticate': 'NTLM' } });
  assert.deepEqual([(await visit(b, 'http://evil.example/'))[0], (await watch(b)).active.failed || null, await visit(b), b.signedIn.length], [null, null, [200, 'PROXY 31.1.0.2:8080'], 0]);
  // Önce Windows oturumu, sonra yalnızca şifre isteyen proxy: ayar yeniden açılır.
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  await b.cmd('connect', { id: P1 });
  assert.equal(await unseen(b), HOLE);
  b.net.proxies['31.1.0.1:8080'] = { auth: 'u:yeni' };
  assert.equal((await watch(b)).active.failed, 'auth');
  assert.deepEqual([await unseen(b), b.signedIn.length], ['PROXY 31.1.0.1:8080', 0]);
});

test("K191: otomatik geçiş çalışan bulamayıp Windows oturumu isteyen proxy'ye dönünce de ona hiçbir istek gitmez", async (t) => {
  for (const go of [watch, (b) => b.cmd('connect', { id: P1 })]) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch: true }) }) });
    // Adaylar bağlanır ama sıradan siteleri açmaz: her biri denenip bırakılır.
    b.net.proxies = { '31.1.0.1:8080': { signIn: 'NTLM' }, '31.1.0.2:8080': {}, '31.1.0.3:8080': {} };
    b.net.on('www.wikipedia.org', { status: 403 });
    await go(b);
    const st = await b.state();
    assert.ok(b.proxyLog.some((x) => x.active === 'PROXY 31.1.0.2:8080'), 'aday denendi');
    assert.deepEqual([st.active.id, st.active.failed, await unseen(b), b.signedIn.length], [P1, 'auth', HOLE, 0]);
    await b.close();
  }
});

test("K191: Windows oturumunu denetimin adresi dışında her istekte soran proxy, o adres açılıyor diye yeşile dönmez", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.net.proxies['31.1.0.1:8080'] = { signIn: (u) => !/^https:\/\/pxa/.test(u) && !u.includes('httpbin.org') && 'NTLM' };
  await b.cmd('connect', { id: P1 });
  for (let i = 0; i < 3; i++) {
    assert.deepEqual([(await watch(b)).active.failed, await unseen(b), b.signedIn.length], ['auth', HOLE, 0], String(i));
    if (i === 1) await b.cmd('connect', { id: P1 });
  }
  // Kapalı tutulan proxy'ye denetimin sorduğu adreslerin yalnızca HTTPS'i gider.
  assert.equal(await unseen(b, 'http://www.wikipedia.org/'), HOLE);
});

test("K191: Windows oturumunu denetim isteklerinin yalnızca birinde, geç de istese proxy sayfalara kapatılır ve kapalı kalır", async (t) => {
  const NOT = { status: 403, body: 'x' };
  for (const [what, signIn, wiki, set] of [
    ['yalnızca düz HTTP', (u) => /^http:/.test(u) && 'NTLM'],
    ['yalnızca imzalı ad', (u) => /\/\/pxa/.test(u) && 'NTLM'],
    ['IP adreslerinden biri', (u) => u.includes('ipify') && 'NTLM'],
    ['sıradan site daha önce düşer', (u) => /ipify|icanhazip/.test(u) && 'NTLM', NOT, (b) => (b.net.proxies['31.1.0.1:8080'].delay = 800)],
  ]) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
    b.net.proxies['31.1.0.1:8080'] = { signIn };
    set?.(b);
    if (wiki) b.net.on('www.wikipedia.org', wiki);
    if (/^IP|^sıradan/.test(what)) await b.cmd('connect', { id: P1 });
    for (let i = 0; i < 3; i++) {
      const st = await watch(b);
      assert.deepEqual([st.active.failed, st.active.hold, b.route('https://edge.example/').directive, b.badge.icon, b.signedIn.length], ['auth', true, HOLE, 'icons/bad16.png', 0], what + ' ' + i);
      if (i === 1) await b.cmd('connect', { id: P1 }), await b.advance(2000);
    }
    const sets = b.proxyLog.filter((x) => x.op === 'set');
    assert.ok(sets.slice(sets.findIndex((x) => x.hold)).every((x) => x.hold), what + ': bir an bile açılmaz');
    await b.close();
  }
});

test("K191: Windows oturumunu, denetim başka bir nedenle düştükten sonra isteyen proxy de kapanır ve kapalı kalır", async (t) => {
  // Doğrulama hemen düşer; isteyen yanıt ondan sonra gelir: kanıt beklenirken ya da adaylar denenirken.
  for (const [autoSwitch, go, late, up] of [[false, 'watch', 170], [false, 'watch', 600, 900], [true, 'watch', 300], [true, 'watch', 700], [true, 'connect', 170], [true, 'connect', 300]]) {
    const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { autoSwitch }) }) });
    b.net.proxies = { '31.1.0.1:8080': { signIn: (u) => u.includes('icanhazip') && 'NTLM' }, '31.1.0.2:8080': {}, '31.1.0.3:8080': {} };
    b.net.on('icanhazip.com', (q) => (q.directive === 'PROXY 31.1.0.1:8080' ? { body: 'x', delay: late } : null));
    b.net.on('www.wikipedia.org', { status: 403, body: 'x' });
    b.net.on((url) => /\/\/pxa/.test(url), { status: 502, body: 'x' });
    if (up) b.net.on((url, u) => isJudge(u), (q) => (q.directive === 'DIRECT' ? { json: { origin: REAL_IP, headers: {} }, delay: up } : null));
    for (let i = 0; i < 2; i++) {
      if (go === 'watch') await watch(b);
      else b.send({ cmd: 'connect', id: P1 }), await b.advance(60000);
      const { active } = await b.state();
      assert.deepEqual([active.id, active.failed, active.hold, b.route('https://edge.example/').directive, b.signedIn.length], [P1, 'auth', true, HOLE, 0], [autoSwitch, go, late, i].join());
    }
    await b.close();
  }
});

test("K191: sayfalar yeniden açılırken Windows oturumunu yine isteyen proxy yeşil görünmez; onu yalnızca tam doğrulama açar", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })] }) });
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  await b.cmd('connect', { id: P1 });
  b.net.proxies['31.1.0.1:8080'] = {};
  // Doğrulama geçer; açan ayar yazılırken IP sorgusu gider ve proxy oturumu ona sorar.
  let opening = false;
  b.apiDelay['proxy.settings.get'] = 3000;
  b.apiFail['proxy.settings.set'] = (v) => void (opening ||= !v.pacScript.data.includes('"hold"'));
  const r = b.send({ cmd: 'connect', id: P1 });
  assert.ok(await b.until(() => opening, MIN));
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  b.send({ cmd: 'checkIp' });
  await b.advance(20000);
  assert.equal((await r).data.error, 'auth');
  let { active } = await b.state();
  assert.deepEqual([active.failed, active.hold, b.route('https://edge.example/').directive], ['auth', true, HOLE]);
  await b.close();
  // Kayıtta kapalı ama hatasız kalmış bağlantı da tam doğrulanır.
  const c = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1, { hold: true }) }) });
  c.net.proxies['31.1.0.1:8080'] = { signIn: (u) => u.includes('ipify') && 'NTLM' };
  ({ active } = await watch(c));
  assert.deepEqual([active.failed, active.hold], ['auth', true]);
});

test("K188: Windows oturumu koruması bağlanmayı ağırlaştırmaz: yanlış şifre hemen görünür, geçici hata 5 saniye sonra yeniden denenir", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1', user: 'u', pass: 'eski' })] }) });
  b.net.proxies['31.1.0.1:8080'] = { auth: 'u:yeni' };
  b.send({ cmd: 'connect', id: P1 });
  await b.advance(150);
  assert.equal(b.local.active.failed, 'auth');
  await b.close();
  const c = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })] }) });
  c.net.proxies['31.1.0.1:8080'] = { failNext: 3 };
  assert.equal((await c.cmd('connect', { id: P1 })).error, 'connect');
  await c.advance(10000);
  assert.equal((await c.state()).active.failed || null, null);
});

test("K191: Windows oturumunu isteyen proxy'nin doğrulaması denetim kaybıyla yarıda kalırsa proxy açılmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  await b.cmd('connect', { id: P1 });
  b.net.proxies['31.1.0.1:8080'] = {};
  b.net.on('www.wikipedia.org', { body: 'x'.repeat(6000), delay: 5000 });
  b.send({ cmd: 'connect', id: P1 });
  await b.advance(1500);
  b.otherExtension(() => 'DIRECT');
  await b.advance(1000);
  assert.deepEqual([b.local.active.failed, b.local.active.hold], ['control', true]);
});

test("K191: Windows oturumunu artık istemeyen proxy, doğrulama başka nedenle geçmese de sayfalara yeniden açılır", async (t) => {
  for (const [error, set] of [['direct', (b) => (b.net.proxies['31.1.0.1:8080'] = { exit: '203.0.113.9' })], ['invalid', (b) => ((b.net.proxies['31.1.0.1:8080'] = {}), b.net.on('www.wikipedia.org', { status: 403 }))], ['connect', (b) => ((b.net.proxies['31.1.0.1:8080'] = {}), b.net.on('www.wikipedia.org', { error: 'proxy' }))]]) {
    const b = await mockBrowser(t, { local: local({ realIp: '203.0.113.9', proxies: three() }) });
    b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
    await b.cmd('connect', { id: P1 });
    assert.equal(await unseen(b), HOLE);
    set(b);
    assert.deepEqual([(await watch(b)).active.failed, await unseen(b)], [error, 'PROXY 31.1.0.1:8080']);
    await b.close();
  }
});

test("K191: Windows oturumu istediği görülen proxy, test sunucusuna ulaşılamazken de kapatılır", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: [px({ host: '31.1.0.1' })], active: on(P1) }) });
  online(b, P1);
  b.net.on('httpbin.org', { error: 'offline' });
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  const st = await watch(b);
  assert.deepEqual([st.active.failed, by(st, P1).status, count(logsOf(st), 'log.watchNetDown'), await unseen(b), b.signedIn.length], ['auth', 'alive', 0, HOLE, 0]);
});

test("K191: sayfaları kapatan ya da açan ayar yazılamazsa bağlantı yeşil görünmez, sonraki denetim yeniden yazar", async (t) => {
  for (const go of [(b) => b.cmd('connect', { id: P1 }), watch]) {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
    await b.cmd('connect', { id: P1 });
    b.net.proxies['31.1.0.1:8080'] = {};
    // Yalnızca sayfaları yeniden açan yazma başarısız olur.
    b.apiFail['proxy.settings.set'] = (v) => !v.pacScript.data.includes('"hold"') && 'Internal error.';
    await go(b);
    assert.deepEqual([(await b.state()).active.failed, (await visit(b))[0]], ['apply', null]);
    b.apiFail = {};
    assert.deepEqual([(await watch(b)).active.failed || null, (await visit(b))[0]], [null, 200]);
    await b.close();
  }
});

test("K191: kural yazılamamışken Windows oturumunu reddedip yeniden soran proxy de sayfalara kapatılır", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.apiFail['declarativeNetRequest.updateDynamicRules'] = 'Internal error.';
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM', refuses: true };
  await b.cmd('connect', { id: P1 });
  assert.deepEqual([(await b.state()).active.failed, await unseen(b)], ['auth', HOLE]);
});

test("K189: proxy ayarını bir an bırakıp geri alan bir eklentinin ardından koruma kuralı onun proxy'sinin önünde kalmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  await b.advance(1000);
  // İki değişiklik aynı anda ulaşır (çalışan o sırada uyanıyordu).
  b.proxy.other = () => 'PROXY 10.0.0.8:8080';
  b.emit('proxyChange', { levelOfControl: 'controlled_by_this_extension' });
  b.emit('proxyChange', { levelOfControl: 'controlled_by_other_extensions' });
  await b.advance(1000);
  assert.deepEqual(b.rules, []);
});

test("K188: proxy ayarı bırakılamazsa koruma da kalkmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  online(b, P1);
  await b.cmd('connect', { id: P1 });
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  b.apiFail['proxy.settings.clear'] = 'Internal error.';
  await b.cmd('setEnabled', { enabled: false }).catch(() => {});
  await visit(b);
  assert.deepEqual([b.rules.length, b.signedIn.length], [1, 0]);
});

test("K188: bırakılamayan proxy ayarı başka bir eklentiden geri gelince de koruma kalkmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  await b.advance(1000);
  b.apiFail['proxy.settings.clear'] = 'Internal error.';
  await b.cmd('setEnabled', { enabled: false });
  b.otherExtension(() => 'DIRECT');
  await b.advance(1000);
  b.otherExtension(null);
  await b.advance(1000);
  b.net.proxies['31.1.0.1:8080'] = { signIn: 'NTLM' };
  await visit(b);
  assert.deepEqual([b.rules.length, b.signedIn], [1, []]);
});

test("K188: denetim test başlarken geri gelir ve rota o anda yenilenirse ilk istekler de koruma kurulmadan gitmez", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  for (const id of [P1, P2, P3]) b.net.proxies[id.slice(7)] = { signIn: 'NTLM' };
  b.apiDelay['declarativeNetRequest.updateDynamicRules'] = 400;
  b.apiDelay['proxy.settings.get'] = 50;
  b.otherExtension(() => 'DIRECT');
  await b.advance(1000);
  const sets = () => b.proxyLog.filter((x) => x.op === 'set').length;
  b.send({ cmd: 'test', filter: 'all' });
  assert.ok(await b.until(() => sets() === 1, MIN));
  b.otherExtension(null);
  b.send({ cmd: 'saveSettings', settings: { bypass: 'ic.example' } });
  await b.advance(MIN);
  assert.deepEqual([sets() > 1, b.requests.some((q) => q.directive === 'PROXY 31.1.0.1:8080'), b.signedIn], [true, true, []]);
});

test("K189: denetim başkasındayken onun proxy'sinin Windows oturumunu istemesi, bağlı proxy'ye yazılmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
  online(b, P1);
  await b.advance(1000);
  // İlk deneme düşer; ikincisi, kanıt beklenirken denetimi alan eklentinin proxy'sinden çıkar.
  b.net.proxies['31.1.0.1:8080'] = { failNext: 1 };
  b.net.proxies['10.0.0.8:8080'] = { signIn: 'NTLM', refuses: true };
  b.net.on((url, u) => isJudge(u), (q) => (q.directive === 'DIRECT' ? { json: { origin: REAL_IP, headers: {} }, delay: 1000 } : null));
  await b.fireAlarm('watch');
  await b.advance(500);
  b.otherExtension(() => 'PROXY 10.0.0.8:8080');
  await b.advance(10000);
  assert.ok(b.signedIn.includes('10.0.0.8:8080'));
  b.otherExtension(null);
  await b.advance(10000);
  assert.deepEqual([(await b.state()).active.failed || null, b.route('https://edge.example/').directive, b.proxyLog.some((x) => x.hold)], [null, 'PROXY 31.1.0.1:8080', false]);
});

test("K189: proxy ayarı yazılamadıysa koruma kurumun proxy'sinin önünde kalmaz", async (t) => {
  const b = await mockBrowser(t, { local: local({ proxies: three() }) });
  b.proxy.system = () => 'PROXY 10.0.0.8:8080';
  b.net.proxies['10.0.0.8:8080'] = { signIn: 'Negotiate' };
  b.apiFail['proxy.settings.set'] = 'Internal error.';
  assert.equal((await b.cmd('connect', { id: P1 })).error, 'apply');
  await visit(b);
  assert.deepEqual([b.rules, b.signedIn], [[], ['10.0.0.8:8080']]);
});

// ---------------------------------------------------------------- K192: koruma kalkarken yolda olan istekler

test("K192: ProxyScout kapatılınca ya da ayarın denetimini kaybedince, yanıtı o an yolda olan kendi istekleri Windows oturumunu göndermez", async (t) => {
  const lost = (b) => b.otherExtension(() => 'PROXY 10.0.0.8:8080');
  const off = (b) => b.send({ cmd: 'setEnabled', enabled: false });
  for (const [what, start, end] of [['bağlanırken', { cmd: 'connect', id: P1 }, off], ['bağlanırken', { cmd: 'connect', id: P1 }, lost], ['sınanırken', { cmd: 'test', filter: 'all' }, lost]]) {
    const b = await mockBrowser(t, { local: local({ proxies: three() }) });
    for (const id of [P1, P2, P3]) b.net.proxies[id.slice(7)] = { signIn: 'NTLM', delay: 3000 };
    b.send(start);
    await b.advance(1500);
    const sent = b.requests.filter((q) => /31\.1\.0/.test(q.directive)).length;
    end(b);
    await b.advance(10000);
    assert.deepEqual([sent > 0, b.rules, b.signedIn], [true, [], []], what);
    // Yarıda kesilen istek proxy hakkında bir sonuç değildir.
    assert.deepEqual((await b.state()).proxies.map((p) => p.status), ['alive', 'alive', 'alive'], what);
    await b.close();
  }
  // Site testinin istekleri de: proxy yalnızca denenen siteye giderken ister.
  const b = await mockBrowser(t, { local: siteLocal() });
  online(b, P1, P2);
  for (const id of [P1, P2]) b.net.proxies[id.slice(7)] = { signIn: (u) => u.startsWith(YT) && 'NTLM' };
  b.net.on('www.youtube.com', { body: 'ok', delay: 3000 });
  b.send({ cmd: 'test', filter: 'all' });
  assert.ok(await b.until(() => b.requests.some((q) => q.url.startsWith(YT)), MIN));
  lost(b);
  await b.advance(10000);
  assert.deepEqual([b.rules, b.signedIn], [[], []]);
  await b.close();
  // Denetim dışındaki istekler (IP sorgusu) ve kapatma sürerken, ayar henüz bırakılmadan çıkanlar da.
  for (const late of [false, true, 'başka komut']) {
    const c = await mockBrowser(t, { local: local({ proxies: three(), active: on(P1) }) });
    online(c, P1);
    await c.advance(1000);
    for (const h of ['api.ipify.org', 'icanhazip.com', 'httpbin.org']) c.net.on(h, { status: 500, body: 'x', delay: late ? 100 : 0 });
    c.net.proxies['31.1.0.1:8080'] = { signIn: (u) => u.includes(late ? '//pxa' : 'ifconfig.me') && 'NTLM' };
    c.net.on(late ? 'cloudflareaccess.com' : 'ifconfig.me', { body: 'x', delay: 3000 });
    c.apiDelay['proxy.settings.clear'] = 300;
    c.send(late ? { cmd: 'connect', id: P1 } : { cmd: 'checkIp' });
    await c.advance(late ? 60 : 1500);
    off(c);
    if (late === 'başka komut') await c.advance(5), c.send({ cmd: 'delete', ids: [P3] });
    await c.advance(10000);
    assert.ok(c.requests.some((q) => q.url.includes(late ? '//pxa' : 'ifconfig.me') && q.directive === 'PROXY 31.1.0.1:8080'), String(late));
    assert.deepEqual([c.rules, c.signedIn], [[], []], String(late));
    await c.close();
  }
});
