<template>
  <div class="music-card" :data-track-path="track.path" v-ripple @dblclick="$emit('play')">
    <div class="music-card__cover" v-ripple @click="$emit('click')">
      <LazyCover v-if="track.cover" :src="track.cover" class="music-card__img" :thumb-size="292" />
      <div v-else class="cover-placeholder">
        <el-icon size="32"><Headset /></el-icon>
      </div>
      <div class="cover-overlay" v-ripple @click.stop="$emit('play')">
        <el-icon size="32"><VideoPlay /></el-icon>
      </div>
    </div>
    <div class="music-card__info">
      <div class="music-card__title truncate" :title="track.title">{{ track.title }}</div>
      <div class="music-card__artist truncate" :title="track.artist">
        <template v-for="(name, ai) in artistNames" :key="ai">
          <span v-if="ai > 0" class="music-card__sep"> / </span>
          <router-link :to="`/artist/${encodeURIComponent(name)}`" class="music-card__artist-link">{{ name }}</router-link>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import LazyCover from '@/components/LazyCover.vue'

const props = defineProps({
  track: { type: Object, required: true }
})

defineEmits(['click', 'play'])

const artistNames = computed(() =>
  (props.track.artist || '').split('/').map(s => s.trim()).filter(Boolean)
)
</script>

<style scoped>
.music-card {
  width: var(--music-card-w, 170px);
  cursor: pointer;
  border-radius: var(--radius-card);
  padding: 12px;
  transition: background var(--dur-fast) var(--ease-standard);
  content-visibility: auto;
  contain-intrinsic-size: 200px;
}
.music-card:hover { background: var(--hover-bg); }
.music-card__cover {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  border-radius: var(--radius-md);
  overflow: hidden;
  margin-bottom: 10px;
}
.music-card__cover img {
  width: 100%; height: 100%;
  object-fit: cover;
}
.cover-placeholder {
  width: 100%; height: 100%;
  background: var(--bg-tertiary);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.cover-overlay {
  position: absolute; inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex; align-items: center; justify-content: center;
  color: #fff;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.music-card__cover:hover .cover-overlay { opacity: 1; }
.music-card__title { font-size: var(--fs-sm); font-weight: var(--fw-semibold); margin-bottom: 2px; }
.music-card__artist { font-size: var(--fs-xs); color: var(--text-tertiary); }
.music-card__sep { color: var(--text-tertiary); }
.music-card__artist-link { color: var(--text-tertiary); text-decoration: none; }
.music-card__artist-link:hover { color: var(--accent-color); text-decoration: underline; }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
