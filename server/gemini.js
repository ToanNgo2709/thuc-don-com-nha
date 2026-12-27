// Gọi Google Gemini (bản miễn phí). Khóa GEMINI_API_KEY nằm trong biến bí mật của Cloudflare.

// Bản miễn phí hay bị "quá tải" (503) theo từng model, nên thử lần lượt vài model.
const MODELS = ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-3.1-flash-lite", "gemini-3.6-flash"];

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

// prompt là chữ, hoặc mảng phần (chữ + ảnh) theo định dạng của Gemini.
async function ask(env, model, prompt, thinking = true) {
  const parts = typeof prompt === "string" ? [{ text: prompt }] : prompt;
  const generationConfig = { responseMimeType: "application/json", temperature: 0.4 };
  // Món ăn không cần suy nghĩ lâu: đặt mức suy nghĩ thấp cho nhanh (model nào không hỗ trợ thì bỏ).
  if (thinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(typeof prompt === "string" && prompt.length < 3000 ? 15000 : 25000),
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && thinking && r.status === 400 && /thinking/i.test(j?.error?.message || "")) return ask(env, model, prompt, false);
  if (!r.ok) {
    const e = new Error(j?.error?.message || "HTTP " + r.status);
    e.status = r.status;
    throw e;
  }
  const out = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("Không đọc được câu trả lời");
  return JSON.parse(m[0]);
}

// Hỏi Gemini, trả về { data } hoặc { error, detail } (không ném lỗi).
// valid(data) trả true nếu câu trả lời dùng được; không thì thử model tiếp theo.
export async function askGemini(env, prompt, valid = () => true) {
  const start = Date.now();
  const errs = [];
  let last;
  for (const model of [env.GEMINI_MODEL, ...MODELS].filter(Boolean)) {
    if (Date.now() - start > 40000) break;
    try {
      const data = await ask(env, model, prompt);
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
