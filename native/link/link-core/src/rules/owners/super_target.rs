//! What a bare `super` runs: the method that the one around it was put over.

use crate::classes::declaration::{is_constructor, CTOR_NAMES};
use crate::classes::Hit;
use crate::context::Told;
use crate::tables::{bare_class_name, class_key, classes_open_at, TypeRef};
use crate::{Cx, Link, Res, Site};
use link_api::{NumberMap, Text};
use model::{ClassInfo, ClassInfoMixinsKind, Confidence, SymbolLinkStrategy};

impl<'m> Cx<'_, 'm> {
    /// Where a bare `super` of the caller goes: to the method of the same name that the base of its class has, from a
    /// constructor to that of the base.
    // port: src/core/symbol-linker.ts#superTarget@ee8a86e3d756
    pub(crate) fn super_target(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let Some((consumer, method)) = run.texts.get(site.symbol).split_once('.').filter(|(class, _)| !class.is_empty()) else { return Ok(None) };
        let (consumer, method) = (run.texts.keep(consumer), run.texts.keep(method));
        // Of two classes of the name in the file, the one whose body holds the call.
        let classes = run.analysis(file).classes.of(model);
        let around = |name: Text| {
            let open = classes_open_at(model, classes, site.line, false);
            open.into_iter().map(|class| &classes[class as usize]).find(|class| run.class_name(class) == name)
        };
        let twin = Some(consumer).filter(|name| self.twins(file).has(*name)).and_then(around);
        let Some(class) = twin.or_else(|| self.class_info(TypeRef { name: consumer, file })) else { return Ok(None) };
        let written = class.extends.map_or("", |written| run.text(written));
        let base = bare_class_name(written);
        if base.is_empty() {
            return self.prependee_target(site, class, method);
        }
        let base = run.texts.keep(base);
        // A path that names another class than the bare name does (`class Club < ::Club`) is never the class itself.
        let within = twin.map_or(consumer, |twin| class_key(run, twin));
        let above = match self.class_by_path(written, file, Some(within))? {
            Told::Is(above) => above,
            Told::Nothing => return Ok(None),
            Told::Unsaid => {
                let Some(found) = self.locate_class(base, file, run.analysis(file).project_id.into())? else { return Ok(None) };
                TypeRef { name: base, file: found }
            }
        };
        let own = class.methods.of(model).iter().find(|own| Text::from(own.name) == method);
        let names = if own.is_some_and(|own| is_constructor(run, own, class)) {
            CTOR_NAMES.into_iter().map(|name| run.texts.keep(name)).chain([base]).collect()
        } else {
            vec![method]
        };
        for name in names {
            if let Some(hit) = self.instance_member(above, name, None)? {
                return self.make_link(site, hit, Confidence::Inferred, SymbolLinkStrategy::Inheritance).map(Some);
            }
        }
        Ok(None)
    }

    /// `super` in a module that classes put before themselves (`prepend Premium::Club`): the method of the name in the first
    /// such class that has it, which is what the module was put before. A class names the module as it writes it.
    // port: src/core/symbol-linker.ts#prependeeTarget@586aa77050ae
    fn prependee_target(self, site: Site<'m>, module: &ClassInfo, method: Text) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let prepended = self.caches.rules.owners.prepended_by.get_or_init(|| {
            let mut by_module: NumberMap<Text, Vec<_>> = NumberMap::default();
            for file in run.files() {
                for class in file.classes.ids() {
                    let mixins = class.of(model).mixins(model).unwrap_or_default().of(model).iter();
                    for mixin in mixins.filter(|mixin| mixin.kind == ClassInfoMixinsKind::Prepend) {
                        by_module.entry(mixin.name.into()).or_default().push((file.file_path, class));
                    }
                }
            }
            by_module
        });
        for (file, class) in prepended.get(&run.class_name(module)).into_iter().flatten() {
            let class = class.of(model);
            if let Some(own) = class.methods.of(model).iter().find(|own| Text::from(own.name) == method) {
                let symbol = run.texts.keep(&[run.texts.get(run.class_name(class)), ".", run.texts.get(method)].concat());
                let hit = Hit { file: *file, symbol, line: own.line };
                return self.make_link(site, hit, Confidence::Inferred, SymbolLinkStrategy::Inheritance).map(Some);
            }
        }
        Ok(None)
    }
}
