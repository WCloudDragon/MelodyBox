<template>
  <teleport to="body">
    <!-- 背景遮罩 -->
    <Transition name="modal-backdrop">
      <div v-if="visible" class="modal-backdrop" @click="handleBackdrop" />
    </Transition>
    <!-- 弹窗主体 -->
    <Transition name="modal-dialog" @after-leave="emitClosed">
      <div v-if="visible" class="modal-dialog" @click.stop>
        <div class="modal-header">
          <h3>{{ title }}</h3>
        </div>

        <template v-if="mode === 'prompt'">
          <p class="modal-message" v-if="message">{{ message }}</p>
          <input
            ref="inputRef"
            v-model="inputValue"
            class="modal-input"
            :type="inputType"
            :placeholder="inputPlaceholder"
            @keyup.enter="handleConfirm"
            @keyup.escape="handleCancel"
          />
          <p v-if="inputError" class="modal-input-error">{{ inputError }}</p>
        </template>

        <template v-else>
          <p class="modal-message" v-if="message">{{ message }}</p>
          <div v-if="checkboxLabel" class="modal-checkbox">
            <AppCheckbox v-model="checkboxChecked" :label="checkboxLabel" />
          </div>
          <!-- 自定义 body 内容（如歌单选择器）：update:value 回传确认载荷，update:valid 门控确认按钮 -->
          <component
            v-if="bodyComponent"
            :is="bodyComponent"
            v-bind="bodyProps || {}"
            @update:value="bodyValue = $event"
            @update:valid="bodyValid = $event"
          />
          <slot />
        </template>

        <div class="modal-footer">
          <button v-ripple
            v-if="showCancel"
            class="modal-btn modal-btn--cancel"
            @click="handleCancel"
          >{{ cancelText }}</button>
          <button v-ripple
            class="modal-btn modal-btn--confirm"
            :class="{ 'modal-btn--danger': danger }"
            :disabled="!bodyValid"
            @click="handleConfirm"
          >{{ confirmText }}</button>
        </div>
      </div>
    </Transition>
  </teleport>
</template>

<script setup>
import { ref, watch, nextTick, computed } from 'vue'
import AppCheckbox from '@/components/AppCheckbox.vue'

const props = defineProps({
  visible: Boolean,
  title: { type: String, default: '' },
  message: { type: String, default: '' },
  mode: { type: String, default: 'confirm' }, // 'confirm' | 'prompt' | 'alert'
  confirmText: { type: String, default: '确认' },
  cancelText: { type: String, default: '取消' },
  danger: { type: Boolean, default: false },
  inputType: { type: String, default: 'text' },
  inputPlaceholder: { type: String, default: '' },
  inputDefault: { type: String, default: '' },
  inputValidator: { type: Function, default: null },
  // 复选框：非空 label 时在正文下方渲染，confirm 事件携带 { checked }
  checkboxLabel: { type: String, default: '' },
  checkboxDefault: { type: Boolean, default: true },
  // 自定义 body：传入组件则在正文区渲染，confirm 事件携带其 update:value 载荷（调用方需 markRaw）
  bodyComponent: { type: [Object, Function], default: null },
  bodyProps: { type: Object, default: null },
})
const emit = defineEmits(['confirm', 'cancel', 'closed'])

const inputRef = ref(null)
const inputValue = ref('')
const inputError = ref('')
const checkboxChecked = ref(props.checkboxDefault)
const bodyValue = ref(null)
const bodyValid = ref(true)

const showCancel = computed(() => props.mode !== 'alert')

watch(() => props.visible, async (v) => {
  if (v) {
    inputValue.value = props.inputDefault || ''
    inputError.value = ''
    checkboxChecked.value = props.checkboxDefault
    bodyValue.value = null
    bodyValid.value = true
    await nextTick()
    inputRef.value?.focus()
  }
})

function handleConfirm() {
  if (props.mode === 'prompt' && props.inputValidator) {
    const result = props.inputValidator(inputValue.value)
    if (result !== true) {
      inputError.value = result
      return
    }
  }
  if (!bodyValid.value) return
  let payload
  if (props.mode === 'prompt') payload = inputValue.value
  else if (props.bodyComponent) payload = bodyValue.value
  else if (props.checkboxLabel) payload = { checked: checkboxChecked.value }
  emit('confirm', payload)
}

function handleCancel() {
  emit('cancel')
}

function handleBackdrop() {
  if (props.mode !== 'alert') {
    emit('cancel')
  }
}

function emitClosed() {
  emit('closed')
}
</script>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10000;
  background: rgba(0, 0, 0, 0.45);
}

.modal-dialog {
  position: fixed;
  z-index: 10001;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 400px;
  max-width: 90vw;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45);
  padding: 24px;
}

.modal-header {
  margin-bottom: 12px;
}

.modal-header h3 {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--text-primary);
  margin: 0;
}

.modal-message {
  font-size: var(--fs-sm);
  line-height: 1.6;
  color: var(--text-secondary);
  margin: 0 0 16px;
  white-space: pre-line;
}

.modal-checkbox {
  margin: 2px 0 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
  border-radius: var(--radius-md);
}

.modal-input {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: var(--fs-sm);
  font-family: inherit;
  outline: none;
  transition: border-color var(--dur-fast) var(--ease-standard);
  margin-bottom: 4px;
}

.modal-input:hover {
  border-color: var(--border-hover);
}

.modal-input:focus {
  border-color: var(--accent-color);
}

.modal-input:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}

.modal-input::placeholder {
  color: var(--text-tertiary);
}

.modal-input-error {
  font-size: var(--fs-xs);
  color: #f56c6c;
  margin: 4px 0 0;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}

.modal-btn {
  height: 34px;
  padding: 0 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  border: none;
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard), opacity var(--dur-fast) var(--ease-standard);
}

.modal-btn:active {
  opacity: 0.8;
}

.modal-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.modal-btn--cancel {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}

.modal-btn--cancel:hover {
  background: var(--hover-bg-strong);
  color: var(--text-primary);
}

.modal-btn--confirm {
  background: var(--accent-color);
  color: #fff;
}

.modal-btn--confirm:hover {
  background: var(--accent-hover);
}

.modal-btn--danger {
  background: #ef4444;
}

.modal-btn--danger:hover {
  background: #dc2626;
}

/* ===== 进场：弹性缩放 + 模糊收拢 + 渐显（照搬右键菜单 ctx-menu-blur） ===== */
.modal-dialog-enter-active {
  animation: modal-pop var(--dur-pop) var(--ease-spring);
  transition: opacity var(--dur-normal) var(--ease-standard), filter var(--dur-normal) var(--ease-standard);
}

.modal-dialog-enter-from {
  opacity: 0;
  filter: blur(6px);
}

@keyframes modal-pop {
  0%   { transform: translate(-50%, -50%) scale(0.85); }
  100% { transform: translate(-50%, -50%) scale(1); }
}

/* ===== 离场：缩小 + 渐隐 + 模糊扩散 ===== */
.modal-dialog-leave-active {
  transition: opacity var(--dur-normal) var(--ease-standard), filter var(--dur-normal) var(--ease-standard), transform var(--dur-normal) var(--ease-standard);
}

.modal-dialog-leave-to {
  opacity: 0;
  filter: blur(6px);
  transform: translate(-50%, -50%) scale(0.85);
}

/* ===== 背景遮罩淡入淡出 ===== */
.modal-backdrop-enter-active { transition: opacity var(--dur-fast) var(--ease-standard); }
.modal-backdrop-leave-active { transition: opacity var(--dur-fast) var(--ease-standard); }
.modal-backdrop-enter-from,
.modal-backdrop-leave-to { opacity: 0; }
</style>
