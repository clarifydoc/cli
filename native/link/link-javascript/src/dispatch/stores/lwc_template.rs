use link_api::{NumberSet, NumberTable, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{said, Confidence, FileAnalysis, FunctionInfo, LINE_ENDS};

/// The links of `lwc-template`: from an element of a Lightning web component to the method of its class that it names
/// (`onclick={handleSave}`), and from the template to what runs when the component appears.
// port: src/extractors/plugins/javascript/lwc-template.ts#LwcTemplateResolver.resolve@2a4b74df974f
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let of_lwc = |script: &&FileAnalysis| script.imports.of(model).iter().any(|import| run.text(import.source) == "lwc");
    let mut links = Vec::new();
    let mut seen = NumberSet::default();
    for script in cx.files() {
        let Some(view) = template_of(run.path(script.file_path)).filter(|_| of_lwc(&script)).and_then(|template| cx.file(&template)) else { continue };
        let extends = |class: &&model::ClassInfo| class.extends.is_some_and(|above| run.text(above) == "LightningElement");
        let Some(class) = script.classes.of(model).iter().find(extends) else { continue };
        let mut link = |line: u32, name: Text, symbol: Text, target: &FunctionInfo| {
            if seen.insert((view, line, symbol)) {
                let source = Spot { file: view, symbol: run.texts.keep("<component>"), line };
                links.push(DispatchLink::between(source, name, Spot { file: script.file_path, symbol, line: target.line }, Confidence::Inferred));
            }
        };
        let member = |name: Text| run.texts.member(run.class_name(class), name);
        // Of two methods of one name the last.
        let mut methods: NumberTable<Text, &FunctionInfo> = NumberTable::default();
        class.methods.of(model).iter().for_each(|method| methods.set(method.name.into(), method));
        for element in run.analysis(view).interactive_elements.of(model) {
            let Some(handler) = said(element.handler).map(Text::from) else { continue };
            if let Some(method) = methods.get(handler) {
                link(element.line, handler, member(handler), method);
            }
        }
        let connected = run.texts.keep("connectedCallback");
        if let Some(method) = methods.get(connected) {
            link(1, connected, member(connected), method);
        }
        // Where the module calls its wired adapters.
        let setup = run.texts.keep("<setup>");
        if let Some(function) = script.functions.of(model).iter().find(|function| function.name == setup).filter(|function| !function.calls.is_empty()) {
            link(1, setup, setup, function);
        }
    }
    Ok(links)
}

/// The template beside the script of a component, by the names that both must have: `lwc/clubList/clubList.html`.
// port: src/extractors/plugins/javascript/lwc-template.ts#templatePath@53d8e22ed496
fn template_of(path: &str) -> Option<String> {
    let script = path.strip_suffix(".js").or_else(|| path.strip_suffix(".ts"))?;
    let (folder, name) = script.rsplit_once('/')?;
    let (components, folder) = folder.rsplit_once('/')?;
    // TypeScript finds none below a folder with a line break in its name.
    let is_component = !name.is_empty() && folder == name && link_shared::file_name(components) == "lwc" && !components.contains(LINE_ENDS);
    is_component.then(|| [script, ".html"].concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_template_beside_a_script() {
        let template = |path| template_of(path).unwrap_or_default();
        assert_eq!(template("lwc/clubList/clubList.js"), "lwc/clubList/clubList.html");
        assert_eq!(template("app/main/lwc/club.list/club.list.ts"), "app/main/lwc/club.list/club.list.html");
        for other in [
            "lwc/clubList/clubRow.js",
            "lwc/clubList.js",
            "clubList/clubList.js",
            "mylwc/clubList/clubList.js",
            "lwc/a/clubList/clubList.js",
            "lwc//.js",
            "lwc/clubList/clubList.jsx",
        ] {
            assert_eq!(template(other), "", "{other}");
        }
    }
}
