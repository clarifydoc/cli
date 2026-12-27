//! The members that a class takes from modules and interfaces, and those that a module finds in the classes that take it in.

use crate::classes::declaration::declared_supertypes;
use crate::classes::{Hit, MemberSide};
use crate::tables::{bare_class_name, SymbolDef, TypeRef};
use crate::type_files::bases::MAX_BASE_DEPTH;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use link_shared::only;
use model::{ClassInfo, ClassInfoMixins, ClassInfoMixinsKind, FileId};

impl<'m> Cx<'_, 'm> {
    /// The member of the one module or interface that the class around the caller, or a base of it, states and that has it: what
    /// a bare call reaches where neither the class nor its bases define the name. None where two have it.
    // port: src/core/symbol-linker.ts#mixinMember@f413701f47ad
    pub(crate) fn mixin_member(self, file: FileId, symbol: Text, method: Text, side: MemberSide) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let written = run.texts.get(symbol);
        let Some((class, _)) = written.split_once('.').filter(|(class, _)| !class.is_empty() && !written.starts_with("route:")) else { return Ok(None) };
        let Some(class) = run.texts.find(class) else { return Ok(None) };
        let mut at = TypeRef { name: class, file };
        let (mut found, mut seen): (Vec<Hit>, NumberMap<TypeRef, ()>) = Default::default();
        for depth in 0..MAX_BASE_DEPTH {
            let Some(class) = self.class_of(at).filter(|_| seen.insert(at, ()).is_none()) else { break };
            let declared = class.of(model);
            let base = declared.extends.map_or("", |base| run.text(base));
            let supertypes = if depth == 0 {
                declared_supertypes(run, declared, run.analysis(file))
            } else {
                declared.implements.of(model).iter().map(|written| (*written).into()).collect()
            };
            for supertype in supertypes {
                let written = run.texts.get(supertype);
                let bare = bare_class_name(written);
                if bare.is_empty() || bare == bare_class_name(base) || !self.gives_to(declared, supertype, side, file) {
                    continue;
                }
                let Some(module) = self.file_of_supertype(written, at.file, Some(class), None)? else { continue };
                if let Some(hit) = self.member_of_module(TypeRef { name: run.texts.keep(bare), file: module }, declared, method, side)? {
                    keep_last(&mut found, hit);
                }
            }
            if bare_class_name(base).is_empty() {
                break;
            }
            let Some(above) = self.file_of_supertype(base, at.file, Some(class), None)? else { break };
            at = TypeRef { name: run.texts.keep(bare_class_name(base)), file: above };
        }
        Ok(only(found))
    }

    /// Whether the supertype, as the class writes it, gives members to this side of the class: a module that extends it to the
    /// class object, one that is included or put before it to the instances.
    fn gives_to(self, class: &ClassInfo, supertype: Text, side: MemberSide, caller: FileId) -> bool {
        let (run, model) = (self.run, self.run.model());
        let mixins = class.mixins(model).unwrap_or_default().of(model);
        let mut ways = mixins.iter().filter(|mixin| Text::from(mixin.name) == supertype).peekable();
        if ways.peek().is_none() {
            return side == MemberSide::Instance
                || class.extends.map(Text::from) == Some(supertype)
                || run.states(run.language_of(caller), |stated| stated.interfaces_give_class_members);
        }
        ways.any(|mixin| (side == MemberSide::Class) == (mixin.kind == ClassInfoMixinsKind::Extend))
    }

    /// The member that the class has from the module or the interface. To the class object an interface gives its class-level
    /// members alone.
    fn member_of_module(self, module: TypeRef, class: &ClassInfo, method: Text, side: MemberSide) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let mut mixins = class.mixins(model).unwrap_or_default().of(model).iter();
        let mixin = mixins.find(|mixin: &&ClassInfoMixins| bare_class_name(run.text(mixin.name)) == run.texts.get(module.name));
        let asked = mixin.map_or(method.said(), |mixin| self.mixin_method_name(mixin, method));
        let Some(asked) = asked else { return Ok(None) };
        let plain = self.find_method_in_class(module.name, module.file, asked, None, MemberSide::Instance, false)?;
        if side == MemberSide::Instance || mixin.is_some() {
            return Ok(plain);
        }
        let Some(plain) = plain else { return Ok(None) };
        let of_class = self.find_method_in_class(module.name, module.file, asked, None, MemberSide::Class, true)?;
        let is_class_level = || self.tables.symbols.get(plain.file, plain.symbol).is_some_and(|def| def.has(SymbolDef::CLASS_LEVEL));
        Ok(of_class.or_else(|| is_class_level().then_some(plain)))
    }

    /// The member that a method of a module calls on itself and the module does not have: what every class that takes the module
    /// in has under the name.
    // port: src/core/symbol-linker.ts#includersMember@77ad39368fb5
    pub(crate) fn includers_member(self, file: FileId, symbol: Text, line: u32, _method: Text) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        if !run.states(run.language_of(file), |stated| stated.mixins_call_includers) {
            return Ok(None);
        }
        let Some(own) = self.caller_class_at(file, symbol, line)?.and_then(Text::said) else { return Ok(None) };
        if self.enclosing_callable_at(file, symbol, line)?.is_some_and(|(caller, _)| caller.of(model).class_level(model).is_some()) {
            return Ok(None);
        }
        let classes = run.analysis(file).classes.of(model);
        let open = crate::tables::classes_open_at(model, classes, line, false);
        let is_own = |class: &ClassInfo| run.class_name(class) == own || self.twins(file).class_key_in(run, class) == own;
        never!(open.iter().any(|class| is_own(&classes[*class as usize])), 18003);
        Ok(None)
    }

    /// The function that a class of the file has from a module it uses, which defines it for its users. `written` are the names
    /// that the receiver of the call may have for the class. None where two modules define it.
    // port: src/core/symbol-linker.ts#injectedMember@329264d422f1
    pub(crate) fn injected_member(self, file: FileId, written: &[Text], method: Text) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let for_users = |class: &'m ClassInfo| class.mixins(model).unwrap_or_default().of(model).iter().filter(|mixin| mixin.injected_only.is_some());
        let injecting = self.caches.rules.owners.injecting_classes.get_or_init(|| {
            let of_file = |file: &model::FileAnalysis| file.classes.ids().filter(|class| for_users(class.of(model)).next().is_some()).collect::<Vec<_>>();
            let mut injecting = NumberMap::default();
            for (file, classes) in run.files().iter().map(|file| (file.file_path, of_file(file))).filter(|(_, classes)| !classes.is_empty()) {
                injecting.insert(file, classes);
            }
            injecting
        });
        let classes = injecting.get(&file).map_or(&[][..], Vec::as_slice);
        let Some(owner) = classes.iter().map(|class| class.of(model)).find(|class| written.contains(&run.class_name(class))) else { return Ok(None) };
        let mut found = Vec::new();
        for mixin in for_users(owner) {
            if let Some(hit) = self.injected_in(mixin.name.into(), file, method)? {
                keep_last(&mut found, hit);
            }
        }
        Ok(only(found))
    }
}

/// Adds the member, in the place of one of the same name.
fn keep_last(found: &mut Vec<Hit>, hit: Hit) {
    match found.iter_mut().find(|known| (known.file, known.symbol) == (hit.file, hit.symbol)) {
        Some(known) => *known = hit,
        None => found.push(hit),
    }
}
