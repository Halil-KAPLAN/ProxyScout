// Google Drive "appDataFolder" istemcisi: özet, yalnızca bu uygulamanın eriştiği gizli klasörde tek bir dosyadır.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

// Eklentiye gömülü OAuth istemci kimliği (gizli değildir); geliştirici bir kez oluşturur (docs/DEVELOPMENT.md).
// Kullanıcı Ayarlar → Gelişmiş bölümünden kendi istemcisini de girebilir.
export const BUILTIN_CLIENT_ID = '122027948343-nbruiiir5ifq2n081dvs6n417dlu6u64.apps.googleusercontent.com';
const SCOPES = `${DRIVE_SCOPE} openid email`;
export const DRIVE_FILE = 'proxyscout-sync.json';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
// Okunan dosyanın en büyük boyutu (özet birkaç yüz KB'dir): bozulmuş ya da değiştirilmiş dev bir dosya belleği doldurmasın.
const MAX_BYTES = 8 * 1024 * 1024;

// interactive: Google'ın hesap seçme penceresi açılır (ilk seferde izin ekranı da).
// Sessiz yenilemede loginHint, birden fazla Google hesabı olanlarda doğru hesabın seçilmesini sağlar.
export function authUrl({ clientId, redirectUri, interactive, loginHint }) {
  const q = {
    client_id: clientId,
    response_type: 'token',
    redirect_uri: redirectUri,
    scope: SCOPES,
    include_granted_scopes: 'true',
    // İzin ekranını her bağlanmada göster: Google izinleri ayrı onay kutularıyla sorar; ekran
    // atlanırsa daha önce işaretlenmemiş Drive izni bir daha verilemez.
    prompt: interactive ? 'select_account consent' : 'none',
  };
  if (loginHint) q.login_hint = loginHint;
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams(q);
}

export async function fetchEmail(token, fetchImpl = fetch) {
  const res = await fetchImpl('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${token}` } });
  return res.ok ? (await res.json()).email || '' : '';
}

// launchWebAuthFlow'un döndürdüğü yönlendirme adresinden erişim anahtarını çıkarır.
export function parseAuthRedirect(url) {
  const h = new URLSearchParams(new URL(url).hash.slice(1));
  const err = h.get('error') || new URL(url).searchParams.get('error');
  if (err) throw new Error('drive:' + err);
  const token = h.get('access_token');
  if (!token) throw new Error('drive:no_token');
  // Kullanıcı izin ekranında Drive kutusunu işaretlemediyse anahtar Drive'a erişemez.
  const scope = h.get('scope');
  if (scope && !scope.split(' ').includes(DRIVE_SCOPE)) throw new Error('e.driveScopeMissing');
  return { token, exp: Date.now() + (+h.get('expires_in') || 3600) * 1000 };
}

// Bir adımın (anahtar alma; bir isteğin yanıtı ve gövdesi) süre sınırı: yanıtsız kalan adım senkron sırasını tutmasın.
// Süresi dolan adım ağ hatası sayılır.
const CALL_MS = 25000;
const timedOut = () => new DOMException('err.timeout', 'AbortError');

export function createDriveClient({ getToken, fetchImpl = fetch }) {
  const token = (renew) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(timedOut()), CALL_MS);
      getToken(renew).then(resolve, reject).finally(() => clearTimeout(timer));
    });

  async function send(url, opts, take, bearer) {
    const ctl = new AbortController();
    let late = false;
    const timer = setTimeout(() => ((late = true), ctl.abort()), CALL_MS);
    try {
      const res = await fetchImpl(url, { ...opts, signal: ctl.signal, headers: { ...(opts.headers || {}), Authorization: `Bearer ${bearer}` } });
      if (res.status === 403 && /insufficient/i.test(await res.clone().text())) throw new Error('e.driveScopeMissing');
      if (!res.ok) throw new Error(`drive:http_${res.status}`);
      return await take(res);
    } catch (e) {
      throw late ? timedOut() : e;
    } finally {
      clearTimeout(timer);
    }
  }

  // take: yanıtı süre sınırı içinde okuyan işlev (gövde okuması da sınıra dahildir).
  async function call(url, opts = {}, take = (res) => res) {
    try {
      return await send(url, opts, take, await token());
    } catch (e) {
      if (e.message !== 'drive:http_401') throw e;
      return send(url, opts, take, await token(true)); // anahtar süresi dolmuş: yenile ve bir kez daha dene
    }
  }

  // Aynı adla birden çok dosya oluşmuşsa (iki cihaz ilk kez aynı anda yazdıysa) her cihaz en yenisini kullanır; eskileri
  // (spare) sonraki yazmada silinir: içlerindeki şifreler, şifre senkronu kapatıldıktan sonra da dururdu.
  let spare = [];
  async function find() {
    const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${DRIVE_FILE}'`, orderBy: 'modifiedTime desc', fields: 'files(id,modifiedTime)', pageSize: '10' });
    const { files = [] } = await call(`${API}?${q}`, {}, (res) => res.json());
    spare = files.slice(1);
    return files[0] || null;
  }

  // Dosyayı Drive'dan siler. Dosya zaten yoksa (404) da başarılı sayılır.
  async function remove(id) {
    if (!id) return;
    try {
      await call(`${API}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (e) {
      if (e.message !== 'drive:http_404') throw e;
    }
  }

  // Yanıt gövdesi metin olarak, en çok MAX_BYTES bayta kadar okunur; aşılırsa okuma kesilir.
  async function readText(res) {
    const reader = res.body?.getReader?.();
    if (!reader) return res.text(); // gövdesi akış olmayan (boş) yanıt
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw Object.assign(new Error('e.driveTooLarge'), { unreadable: true });
      }
      parts.push(value);
    }
    return new Blob(parts).text();
  }

  return {
    find,
    // Dosya yoksa null döner. Okunamayan dosyada (bozuk ya da çok büyük) hata unreadable ve fileId taşır: çağıran
    // bunu ağ hatasından ayırır ve aynı dosyanın üzerine yazabilir.
    async read() {
      const f = await find();
      if (!f) return null;
      try {
        const text = await call(`${API}/${f.id}?alt=media`, {}, readText);
        return { id: f.id, modifiedTime: f.modifiedTime, data: JSON.parse(text) };
      } catch (e) {
        if (e instanceof SyntaxError || e.unreadable) Object.assign(e, { unreadable: true, fileId: f.id, modifiedTime: f.modifiedTime });
        throw e;
      }
    },
    // Dönüş: yazılan dosyanın kimliği (verilen id'den farklı olabilir).
    async write(data, id) {
      for (const f of spare.splice(0)) await remove(f.id).catch(() => {});
      const body = JSON.stringify(data);
      if (id) {
        try {
          await call(`${UPLOAD}/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
          return id;
        } catch (e) {
          // Dosya uzaktan silinmiş (başka cihazda bağlantı kaldırılmış ya da uygulama verisi temizlenmiş): eski kimliğe
          // yazmak her seferinde 404 verir ve gönderim bir daha hiç başarılı olmazdı; dosya yeniden oluşturulur.
          if (e.message !== 'drive:http_404') throw e;
        }
      }
      const boundary = 'pxs' + Math.random().toString(36).slice(2);
      const meta = JSON.stringify({ name: DRIVE_FILE, parents: ['appDataFolder'], mimeType: 'application/json' });
      const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
      const made = await call(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart }, (res) => res.json());
      return made.id;
    },
    remove,
  };
}
