use super::pages::{ends_with_path, is_script, path_within, Imported};
use crate::prop_values::at_key;
use link_api::{NotAnswered, NumberSet, NumberTable, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::after_last;
use model::{said, Confidence, FileAnalysis, FileId, InteractiveElementInfo, ScopeRegistration, ScopeRegistrationKind, Str};
use std::rc::Rc;

/// The links of `scoped-handler`: from an element of a page to the member of the component that its markup says it sits in
/// (`<div x-data="clubForm"><button @click="save()">`). The `save` of another component is none.
// port: src/extractors/plugins/javascript/scoped-handlers.ts#ScopedHandlerResolver.resolve@334e53e4c1a1
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    Ok(ScopedHandlers::of(cx)?.links.clone())
}

/// The links of the elements that sit in a component.
#[derive(Default)]
pub struct ScopedHandlers {
    links: Vec<DispatchLink>,
    /// These elements, by their file and number in it. The search by name leaves them alone.
    pub handled: NumberSet<(FileId, u32)>,
}

/// Whether the element runs something when the user does something with it.
pub fn has_handler(run: &link_api::Run, element: &InteractiveElementInfo) -> bool {
    said(element.handler).is_some() && run.text(element.event).starts_with("on")
}

/// A function or method, with the place of its script among the scripts.
#[derive(Clone, Copy)]
struct Entry {
    at: Spot,
    script: usize,
}

/// The members of the scripts, each list in the order of the scripts.
#[derive(Default)]
struct Members {
    /// By class and name.
    methods: NumberTable<(Text, Text), Vec<Entry>>,
    functions: NumberTable<Text, Vec<Entry>>,
}

struct Components<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    /// What the scripts register as a component, by its name.
    registered: NumberTable<Str, Vec<(FileId, &'m ScopeRegistration)>>,
    imported: Imported<'c, 'r, 'm>,
    members: Members,
}

impl ScopedHandlers {
    /// They are made once for all resolvers that see the same files.
    // port: src/extractors/plugins/javascript/scoped-handlers.ts#resolveScoped@c7f7940c18ef
    // port: src/extractors/plugins/javascript/scoped-handlers.ts#handledScopedElements@3ae101ec8cd2
    pub fn of(cx: &DispatchCx) -> Result<Rc<Self>, NotAnswered> {
        cx.seen.once(|| ScopedHandlers::found(cx))
    }

    // port: src/extractors/plugins/javascript/scoped-handlers.ts#buildScoped@4c96b3a6194c
    fn found(cx: &DispatchCx) -> Result<Self, NotAnswered> {
        let (run, model) = (cx.run, cx.run.model());
        let mut found = ScopedHandlers::default();
        let has_handlers = |page: &&FileAnalysis| page.interactive_elements.of(model).iter().any(|element| has_handler(run, element));
        let pages: Vec<&FileAnalysis> = cx.files().filter(|file| !is_script(file.language)).filter(has_handlers).collect();
        if pages.is_empty() {
            return Ok(found);
        }
        let registrations = || {
            let of_file = |script: &FileAnalysis| script.scope_registrations(model).unwrap_or_default().of(model);
            cx.files()
                .filter(|file| is_script(file.language))
                .flat_map(move |script| of_file(script).iter().map(|registration| (script.file_path, registration)))
        };
        let templates: Vec<&ScopeRegistration> = registrations().map(|(_, held)| held).filter(|held| held.kind == ScopeRegistrationKind::Template).collect();
        let states_scope = |page: &&FileAnalysis| page.interactive_elements.of(model).iter().any(|element| said(element.component_scope).is_some());
        if templates.is_empty() && !pages.iter().any(states_scope) {
            return Ok(found);
        }
        let mut registered = NumberTable::default();
        registrations().filter(|(_, held)| held.kind == ScopeRegistrationKind::Component).for_each(|(file, held)| registered.push(held.name, (file, held)));
        let components = Components { cx, registered, imported: Imported::of(cx)?, members: Members::of(cx) };
        let templates: Vec<(&str, Option<Str>)> = templates.iter().map(|held| (path_within(run.text(held.name)), said(held.value))).collect();
        for page in pages {
            found.take(&components, page, controller_of(run.path(page.file_path), &templates))?;
        }
        Ok(found)
    }

    /// The elements of a page. `bound` is the component of those that say none themselves.
    fn take(&mut self, components: &Components, page: &FileAnalysis, bound: Option<Str>) -> Result<(), NotAnswered> {
        let run = components.cx.run;
        let mut seen = NumberSet::default();
        for (number, element) in page.interactive_elements.of(run.model()).iter().enumerate() {
            let Some(handler) = said(element.handler).filter(|_| has_handler(run, element) && element.request.is_none()) else { continue };
            let Some(scope) = element.component_scope.map_or(bound, |scope| said(Some(scope))) else { continue };
            // `vm.save` runs `save`.
            // port: src/extractors/plugins/javascript/scoped-handlers.ts#memberOf@a09bf2d82595
            let member = run.texts.keep(after_last(run.text(handler), "."));
            let mut targets = components.targets_of(scope, member)?;
            // Two components of one name stay without a link, unless only one of them is of the project of the page.
            let in_several = |targets: &[Spot]| targets.iter().any(|target| target.file != targets[0].file);
            if in_several(&targets) {
                targets.retain(|target| run.analysis(target.file).project_id == page.project_id);
            }
            if targets.is_empty() || in_several(&targets) {
                continue;
            }
            self.handled.insert((page.file_path, number as u32));
            for target in targets {
                if seen.insert((member, element.line, target.file, target.symbol)) {
                    let source = Spot { file: page.file_path, symbol: run.texts.keep("<component>"), line: element.line };
                    self.links.push(DispatchLink::between(source, member, target, Confidence::Inferred));
                }
            }
        }
        Ok(())
    }
}

/// The component that a page is bound to as a template, where all that bind it name the same one.
fn controller_of(page: &str, templates: &[(&str, Option<Str>)]) -> Option<Str> {
    let mut bound = templates.iter().filter(|(template, _)| !template.is_empty() && ends_with_path(page, template)).map(|(_, component)| *component);
    let first = bound.next()?;
    first.filter(|_| bound.all(|other| other == first))
}

impl Members {
    fn of(cx: &DispatchCx) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let mut members = Members::default();
        for (script, file) in cx.files().filter(|file| is_script(file.language)).enumerate() {
            let entry = |symbol: Text, line: u32| Entry { at: Spot { file: file.file_path, symbol, line }, script };
            for class in file.classes.of(model) {
                let name = run.class_name(class);
                for method in class.methods.of(model) {
                    members.methods.push((name, method.name.into()), entry(run.texts.member(name, method.name), method.line));
                }
            }
            for function in file.functions.of(model) {
                members.functions.push(function.name.into(), entry(function.name.into(), function.line));
            }
        }
        members
    }
}

impl Components<'_, '_, '_> {
    /// The functions of the name `member` that the component registered as `scope` has: those of the class of this name, and of what is
    /// registered under it. Where neither says any member, it is the function that makes the component, which holds the calls of them all.
    fn targets_of(&self, scope: Str, member: Text) -> Result<Vec<Spot>, NotAnswered> {
        let run = self.cx.run;
        let model = run.model();
        // Each owner of members, with the file it has to stand in.
        let mut owners: NumberTable<Text, Option<FileId>> = NumberTable::default();
        owners.set(scope.into(), None);
        for (file, registration) in self.registered.get(scope).into_iter().flatten() {
            let Some(value) = said(registration.value) else { continue };
            let names = |import: &&model::ImportInfo| run.specifiers(import).has(value.into()) || at_key(run, import.aliases(model), value.into()).is_some();
            let from = match run.analysis(*file).imports.of(model).iter().find(names) {
                Some(import) => self.imported.file(run.text(import.source), *file)?,
                None => None,
            };
            owners.set(value.into(), from);
        }
        let mut found: NumberTable<(FileId, Text), u32> = NumberTable::default();
        for (owner, from) in owners.rows() {
            let methods = self.members.methods.get((*owner, member)).into_iter().flatten();
            let functions = run.texts.find(&[run.texts.get(*owner), ".", run.texts.get(member)].concat()).and_then(|name| self.members.functions.get(name));
            let mut entries: Vec<&Entry> =
                methods.chain(functions.into_iter().flatten()).filter(|entry| from.is_none_or(|from| entry.at.file == from)).collect();
            entries.sort_by_key(|entry| entry.script);
            entries.iter().for_each(|entry| found.set((entry.at.file, entry.at.symbol), entry.at.line));
        }
        if found.rows().is_empty() {
            for (owner, from) in owners.rows().iter().filter(|(owner, from)| *owner != Text::from(scope) || from.is_some()) {
                let mut entries: Vec<&Entry> = self.members.functions.get(*owner).into_iter().flatten().collect();
                // The first function of the name in each script.
                entries.dedup_by_key(|entry| entry.script);
                let entries = entries.iter().filter(|entry| from.is_none_or(|from| entry.at.file == from));
                entries.for_each(|entry| found.set((entry.at.file, entry.at.symbol), entry.at.line));
            }
        }
        Ok(found.rows().iter().map(|((file, symbol), line)| Spot { file: *file, symbol: *symbol, line: *line }).collect())
    }
}
