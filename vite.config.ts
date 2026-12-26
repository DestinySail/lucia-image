import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";

const apiProxyTarget = process.env.VITE_DEV_API_PROXY?.trim();

/**
 * 首屏瘦身：把只在特定时机/路径用到的库拆成独立 chunk。
 * - vue 系：框架本体 + 路由 + 状态库，单独成块便于长期缓存
 * - gsap：只有落地页手写动画需要（动态 import）
 * - reka-ui：只有 shadcn-vue 的对话框需要（管理端交互），匿名访客不该为它付流量
 *
 * 刻意**不给 photoswipe 分组**：`photoswipe/lightbox` 是静态 import，而 `photoswipe` 核心
 * 是 `pswpModule` 里的动态 import；把整包塞进同一个命名 chunk 会把动态那部分提升到首屏
 * （实测多付 ~19KB gzip）。交给打包器按静态/动态边界自动拆，核心 chunk 仍然独立。
 *
 * 注意：Vite 8 / Rolldown 下 `output.manualChunks` 的对象写法不支持（只接受函数）；
 * 而函数写法会被折成「单个 group + name()」，Rolldown 会把 @vue/runtime-core 这类框架
 * 依赖卷进 reka-ui chunk（实测 reka-ui chunk 从 32KB 膨胀到 142KB，且入口被迫预加载它）。
 * 所以这里用原生分组 + priority。
 */
const vendorGroups = [
  { name: "vue", test: /[\\/]node_modules[\\/](vue|@vue|vue-router|pinia)[\\/]/, priority: 30 },
  // @vueuse/core 会被 reka-ui 顺带卷进它的分组；但 GalleryView 自己也要 useClipboard，
  // 单独分组后匿名首屏只加载它，不必因为 reka-ui 而在首屏多背一坨管理端依赖。
  { name: "vueuse", test: /[\\/]node_modules[\\/]@vueuse[\\/]/, priority: 25 },
  { name: "reka-ui", test: /[\\/]node_modules[\\/]reka-ui[\\/]/, priority: 20 },
  { name: "gsap", test: /[\\/]node_modules[\\/]gsap[\\/]/, priority: 20 },
];

export default defineConfig({
  plugins: [vue(), tailwindcss(), cloudflare()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          output: {
            codeSplitting: { groups: vendorGroups },
          },
        },
      },
    },
  },
  // Optional: set VITE_DEV_API_PROXY to proxy /api during `pnpm dev`
  server: {
    host: "127.0.0.1",
    port: 5173,
    ...(apiProxyTarget
      ? {
          proxy: {
            "/api": {
              target: apiProxyTarget,
              changeOrigin: true,
            },
          },
        }
      : {}),
  },
});
