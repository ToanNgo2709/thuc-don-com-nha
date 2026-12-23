# Thực đơn cơm nhà

Web app lên thực đơn bữa cơm gia đình theo tuần: mỗi bữa 1 món mặn + 1 canh hoặc rau xào.

- Gợi ý cả tuần không lặp món, không để hai bữa liền nhau cùng loại thịt cá.
- Tối Thứ Hai–Thứ Sáu ưu tiên món nấu nhanh; tối Chủ Nhật–Thứ Năm ưu tiên món để được qua hôm sau (hâm lại làm cơm trưa).
- Kho món ăn có sẵn ~50 món, thêm/sửa/ẩn/yêu thích được.
- Danh sách đi chợ gom từ nguyên liệu trong tuần.
- Đồng bộ giữa hai máy bằng "mã gia đình" (Netlify Function + Netlify Blobs).

## Cấu trúc

- `public/index.html` — toàn bộ giao diện (HTML/CSS/JS thuần, không cần build).
- `netlify/functions/data.mjs` — API `/api/data?code=...` (GET đọc, POST gửi thay đổi) lưu vào Netlify Blobs.

## Deploy lên Netlify

1. Trên Netlify: **Add new site → Import an existing project → GitHub**, chọn repo này.
2. Để trống build command; publish directory là `public` (đã khai báo trong `netlify.toml`).
3. Deploy. Netlify Blobs tự bật, không cần cấu hình thêm.

## Chạy thử trên máy

```sh
npm install
npx netlify-cli dev
```

Mở trang chỉ bằng file `public/index.html` vẫn dùng được, nhưng dữ liệu chỉ lưu trên máy (không đồng bộ).

## Hình ảnh

Ảnh mâm cơm ở đầu trang: [Pexels #28078570](https://www.pexels.com/photo/28078570/) (giấy phép Pexels, dùng miễn phí).

## Kiểm tra tự động

```bash
npm install
npx playwright install chromium   # lần đầu
npm test
```

Bộ kiểm tra (`tests/app.test.mjs`) mở app trong Chromium với máy chủ đồng bộ giả lập, không chạm dữ liệu thật: quay thực đơn, vùng miền, món không ăn, không lặp món tuần trước, tủ lạnh và "Đã nấu", dấu tích đi chợ đồng bộ, sao lưu và khôi phục.
