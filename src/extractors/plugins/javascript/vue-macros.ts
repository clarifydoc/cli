/**
 * Names the Vue compiler and the composable convention give a call, shared by the call hooks, the data-source reader and
 * the object-literal-argument pass. No imports: any file of the plugin may take it.
 */

/** Vue 3 `<script setup>` compiler macros — auto-imported, so not in the imports array. */
export const VUE_MACROS: ReadonlySet<string> = new Set([
  "defineProps", "defineEmits", "defineExpose",
  "defineOptions", "defineModel", "defineSlots", "withDefaults",
]);

/** The name a hook is called by: `useX` (Vue composables, React hooks). */
export const HOOK_NAME = /^use[A-Z][\w$]*$/;
