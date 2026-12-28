//! `auto kit = read<Kit>(buffer)`: the call of a function that is written with type arguments and so looks like the construction of
//! a class.

use crate::basics::names::{outward_names, type_head_name};
use crate::calls::NamespaceCall;
use crate::imports::Defined;
use crate::members::owner_path::in_library_namespace;
use crate::name_set::NameSet;
use crate::{Cx, Res};
use js_regex::js_regex;
use link_api::Text;
use model::{FileId, FunctionInfo, FunctionInfoLocalTypes, Language, Str};
use std::rc::Rc;

/// `league::codec::read(buffer)`, as a local states what makes it (`calledAs`).
struct TemplateCall<'t> {
    /// `league::codec`; empty for a bare name.
    path: String,
    function: &'t str,
    /// The text between the parentheses. None where the reading leaves out the end of the call.
    args: Option<&'t str>,
}

impl<'t> TemplateCall<'t> {
    fn of(written: &'t str) -> Option<Self> {
        let head = js_regex!(r"^((?:[A-Za-z_]\w*\s*::\s*)*)([A-Za-z_]\w*)\s*\(").exec(written, 0)?;
        let mut path: String = head.get(1)?.chars().filter(|char| char.is_ascii_graphic()).collect();
        path.truncate(path.len().saturating_sub("::".len()));
        let args = written.strip_suffix(')').map(|open| &open[head.get(0).map_or(0, str::len)..]);
        Some(Self { path, function: head.get(2)?, args })
    }
}

impl Cx<'_, '_> {
    /// Whether what makes the local is the call of a function and no construction: its type is no class of the project, and the call
    /// leads to a function of the caller's language that is not a method, whose namespace the caller reaches.
    // port: src/core/symbol-linker.ts#calledTemplateLocal@fbb8d89eb897
    pub(crate) fn called_template_local(self, file: FileId, symbol: Text, local: &FunctionInfoLocalTypes) -> Res<bool> {
        let (run, language) = (self.run, self.run.language_of(file));
        let Some(called) = local.called_as(run.model()).filter(|_| local.r#type != Str::EMPTY) else { return Ok(false) };
        let class = run.texts.find(type_head_name(run.text(local.r#type)));
        if class.is_some_and(|class| !self.tables.class_files.of(class).is_empty()) {
            return Ok(false);
        }
        let Some(call) = TemplateCall::of(run.text(called)) else { return Ok(false) };
        if self.called_template_function(file, symbol, called.into())?.is_some() {
            return Ok(true);
        }
        let around = self.caller_namespace(file, symbol)?.map(|around| run.texts.get(around));
        if !call.path.is_empty() {
            let named = || self.namespaced_function_named(language, &outward_names(around, &[&call.path, "::", call.function].concat()));
            return Ok(!in_library_namespace(run, language, &call.path) && named());
        }
        // A name that a using-declaration brings is what that one says, and no function was found by it.
        let function = run.texts.keep(call.function);
        let imports = self.namespace_imports(file)?;
        if imports.declared.contains_key(&function) {
            return Ok(false);
        }
        let mut names = outward_names(around, call.function);
        names.extend(imports.opened.iter().map(|space| [run.texts.get(*space), "::", call.function].concat()));
        Ok(self.namespaced_function_named(language, &names) || self.global_function_names(language).contains(function))
    }

    /// The function's locals as an overload is chosen by them: for each one in order the call that makes it, which is then read in
    /// place of the type it states. None where no call makes one, and the function is read as it is.
    // port: src/core/symbol-linker.ts#calledTemplateView@b50751b12ade
    #[cfg_attr(not(test), expect(dead_code, reason = "who asks it is not ported"))]
    pub(crate) fn called_template_view(self, file: FileId, symbol: Text, function: &FunctionInfo) -> Res<Option<Vec<Option<Text>>>> {
        let model = self.run.model();
        let locals = function.local_types.map_or(&[][..], |locals| locals.of(model));
        let mut made = Vec::with_capacity(locals.len());
        for local in locals {
            let called = if self.called_template_local(file, symbol, local)? { local.called_as(model) } else { None };
            made.push(called.map(Text::from));
        }
        Ok(made.iter().any(Option::is_some).then_some(made))
    }

    /// The function of the project that such a call names, looked up from the caller as [`Self::function_through_namespace`] does:
    /// what those of its overloads say that take as many arguments as the caller passes.
    // port: src/core/symbol-linker.ts#calledTemplateFunction@1835f3bf7682
    pub(crate) fn called_template_function(self, file: FileId, symbol: Text, written: Text) -> Res<Option<Defined>> {
        let texts = &self.run.texts;
        let Some(call) = TemplateCall::of(texts.get(written)) else { return Ok(None) };
        let (function, args) = (texts.keep(call.function), call.args.map(|args| texts.keep(args)));
        let arg_count = self.written_arg_count(file, symbol, function, args)?;
        let line = self.caches.calls.call_at.get().map_or(0, |at| at.line);
        let from = NamespaceCall { line, arg_count, approximate: false };
        let path = Some(call.path.as_str()).filter(|path| !path.is_empty());
        let Some(found) = self.function_through_namespace((file, symbol), from, function, path)? else { return Ok(None) };
        let def = self.overloads_taking_count(file, symbol, found.hit, args)?;
        Ok(Some(Defined { def, ..found.hit }))
    }

    /// The names of the functions of a language that are in no namespace.
    // port: src/core/symbol-linker.ts#globalFunctionNames@4f6e285f2fb8
    fn global_function_names(self, language: Language) -> Rc<NameSet> {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.modules.global_function_names.get_or(language, || {
            let files = run.files().iter().filter(|file| file.language == language && file.declared_namespace.is_none_or(|space| space == Str::EMPTY));
            let functions = files.flat_map(|file| file.functions.of(model));
            let global =
                functions.filter(|function| function.namespace(model).is_none_or(|space| space == Str::EMPTY) && !run.text(function.name).contains('.'));
            Rc::new(global.map(|function| Text::from(function.name)).collect())
        })
    }
}
