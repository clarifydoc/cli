//! Receivers whose type is a library's.

use crate::calls::{NamespaceCall, Written};
use crate::languages::package_scoped;
use crate::tables::bare_class_name;
use crate::type_files::namespaced::NamespaceScope;
use crate::{Cx, Fit, Link, Place, Res, Segment, Site, Told, TypeRef};
use js_regex::js_regex;
use link_api::Text;
use link_shared::written::{is_name, is_word};
use link_shared::{is_namespace_path, library_receiver_type};
use model::{is_space, trim, CallInfoConstruction, Confidence, FileId, FunctionInfo, SymbolLinkStrategy};

/// The steps before a called name that a rule reads. A longer chain is data written as calls.
pub(crate) const MAX_RECEIVER_CHAIN: usize = 64;

/// How far a local is followed that a call gives its value, and the locals which that call reads.
pub(super) const MAX_INITIALIZER_DEPTH: u32 = 3;

/// The words for the object itself, whatever the language (`SELF_HEADS`).
pub(super) const SELF_HEADS: [&str; 7] = ["this", "self", "Self", "$this", "cls", "Me", "me"];

/// Declared types that stand for any value: never the type of a library.
const DYNAMIC_TYPES: [&str; 19] = [
    "any",
    "Any",
    "unknown",
    "object",
    "Object",
    "this",
    "Self",
    "self",
    "var",
    "auto",
    "dynamic",
    "id",
    "nullptr",
    "null",
    "undefined",
    "void",
    "Void",
    "None",
    "nil",
];

pub(super) fn is_dynamic_type(name: &str) -> bool {
    DYNAMIC_TYPES.contains(&name)
}

/// Whether the text has the word, not as the end of a path: `Club` in `Option[Club]`, not in `league.Club`.
fn names_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at + word.len()..].chars().next();
        !before.is_some_and(|c| is_word(c) || c == '.') && !after.is_some_and(is_word)
    })
}

impl<'r, 'm> Cx<'r, 'm> {
    /// Where the names of the call are read: in its caller, and in the class that the name of the caller says.
    pub(crate) fn place_of(self, site: Site<'m>) -> Place {
        let owner = self.run.texts.get(site.symbol).split_once('.').map(|(owner, _)| owner);
        let owner = owner.filter(|owner| !owner.is_empty() && !self.run.texts.get(site.symbol).starts_with("route:"));
        Place { file: site.file, symbol: site.symbol, consumer: owner.map_or(Text::EMPTY, |owner| self.run.texts.keep(owner)) }
    }

    /// The type of the receiver where the walk over the types of the project found no class (`text: String`, `post.title` over
    /// a field `title: String`): the one that is written on the name (a local, a parameter, a field of the caller's class) or
    /// on the last step of a chain, without what leaves its members alone. `None` for a collection, for a wrapper with members
    /// of its own and for a receiver that nothing types. `stated` is what a nearer binding of the receiver says, read instead
    /// of the names of the function.
    // port: src/core/symbol-linker.ts#libraryReceiverTypeOf@4a20129d8819
    pub(crate) fn library_receiver_type_of(self, place: Place, receiver: &[Segment], stated: Option<Text>) -> Res<Option<Text>> {
        let Some(last) = receiver.last().filter(|last| !last.ctor) else { return Ok(None) };
        let written = match stated {
            Some(stated) => Some(stated),
            None if receiver.len() == 1 && !last.call => self.type_written_on(place, receiver)?,
            None => self.chain_declared_type(place, receiver, 0)?.map(|declared| declared.written),
        };
        let texts = &self.run.texts;
        let Some(written) = written.and_then(Text::said) else { return Ok(None) };
        let peeled = library_receiver_type(texts.get(written), self.run.language_of(place.file), true, self.run);
        let Some(peeled) = peeled.filter(|peeled| !peeled.contains(['<', '[', ']'])) else { return Ok(None) };
        let path: String = peeled.chars().filter(|c| !is_space(*c) && !matches!(c, '?' | '!')).collect();
        // A type that is written through its module (`Foundation.Text`) is extended under its own name.
        let name = path.rsplit('.').next().unwrap_or("");
        Ok((path.split('.').all(is_name) && !is_dynamic_type(name)).then(|| texts.keep(name)))
    }

    /// The type that is written on the one name of the receiver: every local of the name states the same one.
    fn type_written_on(self, place: Place, receiver: &[Segment]) -> Res<Option<Text>> {
        let (model, language) = (self.run.model(), self.run.language_of(place.file));
        let name = receiver[0].name;
        let caller = self.enclosing_callable(place.file, place.symbol)?;
        if let Some(caller) = caller {
            let of_name = self.locals_in_sight(place.symbol, caller).filter(|local| self.same_name(language, local.name.into(), name));
            let mut stated = of_name.map(|local| {
                let guessed =
                    local.soft(model).is_some() || local.element(model).is_some() || local.destructured(model).is_some() || local.from_index.is_some();
                if guessed {
                    Text::EMPTY
                } else {
                    local.r#type.into()
                }
            });
            if let Some(first) = stated.next() {
                return Ok(stated.all(|other| other == first).then_some(first));
            }
            if let Some(param) = caller.of(model).params.of(model).iter().find(|param| self.same_name(language, param.name.into(), name)) {
                return Ok(param.type_as_written.or(param.r#type).map(Text::from));
            }
        }
        Ok(self.chain_declared_type(place, receiver, 0)?.map(|declared| declared.written))
    }

    /// The link to the member that the project adds to the type of a library.
    // port: src/core/symbol-linker.ts#libraryExtensionLink@9b789c5f44cf
    pub(crate) fn library_extension_link(self, site: Site<'m>, library: Option<Text>, name: Text) -> Res<Option<Link>> {
        let Some(library) = library else { return Ok(None) };
        let Some(member) = self.library_type_member(site.file, library, name, Some(&Fit::of_call(self.run, site.call)))? else { return Ok(None) };
        self.make_link(site, (member.file, member.symbol, member.line), Confidence::Inferred, SymbolLinkStrategy::Injection).map(Some)
    }

    /// The type of a property that a class has from one of a library (`view` of a class that extends `Screen`). `None` where a
    /// part of the class or of one that it extends declares the name.
    // port: src/core/symbol-linker.ts#libraryFieldType@809176c06aad
    pub(crate) fn library_field_type(self, class: (Text, Option<FileId>), name: Text) -> Res<Option<Written>> {
        let (class, Some(file)) = class else { return Ok(None) };
        if !self.has_library_properties(file) {
            return Ok(None);
        }
        let class = TypeRef { name: class, file };
        let field = self.caches.rules.declared.library_field_types.get_or_try((class, name), || self.inherited_library_field(class, name))?;
        Ok(field.and_then(Text::said).map(|text| Written { text, file }))
    }

    // port: src/core/symbol-linker.ts#inheritedLibraryField@5c3c7311c857
    fn inherited_library_field(self, class: TypeRef, name: Text) -> Res<Option<Text>> {
        let texts = &self.run.texts;
        let chain = self.base_chain(class)?;
        let last = *chain.last().expect("a chain begins with its class");
        let library = if self.library_type_only_extended(last) {
            last.name
        } else {
            match self.stated_base(last.name, last.file)? {
                Told::Is(base) => texts.keep(bare_class_name(texts.get(base))),
                Told::Nothing | Told::Unsaid => return Ok(None),
            }
        };
        let Some(library) = library.said() else { return Ok(None) };
        let Some(stated) = self.library_property_of(class.file, library, name)?.and_then(Text::said) else { return Ok(None) };
        let model = self.run.model();
        for at in chain {
            let Some(own) = self.class_of(at) else { return Ok(None) };
            let parts = self.type_parts_of(own, at.file)?;
            if parts.iter().any(|part| part.of(model).properties.of(model).iter().any(|property| property.name == name)) {
                return Ok(None);
            }
        }
        Ok(Some(stated))
    }

    /// Whether a type as a declaration writes it (`*time.Time`, `opt.Option[Club]`) names one of a package of a library, in a
    /// language where a package is the scope. It is not one for the class `target` that it may still hold: one that its
    /// arguments name, and one that a function of the declaring file builds and returns under this type
    /// (`func newSquad() api.Squad { return &squad{} }`).
    // port: src/core/symbol-linker.ts#writtenFromLibrary@db05a0d02271
    fn written_from_library(self, written: &str, file: FileId, target: Option<Text>) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        if !package_scoped(run, run.language_of(file)) {
            return Ok(false);
        }
        // Any package counts, that of the elements of a collection too (`[]cli.Flag`).
        let mut library = false;
        for path in js_regex!(r"(?<![\w.])([A-Za-z_]\w*)\.[A-Za-z_]\w*", "g").match_all(written) {
            let Some(head) = path.get(1).and_then(|head| run.texts.find(head)) else { continue };
            if self.head_names_foreign_package(file, head)? {
                library = true;
                break;
            }
        }
        let Some(target) = target.and_then(Text::said).filter(|_| library) else { return Ok(library) };
        let target = run.texts.get(target);
        if names_word(written, target) {
            return Ok(false);
        }
        let builds = |function: &FunctionInfo| {
            let is_result = function.return_type.is_some_and(|returned| trim(run.text(returned)) == trim(written));
            let is_target = |name: &str| name.rsplit('.').next() == Some(target);
            is_result
                && function.calls.of(model).iter().any(|call| call.construction(model) == Some(CallInfoConstruction::Literal) && is_target(run.text(call.name)))
        };
        let holder = run.analysis(file);
        let methods = || holder.classes.of(model).iter().flat_map(|class| class.methods.of(model));
        Ok(!holder.functions.of(model).iter().chain(methods()).any(builds))
    }

    /// Whether the value that a chain reads comes out of a library's type, in a language where a package is the scope: its head
    /// is declared through a package of a library, a step has such a type, or the head is a local that one of these gives its
    /// value. A name guess then finds no method of the project for it. A chain that cannot be read is not judged.
    // port: src/core/symbol-linker.ts#chainFromLibrary@4ae70f7cc6b1
    fn chain_from_library(self, place: Place, chain: &[Segment], depth: u32, target: Option<Text>) -> Res<bool> {
        let [head, ..] = chain else { return Ok(false) };
        if chain.len() > MAX_RECEIVER_CHAIN + 1 || depth >= MAX_INITIALIZER_DEPTH || head.ctor {
            return Ok(false);
        }
        if !head.call && self.head_from_library(place, chain, depth, target)? {
            return Ok(true);
        }
        for end in (if head.call { 1 } else { 2 }..=chain.len()).rev() {
            if let Some(declared) = self.chain_declared_type(place, &chain[..end], depth)? {
                if self.written_from_library(self.run.texts.get(declared.written), declared.file, target)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    fn head_from_library(self, place: Place, chain: &[Segment], depth: u32, target: Option<Text>) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(place.file));
        let head = chain[0].name;
        let caller = self.enclosing_callable(place.file, place.symbol)?;
        if let Some(caller) = caller {
            let mut locals = self.locals_in_sight(place.symbol, caller).filter(|local| self.same_name(language, local.name.into(), head)).peekable();
            if locals.peek().is_some() {
                // The call may stand in any of the blocks that declare the name.
                for local in locals {
                    let from_library = match (run.text(local.r#type), local.from.map(|from| run.text(from)).unwrap_or("")) {
                        ("", "") => false,
                        ("", from) => match self.receiver_chain_of(run.texts.keep(&[from, ".x"].concat()), Some(language))? {
                            Some(initializer) => self.chain_from_library(place, &initializer, depth + 1, target)?,
                            None => false,
                        },
                        (written, _) => self.written_from_library(written, place.file, target)?,
                    };
                    if !from_library {
                        return Ok(false);
                    }
                }
                return Ok(true);
            }
            if let Some(param) = caller.of(model).params.of(model).iter().find(|param| self.same_name(language, param.name.into(), head)) {
                return param.r#type.map_or(Ok(false), |written| self.written_from_library(run.text(written), place.file, target));
            }
        }
        if chain.len() >= 2 && self.head_names_foreign_package(place.file, head)? {
            return Ok(true);
        }
        let bound = caller.and_then(|caller| caller.of(model).bound_names(model));
        if bound.is_some_and(|bound| bound.of(model).iter().any(|name| *name == head)) {
            return Ok(false);
        }
        let declared = self.module_variable_type(place.file, head)?;
        declared.map_or(Ok(false), |declared| self.written_from_library(run.texts.get(declared.text), declared.file, target))
    }

    /// [`chain_from_library`](Self::chain_from_library) for the receiver as the call writes it.
    // port: src/core/symbol-linker.ts#receiverFromLibrary@bda65d1956fd
    pub(crate) fn receiver_from_library(self, site: Site<'m>, target: Option<Text>) -> Res<bool> {
        let language = self.run.language_of(site.file);
        if !package_scoped(self.run, language) || self.receiver_cut_name(site) || site.receiver_cut(self.run.model()).is_some() {
            return Ok(false);
        }
        let Some(receiver) = self.call_receiver(site, language)? else { return Ok(false) };
        self.chain_from_library(self.place_of(site), &receiver, 0, target)
    }

    /// Whether the path in front of the name (`kit::Bench`, where an alias of a namespace stands for that one) leads through a
    /// namespace that no file of the project opens, while the project declares classes of the name elsewhere.
    // port: src/core/symbol-linker.ts#writtenThroughForeignNamespace@255c1cebccec
    pub(crate) fn written_through_foreign_namespace(self, site: Site<'m>, name: Text) -> Res<bool> {
        let texts = &self.run.texts;
        let written = trim(site.receiver_type.map_or("", |written| texts.get(written)));
        let path = written.strip_prefix("::").unwrap_or(written);
        if !is_namespace_path(path) || path.rsplit("::").next() != Some(texts.get(name)) {
            return Ok(false);
        }
        let call =
            NamespaceCall { line: site.line, arg_count: site.call.arg_count.map(|count| count.get()), approximate: site.call.arg_count_approximate.is_some() };
        let path = match self.aliased_qualifier(site.file, call, texts.keep(path), self.caller_namespace(site.file, site.symbol)?)? {
            Told::Nothing => return Ok(false),
            Told::Is((aliased, _)) => texts.get(aliased),
            Told::Unsaid => path,
        };
        let qualifier = path.rsplit_once("::").map_or("", |(qualifier, _)| qualifier);
        let known = |name: Option<&str>| name.and_then(|name| texts.find(name));
        if known(qualifier.rsplit("::").next()).is_some_and(|last| !self.tables.class_files.of(last).is_empty()) {
            return Ok(false);
        }
        // A head that a namespace of the project bears is the project's, from wherever it is written.
        let own = self.project_namespace_names(self.run.language_of(site.file))?;
        if known(qualifier.split("::").next()).is_some_and(|first| own.contains(first)) {
            return Ok(false);
        }
        let scope = || -> Res<NamespaceScope> { self.namespace_scope(site.file, site.symbol) };
        if self.namespaced_type_ref(path, site.file, Some(&scope))? != Told::Nothing {
            return Ok(false);
        }
        Ok(!self.declared_under(name, qualifier))
    }

    /// Whether the class is private to where it is declared, for code of `from`.
    // port: src/core/symbol-linker.ts#typeHidden@d778ba896bd6
    pub(crate) fn type_hidden(self, class: TypeRef, from: FileId) -> Res<bool> {
        self.hidden_type(class.file, class.name, from)
    }
}
