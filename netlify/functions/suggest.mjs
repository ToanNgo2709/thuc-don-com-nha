// Gợi ý món ăn bằng Google Gemini (bản miễn phí), trả về món để thêm vào kho món.
// Cần biến môi trường GEMINI_API_KEY trên Netlify (lấy miễn phí ở aistudio.google.com).
// Có thể đổi model bằng biến GEMINI_MODEL; mặc định là bản Flash mới nhất.
import { getStore } from "@netlify/blobs";

// Bản miễn phí hay bị "quá tải" (503) theo từng model, nên thử lần lượt vài model.
const MODELS = [process.env.GEMINI_MODEL, "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-3.1-flash-lite", "gemini-3.6-flash"].filter(Boolean);
const DAILY_LIMIT = 30; // số lần tìm mỗi ngày cho một mã gia đình
const TYPES = ["man", "canh", "xao", "trang"];
const PROTEINS = ["heo", "ga", "bo", "ca", "tom", "muc", "trung", "dau", "khac"];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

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

function taskText(mode, text) {
  return mode === "dish"
    ? `Cho biết nguyên liệu chính của món "${text}". Trả về đúng 1 món, giữ tên món như người dùng ghi.`
    : `Nhà mình đang có "${text}" trong tủ lạnh. Gợi ý 2 đến 3 món cơm nhà phổ biến dùng "${text}" làm nguyên liệu chính (nếu là đồ làm sẵn như chả, nem, giò thì gồm cả cách ăn đơn giản nhất, ví dụ chiên). Ưu tiên món nấu nhanh, để qua hôm sau được.`;
}

function clean(d) {
  if (!d || typeof d !== "object") return null;
  const n = String(d.n || "").trim().slice(0, 60);
  if (!n || !TYPES.includes(d.t)) return null;
  const g = (Array.isArray(d.g) ? d.g : [])
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim().toLowerCase().slice(0, 40))
    .slice(0, 8);
  if (!g.length) return null;
  return {
    n: n.charAt(0).toUpperCase() + n.slice(1),
    t: d.t,
    p: d.t === "man" ? (PROTEINS.includes(d.p) ? d.p : "khac") : "",
    g,
    q: !!d.q,
    k: !!d.k,
  };
}

async function ask(model, prompt, thinking = true) {
  const generationConfig = { responseMimeType: "application/json", temperature: 0.4 };
  // Món ăn không cần suy nghĩ lâu: đặt mức suy nghĩ thấp cho nhanh (model nào không hỗ trợ thì bỏ).
  if (thinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && thinking && r.status === 400 && /thinking/i.test(j?.error?.message || "")) return ask(model, prompt, false);
  if (!r.ok) {
    const e = new Error(j?.error?.message || "HTTP " + r.status);
    e.status = r.status;
    throw e;
  }
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  const m = text.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]).dishes || [] : [];
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  }
  const code = String(body.code || "");
  const mode = body.mode === "dish" ? "dish" : "item";
  const text = String(body.text || "").replace(/[\r\n"`<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!text) return json({ error: "Chưa có tên để tìm" }, 400);
  if (!/^[a-z0-9]{8,32}$/.test(code)) return json({ error: "Cần bật Đồng bộ (mã gia đình) để dùng tìm bằng AI" }, 403);
  if (!process.env.GEMINI_API_KEY) return json({ error: "Máy chủ chưa cài khóa GEMINI_API_KEY" }, 503);

  // Chỉ gia đình đã có dữ liệu đồng bộ mới được dùng, và giới hạn số lần mỗi ngày.
  const data = getStore({ name: "comnha", consistency: "strong" });
  if (!(await data.getMetadata(code))) return json({ error: "Mã gia đình chưa có dữ liệu, hãy đồng bộ trước" }, 403);
  const rl = getStore({ name: "comnha-ai", consistency: "strong" });
  const key = `${code}/${new Date().toISOString().slice(0, 10)}`;
  const used = Number(await rl.get(key)) || 0;
  if (used >= DAILY_LIMIT) return json({ error: `Hôm nay đã tìm ${DAILY_LIMIT} lần, mai thử lại nhé` }, 429);
  await rl.set(key, String(used + 1));

  const REG = {
    bac: "Gia đình ở miền Bắc: gợi ý món quen thuộc ở miền Bắc, dùng tên gọi miền Bắc.",
    trung: "Gia đình ở miền Trung: gợi ý món quen thuộc ở miền Trung, dùng tên gọi miền Trung.",
    nam: "Gia đình ở miền Nam: gợi ý món quen thuộc ở miền Nam, dùng tên gọi miền Nam (đậu hũ, thịt bằm, chiên, bông cải, khổ qua, thơm...).",
  };
  const rs = (Array.isArray(body.regions) ? body.regions : [body.region]).filter((r) => REG[r]);
  const regionText =
    rs.length === 1
      ? REG[rs[0]]
      : rs.length > 1
        ? `Gia đình gồm người ${rs.map((r) => ({ bac: "miền Bắc", trung: "miền Trung", nam: "miền Nam" })[r]).join(" và ")}: gợi ý món phổ biến, quen thuộc ở các miền này.`
        : "";
  const prompt = `${RULES}\n${regionText}\n\n${taskText(mode, text)}`;
  // Gửi dấu cách mỗi 5 giây để kết nối không bị ngắt khi AI trả lời chậm (JSON vẫn đọc được).
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctl) {
      const beat = setInterval(() => ctl.enqueue(enc.encode(" ")), 5000);
      const res = await suggest(prompt, mode, used);
      clearInterval(beat);
      ctl.enqueue(enc.encode(JSON.stringify(res)));
      ctl.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
};

async function suggest(prompt, mode, used) {
  let last;
  const errs = [];
  const start = Date.now();
  for (const model of MODELS) {
    if (Date.now() - start > 22000) break; // Netlify ngắt ở 30 giây
    try {
      const dishes = (await ask(model, prompt)).map(clean).filter(Boolean).slice(0, mode === "dish" ? 1 : 3);
      if (!dishes.length) return { error: "Không tìm được món phù hợp, thử ghi tên khác xem" };
      return { dishes, left: DAILY_LIMIT - used - 1 };
    } catch (e) {
      last = e;
      console.error("gemini", model, e.status, e.message);
      errs.push(`${model}: ${e.status || e.name} ${String(e.message).slice(0, 160)}`);
      // Hết lượt miễn phí hoặc khóa sai thì đổi model cũng không giúp gì.
      if (e.status === 400 || e.status === 401 || e.status === 403) break;
    }
  }
  if (last?.status === 503) return { error: "AI miễn phí của Google đang quá tải, thử lại sau ít phút nhé", detail: errs.join(" | ") };
  if (last?.status === 429) return { error: "Hết lượt AI miễn phí, thử lại sau ít phút hoặc ngày mai" };
  if (last?.status === 400 || last?.status === 401 || last?.status === 403)
    return { error: "Khóa GEMINI_API_KEY không đúng hoặc chưa được bật" };
  return { error: "AI đang lỗi, thử lại nhé", detail: errs.join(" | ") };
}

export const config = { path: "/api/suggest" };
