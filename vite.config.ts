import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const DEV_PORT = 4320;
const API = "http://127.0.0.1:4319";
const DEV_ORIGINS = new Set([`http://localhost:${DEV_PORT}`, `http://127.0.0.1:${DEV_PORT}`]);

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
  },
  server: {
    port: DEV_PORT,
    proxy: {
      "/api": {
        target: API,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (request) => {
            const origin = request.getHeader("origin");
            if (typeof origin === "string" && DEV_ORIGINS.has(origin)) request.setHeader("origin", API);
          });
        },
      },
    },
  },
});
