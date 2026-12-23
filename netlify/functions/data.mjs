// Đồng bộ dữ liệu thực đơn giữa các máy trong cùng một gia đình.
// Mỗi gia đình có một "mã gia đình"; toàn bộ dữ liệu lưu thành một bản ghi trong Netlify Blobs.
import { getStore } from "@netlify/blobs";

const COLS = ["dishes", "meals", "settings", "shop"];
const MAX_BYTES = 500_000;
const empty = () => ({ dishes: {}, meals: {}, settings: { main: { lunch: false } }, shop: {} });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function validOp(o) {
  return (
    o &&
    COLS.includes(o.c) &&
    typeof o.i === "string" &&
    /^[A-Za-z0-9_-]{1,60}$/.test(o.i) &&
    (o.d === null || (typeof o.d === "object" && !Array.isArray(o.d)))
  );
}

export default async (req) => {
  const code = new URL(req.url).searchParams.get("code") || "";
  if (!/^[a-z0-9]{8,32}$/.test(code)) return json({ error: "Mã gia đình không hợp lệ" }, 400);
  const store = getStore({ name: "comnha", consistency: "strong" });

  if (req.method === "GET") {
    return json((await store.get(code, { type: "json" })) || empty());
  }

  if (req.method === "POST") {
    let ops;
    try {
      ops = (await req.json()).ops;
    } catch {
      return json({ error: "Dữ liệu gửi lên không đọc được" }, 400);
    }
    if (!Array.isArray(ops) || ops.length > 1000 || !ops.every(validOp))
      return json({ error: "Thao tác không hợp lệ" }, 400);

    // Đọc - sửa - ghi có điều kiện (etag), thử lại nếu máy kia vừa ghi cùng lúc.
    for (let attempt = 0; attempt < 5; attempt++) {
      const cur = await store.getWithMetadata(code, { type: "json" });
      const data = cur?.data || empty();
      for (const { c, i, d } of ops) {
        data[c] ||= {};
        if (d === null) delete data[c][i];
        else data[c][i] = d;
      }
      if (JSON.stringify(data).length > MAX_BYTES) return json({ error: "Dữ liệu quá lớn" }, 413);
      const res = cur
        ? await store.setJSON(code, data, { onlyIfMatch: cur.etag })
        : await store.setJSON(code, data, { onlyIfNew: true });
      if (res.modified) return json(data);
    }
    return json({ error: "Máy khác đang lưu, thử lại sau" }, 409);
  }

  return json({ error: "Method not allowed" }, 405);
};

export const config = { path: "/api/data" };
