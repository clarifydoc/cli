//! What a module finds in the classes that take it in: its methods run on their objects.

use crate::classes::ancestors::{MemberWalk, Seen};
use crate::classes::{Hit, MemberSide};
use crate::lookup::constants::lexical_path_of;
use crate::tables::{bare_class_name, classes_open_at, TypeRef};
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::{once_or_try, NumberMap, Text};
use model::{ClassInfo, ClassInfoMixinsKind, FileId, Id};
use std::rc::Rc;

/// What a class or a module is, whichever file opens it (`moduleKey`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum ModuleKey {
    /// Its constant path in its sub-project, where constants are looked up by the scopes around them: two applications of one
    /// repository may each have a `Scoring`.
    Path(Text, Text),
    /// Its file and its name.
    Declared(FileId, Text),
}

/// A class or a module that takes another one in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Taker {
    pub file: FileId,
    pub class: Id<ClassInfo>,
    /// The members land on the class object (`extend`), not on its instances.
    pub on_class: bool,
}

/// The classes and modules that take a module in.
#[derive(Default)]
pub(super) struct MixedInto {
    takers: NumberMap<ModuleKey, Vec<Taker>>,
    /// By the module that is handed on: the modules whose takers are extended with it (`includerExtends`).
    handed_on_by: NumberMap<ModuleKey, Vec<ModuleKey>>,
}

impl MixedInto {
    /// Whether anything takes the module in.
    fn has(&self, module: ModuleKey) -> bool {
        self.takers.contains_key(&module) || self.handed_on_by.contains_key(&module)
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    // port: src/core/symbol-linker.ts#moduleKey@f8ca58176622
    fn module_key(self, file: FileId, class: &ClassInfo) -> Res<ModuleKey> {
        let run = self.run;
        let Some(path_of) = lexical_path_of(run, run.language_of(file))? else { return Ok(ModuleKey::Declared(file, run.class_name(class))) };
        Ok(self.constant_key(file, run.texts.keep(&path_of(class, run.analysis(file).classes.of(run.model()), run))))
    }

    // port: src/core/symbol-linker.ts#constantKey@48b122eb710e
    fn constant_key(self, file: FileId, path: Text) -> ModuleKey {
        ModuleKey::Path(project_of(self.run, file), path)
    }

    /// What every class takes in, read backwards, in the languages whose modules reach those who take them in. A module that
    /// the project does not declare, or that its name does not settle, is left out.
    // port: src/core/symbol-linker.ts#mixedIntoOf@9ae5a04a27ac
    fn mixed_into(self) -> Res<&'r MixedInto> {
        once_or_try(&self.caches.rules.owners.mixed_into, || {
            let (run, model) = (self.run, self.run.model());
            let mut read = MixedInto::default();
            for file in run.files().iter().filter(|file| run.states(file.language, |stated| stated.mixins_call_includers)) {
                for id in file.classes.ids() {
                    let class = id.of(model);
                    for mixin in class.mixins(model).unwrap_or_default().of(model) {
                        let taker = Taker { file: file.file_path, class: id, on_class: mixin.kind == ClassInfoMixinsKind::Extend };
                        for key in self.modules_named(run.text(mixin.name), file.file_path, id)? {
                            read.takers.entry(key).or_default().push(taker);
                        }
                    }
                    for written in class.includer_extends(model).unwrap_or_default().of(model) {
                        for key in self.modules_named(run.text(*written), file.file_path, id)? {
                            read.handed_on_by.entry(key).or_default().push(self.module_key(file.file_path, class)?);
                        }
                    }
                }
            }
            Ok(read)
        })
    }

    /// The modules that a class of the file means by a name (`keysOf`).
    fn modules_named(self, written: &str, file: FileId, class: Id<ClassInfo>) -> Res<Vec<ModuleKey>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(file);
        let Some(lexical) = run.ask(language).lexical_constants() else {
            let Some(found) = self.file_of_supertype(written, file, Some(class), None)? else { return Ok(Vec::new()) };
            let name = self.declared_type_name(found, run.texts.keep(bare_class_name(written)))?;
            let declared = self.class_info(TypeRef { name, file: found });
            return declared.map(|declared| self.module_key(found, declared)).into_iter().collect();
        };
        let nesting = lexical.nesting()?.map(|nesting| nesting(run.analysis(file).classes.of(model), class.of(model).line, run)).unwrap_or_default();
        let scopes: Vec<&str> = nesting.iter().map(String::as_str).collect();
        let Some(path) = self.constant_from(language, written, &scopes, &|_| true)? else { return Ok(Vec::new()) };
        let declared = self.type_paths()?.get(path).into_iter().flatten().map(|declared| declared.file);
        let files: Vec<FileId> = declared.collect();
        // The sub-project's own module of the path, else the one that another sub-project hands it.
        let own: Vec<FileId> = files.iter().copied().filter(|other| project_of(run, *other) == project_of(run, file)).collect();
        let mut keys = Vec::new();
        for file in if own.is_empty() { files } else { own } {
            let key = self.constant_key(file, path);
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
        Ok(keys)
    }

    /// The classes whose objects run the methods of the module, through the modules that take it in. Those of the tests count
    /// only where no other does.
    // port: src/core/symbol-linker.ts#ranOn@8a42f0d91163
    fn ran_on(self, module: ModuleKey) -> Res<Rc<[Taker]>> {
        self.caches.rules.owners.runs_on.get_or_try(module, || {
            let read = self.mixed_into()?;
            let mut all = self.taken_through(module)?;
            for holder in read.handed_on_by.get(&module).into_iter().flatten() {
                let extended = self.taken_through(*holder)?.into_iter().filter(|taker| !taker.on_class);
                all.extend(extended.map(|taker| Taker { on_class: true, ..taker }));
            }
            let production: Vec<Taker> = all.iter().copied().filter(|taker| !self.is_test_support(taker.file)).collect();
            Ok(if production.is_empty() { all } else { production }.into())
        })
    }

    fn taken_through(self, module: ModuleKey) -> Res<Vec<Taker>> {
        let (read, model) = (self.mixed_into()?, self.run.model());
        let (mut found, mut asked) = (Vec::new(), vec![module]);
        let mut known = NumberMap::default();
        known.insert(module, ());
        let mut next = 0;
        while let Some(at) = asked.get(next).copied() {
            next += 1;
            for taker in read.takers.get(&at).into_iter().flatten() {
                let own = self.module_key(taker.file, taker.class.of(model))?;
                if taker.on_class || !read.takers.contains_key(&own) {
                    found.push(*taker);
                } else if known.insert(own, ()).is_none() {
                    asked.push(own);
                }
            }
        }
        Ok(found)
    }

    /// The member that a method of a module calls on itself, bare or through `self`, and that the module does not have: the one
    /// that the classes taking the module in give it, from another module they take in (`Scoring` calls `tally`, which `Match`
    /// has from `Tallying`) or from themselves and their bases. Classes of the tests give nothing to production code.
    // port: src/core/symbol-linker.ts#includersMember@77ad39368fb5
    pub(crate) fn includers_member(self, file: FileId, symbol: Text, line: u32, method: Text) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        if !run.states(run.language_of(file), |stated| stated.mixins_call_includers) {
            return Ok(None);
        }
        let Some(own) = self.caller_class_at(file, symbol, line)?.and_then(Text::said) else { return Ok(None) };
        if self.enclosing_callable_at(file, symbol, line)?.is_some_and(|(caller, _)| caller.of(model).class_level(model).is_some()) {
            return Ok(None);
        }
        let classes = run.analysis(file).classes.of(model);
        let is_own = |class: &&ClassInfo| self.twins(file).class_key_in(run, class) == own || run.class_name(class) == own;
        let mut open = classes_open_at(model, classes, line, false).into_iter().map(|class| &classes[class as usize]);
        let Some(module) = open.find(is_own) else { return Ok(None) };
        let key = self.module_key(file, module)?;
        if !self.mixed_into()?.has(key) {
            return Ok(None);
        }
        let answer = self.caches.rules.owners.includers_members.get_or_try((key, method), || self.member_of_includers(key, method))?;
        Ok(answer.filter(|answer| !self.is_test_support(answer.file) || self.is_test_support(file)))
    }

    /// The answer for the module, whichever of its methods asks. Every class that answers has to give the same definition. One
    /// that has none may stand beside others whose module does, never beside others that declare the member themselves: a module
    /// that many classes share is not written against what one of them happens to have.
    // port: src/core/symbol-linker.ts#memberOfIncluders@02d5df12a84b
    fn member_of_includers(self, module: ModuleKey, method: Text) -> Res<Option<Hit>> {
        let (read, model) = (self.mixed_into()?, self.run.model());
        let includers = self.ran_on(module)?;
        let (mut answer, mut answered, mut from_module): (Option<Hit>, usize, bool) = (None, 0, true);
        for taker in includers.iter() {
            let Some(hit) = self.member_of_taker(taker, method)? else { continue };
            answered += 1;
            if let Some(answer) = answer {
                if answer != hit {
                    return Ok(None);
                }
                continue;
            }
            answer = Some(hit);
            let Some(owner) = self.class_at_line_of(hit) else { return Ok(None) };
            from_module = read.has(self.module_key(hit.file, owner)?);
            // A module gives its instance methods to whatever takes it, on either side. A class's own member is of one side.
            let own = owner.methods.of(model).iter().find(|own| own.line == hit.line).filter(|own| own.given_to_includers(model).is_none());
            if own.is_some_and(|own| own.class_level(model).is_some() != (taker.on_class && !from_module)) {
                return Ok(None);
            }
        }
        Ok(answer.filter(|_| from_module || answered == includers.len()))
    }

    /// The innermost class around the line of the hit.
    fn class_at_line_of(self, hit: Hit) -> Option<&'m ClassInfo> {
        let model = self.run.model();
        let classes = self.run.analysis(hit.file).classes.of(model);
        classes_open_at(model, classes, hit.line, false).first().map(|class| &classes[*class as usize])
    }

    /// The member that a class with the module runs under the name. A body stands before a declaration that only asks for one,
    /// whichever is taken in last. Where no body is found, the declaration of the class or of its bases is the answer (what
    /// runs is below it), and that of a module is none: what meets it is out of sight.
    // port: src/core/symbol-linker.ts#memberOfTaker@1f0ad8a4298b
    fn member_of_taker(self, taker: &Taker, method: Text) -> Res<Option<Hit>> {
        let (run, file) = (self.run, taker.file);
        let name = self.twins(file).class_key_in(run, taker.class.of(run.model()));
        let side = if taker.on_class { MemberSide::Class } else { MemberSide::Instance };
        let hit = self.find_method_in_class(name, file, method, None, side, true)?;
        let asks_only = |file: FileId, symbol: Text| {
            Ok(self.cut_member(symbol).is_some_and(|(class, method)| self.is_abstract_method(TypeRef { name: class, file }, method)))
        };
        let Some(hit) = hit else { return Ok(None) };
        if !asks_only(hit.file, hit.symbol)? {
            return Ok(Some(hit));
        }
        let walk = MemberWalk { unusable: Some(&asks_only), ..MemberWalk::of(method, None, side, true) };
        if let Some(body) = self.method_along_ancestors(TypeRef { name, file }, walk, &mut Seen::default())? {
            return Ok(Some(body));
        }
        let Some(owner) = self.class_at_line_of(hit) else { return Ok(None) };
        let of_module = self.mixed_into()?.has(self.module_key(hit.file, owner)?);
        Ok((!of_module).then_some(hit))
    }
}
