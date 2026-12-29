//! `template-ref`: a component calls a method of a child through the instance that its markup binds (`<ClubForm ref="formRef">`
//! and `formRef.value?.save()`, `this.$refs.formRef.save()`, in React `formRef.current.save()`). A name that two different
//! children carry stands for none of them.

use super::typed_values::functions_of;
use super::Code;
use crate::dispatch::children::Children;
use js_regex::js_regex;
use link_api::{NumberMap, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{Confidence, FileId};
use std::borrow::Cow;

/// The links of `template-ref`, one for each call.
// port: src/extractors/plugins/javascript/template-refs.ts#JsTemplateRefResolver.resolve@6a67ab45c9a8
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut links = Vec::new();
    let mut parents = cx.files().filter(|file| file.sub_components.of(model).iter().any(|child| !child.refs.unwrap_or_default().is_empty())).peekable();
    if parents.peek().is_none() {
        return Ok(links);
    }
    let children = Children::of(cx)?;
    for parent in parents {
        let mut child_of: NumberMap<Text, Option<FileId>> = NumberMap::default();
        for tag in children.components(parent) {
            let refs = tag.info.refs.unwrap_or_default();
            if refs.is_empty() {
                continue;
            }
            let Some(child) = children.child(parent, tag)?.filter(|child| cx.sees(*child)) else { continue };
            for name in refs.of(model) {
                let known = child_of.entry((*name).into()).or_insert(Some(child));
                *known = known.filter(|known| *known == child);
            }
        }
        for code in Code::all_of(run, parent) {
            // The markup is a function of its own (`<setup>`), and only there a ref stands for the instance itself.
            let in_markup = run.texts.get(code.symbol(run)).starts_with('<');
            for call in code.function.calls.of(model) {
                let written = run.text(call.name);
                let plain = match written.contains("?.") {
                    true => Cow::from(js_regex!(r"\?\.(?=[\w$])", "g").replace(written, ".")),
                    false => Cow::from(written),
                };
                let Some((name, member)) = called_through(&plain, in_markup) else { continue };
                let Some(child) = run.texts.find(name).and_then(|name| *child_of.get(&name)?) else { continue };
                let Some(target) = run.texts.find(member).and_then(|member| member_of(cx, child, member)) else { continue };
                let source = Spot { file: parent.file_path, symbol: code.symbol(run), line: call.line };
                links.push(DispatchLink::between(source, call.name.into(), target, Confidence::Extracted));
            }
        }
    }
    Ok(links)
}

/// The ref and the member that a call names, written without `?.`. In the markup `formRef.save` is one too.
// port: src/extractors/plugins/javascript/template-refs.ts#templateRefCall@585c51a0ccb7
fn called_through(call: &str, in_markup: bool) -> Option<(&str, &str)> {
    if let Some(found) = js_regex!(r#"^(?:this\.)?\$refs(?:\.([\w$]+)|\[\s*['"]([\w$-]+)['"]\s*\])\.([\w$]+)$"#).exec(call, 0) {
        return Some((found.get(1).or(found.get(2))?, found.get(3)?));
    }
    if let Some(found) = js_regex!(r"^((?:this\.)?[\w$]+)\.current\.([\w$]+)$").exec(call, 0) {
        return Some((found.get(1)?, found.get(2)?));
    }
    let of_value = js_regex!(r"^([\w$]+)\.value\.([\w$]+)$").exec(call, 0);
    let found = of_value.or_else(|| js_regex!(r"^([\w$]+)\.([\w$]+)$").exec(call, 0).filter(|_| in_markup))?;
    Some((found.get(1)?, found.get(2)?)).filter(|(_, member)| *member != "value")
}

/// What a child declares under the name: a function of the component, or a method where the file has one class.
// port: src/extractors/plugins/javascript/template-refs.ts#memberOf@5fb6ec05be5e
fn member_of(cx: &DispatchCx, child: FileId, member: Text) -> Option<Spot> {
    let (run, model) = (cx.run, cx.run.model());
    let file = run.analysis(child);
    if let Some(function) = functions_of(run, file, member).next() {
        return Some(Spot { file: child, symbol: member, line: function.line });
    }
    let [class] = file.classes.of(model) else { return None };
    let method = class.methods.of(model).iter().find(|method| method.name == member)?;
    Some(Spot { file: child, symbol: run.texts.member(run.class_name(class), method.name), line: method.line })
}
