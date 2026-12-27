// Kiểm tra phần xác minh token đăng nhập Google bằng một cặp khóa tự tạo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyIdToken, CLIENT_ID } from "../netlify/lib/google.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keys = [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }];
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Date.now();
function token(over = {}, kid = "k1", key = privateKey) {
  const h = enc({ alg: "RS256", kid, typ: "JWT" });
  const p = enc({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "123", email: "A@Example.com", email_verified: true, name: "Bố", exp: Math.floor(now / 1000) + 3600, ...over });
  return h + "." + p + "." + sign("RSA-SHA256", Buffer.from(h + "." + p), key).toString("base64url");
}

test("token hợp lệ: trả về tài khoản, email viết thường", async () => {
  assert.deepEqual(await verifyIdToken(token(), { keys, now }), { sub: "123", email: "a@example.com", name: "Bố" });
});

test("từ chối token sai app, hết hạn, sai nơi cấp, chưa xác minh email", async () => {
  for (const [over, why] of [[{ aud: "app-khac" }, /aud/], [{ exp: Math.floor(now / 1000) - 600 }, /hết hạn/], [{ iss: "evil.com" }, /iss/], [{ email_verified: false }, /xác minh/]])
    await assert.rejects(verifyIdToken(token(over), { keys, now }), why);
});

test("từ chối chữ ký giả và khóa lạ", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  await assert.rejects(verifyIdToken(token({}, "k1", other), { keys, now }), /chữ ký/);
  await assert.rejects(verifyIdToken(token({}, "k9"), { keys, now }), /khóa/);
  const [h, , s] = token().split(".");
  await assert.rejects(verifyIdToken(h + "." + enc({ iss: "accounts.google.com", aud: CLIENT_ID, sub: "999", email: "x@y.z", exp: 9e9 }) + "." + s, { keys, now }), /chữ ký/);
  await assert.rejects(verifyIdToken("abc", { keys, now }), /sai dạng/);
});
