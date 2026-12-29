//! QML that uses C++: a class of C++ gets a name in QML by a macro (`QML_NAMED_ELEMENT(Club)`), and the build of Qt puts it in
//! a module, so no import leads to it. The links go from an element (`Club { … }`) to the class and from a call of a singleton
//! (`Club.sign(player)`) to its method.

use link_api::{NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::after_last;
use model::{ClassInfo, Confidence, FileId, Language};

/// The links of `qml-cpp`.
// port: src/extractors/plugins/qml/dispatch.ts#QmlCppBridgeResolver.resolve@a90ed9891c2f
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    // The first class of a name counts.
    let mut registered: NumberMap<Text, (FileId, &ClassInfo)> = NumberMap::default();
    for file in cx.files().filter(|file| file.language != Language::Qml) {
        for class in file.classes.of(model) {
            let markers = class.markers.unwrap_or_default().of(model);
            for name in markers.iter().filter_map(|marker| run.text(*marker).strip_prefix("qml-element:")) {
                registered.entry(run.texts.keep(name)).or_insert((file.file_path, class));
            }
        }
    }
    if registered.is_empty() {
        return Ok(Vec::new());
    }
    let (mut links, mut seen) = (Vec::new(), NumberSet::default());
    let mut add = |source: Spot, call_name: Text, target: Spot| {
        if seen.insert((source, target.file, target.symbol)) {
            links.push(DispatchLink::between(source, call_name, target, Confidence::Inferred));
        }
    };
    for file in cx.files_of(Language::Qml) {
        for element in file.sub_components.of(model) {
            let Some((class_file, class)) = registered.get(&element.name.into()) else { continue };
            let source = Spot { file: file.file_path, symbol: run.texts.keep("<component>"), line: element.line };
            add(source, element.name.into(), Spot { file: *class_file, symbol: run.class_name(class), line: class.line });
        }
        for function in file.functions.of(model) {
            for call in function.calls.of(model) {
                let name = run.text(call.name);
                let Some((root, _)) = name.split_once('.') else { continue };
                let Some((class_file, class)) = run.texts.find(root).and_then(|root| registered.get(&root)) else { continue };
                let method = class.methods.of(model).iter().find(|method| run.text(method.name) == after_last(name, "."));
                let (symbol, line) = match method {
                    Some(method) => (run.texts.member(run.class_name(class), method.name), method.line),
                    None => (run.class_name(class), class.line),
                };
                let source = Spot { file: file.file_path, symbol: function.name.into(), line: call.line };
                add(source, call.name.into(), Spot { file: *class_file, symbol, line });
            }
        }
    }
    Ok(links)
}
