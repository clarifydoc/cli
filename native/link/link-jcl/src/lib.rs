//! What the JCL plugin gives the linker.

mod procedures;

use link_api::Hooks;

pub static HOOKS: Hooks = Hooks {
    // port: src/extractors/plugins/jcl/manifest.ts#jclManifest.resolveImport@e734ced7debf
    resolve_import: Some(|importing, source, _specifier, cx| procedures::resolve_procedure(importing, source, &cx)),
    ..Hooks::NONE
};
