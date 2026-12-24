// Chromium, 500/503/509 yanıtı veren bir adrese giden eklenti isteklerini bir süre göndermeden reddeder; JavaScript bunu
// bağlantı hatasından ayıramaz. Aynı sayaç burada da tutulur (Chromium: extension_throttle_entry.cc, backoff_entry.cc).

const COUNTED = [500, 503, 509];
const FREE = 2; // sonuçsuz kalan ilk yanıtlar
const FIRST = 700;
const FACTOR = 1.4;
const LONGEST = 15 * 60000;
const MAX = 2000; // her denemede değişen adresler birikmesin

// Chromium adresi sorgusuz ve küçük harfle sayar.
const key = (url) => url.replace(/[?#].*$/, '').toLowerCase();

export class Throttle {
  #seen = new Map(); // adres → { n: sayaç, until }

  // Gelen her yanıtta çağrılır; now: performance.now() (saat ayarından etkilenmez).
  answered(url, status, now) {
    const k = key(url);
    const old = this.#seen.get(k);
    const bad = COUNTED.includes(status);
    if (!old && !bad) return;
    const n = Math.max(0, (old?.n || 0) + (bad ? 1 : -1));
    let until = old?.until || 0;
    // Chromium süreyi %40'a kadar rastgele kısaltır; burada en uzunu alınır.
    if (bad && n > FREE) until = Math.max(until, now + Math.min(LONGEST, FIRST * FACTOR ** (n - FREE - 1)));
    this.#seen.delete(k); // en son görülen sona geçer
    if (n || until > now) this.#seen.set(k, { n, until });
    if (this.#seen.size > MAX) this.#seen.delete(this.#seen.keys().next().value);
  }

  // İsteğin yeniden gönderileceği an (geçmişteyse istek beklemez).
  until(url) {
    return this.#seen.get(key(url))?.until || 0;
  }
}

// Binlerce açık bağlantı tarayıcının (macOS: 8192 dosya) ya da bilgisayarın (Windows: 16.384 yerel port) sınırına
// dayanırsa kullanıcının kendi sayfaları da açılmaz.
const OPEN_MAX = 6000;
const KEPT = 300; // sn: yanıt gelen bağlantı yaklaşık bu kadar açık kalır (Chrome'da proxy kapatana dek)
const CLOSED = 120; // sn: kapanan bağlantının portunu Windows bu kadar sonra yeniden verir

export class OpenConnections {
  #ends = new Map(); // boşalacağı saniye → bağlantı sayısı
  #n = 0;

  answered(now, closed) {
    const s = Math.ceil(now / 1000) + (closed ? CLOSED : KEPT);
    this.#ends.set(s, (this.#ends.get(s) || 0) + 1);
    this.#n++;
  }

  // Yeni bir bağlantıdan önce beklenecek süre (ms).
  wait(now) {
    for (const [s, n] of this.#ends) if (s * 1000 <= now) this.#ends.delete(s), (this.#n -= n);
    return this.#n < OPEN_MAX ? 0 : Math.ceil(Math.min(...this.#ends.keys()) * 1000 - now);
  }
}
