// Toàn bộ /api/* của Cơm nhà, chạy trên Cloudflare (Pages Functions + cơ sở dữ liệu D1).
//   /api/data     đồng bộ thực đơn giữa các máy trong một gia đình (theo mã gia đình)
//   /api/suggest  AI gợi ý món / điền nguyên liệu
//   /api/recipe   AI soạn cách nấu, lưu lại dùng chung
//   /api/scan     AI xem ảnh tủ lạnh, liệt kê đồ đang có
//   /api/cal      lịch thực đơn (iCalendar) để điện thoại đăng ký, link chỉ xem được
//   /api/auth     đăng nhập Google: nhớ tài khoản nào thuộc gia đình nào
// env.DB là D1 (bảng trong schema.sql), env.GEMINI_API_KEY là biến bí mật.
import { verifyIdToken } from "./google.js";
import { askGemini, regionText } from "./gemini.js";

// Mini App Zalo chạy ở tên miền của Zalo nên cần cho phép gọi từ nơi khác (không dùng cookie;
// dữ liệu chỉ mở được khi biết mã gia đình).
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };
export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS },
  });
const okCode = (c) => typeof c === "string" && /^[a-z0-9]{8,32}$/.test(c);
const readJson = (req) => req.json().catch(() => null);

/* ---------- đồng bộ ---------- */
const COLS = ["dishes", "meals", "settings", "shop"];
const MAX_BYTES = 500_000;
const empty = () => ({ dishes: {}, meals: {}, settings: { main: { lunch: false } }, shop: {} });
const validOp = (o) =>
  o && COLS.includes(o.c) && typeof o.i === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(o.i) && (o.d === null || (typeof o.d === "object" && !Array.isArray(o.d)));

async function data(req, env) {
  const code = new URL(req.url).searchParams.get("code") || "";
  if (!okCode(code)) return json({ error: "Mã gia đình không hợp lệ" }, 400);
  const get = () => env.DB.prepare("SELECT data, ver FROM families WHERE code = ?").bind(code).first();

  if (req.method === "GET") {
    const row = await get();
    return json(row ? JSON.parse(row.data) : empty());
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const ops = (await readJson(req))?.ops;
  if (!Array.isArray(ops) || ops.length > 1000 || !ops.every(validOp)) return json({ error: "Thao tác không hợp lệ" }, 400);
  // Đọc - sửa - ghi có điều kiện (số phiên bản), thử lại nếu máy kia vừa ghi cùng lúc.
  for (let attempt = 0; attempt < 12; attempt++) {
    const row = await get();
    const d = row ? JSON.parse(row.data) : empty();
    for (const { c, i, d: v } of ops) {
      d[c] ||= {};
      if (v === null) delete d[c][i];
      else d[c][i] = v;
    }
    const text = JSON.stringify(d);
    if (text.length > MAX_BYTES) return json({ error: "Dữ liệu quá lớn" }, 413);
    const res = row
      ? await env.DB.prepare("UPDATE families SET data = ?, ver = ver + 1, updated = ? WHERE code = ? AND ver = ?").bind(text, Date.now(), code, row.ver).run()
      : await env.DB.prepare("INSERT INTO families (code, data, ver, updated) VALUES (?, ?, 1, ?) ON CONFLICT (code) DO NOTHING").bind(code, text, Date.now()).run();
    if (res.meta.changes === 1) return json(d);
  }
  return json({ error: "Máy khác đang lưu, thử lại sau" }, 409);
}

/* ---------- AI: kiểm tra mã gia đình và giới hạn lượt mỗi ngày ---------- */
async function gate(env, code, kind, limit) {
  if (!okCode(code)) return json({ error: "Cần bật Đồng bộ (mã gia đình) để dùng AI" }, 403);
  if (!env.GEMINI_API_KEY) return json({ error: "Máy chủ chưa cài khóa GEMINI_API_KEY" }, 503);
  if (!(await env.DB.prepare("SELECT 1 FROM families WHERE code = ?").bind(code).first()))
    return json({ error: "Mã gia đình chưa có dữ liệu, hãy đồng bộ trước" }, 403);
  const key = `${code}/${new Date().toISOString().slice(0, 10)}${kind ? "/" + kind : ""}`;
  // Tăng bộ đếm chỉ khi còn lượt; hết lượt thì không có dòng nào trả về.
  const row = await env.DB.prepare("INSERT INTO quota (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n").bind(key, limit).first();
  if (!row) return json({ error: `Hôm nay đã dùng hết ${limit} lượt, mai thử lại nhé` }, 429);
  return null;
}

/* ---------- AI xem ảnh tủ lạnh ---------- */
const MAX_IMG = 1_500_000; // mỗi ảnh (base64), app đã thu nhỏ trước khi gửi
const SCAN = `Đây là ảnh tủ lạnh (hoặc đồ ăn) của một gia đình Việt. Liệt kê các NGUYÊN LIỆU NẤU ĂN nhìn thấy được.
Trả lời CHỈ bằng JSON dạng {"items":["thịt ba chỉ 300g","trứng gà 6 quả","cà chua 4 quả"]}.
Quy ước:
- Tên tiếng Việt viết thường, quen thuộc khi đi chợ (thịt ba chỉ, cánh gà, cá basa, rau muống, cải thìa, đậu hũ...).
- Ước lượng số lượng nếu thấy rõ: thịt cá rau ghi gram (g), trứng và trái ghi "quả", đồ đóng gói ghi "gói" hoặc "hộp". Không chắc thì chỉ ghi tên.
- Gộp những thứ giống nhau thành một dòng.
- Bỏ qua gia vị, nước chấm, nước uống, bia, sữa, đồ dùng, hộp rỗng, thứ không nhận ra.
- Không bịa: chỉ ghi thứ thật sự thấy trong ảnh. Không thấy gì thì trả {"items":[]}.`;
async function scan(req, env) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await readJson(req);
  if (!body) return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  const imgs = Array.isArray(body.images) ? body.images : [];
  if (!imgs.length || imgs.length > 3) return json({ error: "Gửi 1 đến 3 ảnh" }, 400);
  const ok = imgs.every((x) => typeof x === "string" && x.length <= MAX_IMG && /^[A-Za-z0-9+/]+={0,2}$/.test(x));
  if (!ok) return json({ error: "Ảnh không hợp lệ hoặc quá lớn" }, 400);
  const denied = await gate(env, String(body.code || ""), "scan", 20);
  if (denied) return denied;
  const parts = [{ text: `${SCAN}\n${regionText(body)}` }, ...imgs.map((data) => ({ inline_data: { mime_type: "image/jpeg", data } }))];
  const r = await askGemini(env, parts, (d) => Array.isArray(d?.items));
  if (r.error) return json(r);
  const seen = new Set();
  const items = r.data.items
    .filter((x) => typeof x === "string")
    .map((x) => x.replace(/[\r\n"`<>{}]/g, " ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 40))
    .filter((x) => x && !seen.has(x) && seen.add(x))
    .slice(0, 30);
  return json({ items });
}

/* ---------- AI gợi ý món ---------- */
const TYPES = ["man", "canh", "xao", "trang"];
const PROTEINS = ["heo", "ga", "bo", "ca", "tom", "muc", "trung", "dau", "khac"];
const RULES = `Bạn giúp một gia đình Việt lên thực đơn cơm nhà. Trả lời CHỈ bằng JSON dạng:
{"dishes":[{"n":"tên món","t":"man|canh|xao|trang","p":"heo|ga|bo|ca|tom|muc|trung|dau|khac|","g":["nguyên liệu lượng"],"q":true,"k":true}]}
Quy ước:
- n: tên món tiếng Việt quen thuộc, ngắn gọn, viết hoa chữ đầu.
- t: "man" món mặn, "canh" canh, "xao" rau xào/luộc, "trang" tráng miệng.
- Món xào/kho/chiên có thịt, cá, tôm, mực, trứng hoặc đậu phụ là "man"; "xao" chỉ dành cho món rau, củ, nấm.
- p: đạm chính của món mặn (dau = đậu phụ); canh, rau, tráng miệng thì p = "".
- g: 2 đến 6 nguyên liệu chính cho 1 người 1 bữa, mỗi mục "tên lượng+đơn vị" như "thịt ba chỉ 120g", "cà chua 80g", "trứng gà 1 quả", "chả ram 3 cái". Tên viết thường. Không ghi gia vị (muối, nước mắm, dầu ăn, hành khô, tỏi...).
- Nguyên liệu người dùng đưa ra phải có trong g, viết đúng như họ ghi.
- q = true nếu nấu xong trong khoảng 30 phút; k = true nếu để tủ lạnh hôm sau hâm lại vẫn ngon.
- Chỉ đưa món ăn cơm hằng ngày có thật, phổ biến, dễ làm.`;
const taskText = (mode, text) =>
  mode === "dish"
    ? `Cho biết nguyên liệu chính của món "${text}". Trả về đúng 1 món, giữ tên món như người dùng ghi.`
    : `Nhà mình đang có "${text}" trong tủ lạnh. Gợi ý 2 đến 3 món cơm nhà phổ biến dùng "${text}" làm nguyên liệu chính (nếu là đồ làm sẵn như chả, nem, giò thì gồm cả cách ăn đơn giản nhất, ví dụ chiên). Ưu tiên món nấu nhanh, để qua hôm sau được.`;
function cleanDish(d) {
  if (!d || typeof d !== "object") return null;
  const n = String(d.n || "").trim().slice(0, 60);
  if (!n || !TYPES.includes(d.t)) return null;
  const g = (Array.isArray(d.g) ? d.g : []).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().toLowerCase().slice(0, 40)).slice(0, 8);
  if (!g.length) return null;
  return { n: n.charAt(0).toUpperCase() + n.slice(1), t: d.t, p: d.t === "man" ? (PROTEINS.includes(d.p) ? d.p : "khac") : "", g, q: !!d.q, k: !!d.k };
}
async function suggest(req, env) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await readJson(req);
  if (!body) return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  const mode = body.mode === "dish" ? "dish" : "item";
  const text = String(body.text || "").replace(/[\r\n"`<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!text) return json({ error: "Chưa có tên để tìm" }, 400);
  const denied = await gate(env, String(body.code || ""), "", 30);
  if (denied) return denied;
  const r = await askGemini(env, `${RULES}\n${regionText(body)}\n\n${taskText(mode, text)}`, (d) => Array.isArray(d?.dishes));
  if (r.error) return json(r);
  const dishes = r.data.dishes.map(cleanDish).filter(Boolean).slice(0, mode === "dish" ? 1 : 3);
  return json(dishes.length ? { dishes } : { error: "Không tìm được món phù hợp, thử ghi tên khác xem" });
}

/* ---------- AI cách nấu: soạn một lần mỗi món, lưu dùng chung ---------- */
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const str = (x, n) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, n);
function cleanRecipe(d) {
  const steps = (Array.isArray(d?.steps) ? d.steps : []).map((x) => str(x, 300)).filter(Boolean).slice(0, 10);
  return steps.length < 2 ? null : { time: str(d.time, 30), steps, tip: str(d.tip, 300) };
}
async function recipe(req, env) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await readJson(req);
  if (!body) return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  const name = str(body.n, 60).replace(/[`<>{}"]/g, "");
  if (!name || !norm(name)) return json({ error: "Thiếu tên món" }, 400);
  const ings = (Array.isArray(body.g) ? body.g : []).map((x) => str(x, 40).replace(/[`<>{}"]/g, "")).filter(Boolean).slice(0, 10);
  const region = Array.isArray(body.regions) && body.regions.includes("nam") && !body.regions.includes("bac") ? "nam" : "";
  const key = `${norm(name)}${region ? "~" + region : ""}`;

  const hit = await env.DB.prepare("SELECT data FROM recipes WHERE k = ?").bind(key).first();
  if (hit) return json({ recipe: JSON.parse(hit.data), cached: true });
  const denied = await gate(env, String(body.code || ""), "r", 60);
  if (denied) return denied;

  const prompt = `Bạn là người nội trợ Việt Nam nấu cơm nhà giỏi. Viết cách nấu món "${name}" cho bữa cơm gia đình.
${ings.length ? `Nguyên liệu chính: ${ings.join(", ")}.` : ""}
${regionText(body)}
Trả lời CHỈ bằng JSON: {"time":"khoảng 25 phút","steps":["bước 1","bước 2"],"tip":"một mẹo nhỏ"}
- steps: 4 đến 7 bước ngắn gọn, mỗi bước 1-2 câu, gồm sơ chế, ướp (nếu có), nấu; ghi rõ gia vị chính và lửa to/nhỏ.
- Không đánh số trong từng bước. Viết tiếng Việt tự nhiên, dễ làm theo.
- tip: một mẹo giúp món ngon hơn hoặc để qua hôm sau vẫn ngon.`;
  const r = await askGemini(env, prompt, (d) => !!cleanRecipe(d));
  if (r.error) return json(r);
  const rec = cleanRecipe(r.data);
  await env.DB.prepare("INSERT INTO recipes (k, data) VALUES (?, ?) ON CONFLICT (k) DO NOTHING").bind(key, JSON.stringify({ ...rec, n: name, at: new Date().toISOString() })).run();
  return json({ recipe: rec });
}

/* ---------- thêm món từ link hoặc ảnh công thức ---------- */
const MAX_PAGE = 600_000;
const decodeEnt = (t) => t.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
function findRecipe(o) {
  if (!o || typeof o !== "object") return null;
  if (Array.isArray(o)) { for (const x of o) { const r = findRecipe(x); if (r) return r; } return null; }
  const t = o["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return o;
  return findRecipe(o["@graph"]);
}
const stepText = (x) => (typeof x === "string" ? x : x?.text || (Array.isArray(x?.itemListElement) ? x.itemListElement.map(stepText).join(" ") : ""));
/** Lấy phần chữ có ích của một trang công thức: ưu tiên dữ liệu Recipe chuẩn, không có thì lấy chữ trong trang. */
export function pageText(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let j; try { j = JSON.parse(m[1].trim()); } catch { continue; }
    const r = findRecipe(j);
    if (r) {
      const ing = (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : []).map(String);
      const steps = (Array.isArray(r.recipeInstructions) ? r.recipeInstructions : [r.recipeInstructions]).map(stepText).filter(Boolean);
      out.push(`Tên món: ${r.name || ""}\nKhẩu phần: ${r.recipeYield || ""}\nNguyên liệu:\n${ing.join("\n")}\nCách làm:\n${steps.join("\n")}`);
      break;
    }
  }
  const meta = (k) => html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)`, "i"))?.[1] || "";
  const title = meta("og:title") || html.match(/<title[^>]*>([^<]*)/i)?.[1] || "";
  const desc = meta("og:description") || meta("description");
  if (!out.length) {
    const body = html.replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|li|h\d|div|tr)>/gi, "\n").replace(/<[^>]+>/g, " ");
    out.push(`Tiêu đề: ${title}\nMô tả: ${desc}\n${body}`);
  } else out.unshift(`Tiêu đề: ${title}`);
  return decodeEnt(out.join("\n")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, 12000);
}
const IMPORT = `Dưới đây là một công thức nấu ăn (chữ lấy từ trang web hoặc ảnh chụp). Chuyển nó thành 1 món cho thực đơn gia đình.
Trả lời CHỈ bằng JSON dạng {"dishes":[{"n":"…","t":"…","p":"…","g":["…"],"q":true,"k":true}],"time":"khoảng 30 phút","steps":["bước 1","bước 2"],"tip":"mẹo"}
Quy ước cho dishes giống như sau, và QUY ĐỔI lượng nguyên liệu về 1 người 1 bữa (chia cho số khẩu phần của công thức; không ghi thì coi là 4 người):`;
const IMPORT_END = `- steps: 3 đến 8 bước ngắn theo đúng công thức, không đánh số. time và tip có thể để "".
- Nếu nội dung không phải công thức món ăn thì trả {"dishes":[]}.`;
async function importDish(req, env) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await readJson(req);
  if (!body) return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  const imgs = Array.isArray(body.images) ? body.images : [];
  let url = null;
  if (!imgs.length) {
    try { url = new URL(String(body.url || "").trim()); } catch { return json({ error: "Link không hợp lệ" }, 400); }
    if (!/^https?:$/.test(url.protocol) || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(url.hostname)) return json({ error: "Link không hợp lệ" }, 400);
  } else {
    const ok = imgs.length <= 3 && imgs.every((x) => typeof x === "string" && x.length <= MAX_IMG && /^[A-Za-z0-9+/]+={0,2}$/.test(x));
    if (!ok) return json({ error: "Gửi 1 đến 3 ảnh, mỗi ảnh không quá lớn" }, 400);
  }
  const denied = await gate(env, String(body.code || ""), "import", 20);
  if (denied) return denied;
  let src = "";
  if (url) {
    let res;
    try {
      res = await fetch(url.href, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; ComNhaBot/1.0)", accept: "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(10000) });
    } catch { return json({ error: "Không mở được trang này, thử link khác hoặc chụp ảnh công thức" }); }
    if (!res.ok) return json({ error: `Trang trả lỗi ${res.status}, thử link khác hoặc chụp ảnh công thức` });
    const html = (await res.text()).slice(0, MAX_PAGE);
    src = pageText(html);
    if (src.length < 80) return json({ error: "Trang này không có chữ công thức để đọc, thử chụp ảnh công thức" });
  }
  const prompt = `${IMPORT}\n${RULES.split("\n").slice(2).join("\n")}\n${IMPORT_END}\n${regionText(body)}`;
  const parts = url ? `${prompt}\n\n--- NỘI DUNG ---\n${src}` : [{ text: `${prompt}\n\nCông thức nằm trong ảnh dưới đây.` }, ...imgs.map((data) => ({ inline_data: { mime_type: "image/jpeg", data } }))];
  const r = await askGemini(env, parts, (d) => Array.isArray(d?.dishes));
  if (r.error) return json(r);
  const dish = cleanDish(r.data.dishes[0]);
  if (!dish) return json({ error: "Không thấy công thức món ăn trong nội dung này" });
  return json({ dish, recipe: cleanRecipe(r.data), src: url ? url.href : "" });
}

/* ---------- đăng nhập Google ---------- */
const members = async (env, code) =>
  (await env.DB.prepare("SELECT email, name FROM users WHERE code = ? ORDER BY at").bind(code).all()).results.map(({ email, name }) => ({ email, name }));
/* Đăng nhập trong Mini App Zalo: app gửi access token của Zalo, máy chủ hỏi Zalo đó là ai.
   Zalo bắt ký kèm appsecret_proof = HMAC-SHA256(access token, khóa bí mật của app). */
async function verifyZalo(env, token, opts) {
  if (typeof token !== "string" || !token || token.length > 2000) throw new Error("thiếu token");
  const secret = env.ZALO_APP_SECRET;
  if (!secret) throw Object.assign(new Error("chưa cài ZALO_APP_SECRET"), { setup: true });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const proof = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const r = await (opts?.fetch || fetch)("https://graph.zalo.me/v2.0/me?fields=id,name", {
    headers: { access_token: token, appsecret_proof: proof },
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !/^\d{1,32}$/.test(String(j.id || ""))) throw new Error("Zalo từ chối: " + (j.message || j.error || r.status));
  return { sub: "zalo:" + j.id, email: "", name: String(j.name || "").slice(0, 80) };
}

async function auth(req, env, opts) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await readJson(req);
  if (!body) return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  let user;
  try {
    user = body.zalo ? await verifyZalo(env, body.zalo, opts) : await verifyIdToken(body.credential, opts);
  } catch (e) {
    if (e.setup) return json({ error: "Máy chủ chưa cài khóa ZALO_APP_SECRET để đăng nhập bằng Zalo" }, 503);
    console.log("auth: token không hợp lệ:", e.message);
    return json({ error: "Đăng nhập không hợp lệ, thử lại nhé." }, 401);
  }
  const who = { email: user.email, name: user.name };
  if (body.action === "link") {
    if (!okCode(body.code)) return json({ error: "Mã gia đình không hợp lệ" }, 400);
    const cur = await env.DB.prepare("SELECT code FROM users WHERE sub = ?").bind(user.sub).first();
    const at = cur?.code === body.code ? null : Date.now(); // giữ thứ tự tham gia nếu gắn lại cùng gia đình
    await env.DB.prepare(
      "INSERT INTO users (sub, code, email, name, at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (sub) DO UPDATE SET code = ?2, email = ?3, name = ?4, at = COALESCE(?6, at)"
    ).bind(user.sub, body.code, user.email, user.name, at || Date.now(), at).run();
    return json({ user: who, linked: body.code, members: await members(env, body.code) });
  }
  const cur = await env.DB.prepare("SELECT code FROM users WHERE sub = ?").bind(user.sub).first();
  return json({ user: who, linked: cur?.code || null, members: cur?.code ? await members(env, cur.code) : [] });
}

/* ---------- lịch thực đơn ----------
   App gửi sẵn các sự kiện (tên món nằm trong app); link lịch dùng mã riêng t, không lộ mã gia đình. */
const okEv = (e) =>
  e && /^[\w-]{1,40}$/.test(e.i) && /^\d{8}T\d{6}$/.test(e.s) && /^\d{8}T\d{6}$/.test(e.e) && typeof e.t === "string" && e.t.length <= 400 && typeof e.d === "string" && e.d.length <= 3000;
const icsText = (x) => x.replace(/\r/g, "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
// Chuẩn iCalendar: mỗi dòng tối đa 75 byte, dòng nối bắt đầu bằng dấu cách; không cắt giữa một ký tự.
const enc = new TextEncoder();
function fold(line) {
  let out = "", n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > 74) { out += "\r\n "; n = 1; }
    out += ch;
    n += b;
  }
  return out;
}
function ics(events, updated) {
  const stamp = new Date(updated).toISOString().replace(/[-:]|\.\d+/g, "");
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Com nha//Thuc don//VI", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Cơm nhà", "X-WR-TIMEZONE:Asia/Ho_Chi_Minh", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
    "BEGIN:VTIMEZONE", "TZID:Asia/Ho_Chi_Minh", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0700", "TZOFFSETTO:+0700", "TZNAME:+07", "END:STANDARD", "END:VTIMEZONE"];
  for (const e of events) {
    L.push("BEGIN:VEVENT", `UID:${e.i}@buacomnha`, "DTSTAMP:" + stamp, "DTSTART;TZID=Asia/Ho_Chi_Minh:" + e.s, "DTEND;TZID=Asia/Ho_Chi_Minh:" + e.e, "SUMMARY:" + icsText(e.t), "DESCRIPTION:" + icsText(e.d), "TRANSP:TRANSPARENT");
    if (e.a) L.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + icsText(e.t), "TRIGGER:PT0S", "END:VALARM");
    L.push("END:VEVENT");
  }
  return [...L, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
async function cal(req, env) {
  if (req.method === "GET" || req.method === "HEAD") {
    const t = new URL(req.url).searchParams.get("t") || "";
    const row = /^[a-f0-9]{32}$/.test(t) ? await env.DB.prepare("SELECT data, updated FROM cals WHERE t = ?").bind(t).first() : null;
    if (!row) return json({ error: "Link lịch không còn dùng được" }, 404);
    return new Response(ics(JSON.parse(row.data), row.updated), { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="com-nha.ics"', "cache-control": "no-store" } });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await readJson(req);
  if (!okCode(body?.code)) return json({ error: "Mã gia đình không hợp lệ" }, 400);
  if (body.action === "off") {
    await env.DB.prepare("DELETE FROM cals WHERE code = ?").bind(body.code).run();
    return json({ ok: true });
  }
  if (!Array.isArray(body.ev) || body.ev.length > 400 || !body.ev.every(okEv)) return json({ error: "Lịch gửi lên không hợp lệ" }, 400);
  const data = JSON.stringify(body.ev.map(({ i, s, e, t, d, a }) => ({ i, s, e, t, d, ...(a ? { a: 1 } : {}) })));
  if (data.length > MAX_BYTES) return json({ error: "Dữ liệu quá lớn" }, 413);
  if (body.action === "on") {
    if (!(await env.DB.prepare("SELECT 1 FROM families WHERE code = ?").bind(body.code).first())) return json({ error: "Mã gia đình chưa có dữ liệu, hãy đồng bộ trước" }, 403);
    const t = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
    // hai máy cùng bật thì dùng chung một link
    await env.DB.prepare("INSERT INTO cals (t, code, data, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (code) DO UPDATE SET data = ?3, updated = ?4").bind(t, body.code, data, Date.now()).run();
  } else await env.DB.prepare("UPDATE cals SET data = ?, updated = ? WHERE code = ?").bind(data, Date.now(), body.code).run();
  const row = await env.DB.prepare("SELECT t FROM cals WHERE code = ?").bind(body.code).first();
  return row ? json({ t: row.t }) : json({ error: "Lịch đã tắt" }, 404);
}

const ROUTES = { "/api/data": data, "/api/suggest": suggest, "/api/recipe": recipe, "/api/scan": scan, "/api/import": importDish, "/api/auth": auth, "/api/cal": cal };
// opts chỉ dùng khi chạy test (khóa giả để ký token đăng nhập).
export async function handle(req, env, opts) {
  const fn = ROUTES[new URL(req.url).pathname.replace(/\/$/, "")];
  if (req.method === "OPTIONS") return new Response(null, { status: fn ? 204 : 404, headers: CORS });
  if (!fn) return json({ error: "Không có đường dẫn này" }, 404);
  try {
    return await fn(req, env, opts);
  } catch (e) {
    console.error(e);
    return json({ error: "Có lỗi, thử lại nhé" }, 500);
  }
}
