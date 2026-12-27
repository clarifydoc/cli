//! `Club.table`: the member of the class that the head of a call names.

use super::candidates::{Asked, Named};
use crate::basics::names::after_last;
use crate::classes::declaration::is_constructor;
use crate::classes::{Hit, MemberSide};
use crate::imports::Imports;
use crate::lookup::constants::lexical_path_of;
use crate::lookup::pick::Keep;
use crate::tables::{class_key, is_design_format, Point, TwinSide, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Link, Res, Site, SymbolDef};
use link_api::Text;
use link_shared::common_prefix_length;
use model::{said, ClassInfo, Confidence, FileId, Id, SymbolLinkStrategy};

/// How far up the bases of a facade the holders of its token are looked for.
const MOST_FACADE_BASES: usize = 4;

/// The key of a member of the class level and that of any other. A key that no table has is `None`.
type MemberKeys = [Option<Text>; 2];

impl<'r, 'm> Cx<'r, 'm> {
    /// The class of the file that a path of three names or more writes right before its member (`kits.Warmup.plan`): one that
    /// the module in front exports, or one that the class in front of it nests and does not bind to a value.
    // port: src/core/symbol-linker.ts#classWrittenBeforeMember@62d621b471d6
    pub(crate) fn class_written_before_member(self, imports: &Imports, file: FileId, parts: &[Text]) -> Res<Option<Text>> {
        let (texts, model) = (&self.run.texts, self.run.model());
        let [before @ .., name, _] = parts else { return Ok(None) };
        let path = before.iter().map(|part| texts.get(*part)).collect::<Vec<_>>().join(".");
        if self.binds_whole_module(imports, texts.keep(&path), file) {
            // `kits.Warmup().plan()`: the object that it builds has the members of the class too.
            let written = texts.get(*name);
            let exported = self.exported_class_name(file, texts.keep(written.strip_suffix("()").unwrap_or(written)))?;
            return Ok(Some(exported).filter(|class| self.tables.class_at.has(file, *class)));
        }
        let class_named = |name: &Text| self.class_info(TypeRef { name: *name, file });
        let (Some(class), Some(outer)) = (class_named(name), before.last().and_then(class_named)) else { return Ok(None) };
        let nests = !std::ptr::eq(outer, class) && outer.line <= class.line && class.end_line <= outer.end_line;
        let binds = || outer.bound_members(model).is_some_and(|members| members.of(model).iter().any(|member| Text::from(member.name) == *name));
        Ok((nests && !binds()).then_some(*name))
    }

    /// The member of the class that the parts name. `path_call`: the class has to be in the scope of the call. `nested_miss` is set where the path names a nested class that lacks the member. `pinned`: only these files count.
    // port: src/core/symbol-linker.ts#classNameMember@1cba50dce786
    pub(crate) fn class_name_member(
        self,
        site: Site<'m>,
        parts: &[Text],
        path_call: bool,
        nested_miss: Option<&mut bool>,
        pinned: Option<&[FileId]>,
        head_cut: bool,
    ) -> Res<Option<Link>> {
        // A path from the outermost scope names the same class; that it is one only the look-up by scopes minds.
        let head = self.run.texts.get(parts[0]);
        let written = head.strip_prefix("::").map_or(parts[0], |name| self.run.texts.keep(name));
        let asked = Asked { site, parts, written, path_call, pinned, head_cut };
        let Some(named) = self.files_of_named_class(asked)? else { return Ok(None) };
        let (eligible, own_type) = self.eligible_files(asked, &named)?;

        if let Some(link) = self.nested_construction_of(asked, &named, &eligible)? {
            return Ok(Some(link));
        }
        let keys = self.member_keys(named.class, named.method);
        for file in &eligible {
            if let Some((def, confidence)) = self.declared_member(asked, &named, keys, (*file, &eligible))? {
                return self.make_link(site, (*file, def.name, def.line), confidence, SymbolLinkStrategy::ClassName).map(Some);
            }
        }
        // The look-up along the bases finds a class by its bare name, which namesakes share: never for a nested one.
        if named.nested.is_empty() && !self.run.texts.get(named.method).contains('.') {
            if let Some(link) = self.inherited_member(asked, &named, &eligible, own_type)? {
                return Ok(Some(link));
            }
        }
        if self.is_constructor_call(Some(self.run.language_of(site.file)), named.method)? {
            if let Some(link) = self.construction_of_class(asked, &named, &eligible)? {
                return Ok(Some(link));
            }
        }
        // A nested type with bases may have the member there: the other rules go on.
        if let Some(missed) = nested_miss.filter(|_| !named.nested.is_empty() && !named.nested.iter().any(|(_, lines)| lines.has_bases)) {
            *missed = true;
        }
        Ok(None)
    }

    /// `Junior.Kit()`: the class that `Junior`, or its nearest base, nests or binds under the name.
    fn nested_construction_of(self, asked: Asked<'_, 'm>, named: &Named, eligible: &[FileId]) -> Res<Option<Link>> {
        if !named.nested.is_empty() || named.by_path || !self.nested_class_names().contains(named.method) {
            return Ok(None);
        }
        let Site { file, line, .. } = asked.site;
        let holder = eligible.iter().copied().find(|file| self.tables.class_at.has(*file, named.class));
        let Some(holder) = holder.filter(|holder| !self.twins(*holder).held_away_from(self.run, named.class, (file, line))) else { return Ok(None) };
        let Some(member) = self.nested_class_member(TypeRef { name: named.class, file: holder }, named.method, false)? else { return Ok(None) };
        self.nested_construction(asked.site, member, None, Confidence::Inferred, SymbolLinkStrategy::ClassName).map(Some)
    }

    /// The key of the one of two classes of the name in the file that the scopes of the caller reach. The scopes have settled a
    /// path before.
    fn twin_of_head(self, asked: Asked<'_, 'm>, named: &Named, file: FileId, side: TwinSide) -> Res<Option<Text>> {
        if named.by_path {
            return Ok(None);
        }
        self.lexical_twin_key((asked.site.file, asked.site.line), asked.parts[0], TypeRef { name: named.class, file }, side)
    }

    /// What a table can have the member of the class under. A call on the class itself reaches the method of its class level
    /// first, where the language tells them apart.
    fn member_keys(self, class: Text, method: Text) -> MemberKeys {
        [self.class_level_key(class, method), self.member_name(class, method)]
    }

    /// The member that the class has in the file, one of those that are eligible, and how sure it is. `keys`: those of the class
    /// that is named.
    fn declared_member(
        self,
        asked: Asked<'_, 'm>,
        named: &Named,
        keys: MemberKeys,
        (file, eligible): (FileId, &[FileId]),
    ) -> Res<Option<(SymbolDef, Confidence)>> {
        let under = |keys: MemberKeys| keys.into_iter().flatten().find_map(|key| self.tables.symbols.get(file, key)).copied();
        let twin = self.twin_of_head(asked, named, file, TwinSide::Object)?;
        let mut def = under(twin.map_or(keys, |twin| self.member_keys(twin, named.method)));
        if def.is_none() {
            def = match twin {
                Some(twin) => self.nested_in_twin(TypeRef { name: twin, file }, named.method),
                None => self.bare_member(asked, named, file)?,
            };
        }
        if let Some(lines) = named.lines_in(file) {
            // The plain key keeps the members of the last of two nested namesakes.
            if !def.is_some_and(|def| lines.hold(def.line)) {
                let twin = self.run.texts.keep(&format!("{}@L{}", self.run.texts.get(named.class), lines.line));
                def = under(self.member_keys(twin, named.method)).or(def).filter(|def| lines.hold(def.line));
            }
        }
        // A module that several files declare: the nearest, and where two are as near, a guess that says so.
        Ok(def.map(|def| (def, if self.is_tied(asked, keys, file, eligible) { Confidence::Ambiguous } else { Confidence::Inferred })))
    }

    fn is_tied(self, asked: Asked<'_, 'm>, [_, member]: MemberKeys, file: FileId, eligible: &[FileId]) -> bool {
        let (run, near) = (self.run, asked.site.file);
        if eligible.len() < 2 || !run.states(run.language_of(near), |stated| stated.modules_as_receivers) {
            return false;
        }
        let shared = |file: FileId| common_prefix_length(run.path(file), run.path(near));
        let Some(member) = member else { return false };
        eligible.iter().any(|other| *other != file && shared(*other) == shared(file) && self.tables.symbols.get(*other, member).is_some())
    }

    /// A name that the file lists bare: a member where it stands in the body of the class and belongs to no class nested there.
    /// Of a class that two owners nest, it is the one of the owner that the call writes.
    fn bare_member(self, asked: Asked<'_, 'm>, named: &Named, file: FileId) -> Res<Option<SymbolDef>> {
        let run = self.run;
        let Some(bare) = self.tables.symbols.get(file, named.method).copied() else { return Ok(None) };
        let class = self.class_info(TypeRef { name: named.class, file });
        let is_member = |class: &ClassInfo| {
            let own = run.class_name(class);
            class.line <= bare.line && bare.line <= class.end_line && self.member_class_of(file, &bare).unwrap_or(own) == own
        };
        let at = (asked.site.file, Some(asked.site.line));
        let twin = self.twin_as_written(at, asked.parts, TypeRef { name: bare.name, file }, TwinSide::Class, None)?;
        let written = twin.map(|twin| class_key(run, &run.analysis(file).classes.of(run.model())[twin as usize]));
        let written = written.and_then(|key| self.tables.symbols.get(file, key)).copied();
        Ok(written.or_else(|| class.is_some_and(is_member).then_some(bare)))
    }

    /// A class that the twin itself nests (`Mid.Entry`, where two objects each hold a `Mid`).
    fn nested_in_twin(self, twin: TypeRef, name: Text) -> Option<SymbolDef> {
        let (run, twins) = (self.run, self.twins(twin.file));
        let classes = run.analysis(twin.file).classes;
        let owner = classes.place_of(*self.tables.class_at.get(twin.file, twin.name)?)?;
        let inner = &classes.of(run.model())[twins.nested_in(run, owner, name)? as usize];
        self.tables.symbols.get(twin.file, twins.class_key_in(run, inner)).copied()
    }

    /// A member of the class level that the class takes from its base (`Match.find()` on `class Match extends Model`), from a
    /// module that it extends, from what it is a facade of, or from an extension that adds it.
    fn inherited_member(self, asked: Asked<'_, 'm>, named: &Named, eligible: &[FileId], own_type: bool) -> Res<Option<Link>> {
        let (class, method, near) = (named.class, named.method, asked.site.file);
        let has_class = |file: &FileId| self.tables.class_at.has(*file, class);
        // A stub that only adds to a class of another file comes after the file that declares it.
        let declared = self.declaration_candidates(&self.tables.class_at, class, eligible, Keep::PartsLast).into_iter().find(has_class);
        let Some(file) = declared else { return Ok(None) };
        match self.find_method_in_class(class, file, method, own_type.then_some(near), MemberSide::Class, false)? {
            Some(hit) => {
                let own = self.is_member_of(hit.symbol, class);
                // The part of the class that a test adds is no more this caller's here than among the candidates.
                let strays = own && named.by_name_alone(asked);
                if !strays || !self.without_stray_tests(near, asked.site.line, asked.written, class, vec![hit.file])?.is_empty() {
                    let link = self.make_link(asked.site, hit, Confidence::Inferred, SymbolLinkStrategy::Inheritance)?;
                    return Ok(Some(if own { link } else { link.through(TypeRef { name: class, file }) }));
                }
            }
            None => {
                if let Some(link) = self.static_proxy_link(asked.site, TypeRef { name: class, file }, method)? {
                    return Ok(Some(link));
                }
            }
        }
        let first = eligible.iter().copied().find(has_class);
        let Some(added) = self.extension_method_for(near, class, first, method, false)? else { return Ok(None) };
        self.make_link(asked.site, added, Confidence::Inferred, SymbolLinkStrategy::ClassName).map(Some)
    }

    /// `Club.new`: the constructor, or the class where it writes none.
    fn construction_of_class(self, asked: Asked<'_, 'm>, named: &Named, eligible: &[FileId]) -> Res<Option<Link>> {
        let (run, Site { file: near, .. }) = (self.run, asked.site);
        let class = named.class;
        let own_part = match eligible.first() {
            Some(first) => self.constructed_own_part(near, TypeRef { name: class, file: *first })?,
            None => None,
        };
        let files = if own_part.is_some() { &[near][..] } else { eligible };
        for file in files.iter().copied() {
            let key = match own_part {
                Some(own) => own,
                None => self.twin_of_head(asked, named, file, TwinSide::Class)?.unwrap_or(class),
            };
            let Some(id) = self.tables.class_at.get(file, key).filter(|_| !is_design_format(run, run.language_of(file))) else { continue };
            let declared = id.of(run.model());
            let stated = constructor_of(self, declared);
            let link = |target: Hit| self.make_link(asked.site, target, Confidence::Inferred, SymbolLinkStrategy::Constructor).map(Some);
            if stated.is_none() {
                if let Some(opened) = self.reopened_declarations(file, *id)? {
                    let Some((name, line)) = opened.into_iter().find_map(|class| constructor_of(self, class)) else { continue };
                    return link(Hit { file, symbol: run.texts.member(class, name), line });
                }
            }
            let def = match stated {
                Some((name, _)) => self.member_symbol(TypeRef { name: key, file }, name)?,
                None => None,
            };
            return link(def.map_or(Hit { file, symbol: class, line: declared.line }, |def| Hit::of(file, def)));
        }
        Ok(None)
    }

    /// The class that the caller's own file declares at the constant path of the chosen one, with a constructor of its own:
    /// what the file constructs under the name is that, not the same class in a script beside it.
    // port: src/core/symbol-linker.ts#constructedOwnPart@33ff2fee9f55
    fn constructed_own_part(self, file: FileId, chosen: TypeRef) -> Res<Option<Text>> {
        let run = self.run;
        let Some(path_of) = lexical_path_of(run, run.language_of(file))?.filter(|_| chosen.file != file) else { return Ok(None) };
        let Some(path) = self.constant_path_at(path_of, chosen) else { return Ok(None) };
        let classes = run.analysis(file).classes.of(run.model());
        let own = classes.iter().find(|class| constructor_of(self, class).is_some() && path_of(class, classes, run) == path);
        Ok(own.map(|class| self.twins(file).class_key_in(run, class)))
    }

    /// Where the class is one of the language itself that the file only adds to, the declarations there that open it. None for
    /// every other: one at another constant path, or with a base, is the project's own.
    // port: src/core/symbol-linker.ts#reopenedDeclarations@148390303dfc
    fn reopened_declarations(self, file: FileId, class: Id<ClassInfo>) -> Res<Option<Vec<&'m ClassInfo>>> {
        let (run, model) = (self.run, self.run.model());
        let (language, classes) = (run.language_of(file), run.analysis(file).classes.of(model));
        let declared = class.of(model);
        let name = run.class_name(declared);
        let opens = run.facts_for(language).and_then(|facts| facts.reopenable_classes);
        if !opens.is_some_and(|names| run.texts.in_model(name).is_some_and(|name| names.has(model, name))) {
            return Ok(None);
        }
        let path_of = lexical_path_of(run, language)?;
        let is_top = |class: &ClassInfo| path_of.is_none_or(|path_of| path_of(class, classes, run) == run.texts.get(name));
        let here: Vec<&ClassInfo> = classes.iter().filter(|class| run.class_name(class) == name && is_top(class)).collect();
        let opened = here.iter().any(|one| std::ptr::eq(*one, declared)) && !here.iter().any(|class| said(class.extends).is_some());
        Ok(opened.then_some(here))
    }

    /// A static call on a class that hands it to an object of the container: the member of what is bound to its token, or of its
    /// type. A token that nothing binds, or that stays open, links nowhere.
    // port: src/core/symbol-linker.ts#staticProxyLink@178b7213e74c
    fn static_proxy_link(self, site: Site<'m>, proxy: TypeRef, method: Text) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let Some(class) = self.class_info(proxy) else { return Ok(None) };
        let Some(stated) = class.static_proxy_of(model).map(|stated| stated.of(model)) else { return Ok(None) };
        let (token, of_type) = match said(stated.constant) {
            Some(constant) => match self.facade_constant(class, constant.into()) {
                Some(token) => (Some(token), None),
                None => return Ok(None),
            },
            None => (said(stated.token).map(Text::from), said(stated.r#type).map(Text::from)),
        };
        let point = if let Some(token) = token {
            if !self.tables.bindings.contains(token) {
                return Ok(None);
            }
            Point { qualifier: Some(token), ..Point::of_type(Text::EMPTY, None, Text::EMPTY, Text::EMPTY) }
        } else if let Some(name) = of_type {
            let declared = self.locate_class(name, proxy.file, project_of(run, proxy.file))?;
            let Some(file) = declared.filter(|file| *file != proxy.file) else { return Ok(None) };
            Point::of_type(name, Some(file), Text::EMPTY, Text::EMPTY)
        } else {
            return Ok(None);
        };
        Ok(self.link_through_point(site, point, method, None)?.filter(|link| link.target_file != proxy.file))
    }

    /// The one value that the constant has in the traits that the facade uses and in the bases above it.
    fn facade_constant(self, facade: &ClassInfo, constant: Text) -> Option<Text> {
        let (run, model) = (self.run, self.run.model());
        let declared = |name: Text| {
            let files = self.tables.class_name_index.get(name).into_iter().flatten();
            files.filter_map(move |file| self.class_info(TypeRef { name, file: *file }))
        };
        let mut holders: Vec<Text> = facade.mixins(model).map_or(&[][..], |mixins| mixins.of(model)).iter().map(|mixin| mixin.name.into()).collect();
        let mut up = said(facade.extends);
        for _ in 0..MOST_FACADE_BASES {
            let Some(written) = up else { break };
            let written = run.text(written);
            let name = run.texts.keep(after_last(written, "\\"));
            holders.push(name);
            up = declared(name).find_map(|class| said(class.extends));
        }
        let mut values = holders.into_iter().flat_map(declared).filter_map(|class| self.own_value(class.field_values(model), constant)?.said());
        let first = values.next()?;
        values.all(|value| value == first).then_some(first)
    }
}

/// The name and the line of the first constructor that the class writes.
fn constructor_of(cx: Cx, class: &ClassInfo) -> Option<(Text, u32)> {
    let methods = class.methods.of(cx.run.model());
    methods.iter().find(|method| is_constructor(cx.run, method, class)).map(|method| (method.name.into(), method.line))
}

#[cfg(test)]
mod tests {

    use crate::tests::{class, classes, fields, import, imports, with_run, Given};

    #[test]
    fn the_class_right_before_the_member_is_one_that_the_path_leads_to() {
        let nested = class("Warmup", [3, 6], &[], "");
        let kits = classes(&[class("Kits", [1, 20], &[], ""), nested.clone(), class("Beside", [30, 40], &[], "")]);
        let binds = classes(&[class("Kits", [1, 20], &[], r#""boundMembers":[{"name":"Warmup"}]"#), nested]);
        let of = |holds: &str, imported: &str, path: &str| {
            let here = imports(&[import("kits", imported)]);
            with_run(Given { files: &[("a.go", &here), ("kits.go", holds)], ..Given::default() }, |cx| {
                let own = cx.run.imports_of(cx.file_of("a.go"));
                let parts = cx.dotted_parts(cx.name(path));
                cx.class_written_before_member(&own.into(), cx.file_of("kits.go"), &parts).unwrap().map(|class| cx.run.texts.get(class).to_owned())
            })
        };
        let some = |class: &str| Some(class.to_owned());
        let module = r#""specifiers":["kits"],"isNamespace":true"#;
        assert_eq!(of(&kits, "", "Kits.Warmup.plan"), some("Warmup"));
        assert_eq!([of(&kits, "", "Kits.Beside.plan"), of(&kits, "", "Kits.Kits.plan"), of(&kits, "", "Kits.Cooldown.plan")], [None, None, None]);
        assert_eq!(of(&binds, "", "Kits.Warmup.plan"), None, "the name is a value there");
        assert_eq!(of(&kits, module, "kits.Beside.plan"), some("Beside"));
        assert_eq!(of(&kits, module, "kits.Beside().plan"), some("Beside"), "the object that it builds");
        assert_eq!(of(&kits, module, "kits.Cooldown.plan"), None);
        let renames = fields(&[&kits, r#""exports":[{"name":"Outer","kind":"re-export","line":1,"sourceName":"Beside"}]"#]);
        assert_eq!(of(&renames, module, "kits.Outer.plan"), some("Beside"), "exported under another name");
    }
}
