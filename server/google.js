// Kiểm tra "ID token" mà nút Đăng nhập bằng Google trả về: đúng chữ ký Google,
// đúng app (aud), chưa hết hạn, email đã xác minh. Không cần client secret.
// Dùng Web Crypto nên chạy được cả trên Cloudflare lẫn Node (khi chạy test).

// Client ID là thông tin công khai (nằm sẵn trong trang web), không phải bí mật.
export const CLIENT_ID = "514007534802-atqffhcr9i23hmn426vm87ipdq3uf7ve.apps.googleusercontent.com";
const CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const ISS = ["accounts.google.com", "https://accounts.google.com"];

let cache = { keys: null, until: 0 };
async function googleKeys() {
  if (cache.keys && Date.now() < cache.until) return cache.keys;
  const r = await fetch(CERTS);
  if (!r.ok) throw new Error("certs " + r.status);
  const maxAge = +(r.headers.get("cache-control") || "").match(/max-age=(\d+)/)?.[1] || 3600;
  cache = { keys: (await r.json()).keys, until: Date.now() + maxAge * 1000 };
  return cache.keys;
}

const bytes = (s) => {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b.padEnd(Math.ceil(b.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
};
const text = (s) => new TextDecoder().decode(bytes(s));
const ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

// Trả về { sub, email, name } nếu hợp lệ, ném lỗi nếu không.
export async function verifyIdToken(token, { keys, aud = CLIENT_ID, now = Date.now() } = {}) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("token sai dạng");
  const [h, p, s] = parts;
  let head, body;
  try {
    head = JSON.parse(text(h));
    body = JSON.parse(text(p));
  } catch {
    throw new Error("token sai dạng");
  }
  if (head.alg !== "RS256") throw new Error("alg");
  const jwk = (keys || (await googleKeys())).find((k) => k.kid === head.kid);
  if (!jwk) throw new Error("không tìm thấy khóa");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, ALG, false, ["verify"]);
  const ok = await crypto.subtle.verify(ALG, key, bytes(s), new TextEncoder().encode(h + "." + p));
  if (!ok) throw new Error("sai chữ ký");
  if (!ISS.includes(body.iss)) throw new Error("iss");
  if (body.aud !== aud) throw new Error("aud");
  if (!(body.exp * 1000 > now - 60_000)) throw new Error("hết hạn");
  if (!body.sub || !body.email || body.email_verified === false) throw new Error("email chưa xác minh");
  return { sub: String(body.sub), email: String(body.email).toLowerCase(), name: String(body.name || "").slice(0, 80) };
}
