// Tìm món trên mạng bằng Claude (có tìm kiếm web), trả về món ăn để thêm vào kho món.
// Cần biến môi trường ANTHROPIC_API_KEY trên Netlify (không bao giờ đưa khóa vào mã nguồn).
import Anthropic from "@anthropic-ai/sdk";
import { getStore } from "@netlify/blobs";

const MODEL = "claude-opus-5-5";
const DAILY_LIMIT = 30; // số lần tìm mỗi ngày cho một mã gia đình
const PROTEINS = ["heo", "ga", "bo", "ca", "tom", "muc", "trung", "dau", "khac", ""];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const SCHEMA = {
  type: "object",
  properties: {
    dishes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "string", description: "Tên món tiếng Việt, viết hoa chữ đầu" },
          t: { type: "string", enum: ["man", "canh", "xao", "trang"] },
          p: { type: "string", enum: PROTEINS },
          g: {
            type: "array",
            items: { type: "string" },
            description: 'Nguyên liệu cho 1 người 1 bữa, dạng "tên lượng+đơn vị", vd "thịt ba chỉ 120g", "trứng gà 1 quả"',
          },
          q: { type: "boolean", description: "Nấu nhanh, khoảng 30 phút trở xuống" },
          k: { type: "boolean", description: "Để tủ lạnh qua hôm sau hâm lại vẫn ngon" },
        },
        required: ["n", "t", "p", "g", "q", "k"],
        additionalProperties: false,
      },
    },
  },
  required: ["dishes"],
  additionalProperties: false,
};

const RULES = `Bối cảnh: app lên thực đơn cơm nhà cho một gia đình Việt. Mỗi bữa có món mặn (t="man"), canh (t="canh") hoặc rau xào (t="xao"), và tráng miệng (t="trang").
Quy ước:
- n: tên món tiếng Việt quen thuộc, ngắn gọn.
- p (đạm chính, chỉ cho món mặn): heo, ga, bo, ca, tom, muc, trung, dau (đậu phụ), khac. Canh, rau xào, tráng miệng thì p="".
- g: 2 đến 6 nguyên liệu chính cho 1 người 1 bữa, mỗi dòng "tên lượng+đơn vị" như "thịt ba chỉ 120g", "cà chua 80g", "trứng gà 1 quả", "chả ram 3 cái". Viết tên nguyên liệu thường, không viết hoa, không ghi gia vị (muối, nước mắm, dầu ăn, hành khô...).
- Nguyên liệu của người dùng phải có trong g và viết đúng như họ ghi.
- q=true nếu nấu xong trong khoảng 30 phút; k=true nếu để tủ lạnh hôm sau hâm lại vẫn ngon.
- Món ăn cơm hằng ngày, phổ biến, dễ làm; không bịa món.`;

function taskText(mode, text) {
  return mode === "dish"
    ? `Tìm trên mạng cách nấu món "${text}" (món ăn gia đình Việt) và cho biết nguyên liệu chính. Trả về đúng 1 món.`
    : `Nhà mình đang có "${text}" trong tủ lạnh. Tìm trên mạng 2 đến 3 món cơm nhà phổ biến dùng "${text}" làm nguyên liệu chính (nếu là đồ làm sẵn như chả, nem, giò thì gồm cả cách ăn đơn giản nhất, vd chiên). Ưu tiên món nấu nhanh, để qua hôm sau được.`;
}

function clean(d) {
  const n = String(d.n || "").trim().slice(0, 60);
  if (!n || !["man", "canh", "xao", "trang"].includes(d.t)) return null;
  const g = (Array.isArray(d.g) ? d.g : [])
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim().toLowerCase().slice(0, 40))
    .slice(0, 8);
  if (!g.length) return null;
  return {
    n: n.charAt(0).toUpperCase() + n.slice(1),
    t: d.t,
    p: d.t === "man" && PROTEINS.includes(d.p) ? d.p || "khac" : "",
    g,
    q: !!d.q,
    k: !!d.k,
  };
}

async function research(client, mode, text) {
  const messages = [{ role: "user", content: `${RULES}\n\n${taskText(mode, text)}\nViết ngắn: tên từng món, loại, nguyên liệu và lượng cho 1 người.` }];
  let res;
  for (let i = 0; i < 3; i++) {
    res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3, user_location: { type: "approximate", country: "VN" } }],
      messages,
    });
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content });
  }
  if (res.stop_reason === "refusal") throw new Error("refusal");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
}

async function structure(client, mode, text, notes) {
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    messages: [
      {
        role: "user",
        content: `${RULES}\n\n${taskText(mode, text)}\n\nGhi chú tìm được trên mạng:\n${notes || "(không có, dùng hiểu biết của bạn về món ăn Việt)"}\n\nChuyển thành JSON theo đúng quy ước.`,
      },
    ],
  });
  if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(res.stop_reason);
  const txt = res.content.find((b) => b.type === "text")?.text || "{}";
  return JSON.parse(txt).dishes || [];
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
  const text = String(body.text || "").replace(/[\r\n"`<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!text) return json({ error: "Chưa có tên để tìm" }, 400);
  if (!/^[a-z0-9]{8,32}$/.test(code)) return json({ error: "Cần bật Đồng bộ (mã gia đình) để dùng tìm trên mạng" }, 403);
  if (!process.env.ANTHROPIC_API_KEY) return json({ error: "Máy chủ chưa cài khóa ANTHROPIC_API_KEY" }, 503);

  // Chỉ gia đình đã có dữ liệu đồng bộ mới được dùng, và giới hạn số lần mỗi ngày.
  const data = getStore({ name: "comnha", consistency: "strong" });
  if (!(await data.getMetadata(code))) return json({ error: "Mã gia đình chưa có dữ liệu, hãy đồng bộ trước" }, 403);
  const rl = getStore({ name: "comnha-ai", consistency: "strong" });
  const key = `${code}/${new Date().toISOString().slice(0, 10)}`;
  const used = Number(await rl.get(key)) || 0;
  if (used >= DAILY_LIMIT) return json({ error: `Hôm nay đã tìm ${DAILY_LIMIT} lần, mai thử lại nhé` }, 429);
  await rl.set(key, String(used + 1));

  const client = new Anthropic();
  try {
    let notes = "";
    try {
      notes = await research(client, mode, text);
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw e;
      console.error("research failed", e?.message);
    }
    const dishes = (await structure(client, mode, text, notes)).map(clean).filter(Boolean).slice(0, mode === "dish" ? 1 : 3);
    if (!dishes.length) return json({ error: "Không tìm được món phù hợp" }, 404);
    return json({ dishes, left: DAILY_LIMIT - used - 1 });
  } catch (e) {
    console.error("suggest failed", e?.status, e?.message);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "Khóa ANTHROPIC_API_KEY không đúng" }, 503);
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Máy chủ AI đang bận, thử lại sau ít phút" }, 503);
    if (e instanceof Anthropic.APIError) return json({ error: "Lỗi máy chủ AI (" + (e.status || "?") + ")" }, 502);
    return json({ error: "Không tìm được, thử lại nhé" }, 500);
  }
};

export const config = { path: "/api/suggest" };
