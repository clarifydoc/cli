//! The components that an `AndroidManifest.xml` states (`<activity android:name=".ui.ClubActivity">`). The platform makes
//! them by their name, and no code calls them.

use crate::facts::{AndroidManifest, ANDROID_MANIFEST};
use link_api::{NumberSet, Res, Text};
use link_shared::dispatch::{facts_of, DispatchCx, DispatchLink, Spot};
use link_shared::only;
use link_shared::written::{after_last, before_last};
use model::{Confidence, FileAnalysis, Language};

/// Where a manifest stands in the traces (`ANDROID_MANIFEST_FUNCTION`).
const MANIFEST: &str = "<manifest>";

/// The links of `android-manifest`: from the manifest to the one class of its module that a component names.
// port: src/extractors/plugins/java-kotlin/android-manifest-components.ts#AndroidManifestComponentsResolver.resolve@8255d0ba732e
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let (mut links, mut seen) = (Vec::new(), NumberSet::default());
    for file in cx.files_of(Language::Springxml) {
        let mut facts = facts_of(run, file, ANDROID_MANIFEST).peekable();
        if facts.peek().is_none() {
            continue;
        }
        let root = module_root(run.path(file.file_path));
        let code: Vec<_> = cx.files().filter(|code| code.language != Language::Springxml && run.path(code.file_path).starts_with(root)).collect();
        for fact in facts {
            let manifest = AndroidManifest::read(run, fact)?;
            let package = manifest.package.map(|package| run.texts.get(package));
            for component in &manifest.components {
                let written = run.texts.get(component.name);
                let Some(target) = class_of(cx, written, package, &code) else { continue };
                if !seen.insert((file.file_path, target.file, target.symbol)) {
                    continue;
                }
                let source = Spot { file: file.file_path, symbol: run.texts.keep(MANIFEST), line: component.line };
                let call_name = run.texts.keep(&format!("<{}> {written}", run.texts.get(component.tag)));
                links.push(DispatchLink::between(source, call_name, target, Confidence::Extracted));
            }
        }
    }
    Ok(links)
}

/// The folder that has the `src/` of the manifest in it, with its `/`; without a `src/` the manifest's own folder.
// port: src/extractors/plugins/java-kotlin/android-manifest-components.ts#moduleRoot@c8c10e0d70a6
fn module_root(path: &str) -> &str {
    path.rfind("/src/").or_else(|| path.rfind('/')).map_or("", |end| &path[..=end])
}

/// The one class that a component names. `.ui.ClubActivity` stands below the package of the manifest and a name without a
/// dot in it. A manifest without a package means the class whose package ends as the name says.
// port: src/extractors/plugins/java-kotlin/android-manifest-components.ts#classOf@fa014fe436cc
fn class_of(cx: &DispatchCx, written: &str, package: Option<&str>, code: &[&FileAnalysis]) -> Option<Spot> {
    let (run, model) = (cx.run, cx.run.model());
    let dotted = match package.unwrap_or_default() {
        package if written.starts_with('.') => [package, written].concat(),
        package if !written.contains('.') && !package.is_empty() => [package, ".", written].concat(),
        _ => written.to_string(),
    };
    // A nested class (`Sync$Worker`) cannot be placed.
    if dotted.contains('$') {
        return None;
    }
    let (owner, simple): (&str, Text) = (before_last(&dotted, "."), run.texts.find(after_last(&dotted, "."))?);
    let is_exact = package.is_some() || (written.contains('.') && !written.starts_with('.'));
    let classes = code.iter().flat_map(|file| file.classes.of(model).iter().map(move |class| (file, class)));
    only(classes.filter(|(file, class)| {
        let has_package = |package: &str| if is_exact { package == owner } else { !owner.is_empty() && package.ends_with(owner) };
        run.class_name(class) == simple && has_package(file.package_name(model).map_or("", |package| run.text(package)))
    }))
    .map(|(file, class)| Spot { file: file.file_path, symbol: simple, line: class.line })
}
