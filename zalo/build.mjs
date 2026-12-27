// Tạo zalo/src từ ../public: chép giao diện, bật chế độ Zalo, gắn zalo.js.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const here = new URL("./", import.meta.url).pathname;
const src = here + "src/";
rmSync(src, { recursive: true, force: true });
mkdirSync(src);
for (const f of ["index.html", "icon.svg", "icon-192.png", "bg-mam-com.jpg", "bg-pattern.svg"]) cpSync(here + "../public/" + f, src + f);
cpSync(here + "zalo.js", src + "zalo.js");
let html = readFileSync(src + "index.html", "utf8");
const must = (re, what) => { if (!re.test(html)) throw new Error("index.html không còn " + what); };
must(/<link rel="manifest"[^>]*>/, "thẻ manifest");
html = html
  .replace(/<link rel="manifest"[^>]*>\n?/, "")
  .replace(/<link rel="apple-touch-icon"[^>]*>\n?/, "")
  .replace("<head>", '<head>\n<script>window.COMNHA_ZALO=1;window.COMNHA_API="https://buacomnha.pages.dev"</script>')
  .replace("</body>", '<script type="module" src="./zalo.js"></script>\n</body>')
  .replace('<a href="privacy.html">', '<a href="https://buacomnha.pages.dev/privacy" target="_blank">');
writeFileSync(src + "index.html", html);
console.log("Đã tạo zalo/src từ public/");
