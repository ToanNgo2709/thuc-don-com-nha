// Kiểm tra tự động app trong trình duyệt thật (Chromium qua Playwright).
// Chạy: npm test   (lần đầu: npx playwright install chromium)
// Máy chủ /api/data được giả lập trong bộ nhớ, không chạm dữ liệu thật.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("../public/", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json" };
let server, base, browser;

before(async () => {
  server = http.createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    try {
      const body = await readFile(join(ROOT, path === "/" ? "index.html" : path.slice(1)));
      res.writeHead(200, { "content-type": TYPES[extname(path)] || "text/html; charset=utf-8" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
});
after(async () => {
  await browser?.close();
  server?.close();
});

const CSS_ESC = (x) => x.replace(/["\\]/g, "\\$&");
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function monday(offsetWeeks = 0) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offsetWeeks * 7);
  return d;
}
const dayKey = (i, w = 0) => { const d = monday(w); d.setDate(d.getDate() + i); return ymd(d); };
const MAIN = { comp: { man: 1, canh: 0, xao: 0, side: 1, trang: 1 }, days: [0, 1, 2, 3, 4, 5, 6], meals: ["toi"], smart: true, people: 2, extra: true };

// Mở app với dữ liệu ban đầu; nếu có server thì giả lập đồng bộ dùng chung.
async function open(data, { server: shared, hash = "buoc-1" } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/fonts.*/**", (r) => r.abort());
  await page.route("**/sw.js", (r) => r.fulfill({ status: 404 }));
  if (shared) {
    await page.route("**/api/data*", async (r) => {
      if (r.request().method() === "POST")
        for (const { c, i, d } of r.request().postDataJSON().ops) { shared[c] ||= {}; if (d === null) delete shared[c][i]; else shared[c][i] = d; }
      await r.fulfill({ json: JSON.parse(JSON.stringify(shared)) });
    });
  }
  await page.addInitScript(([d, sync]) => {
    if (!localStorage.getItem("comnha.v1")) localStorage.setItem("comnha.v1", JSON.stringify(d));
    localStorage.setItem("comnha.mute", "true");
    if (sync) localStorage.setItem("comnha.code", JSON.stringify("testfamily1"));
  }, [data, !!shared]);
  await page.goto(base + "#" + hash);
  await page.waitForTimeout(400);
  return { page, errors, close: () => ctx.close() };
}
async function spin(page) {
  await page.evaluate(() => { location.hash = "buoc-2"; });
  await page.click("#v-buoc-2 .spincard [data-spin]");
  await page.waitForFunction(() => !document.querySelector("#tmsg")?.textContent.includes("…") && document.querySelectorAll("#days .dish").length > 0, null, { timeout: 15000 });
  await page.waitForTimeout(4000);
  return page.evaluate(() => { const A = window.comnha, ds = A.dishes(); return A.keys().map((k) => Object.values(A.mealOf(k)).map((id) => ds[id])); });
}

test("quay cả tuần: đủ món, tối ngày thường là món nấu nhanh", async () => {
  const { page, errors, close } = await open({ dishes: {}, meals: {}, settings: { main: MAIN } });
  const week = await spin(page);
  assert.equal(week.length, 7);
  for (const meal of week) assert.equal(meal.filter(Boolean).length, 3);
  for (let i = 0; i < 5; i++) assert.ok(week[i][0].q, `tối thứ ${i + 2} phải là món nấu nhanh`);
  assert.deepEqual(errors, []);
  await close();
});

test("chọn cả miền Bắc và miền Nam: chỉ ẩn món cả hai miền ít ăn, giữ tên miền Bắc", async () => {
  const { page, close } = await open({ dishes: {}, meals: {}, settings: { main: { ...MAIN, regions: ["bac", "nam"] } } });
  const pressed = await page.$$eval("#creg [aria-pressed=true]", (x) => x.map((e) => e.dataset.reg));
  const r = await page.evaluate(() => { const d = window.comnha.dishes(); return { dong: d.m55.hidden, giang: d.c25.hidden, nem: d.m07.n }; });
  assert.deepEqual(pressed, ["bac", "nam"]);
  assert.deepEqual(r, { dong: false, giang: false, nem: "Nem rán" });
  await page.click("#creg [data-reg=bac]");
  await page.waitForTimeout(200);
  const r2 = await page.evaluate(() => { const d = window.comnha.dishes(); return { dong: d.m55.hidden, nem: d.m07.n }; });
  assert.deepEqual(r2, { dong: true, nem: "Chả giò" });
  await close();
});

test("miền Nam: ẩn món miền Bắc, đổi tên món", async () => {
  const { page, close } = await open({ dishes: {}, meals: {}, settings: { main: { ...MAIN, region: "nam" } } });
  const r = await page.evaluate(() => { const d = window.comnha.dishes(); return { dong: d.m55.hidden, nem: d.m07.n, dau: d.m24.n }; });
  assert.deepEqual(r, { dong: true, nem: "Chả giò", dau: "Đậu hũ sốt cà chua" });
  await close();
});

test("nhà mình không ăn bò, hải sản: quay không ra món đó", async () => {
  const { page, close } = await open({ dishes: {}, meals: {}, settings: { main: { ...MAIN, avoid: ["bò", "hải sản", "khổ qua"] } } });
  for (let n = 0; n < 3; n++) {
    const week = await spin(page);
    for (const d of week.flat().filter(Boolean)) {
      assert.notEqual(d.p, "bo", d.n);
      // nguyên liệu hải sản tươi (mắm tôm là gia vị, không tính)
      assert.ok(!d.g.some((g) => /^(tôm|tép|mực|cua|ghẹ|nghêu|ngao|hến)( |$)/i.test(g)), d.n);
      assert.ok(!/khổ qua/i.test(d.n + " " + d.g.join(" ")), d.n);
    }
  }
  await close();
});

test("không lặp món của tuần trước", async () => {
  const prev = {};
  const ids = ["m01", "m02", "m06", "m08", "m10", "m14", "m15"];
  ids.forEach((id, i) => { prev[dayKey(i, -1) + "_toi"] = { s: { man0: id, side0: "c02", trang0: "t01" } }; });
  const { page, close } = await open({ dishes: {}, meals: prev, settings: { main: MAIN } });
  let repeats = 0, total = 0;
  for (let n = 0; n < 4; n++) {
    const week = await spin(page);
    for (const meal of week) { total++; if (ids.includes(meal[0]?.id)) repeats++; }
  }
  assert.ok(repeats / total < 0.15, `lặp ${repeats}/${total} món mặn của tuần trước`);
  await close();
});

test("tủ lạnh: quay ưu tiên đồ trong tủ, Đã nấu trừ tủ và có hoàn tác", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m11", side0: "x08", trang0: "t02" } } };
  const fr = [{ n: "trứng gà", q: 10, u: "" }, { n: "bông cải xanh", q: 400, u: "g" }];
  const shared = { dishes: {}, meals, settings: { main: MAIN, fridge: { items: fr } }, shop: {} };
  const { page, close } = await open(shared, { server: shared, hash: "buoc-3" });
  await page.click("[data-cook]");
  await page.waitForTimeout(400);
  assert.deepEqual(shared.settings.fridge.items, [{ n: "trứng gà", q: 2, u: "" }]);
  assert.equal(shared.meals[dayKey(0) + "_toi"].done, true);
  await page.click("#tact");
  await page.waitForTimeout(400);
  assert.equal(shared.settings.fridge.items.length, 2);
  assert.equal(shared.meals[dayKey(0) + "_toi"].done, false);
  await close();
});

test("đi chợ: chia theo quầy, dấu tích đồng bộ giữa hai máy", async () => {
  const meals = {};
  ["m17", "m59", "m21", "m11", "m36", "m77", "m03"].forEach((id, i) => { meals[dayKey(i) + "_toi"] = { s: { man0: id, side0: "c02", trang0: "t05" } }; });
  const shared = { dishes: {}, meals, settings: { main: MAIN }, shop: {} };
  const A = await open(shared, { server: shared, hash: "buoc-3" });
  const B = await open(shared, { server: shared, hash: "buoc-3" });
  await A.page.click("#nav [data-v=di-cho]");
  await B.page.click("#nav [data-v=di-cho]");
  const heads = await A.page.$$eval(".cathead", (x) => x.map((e) => e.firstChild.textContent.trim()));
  assert.deepEqual(heads, ["Thịt, cá, trứng", "Rau, củ, nấm", "Đậu hũ, đồ khô, đồ làm sẵn", "Trái cây, tráng miệng"]);
  const id = await A.page.$eval("#shop [data-sh]", (e) => e.dataset.sh);
  await A.page.click(`[data-sh="${id}"]`);
  await A.page.waitForTimeout(400);
  await B.page.evaluate(() => dispatchEvent(new Event("visibilitychange")));
  await B.page.waitForTimeout(500);
  assert.equal(await B.page.$eval(`[data-sh="${id}"]`, (e) => e.checked), true);
  await A.close();
  await B.close();
});

test("sao lưu rồi khôi phục giữ nguyên dữ liệu", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m01", side0: "c01", trang0: "t01" } } };
  const { page, close } = await open({ dishes: { uabc: { n: "Món nhà", t: "man", p: "heo", g: ["thịt 100g"], custom: true } }, meals, settings: { main: MAIN } });
  await page.evaluate(() => document.getElementById("sync").showModal());
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#bexp")]);
  const file = await dl.path();
  await page.evaluate(() => { localStorage.setItem("comnha.v1", JSON.stringify({ dishes: {}, meals: {}, settings: {} })); });
  await page.reload();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => Object.keys(window.comnha.S.dishes).length), 0);
  page.on("dialog", (d) => d.accept());
  await page.evaluate(() => document.getElementById("sync").showModal());
  await page.setInputFiles("#bfile", file);
  await page.waitForTimeout(400);
  const r = await page.evaluate(() => ({ n: window.comnha.S.dishes.uabc?.n, m: Object.keys(window.comnha.S.meals).length }));
  assert.deepEqual(r, { n: "Món nhà", m: 1 });
  await close();
});

test("trỏ vào món hiện cách nấu, lần sau lấy từ bộ nhớ", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c01", trang0: "t01" } } };
  const data = { dishes: {}, meals, settings: { main: MAIN } };
  const { page, errors, close } = await open(data, { hash: "buoc-2", server: JSON.parse(JSON.stringify(data)) });
  let calls = 0;
  await page.route("**/api/recipe", async (r) => { calls++; await r.fulfill({ json: { recipe: { time: "40 phút", steps: ["Ướp cá.", "Kho lửa nhỏ."], tip: "Dùng nồi đất." } } }); });
  await page.hover(".dish[data-dish=m17]");
  await page.waitForSelector("#rpop:not([hidden]) ol li");
  assert.match(await page.textContent("#rpop"), /Kho lửa nhỏ/);
  await page.mouse.move(5, 5);
  await page.waitForSelector("#rpop", { state: "hidden" });
  await page.hover(".dish[data-dish=m17]");
  await page.waitForSelector("#rpop:not([hidden]) ol li");
  assert.equal(calls, 1);
  assert.deepEqual(errors, []);
  await close();
});

test("gửi thực đơn qua Zalo: chép sẵn nội dung rồi mở Zalo", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c01", trang0: "t01" } } };
  const { page, errors, close } = await open({ dishes: {}, meals, settings: { main: MAIN } }, { hash: "buoc-3" });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  await page.context().route("https://chat.zalo.me/**", (r) => r.fulfill({ body: "zalo" }));
  await page.click("#copyweek");
  assert.ok(await page.isVisible("#shr"));
  assert.match(await page.textContent("#shpre"), /^Thực đơn tuần/);
  const [tab] = await Promise.all([page.context().waitForEvent("page"), page.click("#shr [data-sh=zalo]")]);
  assert.match(tab.url(), /chat\.zalo\.me/);
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^Thực đơn tuần[\s\S]*Cá kho/);
  assert.ok(!(await page.isVisible("#shr")));
  assert.deepEqual(errors, []);
  await close();
});

test("âm lịch đúng, ngày chay chỉ quay ra món chay", async () => {
  const { page, errors, close } = await open({ dishes: {}, meals: {}, settings: { main: { ...MAIN, chay: "tutrai" } } });
  const l = await page.evaluate(() => [["2026-02-17"], ["2026-03-03"], ["2025-07-25"]].map(([d]) => window.comnha.lunarOf(d)));
  assert.deepEqual(l.map((x) => [x.day, x.mon, x.leap]), [[1, 1, false], [15, 1, false], [1, 6, true]]);
  // tứ trai có 4 ngày mỗi tháng âm: trong 3 tuần tới chắc chắn gặp
  let veg = [];
  for (let n = 0; n < 3 && !veg.length; n++) {
    veg = await page.evaluate(() => window.comnha.keys().filter((k) => window.comnha.chayDay(k.slice(0, 10))));
    if (!veg.length) await page.click("#next");
  }
  assert.ok(veg.length, "phải có ngày chay");
  for (let n = 0; n < 2; n++) {
    await spin(page);
    const bad = await page.evaluate((ks) => { const A = window.comnha, ds = A.dishes(); return ks.flatMap((k) => Object.values(A.mealOf(k)).map((id) => ds[id]).filter((d) => d && !A.isChay(d)).map((d) => d.n)); }, veg);
    assert.deepEqual(bad, []);
    const ings = await page.evaluate((ks) => { const A = window.comnha, ds = A.dishes(); return ks.flatMap((k) => Object.values(A.mealOf(k)).flatMap((id) => ds[id]?.g || [])); }, veg);
    assert.ok(!ings.some((g) => /^(thịt|sườn|gà|cá|tôm|mực|trứng|bò)( |$)/.test(g)), ings.join(", "));
  }
  assert.match(await page.textContent("#days"), /ăn chay/);
  assert.deepEqual(errors, []);
  await close();
});

test("ăn ngoài: bữa đó không quay món, không tính đi chợ", async () => {
  const { page, errors, close } = await open({ dishes: {}, meals: {}, settings: { main: MAIN } }, { hash: "buoc-2" });
  const k = dayKey(2) + "_toi";
  await page.click(`[data-out="${k}"]`);
  assert.equal(await page.evaluate((k) => window.comnha.S.meals[k]?.out, k), true);
  await spin(page);
  const r = await page.evaluate((k) => ({ out: window.comnha.S.meals[k], inKeys: window.comnha.keys().includes(k), n: window.comnha.keys().length }), k);
  assert.deepEqual(r, { out: { out: true }, inKeys: false, n: 6 });
  await page.click(`[data-out="${k}"]`);
  assert.equal(await page.evaluate((k) => window.comnha.keys().includes(k), k), true);
  assert.deepEqual(errors, []);
  await close();
});

test("thả tim ở thực đơn, chế độ đang nấu có hẹn giờ", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c01", trang0: "t01" } } };
  const data = { dishes: {}, meals, settings: { main: MAIN } };
  const { page, errors, close } = await open(data, { hash: "buoc-3", server: JSON.parse(JSON.stringify(data)) });
  await page.click('[data-hrt="m17"]');
  assert.equal(await page.evaluate(() => window.comnha.S.dishes.m17?.fav), true);
  await page.route("**/api/recipe", (r) => r.fulfill({ json: { recipe: { time: "40 phút", steps: ["Ướp cá 15 phút.", "Kho lửa nhỏ 25–30 phút."], tip: "Dùng nồi đất." } } }));
  await page.hover('.dn[data-dish="m17"]');
  await page.click("#rpop [data-ckgo]");
  assert.ok(await page.isVisible("#cookm"));
  assert.match(await page.textContent("#ckstep"), /Chuẩn bị/);
  await page.click("#cknext");
  await page.click("#cknext");
  assert.match(await page.textContent("#ckstep"), /Bước 2\/2/);
  await page.click('[data-tm="25"]');
  assert.match(await page.textContent("#cktm"), /2[45]:\d\d/);
  await page.keyboard.press("Escape");
  assert.ok(!(await page.isVisible("#cookm")));
  assert.deepEqual(errors, []);
  await close();
});

// Nút Google giả: bấm vào là gọi callback như Google thật.
test("chụp tủ lạnh: AI liệt kê đồ, bỏ chọn thứ nhận nhầm rồi thêm vào tủ", async () => {
  const shared = { dishes: {}, meals: {}, settings: { main: MAIN, fridge: { items: [{ n: "cà chua", q: 2, u: "quả" }] } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "tu-lanh" });
  let sent;
  await page.route("**/api/scan", (r) => { sent = r.request().postDataJSON(); r.fulfill({ json: { items: ["thịt ba chỉ 300g", "trứng gà 6 quả", "cà chua 4 quả", "bia"] } }); });
  const jpg = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 3000; c.height = 2000; c.getContext("2d").fillRect(0, 0, 3000, 2000); return c.toDataURL("image/jpeg").split(",")[1]; });
  await page.setInputFiles("#fcamin", { name: "tu.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpg, "base64") });
  await page.waitForSelector("#scan[open]");
  // ảnh đã thu nhỏ trước khi gửi
  const dim = await page.evaluate((b) => new Promise((ok) => { const i = new Image(); i.onload = () => ok([i.width, i.height]); i.src = "data:image/jpeg;base64," + b; }), sent.images[0]);
  assert.deepEqual(dim, [1280, 853]);
  assert.equal(sent.code, "testfamily1");
  const rows = page.locator("#sclist label");
  assert.equal(await rows.count(), 4);
  assert.equal(await rows.nth(2).locator("input[type=checkbox]").isChecked(), false, "cà chua đã có trong tủ: không chọn sẵn");
  await rows.nth(3).locator("input[type=checkbox]").uncheck();
  await rows.nth(1).locator("input[type=text]").fill("trứng gà 10 quả");
  assert.equal(await page.textContent("#scok"), "Thêm 2 thứ vào tủ");
  await page.click("#scok");
  await page.waitForTimeout(500);
  const names = shared.settings.fridge.items.map((f) => [f.n, f.q, f.u]);
  assert.deepEqual(names, [["cà chua", 2, "quả"], ["thịt ba chỉ", 300, "g"], ["trứng gà", 10, "quả"]]);
  assert.deepEqual(errors, []);
  await close();
});

test("Mini App Zalo: gọi máy chủ bằng địa chỉ đầy đủ, chia sẻ và đăng nhập qua Zalo", async () => {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 800 } });
  const page = await ctx.newPage();
  const errors = [], calls = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/fonts.*/**", (r) => r.abort());
  await page.route("https://buacomnha.pages.dev/api/**", async (r) => {
    const u = new URL(r.request().url()), b = r.request().postDataJSON();
    calls.push([u.pathname, b]);
    if (u.pathname === "/api/auth") return r.fulfill({ json: b.action === "link" ? { user: { email: "", name: "Mẹ Bin" }, linked: b.code, members: [{ email: "", name: "Mẹ Bin" }, { email: "", name: "Bố Bin" }] } : { user: { email: "", name: "Mẹ Bin" }, linked: null, members: [] } });
    r.fulfill({ json: { dishes: {}, meals: {}, settings: { main: MAIN }, shop: {} } });
  });
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c01", trang0: "t01" } } };
  await page.addInitScript((d) => {
    window.COMNHA_ZALO = 1; window.COMNHA_API = "https://buacomnha.pages.dev";
    window.__shared = []; window.zmpApi = { getAccessToken: async () => "tok-zalo", openShareSheet: async (o) => { window.__shared.push(o); return {}; }, openWebview: async () => {} };
    if (!localStorage.getItem("comnha.v1")) localStorage.setItem("comnha.v1", JSON.stringify(d));
    localStorage.setItem("comnha.mute", "true");
  }, { dishes: {}, meals, settings: { main: MAIN } });
  await page.goto(base + "#buoc-3");
  await page.waitForTimeout(400);
  await page.click("#copyweek");
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared[0].type, "text");
  assert.match(shared[0].data.text, /^Thực đơn tuần[\s\S]*Cá kho/);
  assert.ok(!(await page.isVisible("#shr")), "không mở bảng chọn Zalo/Messenger");
  await page.click("#syncbtn");
  assert.equal(await page.locator("#gbtn").count(), 0, "không có nút Google trong Zalo");
  await page.click("#zbtn");
  await page.waitForTimeout(600);
  const auth = calls.filter(([p]) => p === "/api/auth").map(([, b]) => b);
  assert.equal(auth[0].zalo, "tok-zalo");
  assert.equal(auth[1].action, "link");
  assert.ok(calls.some(([p]) => p === "/api/data"), "đồng bộ đi tới buacomnha.pages.dev");
  assert.match(await page.textContent("#sbody"), /Mẹ Bin[\s\S]*Cùng gia đình: Bố Bin/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("đi chợ: tick đã mua thì tự vào tủ lạnh, bỏ tick thì lấy ra đúng phần đó", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c02", trang0: "t05" } } };
  const shared = { dishes: {}, meals, settings: { main: MAIN, fridge: { items: [{ n: "trứng gà", q: 2, u: "quả" }] } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "di-cho" });
  const rows = await page.$$eval("#shop .shop:not(.got) [data-sh]", (x) => x.map((e) => [e.dataset.sh, e.closest("label").querySelector(".qty")?.textContent || ""]));
  assert.ok(rows.length >= 2, "có ít nhất 2 thứ cần mua");
  const before = JSON.stringify(shared.settings.fridge.items);
  for (const [id] of rows) await page.click(`[data-sh="${CSS_ESC(id)}"]`);
  await page.waitForTimeout(500);
  const items = shared.settings.fridge.items;
  assert.ok(items.length > 1, "đồ mua đã vào tủ");
  // món đã tick vẫn ở danh sách cần mua, vẫn tick được bỏ
  const still = await page.$$eval("#shop .shop:not(.got) [data-sh]", (x) => x.map((e) => [e.dataset.sh, e.checked, e.disabled]));
  assert.deepEqual(still.map((x) => x[0]).sort(), rows.map((x) => x[0]).sort());
  assert.ok(still.every(([, c, d]) => c && !d));
  for (const [id] of rows) await page.click(`[data-sh="${CSS_ESC(id)}"]`);
  await page.waitForTimeout(500);
  assert.equal(JSON.stringify(shared.settings.fridge.items), before, "bỏ tick: tủ lạnh trở lại như cũ");
  assert.deepEqual(errors, []);
  await close();
});

test("đi chợ: ước tính tiền chợ, sửa giá theo nhà mình", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c02", trang0: "t05" } } };
  const shared = { dishes: {}, meals, settings: { main: MAIN }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "di-cho" });
  const total = async () => +(await page.textContent("#shopcost b")).replace(/[^0-9]/g, "");
  const t1 = await total();
  assert.ok(t1 > 10000, "có tổng tiền ước tính");
  const btn = page.locator("#shop [data-pr]").first();
  assert.match(await btn.textContent(), /^~\d|\+ giá/);
  const name = await btn.getAttribute("data-pr");
  page.once("dialog", (d) => d.accept("9999000"));
  await btn.click();
  await page.waitForTimeout(400);
  assert.ok(shared.settings.prices.p[name + "|" + (await btn.getAttribute("data-pu"))] === 9999000, "giá đã lưu");
  assert.ok((await total()) > t1, "tổng tiền tính theo giá mới");
  assert.equal(await page.isChecked(`#shop label:has([data-pr="${name}"]) input`), false, "bấm giá không tick món");
  assert.deepEqual(errors, []);
  await close();
});

test("ngân sách tuần: quay vừa mức đặt, chi tiêu còn nguyên sau khi nấu", async () => {
  const shared = { dishes: {}, meals: {}, settings: { main: MAIN }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared });
  const cost = async () => { await page.evaluate(() => { location.hash = "di-cho"; }); await page.waitForTimeout(200); return +(await page.textContent("#shopcost b")).replace(/[^0-9]/g, ""); };
  for (const [txt, want] of [["abc", undefined], ["1tr2", 1200000], ["1,5 triệu", 1500000], ["850.000", 850000], ["700", 700000]]) {
    await page.fill("#budin", txt);
    await page.click("#budf button");
    await page.waitForTimeout(100);
    assert.equal(shared.settings.budget?.w, want, txt);
  }
  // mức quá thấp vẫn ra đủ món và báo vượt; lấy mức cao hơn giá rẻ nhất đó thì phải quay vừa
  await page.click('#cbud [data-bud="0"]');
  const free = [];
  for (let i = 0; i < 3; i++) { await spin(page); free.push(await cost()); }
  const avg = free.reduce((a, b) => a + b) / free.length, goal = Math.round((avg * 0.75) / 1000) * 1000;
  await page.evaluate(() => { location.hash = "buoc-1"; });
  await page.fill("#budin", String(goal));
  await page.click("#budf button");
  for (let i = 0; i < 3; i++) {
    const week = await spin(page);
    for (const meal of week) assert.equal(meal.filter(Boolean).length, 3);
    const c = await cost();
    assert.ok(c <= goal, `${c} phải trong ngân sách ${goal} (không đặt: ${avg})`);
    assert.match(await page.textContent("#shopbud"), /còn dư/);
  }
  // mua hết rồi nấu hết: tiền đã chi không bị tụt
  const before = await cost();
  for (;;) { const b = page.locator("#shop input:not(:checked):not(:disabled)").first(); if (!(await b.count())) break; await b.click(); }
  assert.equal(await cost(), before);
  await page.evaluate(() => { location.hash = "buoc-3"; });
  await page.click('#stab [data-st="menu"]').catch(() => {});
  for (;;) { const b = page.locator('#menu [data-cook][aria-pressed="false"]').first(); if (!(await b.count())) break; await b.click(); }
  assert.equal(await cost(), before, "nấu xong vẫn tính tiền đã mua");
  // mức không thể đạt
  await page.evaluate(() => { location.hash = "buoc-1"; });
  await page.fill("#budin", "50k");
  await page.click("#budf button");
  await cost();
  assert.match(await page.textContent("#shopbud"), /vượt/);
  assert.deepEqual(errors, []);
  await close();
});

// tuần sau: bữa nào cũng chưa tới, bài kiểm tra chạy ngày nào cũng như nhau
const nextWeekMeals = () => Object.fromEntries(["m17", "m01", "m02", "m06", "m08", "m10", "m14"].map((id, i) => [dayKey(i, 1) + "_toi", { s: { man0: id, side0: "c0" + (i + 1), trang0: "t0" + (i + 1) } }]));
const digits = async (page, sel) => +(await page.textContent(sel)).replace(/[^0-9]/g, "");

test("ghi tiền chợ thật: nhiều lần đi chợ, thay phần ước tính, xóa được", async () => {
  const shared = { dishes: {}, meals: nextWeekMeals(), settings: { main: MAIN, budget: { w: 3000000 } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "di-cho" });
  await page.click("#next");
  const est = await digits(page, "#shopcost b");
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 2000, `${msg}: ${a} / ${b}`);
  // lần 1: tích một thứ có giá rồi ghi tiền thật
  const row = page.locator("#shop label", { has: page.locator("[data-pr]", { hasText: "~" }) }).first();
  await row.locator("input").click();
  await page.waitForTimeout(200);
  const c1 = Object.values(shared.shop)[0].c;
  await page.click("#shopcost [data-pay]");
  assert.equal(await page.isChecked("#payall"), false, "đã tích sẵn thì không tự tích phần còn lại");
  await page.fill("#payin", "abc");
  await page.click("#payf button");
  assert.match(await page.textContent("#payn"), /Chưa hiểu/);
  await page.fill("#payin", "200k");
  await page.click("#payf button");
  near(await digits(page, "#shopcost b"), est - c1 + 200000, "tiền thật thay ước tính");
  // lần 2: mua hết phần còn lại
  await page.click("#shopcost [data-pay]");
  await page.check("#payall");
  await page.fill("#payin", "500");
  await page.click("#payf button");
  await page.waitForTimeout(400);
  assert.equal(await page.locator("#shop input:not(:checked)").count(), 0, "đã tích hết");
  assert.equal(await digits(page, "#shopcost b"), 700000);
  assert.ok(!(await page.textContent("#shopcost b")).includes("~"), "mua hết và ghi hết thì là số thật");
  const ps = Object.entries(shared.settings).filter(([k]) => k.startsWith("pay_" + dayKey(0, 1)));
  assert.equal(ps.length, 2);
  near(ps.reduce((t, [, p]) => t + p.e, 0), est, "tổng ước tính hai lần");
  // tuần khác không bị tính
  await page.click("#prev");
  assert.equal(await page.isVisible("#shopcost"), false);
  await page.click("#next");
  // xóa lần 2
  await page.click("#shopcost [data-pay]");
  page.once("dialog", (d) => d.accept());
  await page.locator("#paylist [data-pdel]").nth(1).click();
  await page.click("#payclose");
  near(await digits(page, "#shopcost b"), est - c1 + 200000, "xóa thì quay về ước tính");
  assert.deepEqual(errors, []);
  await close();
});

test("gợi ý đổi món khi vượt ngân sách: bớt đúng số tiền đã báo, hoàn tác được", async () => {
  const shared = { dishes: {}, meals: nextWeekMeals(), settings: { main: MAIN, budget: { w: 100000 } }, shop: {} };
  const cooked = dayKey(0, 1) + "_toi";
  shared.meals[cooked].done = true;
  const { page, errors, close } = await open(shared, { server: shared, hash: "di-cho" });
  await page.click("#next");
  const t0 = await digits(page, "#shopcost b"), m0 = JSON.stringify(shared.meals);
  await page.click("#shopcost [data-swap]");
  const n = await page.locator("#swlist [data-sw]").count();
  assert.ok(n >= 1 && n <= 4, `${n} gợi ý`);
  const save = +(await page.locator("#swlist .payr small:last-child").first().textContent()).replace(/[^0-9]/g, "");
  await page.locator("#swlist [data-sw]").first().click();
  await page.waitForTimeout(200);
  const t1 = await digits(page, "#shopcost b");
  assert.ok(Math.abs(t0 - t1 - save) <= 2000, `báo bớt ${save}, thật ${t0 - t1}`);
  await page.click("[data-swundo]");
  await page.waitForTimeout(200);
  assert.equal(await digits(page, "#shopcost b"), t0);
  assert.equal(JSON.stringify(Object.entries(shared.meals).sort()), JSON.stringify(Object.entries(JSON.parse(m0)).sort()));
  // đổi tới khi hết gợi ý: bữa đã nấu giữ nguyên, không trùng món
  for (let i = 0; i < 25 && (await page.locator("#swlist [data-sw]").count()); i++) await page.locator("#swlist [data-sw]").first().click();
  await page.waitForTimeout(300);
  assert.equal(shared.meals[cooked].s.man0, "m17");
  const ids = Object.values(shared.meals).flatMap((m) => Object.values(m.s));
  assert.equal(new Set(ids).size, ids.length, "không trùng món");
  assert.ok((await digits(page, "#shopcost b")) < t0);
  assert.deepEqual(errors, []);
  await close();
});

// cố định giờ trong app: 17h Thứ Tư tuần này
const at = (day, h = 17) => new Date(`${dayKey(day)}T${String(h).padStart(2, "0")}:00:00`);

test("đồ để lâu trong tủ: nhắc ở Hôm nay, đổi chỗ món để dùng kịp, hoàn tác được", async () => {
  const wed = dayKey(2) + "_toi", fri = dayKey(4) + "_toi";
  const meals = { [wed]: { s: { man0: "m17", side0: "c02", trang0: "t05" } }, [fri]: { s: { man0: "u1", side0: "c03", trang0: "t01" } } };
  const dishes = { u1: { n: "Cá thử", t: "man", p: "ca", g: ["cá basa 150g"], q: true, k: true, custom: true } };
  const items = [{ n: "cá basa", q: 300, u: "g", a: dayKey(0) }, { n: "thịt bò", q: 300, u: "g", a: dayKey(0, -1) }, { n: "miến", q: 200, u: "g", a: dayKey(0, -8) }, { n: "gạo nếp", q: null, u: "" }, { n: "tôm", q: 100, u: "g", a: dayKey(0, -1), z: true }];
  const shared = { dishes, meals, settings: { main: MAIN, fridge: { items } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "mon-an" });
  await page.clock.setFixedTime(at(2));
  await page.evaluate(() => { location.hash = "hom-nay"; });
  await page.waitForTimeout(300);
  const txt = await page.textContent("#hsoon");
  assert.match(txt, /Nên dùng sớm: cá basa \(dùng hôm nay\)/);
  assert.match(txt, /kiểm tra trước khi ăn: thịt bò \(quá 6 ngày\)/);
  assert.ok(!/miến|nếp|tôm/.test(txt.split("Có thể nấu")[0]), "đồ khô, đồ ngăn đá, đồ chưa rõ ngày thì không nhắc");
  const m0 = JSON.stringify(shared.meals);
  await page.click("#hsoon [data-use]");
  await page.waitForTimeout(300);
  assert.equal(shared.meals[wed].s.man0, "u1");
  assert.equal(shared.meals[fri].s.man0, "m17");
  assert.equal(await page.locator("#hsoon [data-use]").count(), 0, "đã có món dùng cá");
  await page.click("#tact");
  await page.waitForTimeout(300);
  assert.deepEqual(shared.meals, JSON.parse(m0));
  assert.deepEqual(errors, []);
  await close();
});

test("đồ để lâu trong tủ: ghi ngày khi thêm, ngăn đá, vẫn còn tốt, mua thêm đồ đã quá hạn", async () => {
  const items = [{ n: "cá basa", q: 300, u: "g", a: dayKey(0) }, { n: "thịt bò", q: 100, u: "g", a: dayKey(0, -1) }, { n: "cà chua", q: 3, u: "quả" }];
  const shared = { dishes: {}, meals: {}, settings: { main: MAIN, fridge: { items } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "mon-an" });
  await page.clock.setFixedTime(at(2));
  await page.evaluate(() => { location.hash = "tu-lanh"; });
  await page.waitForTimeout(200);
  const get = (n) => shared.settings.fridge.items.find((f) => f.n === n);
  assert.equal(await page.locator("#flist .fchip").first().locator(".fit").getAttribute("data-fi"), "thịt bò", "đồ cần để ý lên đầu");
  await page.fill("#fin", "rau muống 200g, thịt bò 200g, cà chua 2 quả");
  await page.click("#fform button");
  await page.waitForTimeout(200);
  assert.equal(get("rau muống").a, dayKey(2));
  assert.deepEqual([get("thịt bò").q, get("thịt bò").a], [300, dayKey(2)], "đồ cũ quá hạn thì tính ngày mới");
  assert.deepEqual([get("cà chua").q, get("cà chua").a], [5, undefined], "chưa rõ ngày thì không tự đoán");
  assert.equal(get("cá basa").a, dayKey(0));
  await page.click('[data-fi="cá basa"]');
  await page.click("#fiok");
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#flist .fchip.soon, #flist .fchip.late").count(), 0);
  await page.clock.setFixedTime(at(4));
  await page.click('[data-fi="cá basa"]');
  assert.equal(await page.isVisible("#fiok"), true, "2 ngày sau nhắc lại");
  await page.check("#fiz");
  await page.waitForTimeout(200);
  assert.equal(get("cá basa").z, true);
  assert.equal(await page.isVisible("#fiok"), false);
  await page.uncheck("#fiz");
  await page.waitForTimeout(200);
  assert.deepEqual([get("cá basa").z, get("cá basa").a], [undefined, dayKey(4)], "rã đông thì đếm lại");
  await page.fill("#fidate", dayKey(3));
  await page.waitForTimeout(200);
  assert.equal(get("cá basa").a, dayKey(3));
  assert.deepEqual(errors, []);
  await close();
});

test("đồ để lâu trong tủ: nhà trữ đông thì thịt cá tự tính theo ngăn đá", async () => {
  const items = [{ n: "cá basa", q: 300, u: "g", a: dayKey(0, -1) }, { n: "rau muống", q: 300, u: "g", a: dayKey(0) }];
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c02", trang0: "t05" } } };
  const shared = { dishes: {}, meals, settings: { main: MAIN, fridge: { items } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "tu-lanh" });
  const get = (n) => shared.settings.fridge.items.find((f) => f.n === n);
  await page.check("#fzall");
  await page.waitForTimeout(200);
  assert.deepEqual([get("cá basa").z, get("cá basa").a, get("rau muống").z], [true, dayKey(0, -1), undefined]);
  assert.equal(await page.locator("#flist .late").filter({ hasText: "cá basa" }).count(), 0);
  await page.fill("#fin", "tôm 200g, cà rốt 1 củ");
  await page.click("#fform button");
  await page.waitForTimeout(200);
  assert.deepEqual([get("tôm").z, get("cà rốt").z], [true, undefined]);
  await page.evaluate(() => { location.hash = "di-cho"; });
  await page.locator('#shop label:has([data-pr="cá lóc"]) input').click();
  await page.waitForTimeout(200);
  assert.equal(get("cá lóc").z, true, "tích đã mua cũng vào ngăn đá");
  assert.deepEqual(errors, []);
  await close();
});

test("đồ sắp hết hạn: quay món xếp vào bữa còn kịp", async () => {
  const items = [{ n: "cá basa", q: 300, u: "g", a: dayKey(0) }];
  const { page, errors, close } = await open({ dishes: {}, meals: {}, settings: { main: MAIN, fridge: { items } }, shop: {} }, { hash: "mon-an" });
  await page.clock.setFixedTime(at(1));
  // tính thẳng kế hoạch nhiều lần, không cần chờ hiệu ứng quay
  const hit = await page.evaluate(() => { let n = 0; const ds = window.comnha.dishes(); for (let i = 0; i < 60; i++) { const { res } = plan(true); if (Object.entries(res).some(([k, m]) => [1, 2].includes((new Date(k.slice(0, 10) + "T12:00").getDay() + 6) % 7) && Object.values(m).some((id) => ds[id].g.some((g) => g.startsWith("cá basa"))))) n++; } return n; });
  assert.ok(hit >= 45, `${hit}/60 lần dùng cá basa vào Thứ Ba, Thứ Tư`);
  assert.deepEqual(errors, []);
  await close();
});

test("lịch điện thoại: tạo link, đổi món thì lịch gửi lại, nhắc rã đông, tắt", async () => {
  const d1 = dayKey(1, 1), meals = { [d1 + "_toi"]: { s: { man0: "m17", side0: "c02", trang0: "t05" } }, [dayKey(2, 1) + "_toi"]: { out: true } };
  const shared = { dishes: {}, meals, settings: { main: MAIN, freeze: { on: true } }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "buoc-3" });
  const sent = [], T = "a".repeat(32);
  await page.route("**/api/cal", (r) => { sent.push(r.request().postDataJSON()); r.fulfill({ json: { t: T, ok: true } }); });
  await page.click("[data-cal]");
  await page.click("[data-con]");
  await page.waitForSelector("#calsub");
  assert.match(await page.getAttribute("#calsub", "href"), new RegExp("^webcal://.*/api/cal\\?t=" + T + "$"));
  assert.equal(sent[0].action, "on");
  const [meal, thaw] = sent[0].ev, c = d1.replaceAll("-", "");
  assert.equal(sent[0].ev.length, 2, "bữa ăn ngoài không vào lịch");
  assert.deepEqual([meal.i, meal.s, meal.e], [d1 + "_toi", c + "T183000", c + "T193000"]);
  assert.match(meal.t, /^🍚 Bữa tối: Cá kho tộ, /);
  assert.match(meal.d, /- cá lóc \d/);
  assert.match(thaw.t, /^❄️ Rã đông: .*cá lóc/);
  assert.equal(thaw.s, dayKey(0, 1).replaceAll("-", "") + "T200000");
  const last = async (n) => { for (let i = 0; i < 40 && sent.length < n; i++) await page.waitForTimeout(100); return sent.at(-1); };
  await page.fill("#caltoi", "19:00");
  await page.uncheck("#calrd");
  await page.waitForTimeout(2500);
  let s = sent.at(-1);
  assert.deepEqual([s.action, s.ev.length, s.ev[0].s], ["save", 1, c + "T190000"]);
  // máy kia đổi món: máy này kéo về rồi gửi lại lịch
  await page.click("#calclose");
  const n = sent.length;
  shared.meals[d1 + "_toi"].s.man0 = "m01";
  await page.evaluate(() => { dispatchEvent(new Event("visibilitychange")); });
  s = await last(n + 1);
  assert.equal(sent.length, n + 1);
  assert.ok(!s.ev[0].t.includes("Cá kho tộ"));
  await page.evaluate(() => { dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(1800);
  assert.equal(sent.length, n + 1, "không đổi gì thì không gửi lại");
  await page.click("[data-cal]");
  page.once("dialog", (d) => d.accept());
  await page.click("[data-coff]");
  await page.waitForSelector("[data-con]");
  assert.equal(sent.at(-1).action, "off");
  assert.equal(shared.settings.cal, undefined);
  assert.deepEqual(errors, []);
  await close();
});

test("kho món: dán link công thức, AI điền sẵn form, món lưu kèm cách nấu gốc", async () => {
  const shared = { dishes: {}, meals: {}, settings: { main: MAIN }, shop: {} };
  const { page, errors, close } = await open(shared, { server: shared, hash: "mon-an" });
  let sent;
  await page.route("**/api/import", (r) => { sent = r.request().postDataJSON(); r.fulfill({ json: { dish: { n: "Gà nướng mật ong", t: "man", p: "ga", g: ["đùi gà 200g", "mật ong 10g"], q: false, k: true }, recipe: { time: "45 phút", steps: ["Ướp gà", "Nướng 30 phút"], tip: "Phết mật ong lúc cuối" }, src: "https://bep.test/ga" } }); });
  await page.fill("#impurl", "https://bep.test/ga");
  await page.click("#impgo");
  await page.waitForFunction(() => document.getElementById("dn").value === "Gà nướng mật ong");
  assert.equal(sent.url, "https://bep.test/ga");
  assert.equal(await page.inputValue("#dg"), "đùi gà 200g, mật ong 10g");
  assert.equal(await page.inputValue("#dp"), "ga");
  await page.click("#dsub");
  await page.waitForTimeout(500);
  const d = Object.values(shared.dishes).find((x) => x.n === "Gà nướng mật ong");
  assert.ok(d, "món đã lưu");
  assert.deepEqual(d.r.steps, ["Ướp gà", "Nướng 30 phút"]);
  assert.equal(d.src, "https://bep.test/ga");
  // khung cách nấu dùng công thức gốc, không gọi AI soạn lại
  let asked = false;
  await page.route("**/api/recipe", (r) => { asked = true; r.fulfill({ json: { error: "x" } }); });
  await page.fill("#lq", "gà nướng mật");
  await page.locator("#dlist .dn").first().click();
  await page.waitForSelector("#rpop:not([hidden]) .rps");
  assert.match(await page.textContent("#rpop"), /Nướng 30 phút/);
  assert.match(await page.textContent("#rpop"), /bep\.test\/ga/);
  assert.equal(asked, false);
  assert.deepEqual(errors, []);
  await close();
});

test("cài app: iPhone hiện hướng dẫn, trong Zalo nhắc mở trình duyệt, máy tính thì ẩn", async () => {
  const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const view = async (ua) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...(ua ? { userAgent: ua } : {}) });
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/fonts.*/**", (r) => r.abort());
    await page.route("**/sw.js", (r) => r.fulfill({ status: 404 }));
    await page.addInitScript(() => { localStorage.setItem("comnha.intro", "1"); localStorage.setItem("comnha.mute", "true"); });
    await page.goto(base + "#hom-nay");
    await page.waitForTimeout(300);
    return { page, errors, close: () => ctx.close() };
  };
  // iPhone Safari: thẻ cài app, bấm thì hiện các bước Chia sẻ → Thêm vào MH chính
  let v = await view(IOS);
  assert.equal(await v.page.isVisible("#instc"), true);
  await v.page.click("#instc [data-install]");
  await v.page.waitForSelector("#inst[open]");
  const txt = await v.page.textContent("#instb");
  assert.match(txt, /Thêm vào MH chính/);
  assert.match(txt, /thanh dưới cùng/);
  await v.page.click("#instclose");
  // ẩn thẻ thì vẫn còn trong Cài đặt
  await v.page.click("#instx");
  assert.equal(await v.page.isVisible("#instc"), false);
  assert.equal(await v.page.getAttribute("#installli", "hidden"), null, "nút cài trong Cài đặt vẫn còn");
  assert.deepEqual(v.errors, []);
  await v.close();
  // mở trong Zalo: nhắc mở bằng Safari
  v = await view(IOS + " Zalo iOS");
  await v.page.click("#instc [data-install]");
  assert.match(await v.page.textContent("#instb"), /bên trong Zalo[\s\S]*Mở bằng Safari/);
  await v.close();
  // máy tính chưa có lời mời cài của trình duyệt: không hiện
  v = await view();
  assert.equal(await v.page.isVisible("#instc"), false);
  // trình duyệt báo cài được: bấm nút gọi đúng hộp cài của trình duyệt
  await v.page.evaluate(() => { const e = new Event("beforeinstallprompt"); e.prompt = () => { window.__asked = true; }; e.userChoice = Promise.resolve({ outcome: "accepted" }); dispatchEvent(e); });
  assert.equal(await v.page.isVisible("#instc"), true);
  await v.page.click("#instc [data-install]");
  assert.equal(await v.page.evaluate(() => window.__asked), true);
  assert.deepEqual(v.errors, []);
  await v.close();
});

test("Hôm nay: thẻ bữa sắp tới, đổi món, đã nấu, mở kho món theo nhóm", async () => {
  const dk = ymd(new Date());
  const meals = { [dk + "_toi"]: { s: { man0: "m17", side0: "c01", trang0: "t01" } } };
  const shared = { dishes: {}, meals, settings: { main: { ...MAIN, days: [0, 1, 2, 3, 4, 5, 6], meals: ["toi"] } }, shop: {} };
  const ctx = await browser.newContext({ viewport: { width: 400, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: new Date(new Date().setHours(16, 0, 0, 0)) });
  await page.route("**/sw.js", (r) => r.fulfill({ status: 404 }));
  await page.addInitScript((d) => { localStorage.setItem("comnha.v1", JSON.stringify(d)); localStorage.setItem("comnha.mute", "true"); }, shared);
  await page.goto(base);
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => location.hash || document.body.dataset.view), "hom-nay");
  assert.match(await page.textContent("#hnext"), /Bữa tối nay[\s\S]*Cá kho tộ/);
  await page.click('#hnext [data-hs="man0"]');
  await page.waitForTimeout(200);
  assert.doesNotMatch(await page.textContent("#hnext .hero2 ul li:first-child .dn"), /^Cá kho tộ$/, "đã đổi món mặn");
  await page.click("#hnext [data-cook]");
  await page.waitForTimeout(200);
  assert.match(await page.textContent("#hprog"), /đã nấu 1\/1 bữa/);
  assert.match(await page.textContent("#hnext"), /Xong hết/);
  await page.click('#hcats [data-cat="canh"]');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => location.hash), "#mon-an");
  assert.equal(await page.getAttribute('#ltabs [data-lt="canh"]', "aria-pressed"), "true");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("đi chợ: nút 🛒 mở cửa hàng tìm đúng món, không làm tick món đó", async () => {
  const meals = { [dayKey(0) + "_toi"]: { s: { man0: "m17", side0: "c02", trang0: "t05" } } };
  const { page, errors, close } = await open({ dishes: {}, meals, settings: { main: MAIN } }, { hash: "di-cho" });
  const b = page.locator("#shop [data-buy]").first();
  const name = await b.getAttribute("data-buy");
  await b.click();
  assert.ok(await page.isVisible("#buy"));
  assert.equal(await page.$eval("#shop [data-buy]", (x) => x.closest("label").querySelector("input[type=checkbox]").checked), false, "bấm 🛒 không tick món");
  const href = await page.getAttribute('#buy a[data-shop="bhx"]', "href");
  assert.equal(href, "https://www.bachhoaxanh.com/tim-kiem?key=" + encodeURIComponent(name));
  assert.equal(await page.locator("#buy a[data-shop]").count(), 3);
  assert.deepEqual(errors, []);
  await close();
});

test("hướng dẫn lần đầu: tự hiện trên máy mới, đi hết các bước, không hiện lại", async () => {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/sw.js", (r) => r.fulfill({ status: 404 }));
  await page.route("**/fonts.*/**", (r) => r.abort());
  await page.addInitScript(() => localStorage.setItem("comnha.mute", "true"));
  await page.goto(base);
  await page.waitForSelector("#intro[open]");
  assert.match(await page.textContent("#intitle"), /Chào mừng/);
  for (let i = 0; i < 4; i++) await page.click('#inact [data-in="next"]');
  assert.match(await page.textContent("#intitle"), /Dùng chung cả nhà/);
  assert.ok(!(await page.isVisible("#inskip")), "bước cuối không còn nút Bỏ qua");
  await page.click('#inact [data-in="setup"]');
  assert.ok(!(await page.isVisible("#intro")));
  assert.equal(await page.evaluate(() => location.hash), "#buoc-1");
  await page.reload();
  await page.waitForTimeout(800);
  assert.ok(!(await page.isVisible("#intro")), "không hiện lại");
  await page.click("#introli");
  assert.ok(await page.isVisible("#intro"), "xem lại được từ Cài đặt");
  assert.deepEqual(errors, []);
  await ctx.close();
});

const FAKE_GSI = "window.google={accounts:{id:{initialize(o){window.__gsi=o},renderButton(el){const b=document.createElement('button');b.id='fakeg';b.textContent='Đăng nhập bằng Google';b.onclick=()=>window.__gsi.callback({credential:'h.p.s'});el.append(b)},disableAutoSelect(){}}}};";
async function withAuth(page, linked) {
  const calls = [];
  await page.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_GSI }));
  await page.route("**/api/auth", async (r) => {
    const b = r.request().postDataJSON();
    calls.push(b);
    if (b.action === "link") linked = b.code;
    await r.fulfill({ json: { user: { email: "bo@gmail.com", name: "Bố" }, linked, members: [{ email: "bo@gmail.com", name: "Bố" }, { email: "me@gmail.com", name: "Mẹ" }] } });
  });
  return calls;
}

test("đăng nhập Google trên máy mới: tự mở đúng gia đình đã gắn", async () => {
  const shared = { dishes: { uabc: { n: "Món nhà", t: "man", p: "heo", g: ["thịt 100g"], custom: true } }, meals: {}, settings: { main: MAIN }, shop: {} };
  const { page, errors, close } = await open({ dishes: {}, meals: {}, settings: { main: MAIN } });
  await page.route("**/api/data*", (r) => r.fulfill({ json: shared }));
  const calls = await withAuth(page, "giadinh2024");
  await page.click("#syncbtn");
  await page.click("#fakeg");
  await page.waitForFunction(() => window.comnha.code === "giadinh2024");
  await page.waitForFunction(() => window.comnha.S.dishes.uabc);
  assert.equal(calls.length, 1);
  assert.match(await page.textContent("#sbody"), /Cùng gia đình: Mẹ/);
  await page.click("#slogout");
  assert.equal(await page.evaluate(() => window.comnha.acct), null);
  assert.equal(await page.evaluate(() => window.comnha.code), "giadinh2024");
  assert.deepEqual(errors, []);
  await close();
});

test("đăng nhập Google lần đầu: tạo gia đình rồi gắn tài khoản vào", async () => {
  const { page, errors, close } = await open({ dishes: {}, meals: {}, settings: { main: MAIN } });
  const posted = [];
  await page.route("**/api/data*", async (r) => { if (r.request().method() === "POST") posted.push(...r.request().postDataJSON().ops); await r.fulfill({ json: { dishes: {}, meals: {}, settings: { main: MAIN }, shop: {} } }); });
  assert.equal(await page.evaluate(() => window.comnha.code), "");
  const calls = await withAuth(page, null);
  await page.click("#syncbtn");
  await page.click("#fakeg");
  await page.waitForFunction(() => window.comnha.acct);
  const code = await page.evaluate(() => window.comnha.code);
  assert.match(code, /^[a-z0-9]{10}$/);
  assert.ok(posted.some((o) => o.c === "settings"), "dữ liệu máy này được đưa lên gia đình mới");
  assert.deepEqual(calls.map((c) => c.action || "check"), ["check", "link"]);
  assert.equal(calls[1].code, code);
  assert.deepEqual(errors, []);
  await close();
});
