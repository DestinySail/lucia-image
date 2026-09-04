import { createRouter, createWebHistory } from "vue-router";
import AdminView from "./views/AdminView.vue";
import GalleryView from "./views/GalleryView.vue";

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "gallery", component: GalleryView },
    { path: "/i/:id", name: "image", component: GalleryView },
    { path: "/admin", name: "admin", component: AdminView },
  ],
});

export default router;
