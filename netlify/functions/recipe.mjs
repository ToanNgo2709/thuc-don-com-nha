// Cách nấu một món: Gemini soạn lần đầu, sau đó lưu lại dùng chung cho mọi gia đình
// (mỗi món chỉ tốn một lượt AI). Cần GEMINI_API_KEY trên Netlify.
import { getStore } from "@netlify/blobs";
import { json, gate, askGemini, keepAlive, regionText } from "../lib/gemini.mjs";

const DAILY_LIMIT = 60; // số món mới mỗi ngày cho một mã gia đình (món đã lưu không tính)

const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const str = (x, n) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function clean(d) {
  const steps = (Array.isArray(d?.steps) ? d.steps : []).map((x) => str(x, 300)).filter(Boolean).slice(0, 10);
  if (steps.length < 2) return null;
  return { time: str(d.time, 30), steps, tip: str(d.tip, 300) };
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  }
  const name = str(body.n, 60).replace(/[`<>{}"]/g, "");
  if (!name) return json({ error: "Thiếu tên món" }, 400);
  const ings = (Array.isArray(body.g) ? body.g : []).map((x) => str(x, 40).replace(/[`<>{}"]/g, "")).filter(Boolean).slice(0, 10);
  const region = Array.isArray(body.regions) && body.regions.includes("nam") && !body.regions.includes("bac") ? "nam" : "";
  const key = `${norm(name)}${region ? "~" + region : ""}`;
  if (!norm(name)) return json({ error: "Tên món không hợp lệ" }, 400);

  const store = getStore({ name: "comnha-recipes", consistency: "strong" });
  const hit = await store.get(key, { type: "json" });
  if (hit) return json({ recipe: hit, cached: true });

  const denied = await gate(String(body.code || ""), "r", DAILY_LIMIT);
  if (denied) return denied;

  const prompt = `Bạn là người nội trợ Việt Nam nấu cơm nhà giỏi. Viết cách nấu món "${name}" cho bữa cơm gia đình.
${ings.length ? `Nguyên liệu chính: ${ings.join(", ")}.` : ""}
${regionText(body)}
Trả lời CHỈ bằng JSON: {"time":"khoảng 25 phút","steps":["bước 1","bước 2"],"tip":"một mẹo nhỏ"}
- steps: 4 đến 7 bước ngắn gọn, mỗi bước 1-2 câu, gồm sơ chế, ướp (nếu có), nấu; ghi rõ gia vị chính và lửa to/nhỏ.
- Không đánh số trong từng bước. Viết tiếng Việt tự nhiên, dễ làm theo.
- tip: một mẹo giúp món ngon hơn hoặc để qua hôm sau vẫn ngon.`;

  return keepAlive(async () => {
    const r = await askGemini(prompt, (d) => !!clean(d));
    if (r.error) return r;
    const recipe = clean(r.data);
    await store.setJSON(key, { ...recipe, n: name, at: new Date().toISOString() });
    return { recipe };
  });
};

export const config = { path: "/api/recipe" };
