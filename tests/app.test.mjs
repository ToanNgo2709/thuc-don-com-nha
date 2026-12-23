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
  await page.evaluate(() => { location.hash = "buoc-1"; });
  await page.click(".spincard [data-spin]");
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
  await page.click("#hset summary");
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
  await A.page.click("[data-st=shop]");
  await B.page.click("[data-st=shop]");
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
