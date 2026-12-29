//! The classes of the project as the two resolvers of the Django REST framework read them: which class a name in a file means, what
//! stands above a class, and what a view and a serializer state in their bodies.

mod actions;
mod runs;

pub use actions::{actions_called, is_generic_view, verb_action, view_calls};
pub use runs::{follow, serializer_runs, Follows, Run as SerializerRun};

use crate::facts::{serializer_class, MetaFields, SerializerFields, SERIALIZER_FIELDS, VIEW_CLASS};
use crate::imports::resolve_import;
use link_api::{never, Cached, NumberMap, Res, Run, Text};
use link_shared::dispatch::{facts_of, DispatchCx};
use link_shared::only;
use link_shared::written::{after_last, before_last, first_part, is_name, is_one_word};
use model::{said, trim, CallInfo, ClassInfo, Dict, FileAnalysis, FileId, FunctionInfo, Id, Str};
use std::cell::OnceCell;
use std::rc::Rc;

#[derive(Clone, Copy)]
pub struct ClassAt<'m> {
    pub class: &'m ClassInfo,
    pub file: &'m FileAnalysis,
}

impl ClassAt<'_> {
    fn is(self, other: Self) -> bool {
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

/// The value of a key that the analyzed source chose.
fn own_value(run: &Run, map: Option<Dict<Str>>, key: &str) -> Option<Text> {
    let key = run.texts.in_model(run.texts.find(key)?)?;
    map?.get(run.model(), key).map(|value| Text::from(*value))
}

/// `PythonClassIndex`: the classes of the files that the resolver sees.
pub struct ClassIndex<'c, 'r, 'm> {
    pub cx: &'c DispatchCx<'r, 'm>,
    by_name: NumberMap<Text, Vec<ClassAt<'m>>>,
    view_serializers: NumberMap<(FileId, Text), Text>,
    serializer_fields: NumberMap<(FileId, Text), SerializerFields>,
    chains: Cached<Id<ClassInfo>, Rc<Chain<'m>>>,
    body_calls: Cached<Id<FunctionInfo>, Rc<[&'m CallInfo]>>,
    /// Whether a file of another language has the ending of a Python file. The imports are looked up among all files.
    foreign: OnceCell<bool>,
}

impl<'c, 'r, 'm> ClassIndex<'c, 'r, 'm> {
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.constructor@957bb9d68d42
    pub fn new(cx: &'c DispatchCx<'r, 'm>) -> Res<Self> {
        let run = cx.run;
        let mut index = ClassIndex {
            cx,
            by_name: NumberMap::default(),
            view_serializers: NumberMap::default(),
            serializer_fields: NumberMap::default(),
            chains: Cached::default(),
            body_calls: Cached::default(),
            foreign: OnceCell::new(),
        };
        for file in cx.files() {
            for class in file.classes.of(run.model()) {
                index.by_name.entry(run.class_name(class)).or_default().push(ClassAt { class, file });
            }
            for fact in facts_of(run, file, VIEW_CLASS) {
                if let Some(owner) = said(fact.owner) {
                    // The last fact of a class holds, though it states no serializer.
                    let stated = serializer_class(run, fact)?.unwrap_or(Text::EMPTY);
                    index.view_serializers.insert((file.file_path, owner.into()), stated);
                }
            }
            for fact in facts_of(run, file, SERIALIZER_FIELDS) {
                if let Some(owner) = said(fact.owner) {
                    index.serializer_fields.insert((file.file_path, owner.into()), SerializerFields::read(run, fact)?);
                }
            }
        }
        Ok(index)
    }

    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.moduleFile@982514764bfd
    fn module_file(&self, near: &FileAnalysis, source: &str, specifier: Option<Text>) -> Res<Option<&'m FileAnalysis>> {
        let run = self.cx.run;
        let foreign = self.foreign.get_or_init(|| {
            let is_foreign = |file: &FileAnalysis| run.path(file.file_path).ends_with(".py") || run.path(file.file_path).ends_with(".pyw");
            run.files().iter().any(|file| !self.cx.sees(file.file_path) && is_foreign(file))
        });
        never!(*foreign, "extractors/plugins/python/django/drf", 216);
        let found = resolve_import(near.file_path, source, specifier.map(|name| run.texts.get(name)), run.imports());
        Ok(found.map(|file| run.analysis(file)))
    }

    /// The module that declares what a name in a file means: the file itself, else the one that an import says. A name that
    /// an import takes from no module of the project is one of a library.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.declaringFile@ae50af6a9d3d
    fn declaring_file(&self, written: &str, near: &'m FileAnalysis, declares: impl Fn(&FileAnalysis, Text) -> bool) -> Res<Declaring<'m>> {
        let run = self.cx.run;
        let (module, name) = (before_last(written, "."), run.texts.keep(after_last(written, ".")));
        let is_bare = !written.contains('.');
        if is_bare && declares(near, name) {
            return Ok(Declaring { file: Some(near), name, imported: false });
        }
        let head = first_part(written, '.');
        let head_text = run.texts.find(head);
        for import in near.imports.of(run.model()) {
            let renamed_to = own_value(run, import.aliases(run.model()), head).filter(|_| !head.is_empty());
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
        let declares = |file: &FileAnalysis, name| file.classes.of(run.model()).iter().any(|class| run.class_name(class) == name);
        let hit = self.declaring_file(without_arguments(written), near, declares)?;
        let all = self.by_name.get(&hit.name).map_or(&[][..], Vec::as_slice);
        Ok(match hit.file {
            Some(file) => all.iter().find(|class| class.file.file_path == file.file_path).copied(),
            None if hit.imported => None,
            None => only(all).copied(),
        })
    }

    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.functionNamed@ccbc20fd91f8
    fn function_named(&self, written: &str, near: &'m FileAnalysis) -> Res<Option<(FileId, &'m FunctionInfo)>> {
        let model = self.cx.run.model();
        let hit = self.declaring_file(written, near, |file, name| file.functions.of(model).iter().any(|function| function.name == name))?;
        Ok(hit.file.and_then(|file| {
            let function = file.functions.of(model).iter().find(|function| function.name == hit.name)?;
            Some((file.file_path, function))
        }))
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
                    let there = at.file.imports.of(run.model()).iter().find_map(|import| own_value(run, import.aliases(run.model()), name));
                    chain.external.push(there.unwrap_or_else(|| run.texts.keep(name)));
                }
            }
        }
        Ok(())
    }

    /// The calls of a function and of the functions inside it that it calls, by itself or through each other.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.callsWithin@8c2da73cd3aa
    fn calls_within(&self, class: ClassAt<'m>, function: &'m FunctionInfo) -> Rc<[&'m CallInfo]> {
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

    fn fields_of(&self, class: ClassAt) -> Option<&SerializerFields> {
        self.serializer_fields.get(&(class.file.file_path, self.cx.run.class_name(class.class)))
    }

    /// The functions that the fields of a serializer run on their value, as written.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.validatorsOf@562a441cae80
    fn validators_of(&self, class: ClassAt) -> &[Text] {
        self.fields_of(class).map_or(&[], |fields| &fields.validators)
    }

    /// The methods that compute a field of a serializer.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.methodFieldsOf@6f7e1fe2fa50
    fn method_fields_of(&self, class: ClassAt) -> &[Text] {
        self.fields_of(class).map_or(&[], |fields| &fields.method_fields)
    }

    /// The serializers of the project that are fields of a serializer.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.nestedSerializersOf@06804a6b03f0
    fn nested_serializers_of(&self, class: ClassAt<'m>) -> Res<Vec<ClassAt<'m>>> {
        let mut found = Vec::new();
        for written in self.fields_of(class).into_iter().flat_map(|fields| &fields.nested) {
            if let Some(child) = self.class_named(self.cx.run.texts.get(*written), class.file)? {
                if self.is_serializer(child)? {
                    found.push(child);
                }
            }
        }
        Ok(found)
    }

    /// Whether a serializer declares a field of the name, or lists it in the `Meta.fields` that stands nearest to it.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.hasField@cce719886350
    fn has_field(&self, chain: &Chain, name: &str) -> bool {
        let is_it = |field: &Text| self.cx.run.texts.get(*field) == name;
        let stated = || chain.classes.iter().filter_map(|class| self.fields_of(*class));
        if stated().any(|fields| fields.fields.iter().any(is_it)) {
            return true;
        }
        match stated().find_map(|fields| fields.meta_fields.as_ref()) {
            Some(MetaFields::All) => true,
            Some(MetaFields::Of(names)) => names.iter().any(is_it),
            None => false,
        }
    }

    /// Whether a class ends on one of the serializers of the library.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.isSerializer@7653b82db187
    pub fn is_serializer(&self, class: ClassAt<'m>) -> Res<bool> {
        let texts = &self.cx.run.texts;
        let is_library =
            |base: &Text| matches!(texts.get(*base), "BaseSerializer" | "Serializer" | "ModelSerializer" | "HyperlinkedModelSerializer" | "ListSerializer");
        Ok(self.chain_of(class)?.external.iter().any(is_library))
    }

    /// Whether the view has a `get_serializer` of its own that builds nothing but other serializers than the stated one.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.buildsAnother@dce86733631f
    fn builds_another(&self, chain: &Chain<'m>, stated: ClassAt<'m>) -> Res<bool> {
        let run = self.cx.run;
        let Some(own) = self.declared_along(chain, "get_serializer", 0) else { return Ok(false) };
        let mut builds = false;
        for call in own.function.calls.of(run.model()) {
            let name = run.text(call.name);
            if is_builtin_call(name) || name.strip_prefix("kwargs.").is_some_and(is_one_word) || name == "self.get_serializer_context" {
                continue;
            }
            let built = self.class_named(name, chain.classes[own.at].file)?;
            match built.filter(|built| !built.is(stated)) {
                Some(built) if self.is_serializer(built)? => builds = true,
                _ => return Ok(false),
            }
        }
        Ok(builds)
    }

    /// The serializer that a view states, where nothing says that it builds another one.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.viewSerializer@e65580ab3aaa
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.viewFact@a3a4a78112e5
    pub fn view_serializer(&self, chain: &Chain<'m>) -> Res<Option<ClassAt<'m>>> {
        if self.declared_along(chain, "get_serializer_class", 0).is_some() {
            return Ok(None);
        }
        for class in &chain.classes {
            let stated = self.view_serializers.get(&(class.file.file_path, self.cx.run.class_name(class.class)));
            let Some(written) = stated.and_then(|class| class.said()) else { continue };
            let Some(serializer) = self.class_named(self.cx.run.texts.get(written), class.file)? else { return Ok(None) };
            let holds = self.is_serializer(serializer)? && !self.builds_another(chain, serializer)?;
            return Ok(holds.then_some(serializer));
        }
        Ok(None)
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

/// The functions of Python itself that a call without a receiver means (`PY_BUILTIN_CALLS`).
fn is_builtin_call(name: &str) -> bool {
    const NAMES: &[&str] = &[
        "len",
        "str",
        "int",
        "float",
        "bool",
        "bytes",
        "list",
        "dict",
        "set",
        "tuple",
        "frozenset",
        "sorted",
        "reversed",
        "range",
        "enumerate",
        "zip",
        "map",
        "filter",
        "open",
        "repr",
        "type",
        "getattr",
        "isinstance",
        "sum",
        "min",
        "max",
        "abs",
        "round",
        "any",
        "all",
        "iter",
        "next",
        "vars",
        "dir",
        "id",
        "hash",
        "format",
        "super",
        "print",
        "input",
        "object",
    ];
    NAMES.contains(&name)
}

/// What a call on a local or a parameter names: `serializer.save` has the local and the method.
pub fn on_local(name: &str) -> Option<(&str, &str)> {
    name.split_once('.').filter(|(local, _)| is_name(local))
}
