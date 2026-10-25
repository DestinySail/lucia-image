import { createRouter, createWebHistory } from "vue-router";

// 视图改成懒加载：入口首包不再包含管理端与瀑布流代码。
// `/` 与 `/i/:id` 指向同一个动态 import，共用同一个 chunk。
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "gallery", component: () => import("./views/GalleryView.vue") },
    { path: "/i/:id", name: "image", component: () => import("./views/GalleryView.vue") },
    { path: "/admin", name: "admin", component: () => import("./views/AdminView.vue") },
  ],
});

export default router;
