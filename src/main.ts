import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import router from "./router";
import "./assets/main.css";

const pinia = createPinia();
const app = createApp(App).use(pinia).use(router);
if (typeof sessionStorage !== "undefined" && sessionStorage.getItem("lucia_admin_token")) {
  const { useImagesStore } = await import("./stores/images");
  void useImagesStore(pinia).restoreSession();
}
app.mount("#app");
