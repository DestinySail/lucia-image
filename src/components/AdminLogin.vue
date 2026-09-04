<script setup lang="ts">
import { shallowRef } from "vue";
import { Loader2Icon } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useImagesStore } from "../stores/images";
import BrandTitle from "./BrandTitle.vue";

const store = useImagesStore();
const password = shallowRef("");
const loggingIn = shallowRef(false);

async function login() {
  loggingIn.value = true;
  try {
    await store.login(password.value);
    if (store.isAuthenticated) password.value = "";
  } finally {
    loggingIn.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-page-brand">
      <BrandTitle as="div" size="sm" />
    </div>

    <section class="login-panel" aria-labelledby="login-title">
      <div>
        <h1 id="login-title" class="page-title">管理登录</h1>
        <p class="status-text">{{ store.message }}</p>
      </div>

      <form class="login-form" @submit.prevent="login">
        <input class="visually-hidden" name="username" autocomplete="username" value="admin" readonly>
        <label class="password-row">
          <span>管理密码</span>
          <Input
            v-model="password"
            id="login-password"
            name="password"
            type="password"
            autocomplete="current-password"
            placeholder="输入管理密码"
            :disabled="loggingIn"
          />
        </label>
        <Button type="submit" :disabled="loggingIn">
          <Loader2Icon v-if="loggingIn" data-icon="inline-start" class="animate-spin" />
          {{ loggingIn ? "登录中..." : "进入管理后台" }}
        </Button>
      </form>
    </section>
  </div>
</template>
