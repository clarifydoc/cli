//! The files that are a component as a whole, by their endings. The TypeScript asks for them in the core too.

const COMPONENT_ENDINGS: [&str; 4] = [".vue", ".jsx", ".tsx", ".svelte"];

/// `/\.(vue|jsx|tsx|svelte)$/`.
pub(super) fn is_component_file(path: &str) -> bool {
    COMPONENT_ENDINGS.iter().any(|ending| path.ends_with(ending))
}
