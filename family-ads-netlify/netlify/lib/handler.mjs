// 家庭廣告牆 API。儲存層與密碼由外部傳入，方便在本機用假儲存測試。
//
//   GET    /api/img/:id          公開。讀圖片（網址含隨機 ID，瀏覽器會長期快取）
//   GET    /api/slides           需要密碼。取得播放清單
//   POST   /api/slides           需要密碼。上傳一張圖（請求本體就是圖片檔）
//   PATCH  /api/slides/:id       需要密碼。改 { seconds, enabled }
//   DELETE /api/slides/:id       需要密碼。刪除
//   POST   /api/order            需要密碼。{ ids: [...] } 重新排序
//
// 密碼放在 x-passcode 標頭。清單存成一個 manifest.json，圖片存成 img/<id>。

import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';

export const MAX_BYTES = 4 * 1024 * 1024; // Netlify 函式二進位請求實際上限約 4.5 MB
const MAX_SLIDES = 200;
const MANIFEST = 'manifest.json';
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

// 以檔案開頭的位元組判斷格式，不相信客戶端宣稱的類型
function sniff(buf) {
  const b = new Uint8Array(buf, 0, Math.min(12, buf.byteLength));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

function cleanManifest(m) {
  const out = { rev: 0, slides: [] };
  if (!m || typeof m !== 'object') return out;
  out.rev = Number.isFinite(m.rev) ? m.rev : 0;
  if (Array.isArray(m.slides)) {
    for (const s of m.slides) {
      if (s && typeof s.id === 'string' && ID_RE.test(s.id)) {
        out.slides.push({
          id: s.id,
          seconds: Number.isFinite(s.seconds) ? Math.min(300, Math.max(2, Math.round(s.seconds))) : 8,
          enabled: s.enabled !== false,
        });
      }
    }
  }
  return out;
}

async function readManifest(store) {
  const r = await store.getWithMetadata(MANIFEST, { type: 'json' });
  if (!r) return { data: { rev: 0, slides: [] }, etag: null };
  return { data: cleanManifest(r.data), etag: r.etag || null };
}

// 讀、改、條件式寫回；有人同時改就重試
async function mutate(store, fn) {
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await readManifest(store);
    const next = JSON.parse(JSON.stringify(data));
    const result = await fn(next);
    next.rev = (data.rev || 0) + 1;
    const res = await store.setJSON(MANIFEST, next, etag ? { onlyIfMatch: etag } : { onlyIfNew: true });
    if (res && res.modified === false) continue;
    return { manifest: next, result };
  }
  throw new HttpError(409, 'busy');
}

async function readBody(req) {
  try { return await req.json(); } catch (e) { throw new HttpError(400, 'bad_json'); }
}

async function serveImage(store, id) {
  if (!ID_RE.test(id)) throw new HttpError(404, 'not_found');
  const r = await store.getWithMetadata('img/' + id, { type: 'arrayBuffer' });
  if (!r) throw new HttpError(404, 'not_found');
  return new Response(r.data, {
    status: 200,
    headers: {
      'content-type': (r.metadata && r.metadata.contentType) || 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function createHandler({ getStore, getPasscode, failDelayMs = 400 }) {
  return async function handle(req) {
    try {
      const url = new URL(req.url);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] !== 'api') throw new HttpError(404, 'not_found');
      const store = getStore();

      if (req.method === 'GET' && parts[1] === 'img' && parts.length === 3) {
        return await serveImage(store, parts[2]);
      }

      const pass = getPasscode();
      if (!pass) throw new HttpError(500, 'not_configured');
      if (!safeEqual(req.headers.get('x-passcode') || '', pass)) {
        await sleep(failDelayMs);
        throw new HttpError(401, 'unauthorized');
      }

      if (parts[1] === 'slides' && parts.length === 2) {
        if (req.method === 'GET') return json(200, (await readManifest(store)).data);

        if (req.method === 'POST') {
          const declared = Number(req.headers.get('content-length') || 0);
          if (declared > MAX_BYTES + 1024) throw new HttpError(413, 'too_large');
          const buf = await req.arrayBuffer();
          if (buf.byteLength === 0) throw new HttpError(400, 'empty');
          if (buf.byteLength > MAX_BYTES) throw new HttpError(413, 'too_large');
          const type = sniff(buf);
          if (!type) throw new HttpError(415, 'unsupported_type');
          const id = randomUUID();
          await store.set('img/' + id, buf, { metadata: { contentType: type } });
          try {
            const { manifest } = await mutate(store, (m) => {
              if (m.slides.length >= MAX_SLIDES) throw new HttpError(400, 'too_many');
              m.slides.push({ id, seconds: 8, enabled: true });
            });
            return json(201, manifest);
          } catch (e) {
            try { await store.delete('img/' + id); } catch (e2) { /* 略過 */ }
            throw e;
          }
        }
      }

      if (parts[1] === 'slides' && parts.length === 3 && ID_RE.test(parts[2])) {
        const id = parts[2];

        if (req.method === 'PATCH') {
          const body = await readBody(req);
          const { manifest } = await mutate(store, (m) => {
            const s = m.slides.find((x) => x.id === id);
            if (!s) throw new HttpError(404, 'not_found');
            if (body.seconds !== undefined) {
              const n = Number(body.seconds);
              if (!Number.isFinite(n) || n < 2 || n > 300) throw new HttpError(400, 'bad_seconds');
              s.seconds = Math.round(n);
            }
            if (body.enabled !== undefined) {
              if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'bad_enabled');
              s.enabled = body.enabled;
            }
          });
          return json(200, manifest);
        }

        if (req.method === 'DELETE') {
          const { manifest } = await mutate(store, (m) => {
            const i = m.slides.findIndex((x) => x.id === id);
            if (i < 0) throw new HttpError(404, 'not_found');
            m.slides.splice(i, 1);
          });
          try { await store.delete('img/' + id); } catch (e) { /* 檔案殘留不影響播放 */ }
          return json(200, manifest);
        }
      }

      if (parts[1] === 'order' && parts.length === 2 && req.method === 'POST') {
        const body = await readBody(req);
        if (!Array.isArray(body.ids)) throw new HttpError(400, 'bad_ids');
        const { manifest } = await mutate(store, (m) => {
          const byId = new Map(m.slides.map((s) => [s.id, s]));
          const seen = new Set();
          const first = [];
          for (const id of body.ids) {
            if (byId.has(id) && !seen.has(id)) { seen.add(id); first.push(byId.get(id)); }
          }
          const rest = m.slides.filter((s) => !seen.has(s.id));
          m.slides = first.concat(rest);
        });
        return json(200, manifest);
      }

      throw new HttpError(404, 'not_found');
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.code });
      console.error(e);
      return json(500, { error: 'server_error' });
    }
  };
}
