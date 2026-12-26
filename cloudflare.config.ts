import { bindings, defineConfig } from "cf/config";
import { loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode ?? "production", process.cwd(), "");
  const workerName = env.CF_WORKER_NAME?.trim() || "lucia-image";
  const r2Bucket = env.CF_R2_BUCKET?.trim() || "your-r2-bucket";
  const customDomain = env.CF_CUSTOM_DOMAIN?.trim();

  return {
    worker: {
      name: workerName,
      compatibilityDate: "2026-07-02",
      entrypoint: "./functions/worker.js",
      workersDev: true,
      observability: { enabled: true },
      ...(customDomain ? { domains: [customDomain] } : {}),
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: ["/api", "/api/*", "/i/*"],
      },
      env: {
        ASSETS: bindings.assets(),
        IMAGE_BUCKET: bindings.r2({ name: r2Bucket }),
        AI: bindings.ai(),
        ADMIN_PASSWORD: bindings.secret(),
      },
    },
  };
});
