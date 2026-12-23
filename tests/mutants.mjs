// Mutasyon denetimi: her düzeltme bir kopyada tek tek geri alınır, onu koruyan test kırılmalıdır (bkz. docs/SECURITY.md).
import { readFileSync, writeFileSync, cpSync, rmSync, mkdtempSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BG = 'extension/background.js';
const PAC = 'extension/lib/pac.js';
const PARSE = 'extension/lib/parse.js';
const SYNC = 'extension/lib/sync.js';
const DRIVE = 'extension/lib/drive.js';
const THROTTLE = 'extension/lib/throttle.js';
const PLATFORM = 'extension/lib/platform.js';
const SETTINGS = 'extension/lib/settings.js';
const UI = 'extension/lib/ui.js';
const MANIFEST = 'extension/manifest.json';
const RELEASE = '.github/workflows/release.yml';
const PUBLISH = 'tools/publish.mjs';
const T_LOGIC = 'tests/logic.test.mjs';
const T_BG = 'tests/background.test.mjs';
const T_BGS = 'tests/background-sync.test.mjs';
const T_WORLD = 'tests/sync-world.test.mjs';
const T_PAC = 'tests/pac.test.mjs';
const T_PARSE = 'tests/parse.test.mjs';
const T_SYNC = 'tests/sync.test.mjs';
const T_SET = 'tests/settings.test.mjs';
const T_I18N = 'tests/i18n.test.mjs';
const T_MAN = 'tests/manifest.test.mjs';
const T_SEC = 'tests/security.test.mjs';

const VALID = "return !!key && t > s && t <= s + 600 && pxMac(key, text, mac.length) === mac;";
const VIA = "return pxHostOk(host) && +port > 0 && +port < 65536 ? kind + ' ' + host + ':' + port : 'PROXY 0.0.0.0:9';";
const TAB = "tab: { ...cfg, hostMap: {}, direct: [], token: '' }";
const KEEP = 'const keepProxy = (p) => !!(p.mine || p.fav) || isPublicIPv4(p.host);';
const CREDS = 'creds: !!S.settings.syncCreds && (await credsSyncAllowed()),';
const NEG = 'if (badAt > okAt && Date.now() - badAt < 10000) return false;';
const UP = 'else if (r.unsure || !(await net.up(wasAlive ? Date.now() : t0))) {';
const MANUAL = 'if (!/^\\d{1,5}$/.test(port) || !validPort(port) || !validProxyHost(host)) continue;';

// [ad, dosya, aranan metin (dosyada tam bir kez geçmeli), yerine yazılan, test dosyası, kırılması beklenen testin adının başı]
export const MUTANTS = [
  ['K1-local-ipv6', PAC, "if (host.indexOf('.') === -1 && host.indexOf(':') === -1) return true;", "if (host.indexOf('.') === -1) return true;", T_PAC, 'K1'],
  ['K1-cidr-host', PAC, '      if (ip === -1) continue;\n', '', T_PAC, 'K1'],

  ['K2-mac', PAC, VALID, 'return !!key && t > s && t <= s + 600;', T_PAC, 'K2'],
  ['K2-expiry', PAC, VALID, 'return !!key && pxMac(key, text, mac.length) === mac;', T_PAC, 'K2'],
  ['K2-future', PAC, VALID, 'return !!key && t > s && pxMac(key, text, mac.length) === mac;', T_PAC, 'K2'],
  ['K2-empty-key', PAC, VALID, 'return t > s && t <= s + 600 && pxMac(key, text, mac.length) === mac;', T_PAC, 'K2'],
  ['K2-last-pxc', PAC, "i = url.lastIndexOf('__pxc=');", "i = url.indexOf('__pxc=');", T_PAC, 'K2'],
  ['K2-last-pxd', PAC, "i = url.lastIndexOf('__pxd=');", "i = url.indexOf('__pxd=');", T_PAC, 'K2'],
  ['K2-ff-tab-key', BG, TAB, 'tab: { ...cfg, hostMap: {}, direct: [] }', T_BG, 'K2/K35'],

  ['K4-mandatory', BG, 'mandatory: !!act }', 'mandatory: false }', T_BG, 'K4'],
  ['K4-apply-control', BG, 'return { ok: !error && !(want && lostControl(S.control)), control: S.control, error };', 'return { ok: !error, control: S.control, error };', T_BG, 'K4'],
  ['K4-connect-apply', BG, "    if (!ap.ok) {\n      const error = ap.error ? 'apply' : 'control';", "    if (false) {\n      const error = ap.error ? 'apply' : 'control';", T_BG, 'K4'],
  ['K4-blackhole', PAC, 'pxHostOk(m[1]) ? d : BLACKHOLE;', "pxHostOk(m[1]) ? d : 'DIRECT';", T_PAC, 'K4'],
  ['K4-wildcard-only', PAC, "  if (!/[a-z0-9]/.test(x) && x !== typed) return '';\n", '', T_PAC, 'K4'],
  ['K4-own-property', PAC, 'if (Object.prototype.hasOwnProperty.call(cfg.hostMap, host)) return cfg.hostMap[host];', 'if (cfg.hostMap[host]) return cfg.hostMap[host];', T_PAC, 'K4'],

  ['K5-unknown', BG, '  if (!p) return {};\n  if (!p.user) return { cancel: true };', '  if (!p || !p.user) return { cancel: true };', T_BG, 'K5'],
  ['K5-once', BG, '  if (n > 1) return { cancel: true };\n', '', T_BG, 'K5'],
  ['K5-ready', BG, 'const authAnswer = (d) => ready.then(() => proxyAuth(d)).catch(() => ({}));', 'const authAnswer = async (d) => proxyAuth(d);', T_BG, 'K5'],
  ['K5-init-failed', BG, 'ready.then(() => proxyAuth(d)).catch(() => ({}))', 'ready.then(() => proxyAuth(d)).catch(() => ({ cancel: true }))', T_BG, 'K5'],

  ['K6-check-ip', BG, 'return { ip, ms, realIp, countryCode, country: str(g.country), city: str(g.city), only: only.length };', 'return { ip, ms, realIp, ...g, only: only.length };', T_BG, 'K6'],
  ['K6-esc', UI, "replace(/[&<>\"']/g,", 'replace(/[&"\']/g,', T_I18N, 'esc()'],
  ['K6-page-policy', MANIFEST, "\"extension_pages\": \"script-src 'self';", "\"extension_pages\": \"script-src 'self' 'unsafe-eval';", T_MAN, 'K6: sayfa politikası'],
  ['K6-page-messages', MANIFEST, '  "host_permissions": [', '  "externally_connectable": { "matches": ["<all_urls>"] },\n  "host_permissions": [', T_MAN, 'İzin listeleri'],
  ['K7-geo-type', BG, "if (typeof g.countryCode !== 'string' || !/^[A-Z]{2}$/.test(g.countryCode)) return;", "if (!/^[A-Z]{2}$/.test(g.countryCode || '')) return;", T_BG, 'K7'],
  ['K7-init-records', BG, "if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.type !== 'string' || typeof p.host !== 'string') {", "if (!p || typeof p !== 'object') {", T_BG, 'K7'],
  ['K7-init-step', BG, "      log('err', 'log.jobError', { label: 'init', err: errParam(e) });\n    }\n  };", '      throw e;\n    }\n  };', T_BG, 'K7'],

  ['K8-list-cap', BG, "        if (S.proxies.size >= MAX_PROXIES) {\n          if (!full) (full = true), log('warn', 'log.listFull', { max: MAX_PROXIES });\n          continue;\n        }\n", '', T_BG, 'K8'],
  ['K8-cut-line', BG, "const text = truncated ? body.slice(0, body.lastIndexOf('\\n') + 1) : body;", 'const text = body;', T_BG, 'K8'],
  ["K8-body-max", BG, "max: LIST_MAX, redirect, group }", "max: Infinity, redirect, group }", T_BG, "K8"],
  ['K9-decode', PARSE, '  try {\n    return decodeURIComponent(s);\n  } catch {\n    return s;\n  }', '  return decodeURIComponent(s);', T_PARSE, 'kullanıcı adı ve şifredeki bozuk'],

  ['K10-save-settings', BG, 'S.settings = sanitizeSettings({ ...prev, ...settings });', 'S.settings = { ...prev, ...settings };', T_BG, 'K10'],
  ['K10-heal-stamps', BG, 'const h = clampLocalStamps(local);', 'const h = { ids: [], meta: false };', T_BG, 'K10'],
  ['K10-judge-http', SETTINGS, "v.length <= 500 && /^http:\\/\\//i.test(v) && parses(v)", 'v.length <= 500 && parses(v)', T_SET, 'test adresi'],
  ['K10-local-only', SETTINGS, "['driveClientId', 'webrtcProtect', 'syncCreds', 'syncChrome']", "['driveClientId', 'webrtcProtect', 'syncCreds']", T_SYNC, 'cihazda kalan ayarlar'],

  ['K12-ensure', BG, 'if (a?.periodInMinutes !== periodInMinutes || stuck) await chrome.alarms.create(', 'await chrome.alarms.create(', T_BG, 'K12'],
  ['K12-stuck', BG, 'const stuck = a?.scheduledTime > Date.now() + (periodInMinutes + 1) * 60000;', 'const stuck = false;', T_BG, 'K12'],
  ['K12-startup-pull', BG, 'ready.then(() => pullDue(14) && syncPullAll()).catch(() => {});', 'ready.then(() => syncPullAll()).catch(() => {});', T_BG, 'K12'],
  ['K12-last-check', BG, '  const st = S.sync.chrome;\n  st.lastCheck = Date.now(); // deneme anı: başarısız yoklama da her uyanışta yinelenmesin\n', '  const st = S.sync.chrome;\n', T_BG, 'K12'],

  ['K13-same', BG, 'const same = () => seq === connectSeq && S.active.enabled && S.active.id === cur.id;', 'const same = () => true;', T_BG, 'K13'],
  ['K14-retry', BG, "if (r.ok || p.status !== 'alive' || !/^(connect|timeout|http:5\\d\\d)$/.test(r.error) || job?.cancelled) return r;", 'if (true) return r;', T_BG, 'K14'],
  ['K14-retry-5xx', BG, '!/^(connect|timeout|http:5\\d\\d)$/.test(r.error)', '!/^(connect|timeout)$/.test(r.error)', T_BG, 'K14'],
  ['K14-unsure', BG, UP, 'else if (false) {', T_BG, 'K14'],
  ['K14-evidence-after-failure', BG, UP, 'else if (r.unsure || !(await net.up(t0))) {', T_BG, 'K14'],
  ['K14-evidence-window', BG, 'if (okAt > since) return true;', 'if (Date.now() - okAt < 5000) return true;', T_BG, 'K14'],
  ['K14-verdict-lifted', BG, NEG, 'if (Date.now() - badAt < 10000) return false;', T_BG, 'K14'],
  ['K14-verdict-kept', BG, NEG, '', T_BG, 'K14'],
  ["K14-unsure-max", BG, "if (++run >= UNSURE_MAX) abortJob(job, r.error === 'held' ? why : 'log.judgeLost', { judge, n: unsure });", "", T_BG, "K14"],
  ['K14-unsure-https', BG, ' && !(await net.up(wasOk ? Date.now() : t0))) {', ' && false) {', T_BG, 'K14'],
  ['K14-unsure-sites', BG, 'if (Object.values(sites).every((x) => !x.ok) && !(await net.up(Date.now()))) {', 'if (false) {', T_BG, 'K14'],

  ['K15-delete', BG, 'return removeIds(ids.filter((id) => id !== keep));', 'return removeIds(ids);', T_BG, 'K15'],
  ['K15-purge', BG, "p.status === 'dead' && !(S.active.enabled && S.active.id === p.id)", "p.status === 'dead'", T_BG, 'K15'],
  ['K16-verify-control', BG, "    if (!heldSince(epoch)) r = { ok: false, error: 'control' };\n", '', T_BG, 'K16'],
  ["K16-mark-lost", BG, "    S.active = { ...S.active, failed: 'control' };\n    trySave('active');\n    log('err', 'log.controlLost');\n    flush();\n  });", "  });", T_BG, "K16"],
  ['K16-lost-kinds', BG, "return c === 'controlled_by_other_extensions' || c === 'not_controllable';", "return c !== 'controllable_by_this_extension' && c !== 'controlled_by_this_extension';", T_BG, 'K16'],
  ['K16-regain', BG, "if (inControl()) return void (S.active.failed === 'control' && watchActive());", "if (inControl()) { if (S.active.failed === 'control') { S.active = { ...S.active, failed: null }; trySave('active'); flush(); } return; }", T_BG, 'K16'],
  ['K17-stop-https', BG, '  } else if (!S.settings.sslTest) {', '  } else {', T_BG, 'K17'],
  ['K18-rank', BG, '(a, b) => (rank[a.anon] ?? 3) - (rank[b.anon] ?? 3) || (a.sslMs ?? 1e9) - (b.sslMs ?? 1e9) || a.latency - b.latency,', '(a, b) => rank[a.anon] - rank[b.anon] || (a.sslMs ?? 1e9) - (b.sslMs ?? 1e9) || a.latency - b.latency,', T_BG, 'K18'],
  ['K19-map-host', BG, 'us.map((u) => [siteHostname(u), directiveFor(p)])', 'us.map((u) => [siteHost(u), directiveFor(p)])', T_BG, 'K19'],
  ['K19-skip-open', BG, 'skip = urls.filter((u) => open.has(siteHostname(u)));', 'skip = [];', T_BG, 'K19'],
  ['K19-ff-own-origin', BG, "const own = d.tabId === -1 && String(d.originUrl || d.documentUrl || '').startsWith(OWN);", 'const own = d.tabId === -1;', T_BG, 'K19'],
  ['K19-ff-tab-map', BG, TAB, "tab: { ...cfg, direct: [], token: '' }", T_BG, 'K19'],
  ['K20-no-pac', BG, 'ctrls: new Set(), noPac: true };', 'ctrls: new Set(), noPac: false };', T_BG, 'K20'],

  ['K25-creds', BG, CREDS, 'creds: true,', T_BG, 'K25'],
  ['K25-creds-firefox', BG, CREDS, 'creds: !!S.settings.syncCreds,', T_BG, 'K25'],
  ['K25-clear-copy', BG, '    if (prev.syncChrome && !S.settings.syncChrome) {', '    if (false) {', T_BG, 'K25'],
  ['K25-default', BG, 'stored.syncCreds = !!(sy.chrome?.lastPush || sy.drive?.lastPush);', 'stored.syncCreds = true;', T_BG, 'K25'],

  ['K31-exit-ip', BG, '  if (!m) return (text.match(IPV4) || []).pop();\n  return isIp(m[1].trim()) ? m[1].trim() : undefined;', '  return (text.match(IPV4) || []).pop();', T_BG, 'K31'],
  ['K31-error-kind', BG, 'const errs = e.errors || [e];', 'const errs = e.errors || [];', T_BG, 'K31'],

  ['K32-public-only', PARSE, 'if (!isPublicIPv4(host) || !validPort(port)) continue;', 'if (!validPort(port)) continue;', T_PARSE, 'herkese açık liste: yerel'],
  ['K32-leading-zero', PARSE, '/^(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})$/', '/^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/', T_PARSE, 'herkese açık liste: yerel'],
  ['K32-manual-port', PARSE, MANUAL, 'if (!validPort(port) || !validProxyHost(host)) continue;', T_PARSE, 'elle içe aktarma: port'],
  ['K32-manual-host', PARSE, MANUAL, 'if (!/^\\d{1,5}$/.test(port) || !validPort(port)) continue;', T_PARSE, 'elle içe aktarma: adres'],

  ['K33-same-check', BG, 'const r = bad ? await verifyRoute() : await checkTwice(p, null, up);', 'const r = await checkTwice(p, null, up);', T_BG, 'K33'],
  ['K33-debounce', BG, 'errDebounce || watching || Date.now() - watchEnded < 60000) return;', 'errDebounce) return;', T_BG, 'K33'],
  ['K33-witness-delay', BG, 'const timer = setTimeout(askWitnesses, 1500);', 'const timer = setTimeout(askWitnesses, 0);', T_BG, 'K33'],

  ["K35-direct", BG, "  if (mineHosts.size && S.active.enabled) ruleFailed = !!(await applyProxy(undefined, [...mineHosts])).error;\n  else if (mineHosts.size) directHosts = [...mineHosts];", "", T_BG, "K35"],
  ['K35-remember', BG, '  else if (mineHosts.size) directHosts = [...mineHosts];', '', T_BG, 'K35'],
  ['K35-window', BG, '    if (S.active.enabled) await applyProxy(undefined, []);\n    else directHosts = [];', '    void 0;', T_BG, 'K35'],
  ['K35-redirect', BG, "const redirect = s.mine && S.active.enabled ? 'manual' : 'follow';", "const redirect = 'follow';", T_BG, 'K35'],
  ['K35-ff-tab-direct', BG, TAB, "tab: { ...cfg, hostMap: {}, token: '' }", T_BG, 'K2/K35'],
  ['K36-null', BG, '        return [info, null];', '        return info;', T_BG, 'K36'],
  ['K36-blackhole', BG, "return S.active.enabled ? [toProxyInfo('PROXY 0.0.0.0:9'), null] : { type: 'direct' };", "return { type: 'direct' };", T_BG, 'K36'],
  ['K37-token', RELEASE, 'permissions:\n  contents: read\n', 'permissions:\n  contents: write\n', T_MAN, 'K37: iş akışları: belirteç'],
  ['K37-branch', RELEASE, "if: ${{ github.ref == 'refs/heads/main' && !inputs.check_only }}", 'if: ${{ !inputs.check_only }}', T_MAN, 'K37: iş akışları: yayın işleri'],
  ['K38-state', PUBLISH, "state = String(last.lastAsyncUploadState || '');", "state = String(last.uploadState || '');", T_MAN, 'K38'],
  ['K38-unknown', PUBLISH, 'if (!/^SUCCE/i.test(state) || up.itemError?.length)', 'if (/FAIL/i.test(state) || up.itemError?.length)', T_MAN, 'K38'],
  ["K40-own-requests", BG, "  job?.ctrls.add(ctrl);\n  group?.add(ctrl);\n", "  (job || S.job)?.ctrls.add(ctrl);\n  group?.add(ctrl);\n", T_BG, "K40"],

  ['K43-key', BG, "S.token = typeof d.markKey === 'string' && /^[0-9a-f]{32}$/.test(d.markKey) ? d.markKey : randomHex(16);", 'S.token = d.markKey || d.token || randomHex(16);', T_BG, 'K43'],
  ['K43-remove', BG, "if ('token' in d) await step(() => chrome.storage.local.remove('token'));", '', T_BG, 'K43'],
  ['K44-purge', BG, KEEP, 'const keepProxy = () => true;', T_BG, 'K44'],
  ['K44-purge-own', BG, KEEP, 'const keepProxy = (p) => isPublicIPv4(p.host);', T_BG, 'K44'],
  ['K44-purge-active', BG, 'if (!keepProxy(p) && !(S.active.enabled && S.active.id === p.id)) {', 'if (!keepProxy(p)) {', T_BG, 'K44'],
  ['K44-directive-host', PAC, ' && /^[A-Za-z0-9]/.test(m[1]) && pxHostOk(m[1]) ? d : BLACKHOLE;', ' && /^[A-Za-z0-9]/.test(m[1]) ? d : BLACKHOLE;', T_PAC, 'K44'],
  ['K44-via-host', PAC, VIA, "return +port > 0 && +port < 65536 ? kind + ' ' + host + ':' + port : 'PROXY 0.0.0.0:9';", T_PAC, 'K44'],
  ['K44-via-port', PAC, VIA, "return pxHostOk(host) ? kind + ' ' + host + ':' + port : 'PROXY 0.0.0.0:9';", T_PAC, 'K44'],
  ['K44-hex-label', PAC, 'if (!/^(?:[0-9]+|0[xX][0-9a-fA-F]*)$/.test(a[a.length - 1])) return true;', 'if (!/^[0-9]+$/.test(a[a.length - 1])) return true;', T_PAC, 'K44'],
  ['K44-manual-hex', PARSE, '(?:\\d+|0x[0-9a-f]*)$/.test(h)', '(?:\\d+)$/.test(h)', T_PARSE, 'elle içe aktarma: adres'],
  ['K44-sync-host', SYNC, '!validProxyHost(host.toLowerCase())', '!/^[a-z0-9.-]{1,253}$/i.test(host)', T_SYNC, 'K44'],
  ['K44-sync-public', SYNC, '  if (!(fl & 3) && !isPublicIPv4(host)) return null;\n', '', T_SYNC, 'K44'],

  ['K45-watch', BG, '  watching = true;\n  const awake = keepAwake();', '  watching = true;\n  const awake = () => {};', T_BG, 'K45'],
  ["K45-sync", BG, "  let err = null;\n  const awake = keepAwake();", "  let err = null;\n  const awake = () => {};", T_BG, "K45"],
  ['K46-witnesses', BG, 'const up = () => judgeAnswers(pickBest(tried));', 'const up = () => judgeReachable();', T_BG, 'K46'],
  ['K47-verify', BG, '    let r = await verifyRoute();\n', '    let r = watching ? { ok: true, ms: 1 } : await verifyRoute();\n', T_BG, 'K47'],
  ['K47-restore', BG, 'if (cur !== p && same() && S.proxies.has(p.id)) {', 'if (false) {', T_BG, 'K47'],
  ['K49-import', BG, "} else if (S.proxies.size >= MAX_PROXIES) {\n        if (!full) (full = true), log('warn', 'log.listFull', { max: MAX_PROXIES });\n        continue;\n      } else {", '} else {', T_BG, 'K49'],
  ['K49-merge', BG, 'mergeSnapshot(local, snap, { maxProxies: MAX_PROXIES })', 'mergeSnapshot(local, snap)', T_BG, 'K49'],
  ['K49-merge-lib', SYNC, ')) || local.proxies.size >= (opts?.maxProxies ?? Infinity)) continue;\n', '))) continue;\n', T_SYNC, 'K49'],
  ['K50-chain', BG, '  const run = syncChain.then(fn);', '  const run = Promise.resolve().then(fn);', T_BG, 'K50'],
  ["K50-settings-first", BG, "    const [err] = await Promise.all([trySave('settings', 'sync'), applyProxy()]);\n", "    await chainSync(async () => {});\n    const [err] = await Promise.all([trySave('settings', 'sync'), applyProxy()]);\n", T_BG, "K50"],
  ["K50-queued-pull", BG, "  chainSync(() => doSync('pull', 'chrome'));", "  doSync('pull', 'chrome');", T_BG, "K50"],
  ['K51-stop-real-ip', BG, "  if (jobOff(job)) throw new DOMException('cancelled', 'AbortError');\n", '', T_BG, 'K51'],
  ['K51-stop-judge', BG, '  if (job.cancelled || lostMidJob(job)) return;\n  if (!direct) log(', '  if (lostMidJob(job)) return;\n  if (!direct) log(', T_BG, 'K51'],
  ['K51-lost-control', BG, 'function lostMidJob(job) {\n  if (heldSince(job.epoch)) return false;', 'function lostMidJob(job) {\n  return false;', T_BG, 'K51'],
  ['K51-site-map', BG, "    if (!ap.ok) abortJob(job, ap.error ? null : 'log.applyFail', { err: '@err.control' });\n    return ap.ok;", '    return true;', T_BG, 'K51'],
  ['K52-retry', BG, 'if (i === 4) throw e;', 'throw e;', T_BG, 'K52'],
  ['K53-mine-flag', SYNC, 'custom: true, enabled: !!s.enabled, mine: !!s.mine });', 'custom: true, enabled: !!s.enabled });\n  if (s.mine) out.mine = true;', T_SYNC, 'K53'],
  ['K54-judge-own-answer', BG, "return !!c.ok || c.error === 'direct';", 'return res.ok;', T_BG, 'K54'],
  ['K54-real-ip-json', BG, "      const j = res.ok ? JSON.parse(text) : null;\n      const m = String((j && (j.origin ?? j.query)) || '').match(IPV4);", '      const m = text.match(IPV4);', T_BG, 'K54: giriş sayfası gösteren ağda (her isteğe 200)'],
  ['K55-refuse', BG, "  if (jobOff(job)) throw new DOMException('cancelled', 'AbortError');\n", '', T_BG, 'K55'],
  ['K55-ended', BG, "      j.ended = true;\n", '', T_BG, 'K55: iş bittikten'],
  ["K55-leftover", BG, "      for (const c of j.ctrls) c.abort();\n      for (const p of S.proxies.values())", "      for (const p of S.proxies.values())", T_BG, "K55: iş bittikten"],
  ['K55-throttle', BG, 'await pause(Math.max(0, askAt + 1000 - Date.now()), job);', 'await sleep(Math.max(0, askAt + 1000 - Date.now()));', T_BG, 'K55: yoklamalar arasındaki'],
  ['K55-grace', BG, 'const grace = pause(2000, job);', 'const grace = sleep(2000);', T_BG, 'K55'],
  ['K55-geo-pause', BG, 'if (i + 100 < need.length) await pause(4200, job);', 'if (i + 100 < need.length) await sleep(4200);', T_BG, 'K55: konum aşamasında'],
  ['K55-geo-warn', BG, "if (!job.cancelled) log('warn', 'log.geoFail'", "log('warn', 'log.geoFail'", T_BG, 'K55: konum aşamasında'],
  ['K56-count-losses', BG, "    if (lostControl(d?.levelOfControl)) controlEpoch++;\n", '', T_BG, 'K56: ikinci deneme'],
  ['K56-held-since', BG, 'const heldSince = (epoch) => inControl() && controlEpoch === epoch;', 'const heldSince = () => inControl();', T_BG, 'K56: ikinci deneme'],
  ['K56-before-checks', BG, "  if (job.cancelled || lostMidJob(job)) return;\n  if (!direct) log(", "  if (job.cancelled) return;\n  if (!direct) log(", T_BG, 'K56: denetim iş sürerken'],
  ['K56-real-ip', BG, 'if (m && heldSince(epoch)) return m[0];', 'if (m) return m[0];', T_BG, 'K56: denetim başkasındayken'],
  ['K57-watch-control', BG, "    if (!heldSince(epoch)) return void setFailed('control');\n", '', T_BG, 'K57'],
  ["K57-reverify", BG, "    if (controlEpoch !== epoch || seq !== connectSeq) recheckRoute();\n", "", T_BG, "K57: denetim kontrol sırasında"],
  ['K57-connect-geo', BG, "    let geo = null;\n    if (r.ok && heldSince(epoch) && (!p.country || p.city === undefined)) {\n      geo = await geoOne(r.ip);\n      if (gone()) return { ...r, superseded: true };\n    }\n    // Bu sırada denetim bir an bile kaybedildiyse sonuç bu proxy'ye ait değildir.\n    if (!heldSince(epoch)) r = { ok: false, error: 'control' };\n", "    let geo = null;\n    if (!heldSince(epoch)) r = { ok: false, error: 'control' };\n    if (r.ok && (!p.country || p.city === undefined)) {\n      geo = await geoOne(r.ip);\n      if (gone()) return { ...r, superseded: true };\n    }\n", T_BG, 'K57: bağlanma'],
  ['K58-retry-after-evidence', BG, "  if (!(await up(Date.now()))) return { ...r, unsure: true };\n", '', T_BG, 'K58: yeniden test'],
  ['K58-candidate', BG, 'const noNet = !rc.ok && (rc.unsure || !(await up()));', 'const noNet = false;', T_BG, 'K58: geçiş adayının denemesi'],
  ['K58-candidate-verify', BG, "      else if (!(await up())) stop = 'net';\n", '', T_BG, 'K58: geçiş adayları'],
  ['K58-https-retry', BG, "    if (wasOk && soft(r) && !job.cancelled && (await net.up(Date.now())) && !job.cancelled) r = await httpsCheck(p, job);\n", '', T_BG, 'K58: HTTPS aşamasında'],
  ['K59-https', BG, "      if (++run >= UNSURE_MAX) abortJob(job, 'log.judgeLost', { judge: judgeName() });\n", '', T_BG, 'K59: HTTPS aşamasında'],
  ['K59-sites', BG, "        if (!job.cancelled && ++run >= SITE_UNSURE_MAX) abortJob(job, 'log.judgeLost', { judge: judgeName() });\n", '', T_BG, 'K59: site aşamasında'],
  ['K60-queue-flag', BG, 'mineQueue.set(id, user || !!mineQueue.get(id))', 'mineQueue.set(id, true)', T_BG, 'K60'],
  ['K61-keep-stats', BG, "    if (st.tried < st.feeds) continue;\n", '', T_BG, 'K61'],
  ['K61-stop-no-failure', BG, "      if (job.cancelled) return; // durdurulan indirme hata sayılmaz\n", '', T_BG, 'K61'],
  ["K62-connect-revert", BG, "        S.connecting = null;\n        S.active = inList({ ...before, autoSwitch: S.active.autoSwitch });\n        await commitActive();\n", "", T_BG, "K62: bağlanırken"],
  ["K62-disable-route", BG, "  const [err] = await Promise.all([trySave('active'), applyProxy()]);\n  return err;", "  await save('active');\n  await applyProxy();\n  return null;", T_BG, "K62: kapatma"],
  ["K62-save-again", BG, "    for (const k of keys) unsaved.add(k);\n", "", T_BG, "K62: kapatma"],
  ['K63-watch', BG, "      if (!S.proxies.has(c.id)) continue;\n", '', T_BG, 'K63: geçiş adayı'],
  ['K63-connect', BG, "      if (!S.proxies.has(c.id)) continue; // önceki aday denenirken silinmiş\n", '', T_BG, 'K63: Bağlan komutunun'],
  ["K64-pending", BG, "S.connecting && !S.active.failed ? { ...S.active, failed: 'pending' } : S.active", "S.active", T_BG, "K64"],
  ["K64-reverify", BG, "ready.then(recheckRoute).catch(() => {});\n", "", T_BG, "K64: bağlantı doğrulanırken"],
  ['K64-wait-icon', BG, "  if (S.active.failed === 'pending') return 'wait'; // açılışta yeniden doğrulanıyor\n", '', T_BG, 'K64: bağlantı doğrulanırken'],
  ['K65-tooltip', BG, "const why = state === 'bad' && SETTING_ERRORS.includes(S.active.failed) ? t('title.setting', { err: t('err.' + S.active.failed) }) : null;", 'const why = null;', T_BG, 'K65'],
  ["K66-flags", SYNC, "const bits = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);", "const bits = num;", T_SYNC, "K66"],
  ["K66-negative", SYNC, "const bits = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);", "const bits = (v) => (Number.isInteger(v) ? v : 0);", T_SYNC, "K66"],
  ["K66-fraction", SYNC, "const bits = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);", "const bits = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);", T_SYNC, "K66"],
  ["K67-chrome-unreadable", BG, "  try {\n    snap = await unpackFromChromeSync(all);\n  } catch {\n    return unreadableCopy('chrome', BROWSER_SYNC, snapshotId(meta) || 'meta', pushing);\n  }\n", "  snap = await unpackFromChromeSync(all);\n", T_BGS, "K67: hesaptaki"],
  ["K67-chrome-not-object", SYNC, "  if (!isSnapshot(snap)) throw new Error('not a snapshot');\n", "", T_BGS, "K67: hesaptaki"],
  ["K67-drive-unreadable", BG, "    if (!e.unreadable) throw e;\n", "    throw e;\n", T_BGS, "K67: Drive'daki"],
  ["K67-drive-file-id", DRIVE, "Object.assign(e, { unreadable: true, fileId: f.id, modifiedTime: f.modifiedTime });", "Object.assign(e, { unreadable: true });", T_BGS, "K67: Drive'daki"],
  ["K67-drive-too-large", DRIVE, "throw Object.assign(new Error('e.driveTooLarge'), { unreadable: true });", "throw new Error('e.driveTooLarge');", T_BGS, "K67: Drive'daki"],
  ["K67-drive-json", DRIVE, "if (e instanceof SyntaxError || e.unreadable)", "if (e.unreadable)", T_BGS, "K67: Drive'daki"],
  ["K67-heal", BG, "  if (!pushing && Date.now() - (st.healAt || 0) > HEAL_GAP) (st.healAt = Date.now()), scheduleSyncPush(key);\n", "", T_BGS, "K67: başka cihazdan okunamayan"],
  ["K67-heal-once", BG, "  if (!pushing && Date.now() - (st.healAt || 0) > HEAL_GAP) (st.healAt = Date.now()), scheduleSyncPush(key);\n", "  if (!pushing) scheduleSyncPush(key);\n", T_BGS, "K67: başka cihazdan okunamayan"],
  ["K67-log-once", BG, "  if (st.bad !== id) log('warn', 'log.syncUnreadable', { target });\n", "  log('warn', 'log.syncUnreadable', { target });\n", T_BGS, "K67: başka cihazdan okunamayan"],
  ["K68-identity", BG, "const wasSeen = (st, o) => (Array.isArray(st.seen) ? st.seen.includes(snapshotId(o)) : o.ts === st.seenTs);", "const wasSeen = (st, o) => o.ts <= (st.seenTs || 0);", T_BGS, "K68: başka cihazın hiç alınmamış"],
  ["K68-legacy", BG, "st.seen.includes(snapshotId(o)) : o.ts === st.seenTs);", "st.seen.includes(snapshotId(o)) : o.ts <= (st.seenTs || 0));", T_BGS, "K68: eski sürümün kaydıyla"],
  ["K68-legacy-seen", BG, "st.seen.includes(snapshotId(o)) : o.ts === st.seenTs);", "st.seen.includes(snapshotId(o)) : false);", T_BGS, "K68: eski sürümün kaydıyla"],
  ["K68-mark-seen", BG, "  Object.assign(st, { seen: seenWith(st, id), seenTs: snap.ts, lastPull: Date.now(), bad: null });", "  Object.assign(st, { seenTs: snap.ts, lastPull: Date.now(), bad: null });", T_BGS, "K68: başka cihazın hiç alınmamış"],
  ["K68-drive", BG, "  if (snap.device === S.deviceId || wasSeen(st, snap)) return false;", "  if (snap.device === S.deviceId || snap.ts <= (st.seenTs || 0)) return false;", T_BGS, "K68: Google Drive'daki"],
  ["K69-repush", BG, "const again = !pushing && (behind || (sharing", "const again = !pushing && ((sharing", T_BGS, "K69"],
  ["K69-sent", BG, "seenTs: ts, sent: ts, seen: seenWith(S.sync.chrome)", "seenTs: ts, seen: seenWith(S.sync.chrome)", T_BGS, "K69"],
  ["K69-send-acks", BG, "  srcDel: S.srcDel,\n  acks: S.acks,\n", "  srcDel: S.srcDel,\n", T_BGS, "K69"],
  ["K69-keep-acks", BG, "srcDel: local.srcDel, acks: local.acks });", "srcDel: local.srcDel });", T_BGS, "K69"],
  ["K69-acks-merge", SYNC, "  put(snap.device, snap.ts);\n", "", T_SYNC, "K69: özet"],
  ["K69-acks-exact", SYNC, "&& acked(snap.acks, device) < sent;", "&& acked(snap.acks, device) <= sent;", T_SYNC, "K69: özet"],
  ["K69-acks-legacy", SYNC, "sent > 0 && isObj(snap?.acks) && acked(snap.acks, device) < sent;", "sent > 0 && acked(snap?.acks || {}, device) < sent;", T_SYNC, "K69: özet"],
  ["K69-acks-full", SYNC, "(Object.hasOwn(acks, device) || Object.keys(acks).length < MAX_ACKS ? tsOf(acks, device) : Infinity)", "tsOf(acks, device)", T_SYNC, "K69: özet"],
  ["K69-acks-clamp", SYNC, "&& all.set(k, stamp(v, max));", "&& all.set(k, v);", T_SYNC, "K69: onay haritası"],
  ["K69-acks-key", SYNC, "typeof k === 'string' && SOURCE_ID.test(k) && stamp(v, max) >", "typeof k === 'string' && stamp(v, max) >", T_SYNC, "K69: onay haritası"],
  ["K69-acks-heal", SYNC, "  if (isObj(local.acks)) for (const k of Object.keys(local.acks)) if (local.acks[k] > max) meta = delete local.acks[k];\n", "", T_SYNC, "K69: saati ileride kalmış"],
  ["K69-acks-heal-push", BG, "srcDel: S.srcDel, acks: S.acks, settingsTs: S.settingsTs,", "srcDel: S.srcDel, settingsTs: S.settingsTs,", T_BGS, "K69: saat düzelince"],
  ["K69-acks-cap", SYNC, ".sort((a, b) => b[1] - a[1]).slice(0, MAX_ACKS));", ".sort((a, b) => b[1] - a[1]));", T_SYNC, "K69: onay haritası"],
  ["K70-unsent-rows", SYNC, ".filter((p) => p.fav || !unsent.has(p.source))", "", T_SYNC, "K70: şifre senkronu kapalıyken"],
  ["K70-unsent-fav", SYNC, ".filter((p) => p.fav || !unsent.has(p.source))", ".filter((p) => !unsent.has(p.source))", T_SYNC, "K70: şifre senkronu kapalıyken"],
  ["K70-stale-row", SYNC, "if ((!r.fav && r.flagTs <= (lists.get(r.source) ?? -1)) || local.proxies.size", "if (local.proxies.size", T_SYNC, "K70: bu cihazın eksiksiz"],
  ["K70-stale-fav", SYNC, "if ((!r.fav && r.flagTs <= (lists.get(r.source) ?? -1)) ||", "if ((r.flagTs <= (lists.get(r.source) ?? -1)) ||", T_SYNC, "K70: bu cihazın eksiksiz"],
  ["K70-stat-kept", SYNC, "'lastRemoved', 'lastFull', 'listCount', 'error', 'failed', 'stat'];\n\nconst TYPES", "'lastRemoved', 'error', 'failed', 'stat'];\n\nconst TYPES", T_SYNC, "K70: bu cihazın eksiksiz"],
  ["K70-last-full", BG, "Object.assign(whole, { listCount: st.count }, trusted && { lastFull: Date.now() });", "Object.assign(whole, { listCount: st.count });", T_BGS, "K70: listeden çıkmış adres"],
  ["K70-stat-saved", BG, "const SOURCE_STATS = ['lastFetch', 'lastCount', 'lastNew', 'lastRemoved', 'lastFull', 'listCount', 'error', 'failed', 'stat'];", "const SOURCE_STATS = ['lastFetch', 'lastCount', 'lastNew', 'lastRemoved', 'error', 'failed', 'stat'];", T_BGS, "K70: listeden çıkmış adres"],
  ["K70-shrink-base", BG, "const had = s.listCount > 0 ? s.listCount : owned.length;", "const had = owned.length;", T_BGS, "K70: liste önceki indirmenin"],
  ["K70-shrink-confirm", BG, "Object.assign(whole, { listCount: st.count }, trusted && { lastFull: Date.now() });", "Object.assign(whole, trusted && { listCount: st.count, lastFull: Date.now() });", T_BGS, "K70: liste önceki indirmenin"],
  ["K71-load", BG, "  S.sync = { chrome: sy.chrome || {}, drive: sy.drive || {} };", "  S.sync = { chrome: { ...sy.chrome, due: false }, drive: { ...sy.drive, due: false } };", T_BGS, "K71: gönderilmeyi bekleyen"],
  ["K71-resume-init", BG, "  else await step(resumePush);\n", "", T_BGS, "K71: gönderilmeyi bekleyen"],
  ["K71-pending-saved", BG, "  if (markDue(only)) trySave('sync');\n", "  markDue(only);\n", T_BGS, "K71: gönderilmeyi bekleyen"],
  ["K71-keep-wanted", BG, "bad: null, due: asked !== wanted.chrome });", "bad: null, due: false });", T_BGS, "K71: gönderim sürerken"],
  ["K71-keep-offline", BG, "        if (push) Object.assign(st, { pushError: e.message, ", "        if (push) Object.assign(st, { due: false, pushError: e.message, ", T_BGS, "K71: ağ kesintisinde"],
  ["K71-resume-pull", BG, "  await (push ? armPush() : resumePush());\n", "  if (push) await armPush();\n", T_BGS, "K71: ağ kesintisinde"],
  ["K72-floor", SYNC, "const min = (t) => (t ? Math.floor(t / 60000) : 0);", "const min = (t) => (t ? Math.round(t / 60000) : 0);", T_SYNC, "K72: aynı dakikada yapılan iki testten"],
  ["K72-fine", SYNC, "fine(p.flagTs), p.source", "min(p.flagTs), p.source", T_SYNC, "K72: favoriye alıp"],
  ["K72-fine-read", SYNC, "flagTs: stamp(Math.round(num(fts) * 60000), max)", "flagTs: stamp(Math.floor(num(fts)) * 60000, max)", T_SYNC, "K72: favoriye alıp"],
  ["K73-total", SYNC, "        if (customs + fresh.length >= MAX_SOURCES) continue; // toplam da sınırlıdır: her özet bin kaynak ekleyemez\n", "", T_SYNC, "K73"],
  ["K74-unknown", PLATFORM, "  } catch {\n    return null;\n  }\n}\n\nexport async function credsSyncAllowed", "  } catch {\n    return false;\n  }\n}\n\nexport async function credsSyncAllowed", T_BGS, "K74"],
  ["K74-closed", PLATFORM, "if ((await supportsDataCollection()) === false) return true;", "if (!(await supportsDataCollection())) return true;", T_BGS, "K74"],
  ["K75-clear", BG, "        st.error = null;\n", "", T_BGS, "K75"],
  ["K76-timeout", DRIVE, "const timer = setTimeout(() => ((late = true), ctl.abort()), CALL_MS);", "const timer = 0;", T_BGS, "K76: yanıt vermeyen"],
  ["K76-disconnect", DRIVE, "const timer = setTimeout(() => ((late = true), ctl.abort()), CALL_MS);", "const timer = 0;", T_BGS, "K76: bir Drive isteği"],
  ["K76-net-error", DRIVE, "      throw late ? timedOut() : e;\n", "      throw e;\n", T_BGS, "K76: yanıt vermeyen"],
  ["K77-keep", BG, "      if (S.sync.drive.connected && e.message !== 'e.driveScopeMissing') throw e;\n", "", T_BGS, "K77"],
  ["K77-scope", BG, "      if (S.sync.drive.connected && e.message !== 'e.driveScopeMissing') throw e;\n", "      if (S.sync.drive.connected) throw e;\n", T_BGS, "K77"],
  ["K78-watch", BG, "      const v = await connect(c.id).catch((e) => (e.unsaved ? { save: e } : Promise.reject(e)));\n", "      const v = await connect(c.id);\n", T_BG, "K78: otomatik"],
  ["K78-watch-restore", BG, "        log('err', 'log.jobError', { label: 'active', err: errParam(v.save) });\n        seq = connectSeq;\n", "        log('err', 'log.jobError', { label: 'active', err: errParam(v.save) });\n", T_BG, "K78: otomatik"],
  ["K78-stash", BG, "const trySave = (...keys) => save(...keys).then(() => null, (e) => e);", "const trySave = (...keys) => save(...keys).then(() => null);", T_BG, "K78: otomatik"],
  ["K78-connect", BG, "      const rc = await connect(c.id).catch((e) => (e.unsaved ? { save: e } : Promise.reject(e)));\n", "      const rc = await connect(c.id);\n", T_BG, "K78: Bağlan komutunun"],
  ["K79-listen", BG, "if (IS_FIREFOX)\n  chrome.runtime.onUpdateAvailable?.addListener(", "if (false)\n  chrome.runtime.onUpdateAvailable?.addListener(", T_BG, "K79: Firefox'ta proxy bağlıyken"],
  ["K79-firefox-only", BG, "if (IS_FIREFOX)\n  chrome.runtime.onUpdateAvailable?.addListener(", "if (true)\n  chrome.runtime.onUpdateAvailable?.addListener(", T_BG, "K79: Chrome'da"],
  ["K79-connected", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (ports.size || awakeCount || unsaved.size || writing) return false;\n", T_BG, "K79: Firefox'ta proxy bağlıyken"],
  ["K79-job", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || ports.size || unsaved.size || writing) return false;\n", T_BG, "K79: Firefox'ta proxy kapalıyken"],
  ["K79-stored", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || ports.size || awakeCount || unsaved.size) return false;\n", T_BG, "K79: kapatma kaydı yazılırken"],
  ["K79-unsaved", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || ports.size || awakeCount || writing) return false;\n", T_BG, "K79: yazılamamış"],
  ["K79-pages", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || awakeCount || unsaved.size || writing) return false;\n", T_BG, "K79: ProxyScout sayfası"],
  ["K79-save-first", BG, "  if (saveTimer) await saveNow();\n", "", T_BG, "K79: bekleyen güncelleme"],
  ["K79-save-retry", BG, "      saveTimer = setTimeout(saveNow, Math.min(60000, 500 * 2 ** retry.n));\n", "", T_BG, "K79: kapatma kaydı yazılamadıysa"],
  ["K79-tick", BG, "    watchActive();\n    checkUpdate();\n", "    watchActive();\n", T_BG, "K79: Firefox'ta proxy bağlıyken"],
  ["K79-now", BG, "    if (!(await checkUpdate())) log('info', 'log.updateHeld');\n", "    log('info', 'log.updateHeld');\n", T_BG, "K79: Firefox'ta proxy kapalıyken"],
  ["K79-log", BG, "    if (!(await checkUpdate())) log('info', 'log.updateHeld');\n", "    await checkUpdate();\n", T_BG, "K79: ProxyScout sayfası"],
  ["K80-any-writer", BG, "S.connecting && !S.active.failed ? { ...S.active, failed: 'pending' } : S.active", "S.connecting && !S.active.failed && Date.now() - S.active.since < 100 ? { ...S.active, failed: 'pending' } : S.active", T_BG, "K80"],
  ["K81-retry", BG, "      saveTimer = setTimeout(saveNow, Math.min(60000, 500 * 2 ** retry.n));\n", "", T_BG, "K81: kaydedilemeyen değişiklik"],
  ["K81-awake", BG, "(retry = { n: 0, awake: keepAwake() })", "(retry = { n: 0, awake: () => {} })", T_BG, "K81: kaydedilemeyen değişiklik"],
  ["K81-release", BG, "    if (retry && !unsaved.size && writing === 1) retry.awake(), (retry = null);\n", "", T_BG, "K81: kaydedilemeyen değişiklik"],
  ["K81-give-up", BG, "      if (++retry.n === RETRY_AWAKE) retry.awake();\n", "      ++retry.n;\n", T_BG, "K81: depolama hiç"],
  ["K81-disable", BG, "      saveTimer = setTimeout(saveNow, Math.min(60000, 500 * 2 ** retry.n));\n", "", T_BG, "K81: kapatma kaydı"],
  ["K81-job-end", BG, "      scheduleSave();\n      await saveNow();\n      awake();\n", "      await save('proxies');\n      awake();\n", T_BG, "K81: işin son kaydı"],
  ["K81-settings", BG, "    const [err] = await Promise.all([trySave('settings', 'sync'), applyProxy()]);\n", "    const err = null;\n    await save('settings', 'sync');\n    await applyProxy();\n", T_BG, "K81: kaydedilemeyen ayar"],
  ["K81-sources", BG, "    if (newMine.length) refreshMineSources(newMine, { user: true });\n    markDue();\n    const err = await trySave('sources', 'sync');\n", "    if (newMine.length) refreshMineSources(newMine, { user: true });\n    markDue();\n    const err = null;\n    await save('sources', 'sync');\n", T_BG, "K81: kaydedilemeyen kaynak listesi"],
  ["K81-reset", BG, "    if (st.changed) S.sourcesTs = now;\n    markDue();\n    const err = await trySave('sources', 'sync');\n", "    if (st.changed) S.sourcesTs = now;\n    markDue();\n    const err = null;\n    await save('sources', 'sync');\n", T_BG, "K81: kaydedilemeyen kaynak listesi"],
  ["K81-one-write", BG, "    await chrome.storage.local.set(Object.assign({}, ...keys.map((k) => RECORDS[k]())));\n", "    for (const k of keys) await chrome.storage.local.set(RECORDS[k]());\n", T_BG, "K81: zaman damgası"],
  ["K82-unsaved", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || ports.size || awakeCount || writing) return false;\n", T_BG, "K82: kaydedilemeyen değişiklik"],
  ["K82-writing", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || ports.size || awakeCount || unsaved.size) return false;\n", T_BG, "K82: kayıt ("],
  ["K82-toggle", BG, "  if (S.active.enabled || ports.size || awakeCount || unsaved.size || writing) return false;\n", "  if (S.active.enabled || ports.size || awakeCount || unsaved.size) return false;\n", T_BG, "K82: açılıp hemen"],
  ["K83-stored", BG, "        S.active = inList({ ...before, autoSwitch: S.active.autoSwitch });\n", "        S.active = { ...S.active, ...(await chrome.storage.local.get('active')).active };\n", T_BG, "K83: kapatma kaydı"],
  ["K83-superseded", BG, "      if (!gone()) {\n        S.connecting = null;\n", "      {\n        S.connecting = null;\n", T_BG, "K83: Bağlan bir adayı"],
  ["K83-pending", BG, "  const { active: before } = RECORDS.active();", "  const before = S.active;", T_BG, "K83: ikinci Bağlan"],
  ["K83-recheck", BG, "    flush();\n    recheckRoute();\n  }\n}", "    flush();\n  }\n}", T_BG, "K83: ikinci Bağlan"],
  ["K83-auto-switch", BG, "        S.active = inList({ ...before, autoSwitch: S.active.autoSwitch });\n", "        S.active = inList({ ...before });\n", T_BG, "K83: kaydedilemeyen bağlanma"],
  ["K83-deleted", BG, "        S.active = inList({ ...before, autoSwitch: S.active.autoSwitch });\n", "        S.active = { ...before, autoSwitch: S.active.autoSwitch };\n", T_BG, "K83: kaydedilemeyen bağlanma"],
  ["K84-disable-first", BG, "  const [err] = await Promise.all([trySave('active'), applyProxy()]);\n  return err;", "  const err = await trySave('active');\n  await applyProxy();\n  return err;", T_BG, "K84"],
  ["K85-connect", BG, "    flush();\n    recheckRoute();\n  }\n}", "    flush();\n  }\n}", T_BG, "K85: bağlanırken"],
  ["K85-job", BG, "      flush();\n      recheckRoute();\n", "      flush();\n", T_BG, "K85: iş sürerken"],
  ["K86-list-first", BG, "    if (unsaved.has('proxies')) await saveNow();\n", "", T_BG, "K86: yeni eklenen"],
  ["K86-missing-saved", BG, "    S.active = inList(S.active);\n    trySave('active');\n", "    S.active = inList(S.active);\n", T_BG, "K86: kayıtlı bağlantının"],
  ["K86-missing-log", BG, "    if (S.active.enabled) log('warn', 'log.activeMissing');\n", "", T_BG, "K86: kayıtlı bağlantının"],
  ["K87-stop", BG, "  if (jobOff(job)) return { ok: false, err: 'cancelled' };\n", "", T_BG, "K87"],
  ["K88-http", BG, "    if (job.cancelled || lostMidJob(job)) return; // kanıt beklenirken de denetim kaybedilmiş olabilir\n    run = 0;\n    p.checking = false;\n", "    if (job.cancelled) return;\n    run = 0;\n    p.checking = false;\n", T_BG, "K88: kanıt beklenirken"],
  ["K88-https", BG, "    if (job.cancelled || lostMidJob(job)) return; // kanıt beklenirken de denetim kaybedilmiş olabilir\n    run = 0;\n    p.ssl = r.ok;\n", "    if (job.cancelled) return;\n    run = 0;\n    p.ssl = r.ok;\n", T_BG, "K88: kanıt beklenirken"],
  ["K88-sites", BG, "      if (job.cancelled || lostMidJob(job)) break;\n      run = 0;\n", "      if (job.cancelled) break;\n      run = 0;\n", T_BG, "K88: kanıt beklenirken"],
  ["K89-route", BG, "return routeRev !== rev || !heldSince(epoch);", "return !heldSince(epoch);", T_BG, "K89: bağlandıktan hemen sonra başlatılan"],
  ["K89-control", BG, "return routeRev !== rev || !heldSince(epoch);", "return routeRev !== rev;", T_BG, "K89: bağlandıktan sonraki site yoklaması"],
  ["K89-proxied", BG, "  const urls = all.filter((u) => findProxy(routeCfg, u, siteHostname(u)) === directiveFor(p));\n", "  const urls = all;\n", T_BG, "K89: bağlandıktan sonra yalnızca"],
  ["K89-kept", BG, "{ sites: { ...keptSites(p, all), ...sites }, sitesTs: Date.now() }", "{ sites, sitesTs: Date.now() }", T_BG, "K89: bağlandıktan sonra yalnızca"],
  ["K89-evidence", BG, "  if (!opened && !probe.cancelled && !(await judgeAnswers(pickBest(new Set([p.id]))))) return;\n", "", T_BG, "K89: bağlandıktan hemen sonra ağ"],
  ["K90-abort", BG, "    for (const c of following) c.abort(); // yönlendirme bağlıyken izlenmez (bkz. downloadSources)\n", "", T_BG, "K90: indirme sürerken"],
  ["K90-again", BG, "          if (!group || seq === connectSeq) throw e;\n          return get();\n", "          throw e;\n", T_BG, "K90: indirme sürerken"],
  ["K90-rule", BG, "        if (s.mine && ruleFailed && S.active.enabled) throw Object.assign(new Error('apply'), { code: 'apply' });\n", "", T_BG, "K90: doğrudan kuralı"],
  ["K91-drive-shape", BG, "  if (!isSnapshot(snap)) return unreadableCopy('drive', 'Google Drive', `${f.id}@${f.modifiedTime}`, pushing);\n", "  if (!snap) return false;\n", T_BGS, "K91: Google Drive'daki dosya"],
  ["K91-chrome-shape", SYNC, "  if (!isSnapshot(snap)) throw new Error('not a snapshot');\n", "", T_BGS, "K91: hesaptaki kopya"],
  ["K91-version", SYNC, "isObj(o) && o.v === SNAPSHOT_VERSION && snapshotId(o) !== null", "isObj(o) && snapshotId(o) !== null", T_SYNC, "K91"],
  ["K91-identity", SYNC, "isObj(o) && o.v === SNAPSHOT_VERSION && snapshotId(o) !== null", "isObj(o) && o.v === SNAPSHOT_VERSION", T_SYNC, "K91"],
  ["K92-empty-acks", SYNC, "    acks: mergeAcks(acks, {}, Infinity),\n", "    ...(Object.keys(acks || {}).length && { acks: mergeAcks(acks, {}, Infinity) }),\n", T_BGS, "K92"],
  ["K93-any-error", BG, "        if (push) Object.assign(st, { pushError: e.message, ", "        if (push) Object.assign(st, { due: netError(e), pushError: e.message, ", T_BGS, "K93: gönderilemeyen"],
  ["K93-late", BG, "&& armPush(true));", "&& armPush());", T_BGS, "K93: gönderilemeyen"],
  ["K93-drive-wanted", BG, "bad: null, due: asked !== wanted.drive });", "bad: null, due: false });", T_BGS, "K93: Google Drive'a yükleme"],
  ["K93-recovered", BG, "        if (push || st.error) st.failedAt = 0;\n", "        if (push) st.failedAt = 0;\n", T_BGS, "K93: uzun bir kesintiden"],
  ["K94-shown", BG, "error: st.error || pushError || null", "error: st.error || null", T_BGS, "K94: gönderilemeyen"],
  ["K94-cleared", BG, "{ pushError: null, tries: 0 }", "{ tries: 0 }", T_BGS, "K94: gönderilemeyen"],
  ["K94-offline-auth", BG, "    if (!interactive && (navigator.onLine === false || /could not be loaded|timed out/i.test(e?.message))) throw new TypeError('err.connect');\n", "", T_BGS, "K94: ağ yokken"],
  ["K95-only-due", BG, " || (push && !S.sync[key].due)) continue;", ") continue;", T_BGS, "K95: Google Drive"],
  ["K95-clear-alarm", BG, "  if (!at.length) return chrome.alarms.clear('syncPush');\n", "  if (!at.length) return;\n", T_BGS, "K95: \"Şimdi senkronize et\""],
  ["K95-tries", BG, "!!st.failedAt && st.tries > SOON_TRIES;", "false;", T_BGS, "K95: Google Drive"],
  ["K95-disconnect", BG, "      await armPush(); // yalnızca Drive'ı bekleyen gönderimin alarmı kalmasın\n", "", T_BGS, "K95: kaldırılan Drive"],
  ["K96-token", DRIVE, "      const timer = setTimeout(() => reject(timedOut()), CALL_MS);\n", "      const timer = 0;\n", T_BGS, "K96: Google oturumunun"],
  ["K96-own-time", DRIVE, "      if (res.status === 403 && /insufficient/i", "      if (res.status === 401) return await send(url, opts, take, await token(true));\n      if (res.status === 403 && /insufficient/i", T_SYNC, "K96: anahtarı yenilenen"],
  ["K96-email", BG, "(await tryFor(fetchEmail(token), 10000)) || ''", "await fetchEmail(token).catch(() => '')", T_BGS, "K96: Google hesap adresini"],
  ["K97-touch", BG, "Object.assign(old, { mine: true, source: s.id, flagTs: Date.now() }), touch(old);\n", "Object.assign(old, { mine: true, source: s.id, flagTs: Date.now() });\n            touch(old);\n", T_BGS, "K97"],
  ["K97-job", BG, "      if (rowsRev !== rev) scheduleSyncPush();", "      scheduleSyncPush();", T_BGS, "K97"],
  ["K97-removed", BG, "      removed.push(id);\n      rowsRev++;\n", "      removed.push(id);\n", T_BGS, "K97"],
  ["K98-flag", SYNC, "    ...(partial && { partial }),\n", "", T_SYNC, "K98"],
  ["K98-flag-lists", SYNC, "!creds && (src.length < all.length || list.some((p) => p.user))", "!creds && list.some((p) => p.user)", T_SYNC, "K98"],
  ["K98-flag-passwords", SYNC, "!creds && (src.length < all.length || list.some((p) => p.user))", "!creds && src.length < all.length", T_SYNC, "K98"],
  ["K98-answer", BG, "const again = !pushing && (behind || (sharing", "const again = !pushing && (behind || (false && sharing", T_BGS, "K98: şifre senkronu kapalı"],
  ["K98-nothing-to-add", BG, "(sharing && (S.sources.some((s) => s.mine) || [...S.proxies.values()].some((p) => p.user)))", "sharing", T_BGS, "K98: eksik kopyaya"],
  ["K98-setting", BG, "snap.partial === true && S.settings.syncCreds && (await credsSyncAllowed());", "snap.partial === true && (await credsSyncAllowed());", T_BGS, "K98: eksik kopyaya"],
  ["K98-permission", BG, "snap.partial === true && S.settings.syncCreds && (await credsSyncAllowed());", "snap.partial === true && S.settings.syncCreds;", T_BGS, "K98: eksik kopyaya"],
  ["K99-one-write", BG, "  const saved = trySave('sync', ", "  await trySave('sync');\n  const saved = trySave('sync', ", T_BGS, "K99: başka cihazdan alınanlar"],
  ["K99-orphans", BG, "...(rowsRev !== rev ? ['proxies'] : [])", "...(rows.length || r.healed.length ? ['proxies'] : [])", T_BGS, "K99: listesi başka cihazda"],
  ["K99-settings", BG, "    markDue(); // değişiklikle birlikte kaydedilir\n    const [err] = await Promise.all([trySave('settings', 'sync'), applyProxy()]);\n", "    const [err] = await Promise.all([trySave('settings', 'sync'), applyProxy()]);\n    if (markDue()) trySave('sync');\n", T_BGS, "K99: değişiklik ("],
  ["K99-sources", BG, "{ user: true });\n    markDue();\n    const err = await trySave('sources', 'sync');\n", "{ user: true });\n    const err = await trySave('sources', 'sync');\n    if (markDue()) trySave('sync');\n", T_BGS, "K99: değişiklik ("],
  ["K99-job", BG, "      if (rowsRev !== rev) scheduleSyncPush(); // kayıttan önce: arada sonlanan çalışan sonuçları göndermeyi unutmasın\n      scheduleSave();\n      await saveNow();\n", "      scheduleSave();\n      await saveNow();\n      if (rowsRev !== rev) scheduleSyncPush();\n", T_BGS, "K99: biten testin"],
  ["K100-page-first", BG, "  if (rows.length || r.settings || r.sources) {\n    log('ok', 'log.syncPulled'", "  await saved;\n  if (rows.length || r.settings || r.sources) {\n    log('ok', 'log.syncPulled'", T_BGS, "K100"],
  ["K101-own-path", BG, "const path = own ? u.pathname.replace(/\\/get$/, '/anything/' + rnd()) : u.pathname;", "const path = u.pathname;", T_BG, "K101: 503 yanıtı veren proxy'ler"],
  ["K101-learn", BG, "  if (own) ownPaths.add(judge);\n", "", T_BG, "K101: 503 yanıtı veren proxy'ler"],
  ["K101-learn-blind", BG, "if (own) ownPaths.add(judge);", "if (learn) ownPaths.add(judge);", T_BG, "K101: httpbin uyumlu görünen"],
  ["K101-turn", BG, "waitTurn(judgeAddress(''), 60000, job)", "waitTurn(judgeAddress(''), 0, job)", T_BG, "K101: 503 yanıtı veren proxy'ler"],
  ["K101-mirror", BG, "    if (!IS_FIREFOX) throttle.answered(url, res.status, performance.now());\n", "", T_BG, "K101: 503 yanıtı veren proxy'ler"],
  ["K101-firefox", BG, "if (!IS_FIREFOX) throttle.answered", "throttle.answered", T_BG, "K101: Firefox'ta"],
  ["K101-unsure", BG, ", ...(error === 'held' && { unsure: true }) };", " };", T_BG, "K101: gönderilmeyen deneme"],
  ["K101-why", BG, "      if (r.error === 'held') why = 'log.judgeHeld';\n", "", T_BG, "K101: test adresi uzun süre"],
  ["K101-watch", BG, "if (noNet) return void (r.error === 'held' || netLost());", "if (noNet) return netLost();", T_BG, "K101: Chrome test adresine"],
  ["K101-code", BG, "throw e?.name !== 'AbortError' && throttle.until(url) > t0 ? held() : e;", "throw e;", T_BG, "K101: art arda 503 veren liste"],
  ["K101-count-longest", THROTTLE, "until = Math.max(until, now + Math.min(LONGEST,", "until = Math.max(now, now + Math.min(LONGEST,", T_LOGIC, "K101"],
  ["K101-count-key", THROTTLE, ".replace(/[?#].*$/, '').toLowerCase()", ".replace(/[?#].*$/, '')", T_LOGIC, "K101"],
  ["K101-count-oldest", THROTTLE, "    this.#seen.delete(k); // en son görülen sona geçer\n", "", T_LOGIC, "K101"],
  ["K101-count-max", THROTTLE, "    if (this.#seen.size > MAX) this.#seen.delete(this.#seen.keys().next().value);\n", "", T_LOGIC, "K101"],
  ["K102-no-result", BG, ".filter(([, r]) => r.err !== 'held')", "", T_BG, "K102: Chrome 503"],
  ["K102-retry", BG, "const siteFailed = (r) => !r.ok && r.err !== 'cancelled' && r.err !== 'held';", "const siteFailed = (r) => !r.ok && r.err !== 'cancelled';", T_BG, "K102: Chrome 503"],
  ["K102-instant", BG, "err === 'connect' && !IS_FIREFOX && performance.now() - t0 < 5 ? 'held' : err", "err", T_BG, "K102: çalışan yeniden"],
  ["K102-patience", BG, "const SITE_PATIENCE = 5000;", "const SITE_PATIENCE = 0;", T_BG, "K102: ilk turda"],
  ["K102-kept", BG, "keptSites(p, [...skip, ...missing])", "keptSites(p, skip)", T_BG, "K102: gönderilmeyen isteğin"],
  ["K102-kept-connected", BG, "{ sites: { ...keptSites(p, all), ...sites }, sitesTs: Date.now() }", "{ sites: { ...keptSites(p, all.filter((u) => !urls.includes(u))), ...sites }, sitesTs: Date.now() }", T_BG, "K102: bağlandıktan sonraki"],
  ["K102-second-round", BG, "urls.filter((u) => missing.has(u) || !p.sites[u].ok)", "urls.filter((u) => p.sites[u] && !p.sites[u].ok)", T_BG, "K102: ilk turda"],
  ["K102-missing-first", BG, ".filter((x) => open(x).length).sort((a, b) => b[1].size - a[1].size)", ".filter((x) => open(x).length)", T_BG, "K102: ilk turda"],
  ["K102-missing-answer", BG, "r.ok || (missing.has(u) && /^http:/.test(r.err))", "r.ok", T_BG, "K102: ilk turda"],
  ["K102-log", BG, "    if (left.length && !job.cancelled) log(", "    if (false) log(", T_BG, "K102: Chrome 503"],
  ["K103-fragment", BG, "return `${u.origin}${path}${u.search ? u.search + '&' : '?'}", "return `${u.origin}${path}${u.search ? u.search + u.hash + '&' : '?'}", T_BG, "K103"],
  ["K104-site-down", BG, "if (res.status < 500 && (!res.ok || text.length < 5000)) throw", "if (!res.ok || text.length < 5000) throw", T_BG, "K104"],
  ["K104-site-held", BG, "        if (e?.message !== 'held') throw e;\n", "        throw e;\n", T_BG, "K104"],
  ["K104-any-answer", BG, "if (res.status < 500 && (!res.ok || text.length < 5000)) throw", "if (res.status < 100) throw", T_BG, "K104"],

  // Korumaların koruması: silinen ya da listeden düşen test, yeri değişen korunan satır fark edilmelidir.
  ['GUARD-test-renamed', T_PAC, "test('K44: tarayıcının IPv4 diye okuyup", "test('tarayıcının IPv4 diye okuyup", T_SEC, 'SECURITY.md: gösterilen her koruma testi vardır'],
  ['GUARD-test-unknown', T_PAC, "test('K2: anahtar boşsa", "test('K9999: anahtar boşsa", T_SEC, 'SECURITY.md: bulgu tablosu kesintisizdir'],
  ['GUARD-direct-write', BG, "  await trySave('sources');\n  for (const port of ports)", "  await chrome.storage.local.set({ sources: S.sources });\n  for (const port of ports)", T_SEC, 'background.js: durum yalnızca save()'],
  ["WORLD-overwritten", BG, "const again = !pushing && (behind || (sharing", "const again = !pushing && ((sharing", T_WORLD, "çok cihaz, tarayıcı senkronu"],
  ["WORLD-outage", BG, "        if (push) Object.assign(st, { pushError: e.message, ", "        if (push) Object.assign(st, { due: false, pushError: e.message, ", T_WORLD, "çok cihaz, Google Drive"],
  ["WORLD-killed", BG, "  const saved = trySave('sync', ", "  await trySave('sync');\n  const saved = trySave('sync', ", T_WORLD, "çok cihaz, ikisi birden"],
  ['GUARD-test-unlisted', 'package.json', ' tests/sites.test.mjs', '', T_SEC, 'npm test, tests/ klasöründeki her'],
  ['GUARD-ci-mutants', RELEASE, '      - run: npm test\n      - run: npm run mutants\n', '      - run: npm test\n', T_MAN, 'iş akışları: testler ve mutasyon denetimi'],
  ['GUARD-ci-needs', RELEASE, '  release:\n    needs: test\n', '  release:\n', T_MAN, 'iş akışları: testler ve mutasyon denetimi'],
  ['GUARD-mutant-stale', PAC, "if (host.indexOf('.') === -1 && host.indexOf(':') === -1) return true;", "if (host.indexOf(':') === -1 && host.indexOf('.') === -1) return true;", T_SEC, 'mutants.mjs: her satırın geri aldığı kod yerinde durur'],
];

function run(cwd, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...args], { cwd });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => done({ code, out }));
  });
}

const failedTests = (out) => [...new Set([...out.matchAll(/^\s*✖ (.+?) \(\d/gm)].map((m) => m[1]))];
// "K4" beklenirken "K44: …" adlı test sayılmaz.
const named = (expect) => (t) => t.startsWith(expect) && !/\d/.test(t[expect.length] || '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

async function check(copy, [name, file, from, to, testFile, expect]) {
  // Kopyadan okunur: denetim sürerken depoda yapılan düzenleme sonucu karıştırmaz.
  const orig = readFileSync(path.join(copy, file), 'utf8');
  const crlf = orig.includes('\r\n');
  const norm = orig.replace(/\r\n/g, '\n');
  const hits = norm.split(from).length - 1;
  // Düzeltilen satır değişmiş: mutant yeni koda göre güncellenmeli (koruma sessizce düşmesin).
  if (hits !== 1) return { name, state: hits ? 'AMBIGUOUS' : 'STALE' };
  const next = norm.replace(from, () => to);
  writeFileSync(path.join(copy, file), crlf ? next.replace(/\n/g, '\r\n') : next);
  const { out } = await run(copy, [`--test-name-pattern=^${escapeRe(expect)}(?!\\d)`, testFile]);
  writeFileSync(path.join(copy, file), orig);
  const failed = failedTests(out).filter(named(expect));
  return { name, state: failed.length ? 'KILLED' : 'SURVIVED', failed };
}

async function main() {
  const filters = process.argv.slice(2);
  const picked = MUTANTS.filter((m) => !filters.length || filters.some((f) => m[0].includes(f)));
  const work = mkdtempSync(path.join(tmpdir(), 'proxyscout-mutants-'));
  let bad = 0;
  try {
    const n = Math.max(1, Math.min(6, availableParallelism() - 1, picked.length));
    const copies = Array.from({ length: n }, (_, i) => path.join(work, String(i)));
    for (const c of copies) {
      for (const d of ['extension', 'tests', 'tools', 'docs', '.github']) cpSync(path.join(root, d), path.join(c, d), { recursive: true });
      cpSync(path.join(root, 'package.json'), path.join(c, 'package.json'));
    }
    // Değiştirilmemiş kod önce geçmelidir: zaten kırık bir test her mutantı "yakalanmış" gösterirdi.
    const base = await run(copies[0], [...new Set(picked.map((m) => m[4]))]);
    if (base.code !== 0) {
      console.log(base.out.split('\n').filter((l) => /✖|^ℹ (tests|pass|fail)/.test(l)).join('\n'));
      throw new Error('testler değiştirilmemiş kodda geçmiyor');
    }
    let next = 0;
    await Promise.all(
      copies.map(async (copy) => {
        while (next < picked.length) {
          const r = await check(copy, picked[next++]);
          if (r.state !== 'KILLED') bad++;
          console.log(`${r.state.padEnd(9)} ${r.name}${r.failed?.length ? `  ✖ ${r.failed[0].slice(0, 110)}` : ''}`);
        }
      }),
    );
    console.log(bad ? `\n${bad} / ${picked.length} mutant yakalanmadı` : `\n${picked.length} mutantın tümü yakalandı`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  process.exit(bad ? 1 : 0);
}

// İçe aktarılınca çalışmaz: tests/security.test.mjs tabloyu buradan okur.
if (import.meta.main) await main();
