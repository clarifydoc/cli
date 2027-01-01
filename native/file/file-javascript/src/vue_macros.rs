//! The names of Vue that a file has without an import, and the form of a hook's.

use js_regex::js_regex;

/// The macros of the compiler, and `emit` with them: a call of the function by which a component sends its events.
///
// port: src/extractors/plugins/javascript/vue-macros.ts#VUE_MACROS@3e6510a127ad
// port: src/extractors/plugins/javascript/call-hooks.ts#VUE_COMPILER_MACROS@51507f35f7d6
pub fn is_vue_macro(name: &str) -> bool {
    matches!(name, "defineProps" | "defineEmits" | "defineExpose" | "defineOptions" | "defineModel" | "defineSlots" | "withDefaults" | "emit")
}

/// The name by which a hook is called: `useClubs`.
///
// port: src/extractors/plugins/javascript/vue-macros.ts#HOOK_NAME@65b3dfeea12e
pub fn is_hook_name(name: &str) -> bool {
    js_regex!(r"^use[A-Z][\w$]*$").test(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hook_is_named_for_its_use() {
        assert!(is_hook_name("useClubs") && is_hook_name("useX$"));
        assert!(!is_hook_name("useful") && !is_hook_name("reuseClub") && !is_hook_name("clubs.useKit"));
    }
}
