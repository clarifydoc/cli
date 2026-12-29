//! The classes of the project as the resolvers of Python read them: which class a name in a file means, and what stands above a class.

use crate::imports::resolve_import;
use link_api::{never, Cached, Res, Text};
use link_shared::dispatch::{class_named, function_named, Classes, DispatchCx};
use link_shared::only;
use link_shared::written::{after_last, before_last, first_part};
use model::{said, trim, CallInfo, ClassInfo, FileAnalysis, FileId, FunctionInfo, Id};
use std::cell::OnceCell;
use std::rc::Rc;

#[derive(Clone, Copy)]
pub struct ClassAt<'m> {
    pub class: &'m ClassInfo,
    pub file: &'m FileAnalysis,
}

impl ClassAt<'_> {
    pub fn is(self, other: Self) -> bool {
        std::ptr::eq(self.class, other.class)
    }
}

/// A class and the project's classes above it, in the order in which Python looks a method up, and the names of the bases
/// that no class of the project has.
pub struct Chain<'m> {
    pub classes: Vec<ClassAt<'m>>,
    pub external: Vec<Text>,
}

/// A method that a class of a chain declares, and which one of them does.
#[derive(Clone, Copy)]
pub struct Declared<'m> {
    pub at: usize,
    pub function: &'m FunctionInfo,
}

/// What a written name leads to.
struct Declaring<'m> {
    file: Option<&'m FileAnalysis>,
    name: Text,
    /// An import says where the name is from, so that no namesake is looked for.
    imported: bool,
}

/// The name of a class without its module and its type arguments.
// port: src/extractors/plugins/python/django/drf.ts#bareName@30eb2e5a017b
fn bare_name(written: &str) -> &str {
    after_last(without_arguments(written), ".")
}

/// `written.replace(/\[.*$/s, "").trim()`.
fn without_arguments(written: &str) -> &str {
    trim(first_part(written, '['))
}

/// The classes of the files that a resolver sees, and the chains and bodies that it has asked for.
pub struct ClassIndex<'c, 'r, 'm> {
    pub cx: &'c DispatchCx<'r, 'm>,
    by_name: Rc<Classes>,
    /// By the file and the name as written there, without its type arguments.
    named: Cached<(FileId, Text), Option<ClassAt<'m>>>,
    chains: Cached<Id<ClassInfo>, Rc<Chain<'m>>>,
    body_calls: Cached<Id<FunctionInfo>, Rc<[&'m CallInfo]>>,
    /// Whether a file of another language has the ending of a Python file. The imports are looked up among all files.
    foreign: OnceCell<bool>,
}

impl<'c, 'r, 'm> ClassIndex<'c, 'r, 'm> {
    pub fn new(cx: &'c DispatchCx<'r, 'm>) -> Self {
        ClassIndex {
            cx,
            by_name: Classes::of(cx),
            named: Cached::default(),
            chains: Cached::default(),
            body_calls: Cached::default(),
            foreign: OnceCell::new(),
        }
    }

    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.moduleFile@6c51ea03586d
    fn module_file(&self, near: &FileAnalysis, source: &str, specifier: Option<Text>) -> Res<Option<&'m FileAnalysis>> {
        let run = self.cx.run;
        let foreign = self.foreign.get_or_init(|| {
            let is_foreign = |file: &FileAnalysis| run.path(file.file_path).ends_with(".py") || run.path(file.file_path).ends_with(".pyw");
            run.files().iter().any(|file| !self.cx.sees(file.file_path) && is_foreign(file))
        });
        never!(*foreign, "extractors/plugins/python/django/drf", 219);
        let found = resolve_import(near.file_path, source, specifier.map(|name| run.texts.get(name)), run.imports());
        Ok(found.map(|file| run.analysis(file)))
    }

    /// The module that declares what a name in a file means: the file itself, else the one that an import says. A name that
    /// an import takes from no module of the project is one of a library.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.declaringFile@ae50af6a9d3d
    fn declaring_file(&self, written: &str, near: &'m FileAnalysis, declares: impl Fn(&'m FileAnalysis, Text) -> bool) -> Res<Declaring<'m>> {
        let run = self.cx.run;
        let (module, name) = (before_last(written, "."), run.texts.keep(after_last(written, ".")));
        let is_bare = !written.contains('.');
        if is_bare && declares(near, name) {
            return Ok(Declaring { file: Some(near), name, imported: false });
        }
        let head = first_part(written, '.');
        let head_text = run.texts.find(head);
        let head_key = head_text.filter(|_| !head.is_empty());
        for import in near.imports.of(run.model()) {
            let renamed_to = head_key.and_then(|head| run.at_key(import.aliases(run.model()), head)).map(|name| Text::from(*name));
            let target = if renamed_to.is_some() || head_text.is_some_and(|head| run.specifiers(import).has(head)) {
                // `from league.checks import no_reserved_name`, or `from league import checks` and `checks.no_reserved_name`.
                if module.contains('.') {
                    continue;
                }
                self.module_file(near, run.text(import.source), renamed_to.or(head_text))?
            } else if !is_bare && run.text(import.source) == module {
                self.module_file(near, module, None)?
            } else {
                continue;
            };
            let exported = renamed_to.unwrap_or_else(|| run.texts.keep(head));
            let is_renamed = is_bare && exported != name;
            let declared = if is_renamed { exported } else { name };
            let declaring = target.filter(|file| declares(file, declared));
            return Ok(Declaring { file: declaring, name: declared, imported: target.is_none() || (is_renamed && declaring.is_none()) });
        }
        Ok(Declaring { file: None, name, imported: false })
    }

    /// The class that a name in a file means. Without an import that says it, the only class of the project with that name.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.classNamed@58ef3938deea
    pub fn class_named(&self, written: &str, near: &'m FileAnalysis) -> Res<Option<ClassAt<'m>>> {
        let run = self.cx.run;
        let written = without_arguments(written);
        self.named.get_or_try((near.file_path, run.texts.keep(written)), || {
            let hit = self.declaring_file(written, near, |file, name| class_named(run, file, name).is_some())?;
            Ok(match hit.file {
                Some(file) => class_named(run, file, hit.name).map(|class| ClassAt { class, file }),
                None if hit.imported => None,
                None => only(self.by_name.named(hit.name)).map(|at| ClassAt { class: at.class(run), file: run.analysis(at.file) }),
            })
        })
    }

    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.functionNamed@ccbc20fd91f8
    pub fn function_named(&self, written: &str, near: &'m FileAnalysis) -> Res<Option<(FileId, &'m FunctionInfo)>> {
        let run = self.cx.run;
        let hit = self.declaring_file(written, near, |file, name| function_named(run, file, name).is_some())?;
        Ok(hit.file.and_then(|file| Some((file.file_path, function_named(run, file, hit.name)?))))
    }

    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.chainOf@ec8f7bf3be32
    pub fn chain_of(&self, start: ClassAt<'m>) -> Res<Rc<Chain<'m>>> {
        self.chains.get_or_try(Id::of_record(self.cx.run.model(), start.class), || {
            let mut chain = Chain { classes: Vec::new(), external: Vec::new() };
            self.visit(start, 0, &mut chain)?;
            Ok(Rc::new(chain))
        })
    }

    /// Into the depth and from left to right, which is the order of Python wherever the bases share no class above them.
    fn visit(&self, at: ClassAt<'m>, depth: u32, chain: &mut Chain<'m>) -> Res<()> {
        if depth > 8 || chain.classes.iter().any(|seen| seen.is(at)) {
            return Ok(());
        }
        chain.classes.push(at);
        let run = self.cx.run;
        for written in at.class.extends.iter().chain(at.class.implements.of(run.model())).filter_map(|base| said(Some(*base))) {
            let written = run.text(written);
            let name = bare_name(written);
            let is_itself = name == run.texts.get(run.class_name(at.class));
            match if is_itself { None } else { self.class_named(written, at.file)? } {
                Some(base) => self.visit(base, depth + 1, chain)?,
                None => {
                    // `from rest_framework.mixins import ListModelMixin as Lister`: the name in the library.
                    let name = run.texts.keep(name);
                    let there = at.file.imports.of(run.model()).iter().find_map(|import| run.at_key(import.aliases(run.model()), name));
                    chain.external.push(there.map_or(name, |name| Text::from(*name)));
                }
            }
        }
        Ok(())
    }

    /// The calls of a function and of the functions inside it that it calls, by itself or through each other.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.callsWithin@8c2da73cd3aa
    pub fn calls_within(&self, class: ClassAt<'m>, function: &'m FunctionInfo) -> Rc<[&'m CallInfo]> {
        let model = self.cx.run.model();
        self.body_calls.get_or(Id::of_record(model, function), || {
            let mut calls: Vec<&'m CallInfo> = function.calls.of(model).iter().collect();
            let is_inside = |other: &&FunctionInfo| !std::ptr::eq(*other, function) && other.line > function.line && other.end_line <= function.end_line;
            let mut nested: Vec<&FunctionInfo> = class.file.functions.of(model).iter().filter(is_inside).collect();
            loop {
                let before = nested.len();
                nested.retain(|inner| {
                    let is_called = calls.iter().any(|call| call.name == inner.name);
                    if is_called {
                        calls.extend(inner.calls.of(model));
                    }
                    !is_called
                });
                if nested.len() == before {
                    return calls.into();
                }
            }
        })
    }

    /// The nearest declaration of a method, from a class of the chain on.
    // port: src/extractors/plugins/python/django/drf.ts#declaredAlong@81d60b845f45
    pub fn declared_along(&self, chain: &Chain<'m>, name: &str, from: usize) -> Option<Declared<'m>> {
        let run = self.cx.run;
        let name = run.texts.find(name)?;
        chain.classes.iter().enumerate().skip(from).find_map(|(at, class)| {
            let function = class.class.methods.of(run.model()).iter().find(|method| method.name == name)?;
            Some(Declared { at, function })
        })
    }
}
