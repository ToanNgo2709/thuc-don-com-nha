// Đăng nhập bằng Google: nhớ tài khoản nào thuộc gia đình nào, để máy mới
// chỉ cần đăng nhập là mở đúng dữ liệu, khỏi nhớ mã gia đình.
// Mã gia đình vẫn là chìa khóa đọc/ghi dữ liệu như trước (xem data.mjs).
import { getStore } from "@netlify/blobs";
import { verifyIdToken } from "../lib/google.mjs";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const okCode = (c) => typeof c === "string" && /^[a-z0-9]{8,32}$/.test(c);
const memberList = (f) =>
  Object.values(f?.members || {})
    .sort((a, b) => a.at - b.at)
    .map(({ email, name }) => ({ email, name }));

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
  }

  let user;
  try {
    user = await verifyIdToken(body.credential);
  } catch (e) {
    console.log("auth: token không hợp lệ:", e.message);
    return json({ error: "Đăng nhập không hợp lệ, thử lại nhé." }, 401);
  }

  const store = getStore({ name: "comnha-users", consistency: "strong" });
  const uKey = "u/" + user.sub;
  const cur = await store.get(uKey, { type: "json" });

  // Gắn tài khoản vào một gia đình (gia đình đang dùng trên máy này).
  if (body.action === "link") {
    if (!okCode(body.code)) return json({ error: "Mã gia đình không hợp lệ" }, 400);
    const code = body.code;
    if (cur?.code && cur.code !== code) {
      const old = await store.get("f/" + cur.code, { type: "json" });
      if (old?.members) {
        delete old.members[user.sub];
        await store.setJSON("f/" + cur.code, old);
      }
    }
    await store.setJSON(uKey, { code, email: user.email, name: user.name, at: Date.now() });
    const fam = (await store.get("f/" + code, { type: "json" })) || { members: {} };
    fam.members[user.sub] = { email: user.email, name: user.name, at: fam.members[user.sub]?.at || Date.now() };
    await store.setJSON("f/" + code, fam);
    return json({ user: { email: user.email, name: user.name }, linked: code, members: memberList(fam) });
  }

  // Mặc định: cho biết tài khoản này đã gắn với gia đình nào chưa.
  const fam = cur?.code ? await store.get("f/" + cur.code, { type: "json" }) : null;
  return json({ user: { email: user.email, name: user.name }, linked: cur?.code || null, members: memberList(fam) });
};

export const config = { path: "/api/auth" };
