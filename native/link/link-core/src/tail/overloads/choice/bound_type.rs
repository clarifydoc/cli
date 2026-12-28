//! The declared types of what a call writes by a name.

use super::super::{CallSite, Picking};
use super::argument_types::Argument;
use crate::rules::declared::library_types::is_dynamic_type;
use crate::{Link, Res, TypeRef};
use js_regex::js_regex;
use link_api::Text;
use model::{said, trim, ClassInfo, FileId};

/// The declared type of a variable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail::overloads) struct BoundType {
    pub name: Text,
    /// None where it is known to be no class of the project.
    pub file: Option<FileId>,
}

impl<'m> Picking<'_, '_, 'm> {
    /// The declared type of the parameter or the local of the name. `link` is a copy, whose source a route's body changes
    /// ([`CallSite::typing`]). None where nothing of the name is bound or its type is not decided: bindings of other types, a type
    /// parameter, an alias, a path, a name that several classes have (`boundType`, symbol-linker.ts:5629).
    // port: src/core/symbol-linker.ts#boundType@1fef85c83e18
    pub(in crate::tail::overloads) fn bound_type(&self, link: &Link, site: &CallSite<'m>, name: Text) -> Res<Option<BoundType>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        // Blocks beside each other may bind the name to other types, and one call of a name stands for its repeats.
        let locals = site.whole.as_ref().unwrap_or(&site.locals).iter().filter(|seen| Text::from(seen.local.name) == name);
        let params = site.function.of(model).params.of(model).iter();
        let params = params.filter(|param| Text::from(param.name) == name && param.is_receiver(model) != Some(true));
        let mut types = locals.map(|seen| seen.written(run)).chain(params.map(|param| param.r#type.map_or("", |written| run.text(written))));
        let Some(written) = types.next() else { return Ok(None) };
        if types.any(|other| other != written) {
            return Ok(None);
        }
        let argument = Argument { picking: self, link: *link, site };
        let point = {
            let _call = argument.at_call_site();
            cx.scoped_name(argument.place(), name, 0, None)?
        };
        let Some(point) = point.filter(|point| point.type_name != Text::EMPTY && !is_dynamic_type(run.texts.get(point.type_name))) else {
            return Ok(None);
        };
        if let Some(file) = point.type_file {
            let declared = cx.declared_type_name(file, point.type_name)?;
            // Another class of the name in that file (`Coach.Kit` beside `Bench.Kit`) with supertypes of its own may be the one meant.
            let read = cx.class_info(TypeRef { name: declared, file });
            let is_twin = |class: &ClassInfo| {
                let has_base = said(class.extends).is_some() || !class.implements.of(model).is_empty();
                !read.is_some_and(|read| std::ptr::eq(read, class)) && run.class_name(class) == declared && class.extension.is_none() && has_base
            };
            let twin = run.analysis(file).classes.of(model).iter().any(is_twin);
            return Ok((!twin).then_some(BoundType { name: declared, file: Some(file) }));
        }
        let plain = trim(written.split(['<', '[']).next().unwrap_or(written));
        let plain = plain.strip_suffix(['?', '!']).unwrap_or(plain);
        let file = link.source_file;
        if !js_regex!(r"^[\p{L}_$][\p{L}\p{N}_$]*$", "u").test(plain) {
            return Ok(None);
        }
        let name = run.texts.keep(plain);
        if !cx.imported_externally(file, name)? {
            return Ok(None);
        }
        // A path under a package that the project declares (`league.Club.Kit`) may name what a class of it holds.
        let Some(import) = run.imports_of(file).iter().find(|import| run.specifiers(import).has(name)) else { outside!(5646) };
        let source = run.text(import.source);
        let of_project = |package: &str| source.strip_prefix(package).is_some_and(|rest| rest.starts_with('.'));
        let own = run.files().iter().any(|file| said(file.package_name(model)).is_some_and(|package| of_project(run.text(package))));
        let decided = !own && !cx.is_name_of_alias(plain) && !cx.is_declared_type_parameter(file, plain);
        Ok(decided.then_some(BoundType { name, file: None }))
    }
}
