// Windows oturumu isteyen (NTLM, Negotiate) proxy: tarayıcı ona Windows kullanıcı adını ve parola yanıtını sormadan
// gönderir. Firefox'ta yanıtı background.js keser (authLoop); Chromium'da tarayıcının kendisi, buradaki kuralla.
import { IS_FIREFOX } from './platform.js';

export const asksWindows = (d) =>
  d.statusCode === 407 && !!d.responseHeaders?.some((h) => /^proxy-authenticate$/i.test(h.name) && /ntlm|negotiate/i.test(h.value ?? String.fromCharCode(...(h.binaryValue || []))));

// Kaynağına göre Chromium 122–127 başlık koşulunu kabul edip yok sayar (kural her isteği keserdi), daha eskisi tanımaz.
const HEADER_RULES = 128;
export const canGuard = () => !IS_FIREFOX && !!chrome.declarativeNetRequest && +/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] >= HEADER_RULES;

const RULE_ID = 1; // kuralın içeriği değişirse numarası da değişmeli: kurulu kural yalnızca numarasından tanınır
const rule = () => ({
  id: RULE_ID,
  action: { type: 'block' },
  // Türler tek tek yazılır: yazılmazsa sayfaların kendisi (main_frame) kapsanmaz.
  condition: { responseHeaders: [{ header: 'proxy-authenticate', values: ['*NTLM*', '*Negotiate*'] }], resourceTypes: Object.values(chrome.declarativeNetRequest.ResourceType) },
});

let on = null; // kurulu mu; null: bilinmiyor, bakılır (kural çalışan ve tarayıcı kapanınca da kalır)
let want = false;
let busy = null;
export const guarding = () => on === true && want;

async function write() {
  try {
    while (on !== want) {
      const next = want;
      on = null;
      const ids = (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id);
      if (next !== (ids.length === 1 && ids[0] === RULE_ID)) await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids, addRules: next ? [rule()] : [] });
      on = next;
    }
  } finally {
    busy = null; // döngüyle aynı adımda: araya giren çağrı bitmiş bir yazmaya katılıp kaybolmasın
  }
}

// Kuralı kurar ya da kaldırır; çağrılar sıraya girer, son istenen geçerlidir. Yazılamazsa hata fırlatır.
export function guard(wanted) {
  want = wanted && canGuard();
  if (IS_FIREFOX || !chrome.declarativeNetRequest || (!busy && on === want)) return Promise.resolve();
  return (busy ||= write());
}
