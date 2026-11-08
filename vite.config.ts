import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  server: {
    port: 5173,
    // ws: true - 터미널(/api/pty)이 WebSocket이라 개발 서버에서도 그대로 넘겨줘야 합니다
    proxy: { "/api": { target: `http://127.0.0.1:${process.env.AI_OFFICE_PORT ?? 4848}`, changeOrigin: true, ws: true } },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
});
