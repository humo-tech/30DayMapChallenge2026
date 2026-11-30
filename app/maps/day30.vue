<script setup lang="ts">
// Day 30: Pen & paper — Tokyo drawn by hand in a sketchbook: Akihabara, Kaminarimon, the Sumida,
// Tokyo Skytree, Ryōgoku Kokugikan. Just the photo of the page.
const baseURL = useRuntimeConfig().app.baseURL
const SRC = `${baseURL}data/day30/tokyo.webp`
</script>

<template>
  <div class="map-canvas day30">
    <img :src="SRC" alt="A hand-drawn sketch map of Tokyo in pen and coloured pencil" />
  </div>
</template>

<style scoped>
.day30 {
  background: #1a1d21;
}

img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
</style>
