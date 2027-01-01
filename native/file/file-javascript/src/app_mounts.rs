//! Where an application is put on its page: the call that mounts its root component, and with it the router that every page of
//! it renders under.

use js_regex::{built, js_regex, JsRegex};

use crate::index::Index;
use crate::records::AppMount;

/// A pattern for `import { a, b } from "<module>"` where one of the names is `name`.
///
// port: src/extractors/plugins/javascript/app-mounts.ts#named@8f23b5b49963
fn named(name: &str, module: &str) -> Result<JsRegex, js_regex::Error> {
    JsRegex::new(&[r"import\s*\{[^}]*\b", name, r"\b[^}]*\}\s*from\s*['", "\"]", module, "['\"]"].concat(), "")
}

/// The mounting calls of the frameworks, each with the import that must stand in the file: a project has a `createApp` of its
/// own too.
///
// port: src/extractors/plugins/javascript/app-mounts.ts#MOUNTS@b42d3ba96227
fn mounts() -> [(&'static JsRegex, &'static JsRegex); 8] {
    [
        (built!(named("createApp", "vue")), js_regex!(r"(?<!function\s+)\bcreateApp\s*\(")),
        (js_regex!(r#"import\s+Vue\s+from\s*['"]vue['"]"#), js_regex!(r"\bnew\s+Vue\s*\(")),
        (built!(named("bootstrapApplication", "@angular/platform-browser")), js_regex!(r"\bbootstrapApplication\s*\(")),
        (built!(named("platformBrowserDynamic", "@angular/platform-browser-dynamic")), js_regex!(r"\.bootstrapModule\s*\(")),
        (built!(named("(?:createRoot|hydrateRoot)", "react-dom(?:/client)?")), js_regex!(r"\b(?:createRoot|hydrateRoot)\s*\(")),
        (
            js_regex!(r#"import\s+(?:\*\s+as\s+)?ReactDOM\s+from\s*['"]react-dom(?:\/client)?['"]"#),
            js_regex!(r"\bReactDOM\.(?:render|hydrate|createRoot|hydrateRoot)\s*\("),
        ),
        (built!(named("(?:mount|hydrate)", "svelte")), js_regex!(r"\b(?:mount|hydrate)\s*\(\s*\w+\s*,\s*\{[^}]*\btarget\b")),
        (js_regex!(r#"import\s+\w+\s+from\s*['"][^'"]+\.svelte['"]"#), js_regex!(r"\bnew\s+\w+\s*\(\s*\{[^}]*\btarget\s*:")),
    ]
}

/// The call that mounts the application. Nuxt has none: there the root and the default layout show every page.
///
// port: src/extractors/plugins/javascript/app-mounts.ts#extractAppMount@e1656b92f385
// port: src/extractors/plugins/javascript/app-mounts.ts#NUXT_APP_FILE@39e66cbc0e7a
// port: src/extractors/plugins/javascript/app-mounts.ts#GATE@43b71bc83099
pub fn extract_app_mount<'t>(index: &Index<'t>) -> Option<AppMount> {
    let root = js_regex!(r"^(?!(?:.*\/)?(?:pages|components)\/)(?:.*\/)?(?:(?:app\/)?app\.vue|layouts\/default\.vue)$");
    if root.test(index.file.path) && index.file.frameworks.contains(&"nuxt") {
        return Some(AppMount { line: 1, routed: true });
    }
    if !js_regex!(r"\b(?:createApp|Vue|bootstrapApplication|bootstrapModule|createRoot|hydrateRoot|render|mount)\s*\(").test(index.text) {
        return None;
    }
    let call = mounts().into_iter().filter(|(import, _)| import.test(index.text)).find_map(|(_, call)| call.exec(index.text, 0))?;
    Some(AppMount { line: index.line_of(call.start()), routed: false })
}
