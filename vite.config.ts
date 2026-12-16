import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const cloudflareEnvShim = resolve(
  import.meta.dirname,
  "src/lib/cloudflare-env-shim.ts"
);

// The browser build has no `cloudflare:workers` module, so client imports
// resolve to an empty env object instead.
const cloudflareClientShim: Plugin = {
  name: "cloudflare-workers-client-shim",
  resolveId(source, _importer, options) {
    if (source === "cloudflare:workers" && !options?.ssr) {
      return cloudflareEnvShim;
    }

    return null;
  },
};

const config = defineConfig({
  // Keep this independent Tailwind 4 app from loading a parent workspace's PostCSS config.
  build: {
    emptyOutDir: true,
    outDir: process.env.IMAGENATION_WRANGLER_CONFIG ? "dist-staging" : "dist",
  },
  css: { postcss: { plugins: [] } },
  define: {
    "import.meta.env.IMAGENATION_ALLOW_MOCK_UI":
      !process.env.IMAGENATION_WRANGLER_CONFIG,
  },
  // Prebundle the workbench's lazy-route popover before the first request.
  environments: {
    client: { optimizeDeps: { include: ["@base-ui/react/popover"] } },
    ssr: { optimizeDeps: { include: ["@base-ui/react/popover"] } },
  },
  plugins: [
    cloudflareClientShim,
    cloudflare({
      configPath: process.env.IMAGENATION_WRANGLER_CONFIG,
      viteEnvironment: { name: "ssr" },
    }),
    devtools(),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
  resolve: {
    alias: {
      [resolve(import.meta.dirname, "src/lib/cloudflare-env.ts")]: resolve(
        import.meta.dirname,
        "src/lib/cloudflare-env.workers.ts"
      ),
    },
    tsconfigPaths: true,
  },
});

export default config;
