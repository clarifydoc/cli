//! The name as a path: of modules, packages, namespaces, and `Garage.park` for a class that no import names (strategies 3c, 3d
//! and 4).

use super::{Asked, Found, Step};
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::says;
use std::ops::ControlFlow;

impl<'m> Cx<'_, 'm> {
    /// A member of what the written path names.
    pub(super) fn by_the_written_path(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.is_qualified {
            return Ok(ControlFlow::Continue(found));
        }
        let (run, parts) = (self.run, self.dotted_parts(site.name));
        // `ClubsKt.rank(…)`, `Referee.INSTANCE.whistle()`: the names that the compiler of another language gives.
        if let Some(link) = self.compiled_name_member(site, &parts)? {
            return Ok(ControlFlow::Break(Some(link)));
        }
        // `MyApp.Accounts.User.get(…)`: a module by the name that a file declares. Only one name can stand behind it.
        if let [module @ .., member] = &parts[..] {
            if module.len() >= 2 {
                let module = run.texts.keep(run.texts.get(site.name).rsplit_once('.').map_or("", |(module, _)| module));
                if let Some(link) = self.declared_module_member(site, module, &[module, *member])? {
                    return Ok(ControlFlow::Break(Some(link)));
                }
            }
        }
        // `kit::Bench<T>::swap(o)`, read as `Bench.swap`: where the project declares `Bench` in other namespaces only, no
        // namesake's member is meant.
        let through_type = parts.len() == 2 && site.receiver_type.and_then(Text::said).is_some() && !says(site.call.receiver_qualifier(run.model()));
        if through_type && self.written_through_foreign_namespace(site, parts[0])? {
            return Ok(ControlFlow::Break(None));
        }
        if let Some(link) = self.package_path_leaf(site, &parts)? {
            return Ok(ControlFlow::Break(Some(link)));
        }
        // `Checks.ok()` under `import org.thirdparty.*`: no later guess is its target either.
        if self.names_library_class_head(site, parts[0])? {
            return Ok(ControlFlow::Break(None));
        }
        self.by_the_class_name(site, &parts).map(|step| step.map_continue(|()| found))
    }

    /// `Garage.park` for a class anywhere in the project, which no import names (strategy 4). A name that keeps only the last
    /// names of a longer path names no class, and neither does the variable that holds what a library's type made.
    fn by_the_class_name(self, site: Site<'m>, parts: &[Text]) -> Res<Step<()>> {
        let (run, head) = (self.run, parts[0]);
        if self.cut_name_names_no_type(site)?
            || parts.len() == 2 && self.local_hides_class_head(site.file, site.symbol, head)?
            || self.receiver_from_library(site, Some(parts[parts.len() - 2]))?
        {
            return Ok(ControlFlow::Continue(()));
        }
        let mut lacks_member = false;
        let link = match self.nested_head_member(site, parts, &mut lacks_member)? {
            None if !lacks_member => {
                let (path_call, head_cut) = (self.calls_by_path(site), site.receiver_cut(run.model()).is_some());
                self.class_name_member(site, &self.scoped_head(site, parts)?, path_call, Some(&mut lacks_member), None, head_cut)?
            }
            link => link,
        };
        // Where the path names a nested type without such a member, the member of a namesake is no guess for it.
        if link.is_some() || lacks_member {
            return Ok(ControlFlow::Break(link));
        }
        if parts.len() < 3 || self.shadowed_locally(site.file, site.symbol, head)? {
            return Ok(ControlFlow::Continue(()));
        }
        let through_namespace = |cx: Self| -> Res<Option<Link>> {
            let completes = run.states(run.language_of(site.file), |facts| facts.nested_package_lookup);
            if completes {
                cx.namespace_head_member(site, parts)
            } else {
                Ok(None)
            }
        };
        let link = match through_namespace(self)? {
            None => self.package_path_member(site, parts)?,
            link => link,
        };
        Ok(link.map_or(ControlFlow::Continue(()), |link| ControlFlow::Break(Some(link))))
    }
}
