import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import router from "./router";
import { useImagesStore } from "./stores/images";
import "./assets/main.css";

const pinia = createPinia();
const app = createApp(App).use(pinia).use(router);
await useImagesStore(pinia).restoreSession();
app.mount("#app");
