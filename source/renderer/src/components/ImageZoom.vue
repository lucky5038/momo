<script setup lang="ts">
import { ref } from 'vue'

/** 点一下图片就全屏放大看；再点一下（或按 Esc）关掉 */
const props = withDefaults(defineProps<{ src: string; alt?: string; big?: boolean }>(), {
  alt: '截图',
  big: false,
})

const open = ref(false)

function show() {
  if (!props.src) return
  open.value = true
}

function hide() {
  open.value = false
}
</script>

<template>
  <div class="zoombox">
    <img :class="['zoomimg', { big }]" :src="src" :alt="alt" @click="show" />
    <span class="zoomtip">点一下放大</span>
    <Teleport to="body">
      <div v-if="open" class="zoommask" @click="hide" @keydown.esc="hide" tabindex="0">
        <img class="zoomfull" :src="src" :alt="alt" />
        <div class="zoomhint">点任意处关闭</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.zoombox {
  position: relative;
  display: block;
}
.zoomimg {
  display: block;
  width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  cursor: zoom-in;
}
.zoomimg.big {
  width: auto;
  max-width: 100%;
}
.zoomtip {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(28, 27, 25, 0.55);
  color: #fff;
  font-size: 11px;
  opacity: 0;
  transition: opacity 0.15s;
}
.zoombox:hover .zoomtip {
  opacity: 1;
}
</style>

<style>
/* 遮罩挂在 body 上，不能用 scoped */
.zoommask {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(18, 17, 16, 0.82);
  cursor: zoom-out;
}
.zoomfull {
  max-width: 100%;
  max-height: 100%;
  border-radius: 4px;
  box-shadow: 0 12px 48px rgba(0, 0, 0, 0.5);
  background: #fff;
}
.zoomhint {
  position: fixed;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.78);
  font-size: 12px;
  letter-spacing: 0.5px;
}
</style>
