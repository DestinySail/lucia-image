<script setup lang="ts">
import { RouterView } from "vue-router";
import AppToaster from "./components/AppToaster.vue";
</script>

<template>
  <div class="app-shell">
    <div id="main-content">
      <RouterView />
    </div>
    <AppToaster />
  </div>
</template>
