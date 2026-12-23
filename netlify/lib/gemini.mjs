// Dùng chung cho các function: gọi Google Gemini (bản miễn phí), kiểm tra mã gia đình, giới hạn lượt.
import { getStore } from "@netlify/blobs";

// Bản miễn phí hay bị "quá tải" (503) theo từng model, nên thử lần lượt vài model.
const MODELS = [process.env.GEMINI_MODEL, "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-3.1-flash-lite", "gemini-3.6-flash"].filter(Boolean);

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const REG = {
  bac: "Gia đình ở miền Bắc: dùng món và tên gọi quen thuộc ở miền Bắc.",
  trung: "Gia đình ở miền Trung: dùng món và tên gọi quen thuộc ở miền Trung.",
  nam: "Gia đình ở miền Nam: dùng món và tên gọi quen thuộc ở miền Nam (đậu hũ, thịt bằm, chiên, bông cải, khổ qua, thơm...).",
};
export function regionText(body) {
  const rs = (Array.isArray(body.regions) ? body.regions : [body.region]).filter((r) => REG[r]);
  if (rs.length === 1) return REG[rs[0]];
  if (rs.length > 1)
    return `Gia đình gồm người ${rs.map((r) => ({ bac: "miền Bắc", trung: "miền Trung", nam: "miền Nam" })[r]).join(" và ")}: dùng món phổ biến, quen thuộc ở các miền này.`;
  return "";
}

// Kiểm tra mã gia đình đã đồng bộ và còn lượt hôm nay. Trả về Response lỗi, hoặc null nếu được dùng.
export async function gate(code, kind, limit) {
  if (!/^[a-z0-9]{8,32}$/.test(code)) return json({ error: "Cần bật Đồng bộ (mã gia đình) để dùng AI" }, 403);
  if (!process.env.GEMINI_API_KEY) return json({ error: "Máy chủ chưa cài khóa GEMINI_API_KEY" }, 503);
  const data = getStore({ name: "comnha", consistency: "strong" });
  if (!(await data.getMetadata(code))) return json({ error: "Mã gia đình chưa có dữ liệu, hãy đồng bộ trước" }, 403);
  const rl = getStore({ name: "comnha-ai", consistency: "strong" });
  const key = `${code}/${new Date().toISOString().slice(0, 10)}${kind ? "/" + kind : ""}`;
  const used = Number(await rl.get(key)) || 0;
  if (used >= limit) return json({ error: `Hôm nay đã dùng hết ${limit} lượt, mai thử lại nhé` }, 429);
  await rl.set(key, String(used + 1));
  return null;
}

async function ask(model, prompt, thinking = true) {
  const generationConfig = { responseMimeType: "application/json", temperature: 0.4 };
  // Món ăn không cần suy nghĩ lâu: đặt mức suy nghĩ thấp cho nhanh (model nào không hỗ trợ thì bỏ).
  if (thinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig }),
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
  if (!m) throw new Error("Không đọc được câu trả lời");
  return JSON.parse(m[0]);
}

// Hỏi Gemini, trả về { data } hoặc { error, detail } (không ném lỗi).
// valid(data) trả true nếu câu trả lời dùng được; không thì thử model tiếp theo.
export async function askGemini(prompt, valid = () => true) {
  const start = Date.now();
  const errs = [];
  let last;
  for (const model of MODELS) {
    if (Date.now() - start > 22000) break; // Netlify ngắt ở 30 giây
    try {
      const data = await ask(model, prompt);
      if (valid(data)) return { data };
      errs.push(`${model}: câu trả lời thiếu`);
    } catch (e) {
      last = e;
      console.error("gemini", model, e.status, e.message);
      errs.push(`${model}: ${e.status || e.name} ${String(e.message).slice(0, 160)}`);
      // Khóa sai thì đổi model cũng không giúp gì.
      if (e.status === 400 || e.status === 401 || e.status === 403) break;
    }
  }
  const detail = errs.join(" | ");
  if (last?.status === 503) return { error: "AI miễn phí của Google đang quá tải, thử lại sau ít phút nhé", detail };
  if (last?.status === 429) return { error: "Hết lượt AI miễn phí, thử lại sau ít phút hoặc ngày mai", detail };
  if (last?.status === 400 || last?.status === 401 || last?.status === 403) return { error: "Khóa GEMINI_API_KEY không đúng hoặc chưa được bật", detail };
  return { error: "AI chưa trả lời được, thử lại nhé", detail };
}

// Trả kết quả dạng stream, gửi dấu cách mỗi 5 giây để kết nối không bị ngắt khi AI trả lời chậm.
export function keepAlive(work) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctl) {
      const beat = setInterval(() => ctl.enqueue(enc.encode(" ")), 5000);
      let res;
      try {
        res = await work();
      } catch (e) {
        console.error(e);
        res = { error: "Có lỗi, thử lại nhé" };
      }
      clearInterval(beat);
      ctl.enqueue(enc.encode(JSON.stringify(res)));
      ctl.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
