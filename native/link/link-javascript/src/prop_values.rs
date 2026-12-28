//! The names that the users of a component bind its props to (`<Picker kind="player" />`), and the constants that a name of
//! another module stands for (`:kind="Kind.Club"`).

use crate::components::{auto_imported_components, global_component_files, project_of, tag_key};
use link_api::{NotAnswered, NumberMap, ResolveTarget, Run, Site, Text};
use model::{Dict, FileId, PropBindingOrigin, Str};
use std::rc::Rc;

/// How many levels up a prop is followed that a user hands on from its own.
const MAX_HANDED_ON: u32 = 4;

/// How many modules a constant is followed through.
const MAX_MODULES: u32 = 3;

/// A prop of a component.
type Prop = (FileId, Text);

/// What a user binds a prop to.
#[derive(Clone, Copy, Debug)]
enum Bound {
    Literal(Text),
    Constant(Str),
    /// A prop of the user's own, which it hands on.
    Prop(Text),
}

#[derive(Clone, Copy, Debug)]
struct Binding {
    /// The user, and the line of the tag.
    at: Site,
    to: Bound,
}

/// The names that a prop is bound to, each with the places that bind it (`PropLiterals`).
#[derive(Debug, Default)]
pub struct PropLiterals {
    /// In the order in which they are found.
    pub names: Vec<(Text, Vec<Site>)>,
    /// A user binds it to a value that is no name (`:kind="row.kind"`, a parameter of the route), or one above the levels that are
    /// followed. That can be any name, so a choice made by the names must not leave out the others.
    pub incomplete: bool,
}

/// What all users of all components bind.
#[derive(Default)]
struct Bindings {
    bound: NumberMap<Prop, Vec<Binding>>,
    /// The props that some user binds to a value that is no name.
    unread: NumberMap<Prop, ()>,
}

/// The names that the users of the component `child` bind its prop to. A user that hands on a prop of its own hands on what its own
/// users bind; the place is then the tag of the child.
// port: src/extractors/plugins/javascript/vuex.ts#propLiterals@de5bda06db4f
pub fn prop_literals(run: &Run, resolve: ResolveTarget, child: FileId, prop: Text) -> Result<PropLiterals, NotAnswered> {
    let bindings: Rc<Result<Bindings, NotAnswered>> = run.memo(|| bindings_of(run, resolve));
    let bindings = bindings.as_ref().as_ref().map_err(Clone::clone)?;
    let mut found = PropLiterals::default();
    Walk { run, resolve, bindings, seen: Vec::new() }.follow((child, prop), 0, None, &mut found)?;
    Ok(found)
}

fn bindings_of(run: &Run, resolve: ResolveTarget) -> Result<Bindings, NotAnswered> {
    let model = run.model();
    let globals = global_component_files(run, resolve)?;
    let auto_imported = auto_imported_components(run);
    let mut bindings = Bindings::default();
    for user in run.files() {
        let file = user.file_path;
        let bound = user.prop_bindings(model).unwrap_or_default().of(model);
        let unread = user.unread_prop_bindings.unwrap_or_default().of(model);
        if bound.is_empty() && unread.is_empty() {
            continue;
        }
        // The last import of a tag counts, before what the app registers and what Nuxt finds. The path of those is read like the
        // source of an import.
        let used = user.sub_components.of(model).iter().rev();
        let imported: Vec<(String, &str)> = used
            .filter(|component| component.global.is_none())
            .filter_map(|component| Some((tag_key(run.text(component.name)), run.text(component.import_source.filter(|source| *source != Str::EMPTY)?))))
            .collect();
        let auto_imported = auto_imported.get(&project_of(user.project_id));
        let child_of = |component: Str| {
            let tag = tag_key(run.text(component));
            let source = imported.iter().find(|(name, _)| *name == tag).map(|(_, source)| *source).or_else(|| {
                let tag = run.texts.find(&tag)?;
                let file = globals.file(tag).or_else(|| auto_imported?.file(tag))?;
                Some(run.path(file))
            });
            source.map_or(Ok(None), |source| resolve(source, file))
        };
        for binding in bound {
            let Some(child) = child_of(binding.component)? else { continue };
            let prop = (child, binding.prop.into());
            let to = match binding.origin {
                PropBindingOrigin::Literal(literal) => Bound::Literal(literal.of(model).value.into()),
                PropBindingOrigin::Constant(constant) => Bound::Constant(constant.of(model).r#ref),
                PropBindingOrigin::Prop(handed) => Bound::Prop(handed.of(model).name.into()),
                _ => {
                    bindings.unread.insert(prop, ());
                    continue;
                }
            };
            bindings.bound.entry(prop).or_default().push(Binding { at: Site { file, line: binding.line }, to });
        }
        for binding in unread {
            if let Some(child) = child_of(binding.component)? {
                bindings.unread.insert((child, binding.prop.into()), ());
            }
        }
    }
    Ok(bindings)
}

/// One question about a prop.
struct Walk<'q, 'm> {
    run: &'q Run<'m>,
    resolve: ResolveTarget<'q>,
    bindings: &'q Bindings,
    seen: Vec<Prop>,
}

impl Walk<'_, '_> {
    /// `tag` is the place that binds the prop which was asked for first.
    fn follow(&mut self, prop: Prop, depth: u32, tag: Option<Site>, found: &mut PropLiterals) -> Result<(), NotAnswered> {
        if self.seen.contains(&prop) {
            return Ok(());
        }
        if depth > MAX_HANDED_ON {
            found.incomplete = true;
            return Ok(());
        }
        self.seen.push(prop);
        found.incomplete |= self.bindings.unread.contains_key(&prop);
        for Binding { at, to } in self.bindings.bound.get(&prop).map_or(&[][..], Vec::as_slice) {
            let place = tag.unwrap_or(*at);
            let name = match to {
                Bound::Prop(handed) => {
                    self.follow((at.file, *handed), depth + 1, Some(place), found)?;
                    continue;
                }
                Bound::Literal(name) => Some(*name),
                Bound::Constant(written) => constant_value(self.run, self.resolve, at.file, self.run.text(*written))?,
            };
            let Some(name) = name else {
                found.incomplete = true;
                continue;
            };
            match found.names.iter_mut().find(|(known, _)| *known == name) {
                Some((_, places)) if places.contains(&place) => {}
                Some((_, places)) => places.push(place),
                None => found.names.push((name, vec![place])),
            }
        }
        Ok(())
    }
}

/// The text that a name of a module stands for (`Kind.Club`): a constant of the file itself, or of the module that the first part of
/// the name is imported from, through what that hands on. None for a name that is no plain constant of the project.
// port: src/extractors/plugins/javascript/vuex.ts#constantValue@bd355872ea5f
pub fn constant_value(run: &Run, resolve: ResolveTarget, file: FileId, written: &str) -> Result<Option<Text>, NotAnswered> {
    let model = run.model();
    if let Some(own) = own_constant(run, file, written) {
        return Ok(Some(own));
    }
    let (head, rest) = written.split_once('.').unwrap_or((written, ""));
    let Some(name) = run.texts.find(head) else { return Ok(None) };
    let binds = |import: &&model::ImportInfo| !import.is_type && import.executes(model).is_none() && run.specifiers(import).has(name);
    let Some(import) = run.imports_of(file).iter().find(binds) else { return Ok(None) };
    let Some(module) = resolve(run.text(import.source), file)? else { return Ok(None) };
    if import.is_namespace {
        return if rest.is_empty() { Ok(None) } else { declared_constant(run, resolve, module, rest, 1) };
    }
    let exported = own_value(run, import.aliases(model), head).map_or(if import.is_default { "default" } else { head }, |own| run.text(own));
    let key = if rest.is_empty() { exported.to_owned() } else { [exported, ".", rest].concat() };
    declared_constant(run, resolve, module, &key, 1)
}

/// The constant of the module itself, or else the first one behind its re-exports.
// port: src/extractors/plugins/javascript/vuex.ts#declaredConstant@76148bac7149
fn declared_constant(run: &Run, resolve: ResolveTarget, file: FileId, key: &str, depth: u32) -> Result<Option<Text>, NotAnswered> {
    if let Some(own) = own_constant(run, file, key) {
        return Ok(Some(own));
    }
    if depth > MAX_MODULES {
        return Ok(None);
    }
    let (head, rest) = key.split_at(key.find('.').unwrap_or(key.len()));
    for export in run.analysis(file).exports.of(run.model()) {
        let (name, everything) = (run.text(export.name), run.text(export.name) == "*");
        let Some(source) = export.source.filter(|source| *source != Str::EMPTY && (name == head || everything)) else { continue };
        let Some(module) = resolve(run.text(source), file)? else { continue };
        let inner = [export.source_name.map_or(head, |own| run.text(own)), rest].concat();
        let found = declared_constant(run, resolve, module, if everything { key } else { &inner }, depth + 1)?;
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}

/// The plain string constant of the file under the name, a member of an object by its path.
fn own_constant(run: &Run, file: FileId, name: &str) -> Option<Text> {
    own_value(run, run.analysis(file).string_constants(run.model()), name).map(Text::from)
}

fn own_value(run: &Run, of: Option<Dict<Str>>, key: &str) -> Option<Str> {
    of?.get(run.model(), run.texts.in_model(run.texts.find(key)?)?).copied()
}
