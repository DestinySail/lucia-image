<script setup lang="ts">
import { onMounted } from "vue";
import { useRouter } from "vue-router";
import { ArrowLeftIcon, LogOutIcon } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import AdminLogin from "../components/AdminLogin.vue";
import AdminPanel from "../components/AdminPanel.vue";
import { useImagesStore } from "../stores/images";

const store = useImagesStore();
const router = useRouter();

onMounted(() => store.loadImages());

function backHome() {
  void router.push({ name: "gallery" });
}
</script>

<template>
  <AdminLogin v-if="!store.isAuthenticated" />

  <main v-else class="workspace admin-workspace starfield-workspace">
    <div class="starfield-bg" aria-hidden="true" />
    <div class="admin-toolbar">
      <Button variant="outline" size="sm" type="button" @click="backHome">
        <ArrowLeftIcon data-icon="inline-start" />
        返回首页
      </Button>
      <Button variant="outline" size="sm" type="button" @click="store.logout">
        <LogOutIcon data-icon="inline-start" />
        退出登录
      </Button>
    </div>
    <AdminPanel />
  </main>
</template>
