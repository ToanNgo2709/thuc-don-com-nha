import { defineConfig } from "vite";
import zaloMiniApp from "zmp-vite-plugin";

// src/ được tạo bởi build.mjs từ ../public (không sửa tay trong src/)
export default defineConfig({
  root: "./src",
  base: "",
  plugins: [zaloMiniApp()],
  build: { outDir: "../www", emptyOutDir: true, assetsInlineLimit: 0 },
});
