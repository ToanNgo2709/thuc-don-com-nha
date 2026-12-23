// Gợi ý món ăn bằng Google Gemini (bản miễn phí), trả về món để thêm vào kho món.
// Cần biến môi trường GEMINI_API_KEY trên Netlify (lấy miễn phí ở aistudio.google.com).
import { json, gate, askGemini, keepAlive, regionText } from "../lib/gemini.mjs";

const DAILY_LIMIT = 30; // số lần tìm mỗi ngày cho một mã gia đình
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

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  }
  const mode = body.mode === "dish" ? "dish" : "item";
  const text = String(body.text || "").replace(/[\r\n"`<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!text) return json({ error: "Chưa có tên để tìm" }, 400);
  const denied = await gate(String(body.code || ""), "", DAILY_LIMIT);
  if (denied) return denied;

  const prompt = `${RULES}\n${regionText(body)}\n\n${taskText(mode, text)}`;
  return keepAlive(async () => {
    const r = await askGemini(prompt, (d) => Array.isArray(d?.dishes));
    if (r.error) return r;
    const dishes = r.data.dishes.map(clean).filter(Boolean).slice(0, mode === "dish" ? 1 : 3);
    if (!dishes.length) return { error: "Không tìm được món phù hợp, thử ghi tên khác xem" };
    return { dishes };
  });
};

export const config = { path: "/api/suggest" };
