import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backendPort = process.env.STOCKSCOPE_DEV_BACKEND_PORT ?? "8000";
if (!/^[0-9]+$/.test(backendPort) || Number(backendPort) < 1024 || Number(backendPort) > 65535) {
  throw new Error("Invalid STOCKSCOPE_DEV_BACKEND_PORT");
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${Number(backendPort)}`,
        changeOrigin: true,
      },
    },
  },
});
