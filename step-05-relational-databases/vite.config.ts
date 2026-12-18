import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Cloudflare's Vite plugin builds the Worker from cloudflare.config.ts,
// for `cf dev` and `cf deploy`.
export default defineConfig({
  plugins: [cloudflare()],
});
