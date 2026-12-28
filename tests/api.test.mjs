// Kiểm tra /api/* (server/api.js) với một D1 giả dựng bằng SQLite của Node.
// Gemini và khóa Google cũng được giả lập, nên chạy không cần mạng.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync, sign } from "node:crypto";
import { handle } from "../server/api.js";
import { CLIENT_ID } from "../server/google.js";

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  return {
    raw: db,
    prepare(sql) {
      let args = [];
      const st = {
        bind: (...a) => ((args = a), st),
        first: async () => db.prepare(sql).get(...args) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...args) }),
        run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
      };
      return st;
    },
  };
}

let env;
beforeEach(() => { env = { DB: fakeD1() }; });
const call = (path, { method = "POST", body, opts } = {}) =>
  handle(new Request("https://x.test" + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, opts).then(async (r) => ({ status: r.status, j: await r.json() }));

test("đồng bộ: đọc bản trống, ghi thao tác, đọc lại đúng", async () => {
  assert.deepEqual((await call("/api/data?code=abcdefgh12", { method: "GET" })).j.dishes, {});
  const ops = [{ c: "meals", i: "2026-12-28_toi", d: { s: { man0: "m01" } } }, { c: "shop", i: "x_1", d: { v: 1 } }];
  assert.equal((await call("/api/data?code=abcdefgh12", { body: { ops } })).status, 200);
  await call("/api/data?code=abcdefgh12", { body: { ops: [{ c: "shop", i: "x_1", d: null }] } });
  const { j } = await call("/api/data?code=abcdefgh12", { method: "GET" });
  assert.deepEqual(j.meals["2026-12-28_toi"], { s: { man0: "m01" } });
  assert.deepEqual(j.shop, {});
});

test("đồng bộ: hai máy ghi cùng lúc không mất thao tác nào", async () => {
  await Promise.all([...Array(8)].map((_, n) => call("/api/data?code=abcdefgh12", { body: { ops: [{ c: "shop", i: "k" + n, d: { v: 1 } }] } })));
  const { j } = await call("/api/data?code=abcdefgh12", { method: "GET" });
  assert.equal(Object.keys(j.shop).length, 8);
});

test("đồng bộ: từ chối mã sai và thao tác lạ", async () => {
  assert.equal((await call("/api/data?code=AB", { method: "GET" })).status, 400);
  assert.equal((await call("/api/data?code=abcdefgh12", { body: { ops: [{ c: "hack", i: "x", d: {} }] } })).status, 400);
  assert.equal((await call("/api/khong-co")).status, 404);
});

test("AI: cần mã gia đình đã đồng bộ, đếm lượt mỗi ngày", async () => {
  env.GEMINI_API_KEY = "khoa-gia";
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked++; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"dishes":[{"n":"cá kho","t":"man","p":"ca","g":["cá basa 150g"],"q":true,"k":true}]}' }] } }] })); };
  try {
    assert.equal((await call("/api/suggest", { body: { code: "abcdefgh12", text: "cá" } })).status, 403);
    await call("/api/data?code=abcdefgh12", { body: { ops: [{ c: "settings", i: "main", d: {} }] } });
    const ok = await call("/api/suggest", { body: { code: "abcdefgh12", text: "cá", mode: "item" } });
    assert.deepEqual(ok.j.dishes[0], { n: "Cá kho", t: "man", p: "ca", g: ["cá basa 150g"], q: true, k: true });
    for (let n = 1; n < 30; n++) await call("/api/suggest", { body: { code: "abcdefgh12", text: "cá" } });
    const over = await call("/api/suggest", { body: { code: "abcdefgh12", text: "cá" } });
    assert.equal(over.status, 429);
    assert.equal(asked, 30);
  } finally { globalThis.fetch = real; }
});

test("cách nấu: món đã lưu trả ngay, không tốn lượt, không cần khóa AI", async () => {
  env.DB.raw.prepare("INSERT INTO recipes (k, data) VALUES (?, ?)").run("ca-kho-to~nam", JSON.stringify({ time: "30 phút", steps: ["a", "b"], tip: "" }));
  const r = await call("/api/recipe", { body: { n: "Cá kho tộ", regions: ["nam"] } });
  assert.deepEqual(r.j, { recipe: { time: "30 phút", steps: ["a", "b"], tip: "" }, cached: true });
});

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keys = [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }];
const tok = (sub, email) => {
  const e = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const h = e({ alg: "RS256", kid: "k1" }), p = e({ iss: "accounts.google.com", aud: CLIENT_ID, sub, email, name: email.split("@")[0], email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 });
  return h + "." + p + "." + sign("RSA-SHA256", Buffer.from(h + "." + p), privateKey).toString("base64url");
};

test("đăng nhập: gắn tài khoản vào gia đình, máy khác đăng nhập thấy đúng gia đình", async () => {
  const opts = { keys };
  const bo = tok("1", "bo@gmail.com"), me = tok("2", "me@gmail.com");
  assert.equal((await call("/api/auth", { body: { credential: bo }, opts })).j.linked, null);
  await call("/api/auth", { body: { credential: bo, action: "link", code: "giadinh123" }, opts });
  const r = await call("/api/auth", { body: { credential: me, action: "link", code: "giadinh123" }, opts });
  assert.deepEqual(r.j.members.map((m) => m.email), ["bo@gmail.com", "me@gmail.com"]);
  // gắn lại cùng gia đình không đổi thứ tự
  await call("/api/auth", { body: { credential: bo, action: "link", code: "giadinh123" }, opts });
  const again = await call("/api/auth", { body: { credential: bo }, opts });
  assert.equal(again.j.linked, "giadinh123");
  assert.deepEqual(again.j.members.map((m) => m.email), ["bo@gmail.com", "me@gmail.com"]);
  // chuyển sang gia đình khác thì rời gia đình cũ
  await call("/api/auth", { body: { credential: me, action: "link", code: "giadinh999" }, opts });
  assert.deepEqual((await call("/api/auth", { body: { credential: bo }, opts })).j.members.map((m) => m.email), ["bo@gmail.com"]);
  assert.equal((await call("/api/auth", { body: { credential: "x.y.z" }, opts })).status, 401);
});

test("ảnh tủ lạnh: gửi ảnh cho AI, làm sạch danh sách, giới hạn lượt riêng", async () => {
  env.GEMINI_API_KEY = "khoa-gia";
  const real = globalThis.fetch;
  let sent;
  globalThis.fetch = async (_u, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"items":["Thịt Ba Chỉ 300g","trứng gà 6 quả","trứng gà 6 quả","<b>cà</b>",5]}' }] } }] })); };
  try {
    await call("/api/data?code=abcdefgh12", { body: { ops: [{ c: "settings", i: "main", d: {} }] } });
    assert.equal((await call("/api/scan", { body: { code: "abcdefgh12", images: [] } })).status, 400);
    assert.equal((await call("/api/scan", { body: { code: "abcdefgh12", images: ["không phải base64!"] } })).status, 400);
    const ok = await call("/api/scan", { body: { code: "abcdefgh12", images: ["QUJD"] } });
    assert.deepEqual(ok.j.items, ["thịt ba chỉ 300g", "trứng gà 6 quả", " b cà /b"].map((x) => x.trim()));
    assert.equal(sent.contents[0].parts[1].inline_data.data, "QUJD");
    for (let n = 1; n < 20; n++) await call("/api/scan", { body: { code: "abcdefgh12", images: ["QUJD"] } });
    assert.equal((await call("/api/scan", { body: { code: "abcdefgh12", images: ["QUJD"] } })).status, 429);
    // lượt gợi ý món vẫn còn
    globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"dishes":[]}' }] } }] }));
    assert.notEqual((await call("/api/suggest", { body: { code: "abcdefgh12", text: "cá" } })).status, 429);
  } finally { globalThis.fetch = real; }
});

test("Mini App Zalo: cho phép gọi từ tên miền khác", async () => {
  const pre = await handle(new Request("https://x.test/api/data?code=abcdefgh12", { method: "OPTIONS" }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  const r = await handle(new Request("https://x.test/api/data?code=abcdefgh12"), env);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
});

test("đăng nhập Zalo: hỏi Zalo kèm appsecret_proof, gắn vào gia đình", async () => {
  const { createHmac } = await import("node:crypto");
  let seen;
  const zfetch = async (url, init) => {
    seen = { url, h: init.headers };
    return init.headers.access_token === "tok-ok"
      ? new Response(JSON.stringify({ id: "123456789", name: "Mẹ Bin" }))
      : new Response(JSON.stringify({ error: 452, message: "Invalid access token" }));
  };
  const opts = { fetch: zfetch };
  // chưa cài khóa bí mật
  assert.equal((await call("/api/auth", { body: { zalo: "tok-ok" }, opts })).status, 503);
  env.ZALO_APP_SECRET = "bi-mat";
  const first = await call("/api/auth", { body: { zalo: "tok-ok" }, opts });
  assert.equal(first.status, 200);
  assert.equal(first.j.linked, null);
  assert.match(seen.url, /^https:\/\/graph\.zalo\.me\/v2\.0\/me\?fields=id,name$/);
  assert.equal(seen.h.appsecret_proof, createHmac("sha256", "bi-mat").update("tok-ok").digest("hex"));
  const link = await call("/api/auth", { body: { zalo: "tok-ok", action: "link", code: "abcdefgh12" }, opts });
  assert.equal(link.j.linked, "abcdefgh12");
  assert.deepEqual(link.j.members, [{ email: "", name: "Mẹ Bin" }]);
  assert.equal((await call("/api/auth", { body: { zalo: "tok-sai" }, opts })).status, 401);
});

test("thêm món từ link: đọc dữ liệu Recipe của trang, AI quy đổi về 1 người, kèm cách nấu", async () => {
  env.GEMINI_API_KEY = "khoa-gia";
  const real = globalThis.fetch;
  const page = `<html><head><title>Cá kho tộ ngon</title><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Recipe","name":"Cá kho tộ","recipeYield":"4 người","recipeIngredient":["600g cá basa","2 muỗng nước màu"],"recipeInstructions":[{"@type":"HowToStep","text":"Ướp cá 15 phút"},{"@type":"HowToStep","text":"Kho lửa nhỏ 25 phút"}]}]}</script></head><body>quảng cáo</body></html>`;
  let prompt;
  globalThis.fetch = async (u, init) => {
    if (String(u).startsWith("https://bep.test/")) return new Response(page, { headers: { "content-type": "text/html" } });
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"dishes":[{"n":"cá kho tộ","t":"man","p":"ca","g":["cá basa 150g"],"q":false,"k":true}],"time":"40 phút","steps":["Ướp cá","Kho lửa nhỏ"],"tip":""}' }] } }] }));
  };
  try {
    await call("/api/data?code=abcdefgh12", { body: { ops: [{ c: "settings", i: "main", d: {} }] } });
    assert.equal((await call("/api/import", { body: { code: "abcdefgh12", url: "file:///etc/passwd" } })).status, 400);
    assert.equal((await call("/api/import", { body: { code: "abcdefgh12", url: "http://localhost:8080/x" } })).status, 400);
    const r = await call("/api/import", { body: { code: "abcdefgh12", url: "https://bep.test/ca-kho" } });
    assert.deepEqual(r.j.dish, { n: "Cá kho tộ", t: "man", p: "ca", g: ["cá basa 150g"], q: false, k: true });
    assert.deepEqual(r.j.recipe, { time: "40 phút", steps: ["Ướp cá", "Kho lửa nhỏ"], tip: "" });
    assert.equal(r.j.src, "https://bep.test/ca-kho");
    assert.match(prompt, /600g cá basa/);
    assert.match(prompt, /Kho lửa nhỏ 25 phút/);
    assert.doesNotMatch(prompt, /quảng cáo/, "có dữ liệu Recipe thì bỏ chữ thừa trong trang");
  } finally { globalThis.fetch = real; }
});

test("lịch: link chỉ xem, đúng chuẩn iCalendar, tắt thì link hết dùng", async () => {
  const code = "abcdefgh12", ev = [{ i: "2026-12-28_toi", s: "20261228T183000", e: "20261228T193000", t: "🍚 Bữa tối: Cá kho tộ, Canh; rau ngót " + "nấu tôm ".repeat(12), d: "Nguyên liệu:\n- cá lóc 600 g" }, { i: "2026-12-28_radong", s: "20261227T200000", e: "20261227T201500", t: "❄️ Rã đông: cá lóc", d: "x", a: true }];
  const post = (b) => call("/api/cal", { body: { code, ...b } });
  assert.equal((await post({ action: "on", ev })).status, 403, "gia đình chưa có dữ liệu");
  await call("/api/data?code=" + code, { body: { ops: [{ c: "shop", i: "a", d: { v: 1 } }] } });
  assert.equal((await post({ action: "save", ev })).status, 404, "chưa bật");
  const { t } = (await post({ action: "on", ev })).j;
  assert.match(t, /^[a-f0-9]{32}$/);
  assert.equal((await post({ action: "on", ev })).j.t, t, "bật lần nữa vẫn một link");
  const get = (x) => handle(new Request("https://x.test/api/cal?t=" + x), env);
  const r = await get(t), body = await r.text();
  assert.match(r.headers.get("content-type"), /^text\/calendar/);
  assert.ok(!body.includes(code), "không lộ mã gia đình");
  for (const l of body.split("\r\n")) assert.ok(Buffer.byteLength(l) <= 75, l);
  const flat = body.replace(/\r\n /g, "");
  assert.ok(flat.includes("SUMMARY:🍚 Bữa tối: Cá kho tộ\\, Canh\\; rau ngót nấu tôm"));
  assert.ok(flat.includes("DESCRIPTION:Nguyên liệu:\\n- cá lóc 600 g\r\n"));
  assert.ok(flat.includes("DTSTART;TZID=Asia/Ho_Chi_Minh:20261228T183000"));
  assert.equal(flat.match(/BEGIN:VALARM/g).length, 1);
  assert.equal((await post({ action: "save", ev: [{ ...ev[0], s: "x\r\nBEGIN:VEVENT" }] })).status, 400);
  await post({ action: "save", ev: [] });
  assert.ok(!(await (await get(t)).text()).includes("BEGIN:VEVENT"));
  assert.equal((await get(code)).status, 404);
  await post({ action: "off" });
  assert.equal((await get(t)).status, 404);
});
