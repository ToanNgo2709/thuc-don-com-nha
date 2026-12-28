# Thực đơn cơm nhà

Web app lên thực đơn bữa cơm gia đình theo tuần: mỗi bữa 1 món mặn + 1 canh hoặc rau xào.

- Gợi ý cả tuần không lặp món, không để hai bữa liền nhau cùng loại thịt cá.
- Tối Thứ Hai–Thứ Sáu ưu tiên món nấu nhanh; tối Chủ Nhật–Thứ Năm ưu tiên món để được qua hôm sau (hâm lại làm cơm trưa).
- Kho món ăn có sẵn ~50 món, thêm/sửa/ẩn/yêu thích được.
- Danh sách đi chợ gom từ nguyên liệu trong tuần.
- Ngân sách đi chợ mỗi tuần: quay món ưu tiên vừa mức đã đặt, ghi tiền thật từng lần đi chợ, gợi ý đổi món khi vượt mức.
- Tủ lạnh nhớ ngày cho đồ vào, nhắc đồ sắp hết hạn và ưu tiên dùng trước.
- Đưa thực đơn vào lịch điện thoại bằng link đăng ký chỉ xem, tự cập nhật, có nhắc rã đông.
- Đồng bộ giữa các máy bằng "mã gia đình", đăng nhập Google để khỏi nhớ mã.
- AI (Gemini) gợi ý món và soạn cách nấu.

Địa chỉ: https://buacomnha.pages.dev (Cloudflare Pages). Địa chỉ cũ buacomnha.netlify.app chỉ còn chuyển người dùng sang đây (thư mục `moved/`).

## Cấu trúc

- `public/` — toàn bộ giao diện (HTML/CSS/JS thuần, không cần build).
- `functions/api/[[path]].js` — Pages Function nhận mọi `/api/*`, gọi `server/api.js`.
- `server/` — `/api/data` (đồng bộ), `/api/suggest`, `/api/recipe` (AI), `/api/auth` (Google), `/api/cal` (lịch).
- `schema.sql` — bảng của cơ sở dữ liệu D1 `comnha` (khai báo trong `wrangler.toml`).

## Deploy

```sh
npx wrangler login                      # lần đầu
npx wrangler d1 execute comnha --remote --file schema.sql   # lần đầu
npx wrangler pages secret put GEMINI_API_KEY --project-name buacomnha   # lần đầu
npm run deploy
```

## Chạy thử trên máy

```sh
npm install
npx wrangler d1 execute comnha --local --file schema.sql
npx wrangler pages dev                  # http://localhost:8788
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
