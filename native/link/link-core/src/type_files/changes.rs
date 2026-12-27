//! What is changed in the points once the class catalog is made.
//!
//! `points` is the list of [`Tables`](crate::Tables), taken out of it for the time of the step: `cx.tables.points` is empty
//! here. So nothing that these two ask may read a point from the tables, and what they ask must not keep an answer that
//! rests on one.

use super::namesakes::holds;
use super::paths::written_name_of;
use crate::context::Told;
use crate::tables::{Points, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileAnalysis, InlineModuleSpan, LanguagePluginManifestPathCallTypesNeedScope as Rule};

/// Where paths bind types by scope (`pathCallTypesNeedScope`), a field's type is the declaration that its path reaches
/// (`inner: spare::Store`), and a bare name the file's own, never a namesake's.
// port: src/core/symbol-linker.ts#typeMembersInScope@faf50f3bcd29
pub(crate) fn type_members_in_scope(cx: Cx, points: &mut Points) -> Res<()> {
    for analysis in cx.run.files() {
        let Some(scope_rule) = cx.scope_rule(analysis.file_path) else { continue };
        for class in analysis.classes.of(cx.run.model()) {
            type_fields_in_scope(cx, points, analysis, class, scope_rule)?;
        }
    }
    Ok(())
}

fn type_fields_in_scope(cx: Cx, points: &mut Points, analysis: &FileAnalysis, class: &ClassInfo, scope_rule: (&Rule, &str)) -> Res<()> {
    let (run, model, file) = (cx.run, cx.run.model(), analysis.file_path);
    let Some(members) = cx.tables.member_types.of(file, run.class_name(class)) else { return Ok(()) };
    let modules = analysis.inline_modules.unwrap_or_default().of(model).iter();
    let within: Vec<&InlineModuleSpan> = modules.filter(|module| holds(module, class.line, class.end_line)).collect();
    for property in class.properties.of(model) {
        let Some(point) = members.get(cx.name_key(analysis.language, property.name.into())).map(|point| points.of_mut(*point)) else { continue };
        let (name, Some(written)) = (point.type_name, property.r#type) else { continue };
        let written = run.text(written);
        if name == Text::EMPTY || written.is_empty() {
            continue;
        }
        let bare = written_name_of(written, run.texts.get(name), scope_rule.1) == Some(run.texts.get(name));
        if !bare {
            match cx.path_type_ref(written, name, file, Some(class.line))? {
                Told::Is(declared) => point.type_file = Some(declared),
                Told::Nothing => point.type_file = None,
                Told::Unsaid => {}
            }
        } else if !imported_within(cx, analysis, scope_rule, &within, name) && cx.declares_at_file_level(file, name) {
            point.type_file = Some(file);
        } else if let Some(declared) = point.type_file {
            if !cx.survivor_in_scope(file, TypeRef { name, file: declared })? {
                point.type_file = None;
            }
        } else if cx.has_hidden_namesake(name, file)? {
            // Several declarations are left where others are hidden: the scope rules that a local's type is read by may tell.
            point.type_file = cx.type_file_for(name, file, project_of(run, file), name)?;
        }
    }
    Ok(())
}

/// Whether an inline module around the type imports the name, and not just the file's own (`use super::Kit;`): that is what
/// a bare name means in it.
fn imported_within(cx: Cx, analysis: &FileAnalysis, (rule, separator): (&Rule, &str), within: &[&InlineModuleSpan], name: Text) -> bool {
    if within.is_empty() {
        return false;
    }
    let (run, parent) = (cx.run, rule.parent_module.map(|parent| cx.run.text(parent)));
    run.imports_of(analysis.file_path).iter().any(|import| {
        if !cx.binds(import, name) || !within.iter().any(|module| holds(module, import.line, import.line)) {
            return false;
        }
        let mut path: Vec<&str> = run.text(import.source).split(separator).collect();
        path.pop_if(|last| *last == run.texts.get(name));
        path.len() > within.len() || path.iter().any(|segment| Some(*segment) != parent)
    })
}

/// The members built from a class of their own object (`self.kit = self.Kit()`) get the class that the one with the member
/// has: a subclass that nests its own `Kit` gets that one, one that nests none its base's. Where the name is a nested class
/// somewhere and none of this class, the member stays without a type: a bare namesake is not what `self.Kit` reads.
// port: src/core/symbol-linker.ts#typeOwnNestedMembers@05488f3f19ab
pub(crate) fn type_own_nested_members(cx: Cx, points: &mut Points) -> Res<()> {
    for own in &cx.tables.own_nested {
        if !cx.nested_class_names().contains(own.name) {
            continue;
        }
        let inner = cx.nested_class_member(TypeRef { name: own.owner, file: own.file }, own.name, false)?;
        let point = points.of_mut(own.point);
        if let Some(inner) = inner {
            point.type_name = inner.name;
        }
        point.type_file = inner.map(|inner| inner.file);
    }
    Ok(())
}
