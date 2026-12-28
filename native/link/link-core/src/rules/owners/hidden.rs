//! What a bare name in the body of a class reaches: the members of the class and of those above it, before the functions of
//! the same name beside them.

use super::memo::MemberHolders;
use crate::basics::names::before_last_point;
use crate::basics::overloads::may_take_count;
use crate::calls::Site;
use crate::classes::ancestors::{MemberWalk, Seen};
use crate::classes::{Hit, MemberSide};
use crate::tables::{class_holder, type_leaf, TypeRef};
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use link_shared::written::is_word;
use model::{ClassInfo, FileId, FunctionInfo, Id, ValueBinding};

/// The member of a class around the caller's, and the class that has it.
pub(crate) struct AroundMember {
    pub hit: Hit,
    pub owner: Text,
}

/// The path of the class in a symbol of its member `name`: what stands before the first `.name` that is a whole name, and
/// nothing where there is none.
fn path_before_member<'s>(symbol: &'s str, name: &str) -> &'s str {
    let is_whole = |at: usize| {
        let after = symbol[at + 1..].strip_prefix(name)?;
        (!after.starts_with(|c: char| is_word(c) || c == '$')).then_some(&symbol[..at])
    };
    symbol.match_indices('.').find_map(|(at, _)| is_whole(at)).unwrap_or("")
}

/// A class with the classes above it that the project declares. Their order says nothing.
pub(crate) struct ClassesAbove {
    pub classes: Vec<Id<ClassInfo>>,
    /// Whether the project declares all of them. A class of which only members outside of it are known states no bases, and a
    /// base with the name of an alias may be the alias.
    pub closed: bool,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the narrowest class that holds the line of `at` belongs to a function, and the call at `from` stands outside of
    /// that function: no name reaches the class from there.
    // port: src/core/symbol-linker.ts#functionOwnClassAt@7116f00e9bb1
    pub(crate) fn function_own_class_at(self, at: (FileId, u32), from: (FileId, u32)) -> bool {
        let (model, (file, line)) = (self.run.model(), at);
        let analysis = self.run.analysis(file);
        let holding = analysis.classes.of(model).iter().filter(|class| class.line <= line && class.end_line >= line);
        let span = |class: &ClassInfo| i64::from(class.end_line) - i64::from(class.line);
        let class = holding.reduce(|held, class| if span(class) < span(held) { class } else { held });
        let holder = class.and_then(|class| class_holder(model, analysis, class));
        holder.is_some_and(|holder| from.0 != file || from.1 < holder.line || from.1 > holder.end_line)
    }

    /// Whether the body around a bare call imports its name before it (`using std::swap; swap(a, b);`): the block binds the
    /// name before the class does.
    // port: src/core/symbol-linker.ts#importedInBody@4cba2963bde0
    pub(crate) fn imported_in_body(self, site: Site<'m>) -> Res<bool> {
        let model = self.run.model();
        let names_it = |names: &[model::Str]| matches!(names, [only] if Text::from(*only) == site.name);
        let of_name = self.run.analysis(site.file).imports.of(model).iter().filter(|import| names_it(import.specifiers.of(model)));
        let lines: Vec<u32> = of_name.map(|import| import.line).filter(|line| *line <= site.line).collect();
        if lines.is_empty() {
            return Ok(false);
        }
        let caller = self.enclosing_callable(site.file, site.symbol)?.map(|caller| caller.of(model));
        Ok(caller.is_some_and(|caller| lines.iter().any(|line| *line >= caller.line && *line <= caller.end_line)))
    }

    /// The parts of the class that the project declares, over its files.
    // port: src/core/symbol-linker.ts#partsOfClass@d2d2d7c0faa7
    pub(crate) fn parts_of_class(self, name: Text) -> impl Iterator<Item = Id<ClassInfo>> + use<'r, 'm> {
        self.tables.class_files.of(name).iter().filter_map(move |file| self.class_of(TypeRef { name, file: *file }))
    }

    /// The class and those above it.
    // port: src/core/symbol-linker.ts#classesAbove@eb1b29f91334
    pub(crate) fn classes_above(self, name: Text) -> Res<ClassesAbove> {
        let (run, model) = (self.run, self.run.model());
        let up = self.type_hierarchy()?.ancestors(run, run.texts.get(name));
        let names = up.as_ref().map_or(&[][..], |up| &up.names);
        let (mut classes, mut all_declared) = (Vec::new(), true);
        for name in [name].iter().chain(names) {
            let before = classes.len();
            classes.extend(self.parts_of_class(*name));
            all_declared &= classes[before..].iter().any(|part| part.of(model).extension.is_none());
        }
        let closed = all_declared && up.as_ref().is_some_and(|up| up.closed) && !names.iter().any(|name| self.is_alias_name(*name));
        Ok(ClassesAbove { classes, closed })
    }

    /// Whether a base as it is written is the class of the name, or leads to it through the classes of the project.
    // port: src/core/symbol-linker.ts#leadsToClass@e323fddd3f7b
    pub(crate) fn leads_to_class(self, base: &str, name: &str) -> Res<bool> {
        let (run, base) = (self.run, type_leaf(base));
        if base == name {
            return Ok(true);
        }
        let above = self.type_hierarchy()?.ancestors(run, base);
        Ok(above.is_some_and(|above| run.texts.find(name).is_some_and(|name| above.names.contains(name))))
    }

    /// Whether a bare name in the class `from` reaches the members of `owner`, which a look-up from there found: its own, and
    /// those of a base that no template parameter of the class decides.
    // port: src/core/symbol-linker.ts#reachesBareMembersOf@4694cc6751de
    pub(crate) fn reaches_bare_members_of(self, from: Text, owner: Id<ClassInfo>) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let parts: Vec<Id<ClassInfo>> = self.parts_of_class(from).collect();
        let dependent: Vec<&model::Str> = parts.iter().flat_map(|part| part.of(model).dependent_bases(model).unwrap_or_default().of(model)).collect();
        if dependent.is_empty() || parts.contains(&owner) {
            return Ok(true);
        }
        let name = type_leaf(run.texts.get(run.class_name(owner.of(model))));
        let bases = parts.iter().map(|part| part.of(model)).flat_map(|part| part.extends.iter().chain(part.implements.of(model)));
        for base in bases.filter(|base| !dependent.contains(base)) {
            let written = run.text(*base);
            if !written.is_empty() && self.leads_to_class(written, name)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether what a look-up from the class `from` found for the name is a member that hides the free functions of that name:
    /// no constructor, no function that the body of a member holds, no member of a base that a bare name does not look in
    /// or of a class that only shares its name with one, and none that the class befriends.
    // port: src/core/symbol-linker.ts#hidesFunctions@ddce324be4b6
    pub(crate) fn hides_functions(self, from: TypeRef, hit: Option<Hit>, name: Text) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let Some(hit) = hit else { return Ok(false) };
        let path = texts.find(path_before_member(texts.get(hit.symbol), texts.get(name)));
        let Some(owner) = path.and_then(|path| self.class_of(TypeRef { name: path, file: hit.file })) else {
            return Ok(!path.is_some_and(|path| self.tables.symbols.get(hit.file, path).is_some()));
        };
        let class = owner.of(model);
        // The constructor of the class, or of a base in the list of what a constructor sets, that is read as a method.
        if run.states(run.language_of(hit.file), |stated| stated.constructors_bear_class_name) {
            let bases = class.extends.iter().chain(class.implements.of(model)).map(|base| run.text(*base));
            let mut types = [texts.get(run.class_name(class))].into_iter().chain(bases).filter(|of| !of.is_empty());
            if types.any(|of| type_leaf(of) == texts.get(name)) {
                return Ok(false);
            }
        }
        let is_friend = |method: &FunctionInfo| method.friend(model).is_some() && Text::from(method.name) == name && method.line == hit.line;
        if !self.reaches_bare_members_of(from.name, owner)? || class.methods.of(model).iter().any(is_friend) {
            return Ok(false);
        }
        Ok(!self.only_namesake(from, owner, hit.file)?)
    }

    /// The member that takes no object and hides the free functions of the name from a class nested in the one that declares it
    /// (`Car::Inner` calling `shift(3)` beside a static `Car::shift`). The innermost class around `from` that has the name
    /// decides: one that takes an object says nothing.
    // port: src/core/symbol-linker.ts#staticMemberAround@95013a15a4fd
    pub(crate) fn static_member_around(self, from: TypeRef, name: Text) -> Res<Option<AroundMember>> {
        let (texts, model) = (&self.run.texts, self.run.model());
        let path = texts.get(from.name);
        let mut end = path.rfind("::").unwrap_or(0);
        while end > 0 {
            let around = TypeRef { name: texts.keep(&path[..end]), file: from.file };
            // The next one starts before this one, and may share a colon with it.
            end = path[..end + 1].rfind("::").unwrap_or(0);
            let Some(hit) = self.instance_member(around, name, None)? else { continue };
            let owner = texts.keep(before_last_point(texts.get(hit.symbol)));
            let class = self.class_info(TypeRef { name: owner, file: hit.file });
            let methods = class.map_or(&[][..], |class| class.methods.of(model));
            let method = methods.iter().find(|method| Text::from(method.name) == name && method.line == hit.line);
            let is_free = method.is_some_and(|method| {
                let paired = method.paired_with(model).and_then(|pair| pair.of(model).object_binding);
                [method.object_binding(model), paired].contains(&Some(ValueBinding::Any))
            });
            return Ok((is_free && self.hides_functions(around, Some(hit), name)?).then_some(AroundMember { hit, owner }));
        }
        Ok(None)
    }

    /// The member of a base that a bare call in the class reaches past the class's own overloads, none of which takes as many
    /// arguments (`using Lorry::load;` beside `load(int, int)`, and a call `load(1)`). None where one of its own may.
    // port: src/core/symbol-linker.ts#inheritedOverload@13b7285472ab
    pub(crate) fn inherited_overload(self, site: Site<'m>, class: Text, name: Text) -> Res<Option<Hit>> {
        let (texts, model) = (&self.run.texts, self.run.model());
        let Some(count) = self.counted_arguments(Some(site.file), site.call) else { return Ok(None) };
        let takes_none = |owner: Text| !self.parts_of_class(owner).any(|part| may_take_count(model, part.of(model), name, count));
        if !takes_none(class) {
            return Ok(None);
        }
        let cannot = |_: FileId, symbol: Text| Ok(texts.find(before_last_point(texts.get(symbol))).is_none_or(takes_none));
        let from = TypeRef { name: class, file: site.file };
        let asked = MemberWalk { through_implements: true, unusable: Some(&cannot), ..MemberWalk::of(name, None, MemberSide::Instance, false) };
        let hit = self.method_along_ancestors(from, asked, &mut Seen::default())?;
        let is_own = |hit: &Hit| texts.get(hit.symbol).strip_prefix(texts.get(class)).is_some_and(|member| member.starts_with('.'));
        let hit = hit.filter(|hit| !is_own(hit));
        Ok(if self.hides_functions(from, hit, name)? { hit } else { None })
    }

    /// Every class of the file that declares a method of the name.
    // port: src/core/symbol-linker.ts#holdersOf@7d26db5c1d01
    pub(crate) fn holders_of(self, file: FileId, name: Text) -> &'r MemberHolders {
        let caches = &self.caches.rules.owners;
        let by_name = caches.member_holders.of(self.run, file, || {
            let mut by_name: NumberMap<Text, MemberHolders> = NumberMap::default();
            let classes = self.run.analysis(file).classes;
            for (id, class) in classes.ids().zip(classes.of(self.run.model())) {
                for method in class.methods.of(self.run.model()) {
                    let holders = by_name.entry(method.name.into()).or_default();
                    if holders.classes.last() != Some(&id) {
                        holders.classes.push(id);
                    }
                }
            }
            by_name
        });
        by_name.get(&name).unwrap_or(&caches.no_member_holders)
    }
}
