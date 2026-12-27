// Kiểm tra "ID token" mà nút Đăng nhập bằng Google trả về: đúng chữ ký Google,
// đúng app (aud), chưa hết hạn, email đã xác minh. Không cần client secret.
import { createPublicKey, verify } from "node:crypto";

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

const b64 = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

// Trả về { sub, email, name } nếu hợp lệ, ném lỗi nếu không.
export async function verifyIdToken(token, { keys, aud = CLIENT_ID, now = Date.now() } = {}) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("token sai dạng");
  const [h, p, s] = parts;
  const head = JSON.parse(b64(h).toString());
  const body = JSON.parse(b64(p).toString());
  if (head.alg !== "RS256") throw new Error("alg");
  const jwk = (keys || (await googleKeys())).find((k) => k.kid === head.kid);
  if (!jwk) throw new Error("không tìm thấy khóa");
  const ok = verify("RSA-SHA256", Buffer.from(h + "." + p), createPublicKey({ key: jwk, format: "jwk" }), b64(s));
  if (!ok) throw new Error("sai chữ ký");
  if (!ISS.includes(body.iss)) throw new Error("iss");
  if (body.aud !== aud) throw new Error("aud");
  if (!(body.exp * 1000 > now - 60_000)) throw new Error("hết hạn");
  if (!body.sub || !body.email || body.email_verified === false) throw new Error("email chưa xác minh");
  return { sub: String(body.sub), email: String(body.email).toLowerCase(), name: String(body.name || "").slice(0, 80) };
}
