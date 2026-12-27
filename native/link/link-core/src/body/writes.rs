//! What `club.status = …` writes where no method `status=` takes it: a member of the receiver's class, which no source has to
//! declare (a column of its table).

use crate::calls::AttributeWrite;
use crate::members::SELF_HEADS;
use crate::rules::declared::MAX_RECEIVER_CHAIN;
use crate::visible::packages::project_of;
use crate::{Cx, Res, Site};
use link_api::Text;
use link_shared::written::is_name;

impl<'m> Cx<'_, 'm> {
    /// Keeps the lines that write a member, where the receiver is of a class of the project and somebody wants to know. Whether
    /// the class declares the member is asked once the plugins have added what the source never writes.
    // port: src/core/symbol-linker.ts#recordAttributeWrite@69c6d2220215
    pub(super) fn record_attribute_write(self, site: Site<'m>) -> Res<()> {
        let (run, model, writes) = (self.run, self.run.model(), &self.caches.calls.attribute_writes);
        if writes.borrow().is_none() {
            return Ok(());
        }
        let written = run.texts.get(site.name).rsplit_once('.').and_then(|(_, leaf)| leaf.strip_suffix('='));
        let Some(member) = written.filter(|member| is_name(member)) else { return Ok(()) };
        let Some(receiver) = self.call_receiver(site, run.language_of(site.file))? else { return Ok(()) };
        let Some(head) = receiver.first() else { return Ok(()) };
        if receiver.len() > MAX_RECEIVER_CHAIN + 1 || self.receiver_cut_name(site) {
            return Ok(());
        }
        let place = self.place_of(site);
        let on_itself = receiver.len() == 1 && !head.call && SELF_HEADS.contains(&run.texts.get(head.name)) && place.consumer != Text::EMPTY;
        let (name, file) = if on_itself {
            (place.consumer, self.type_file_for(place.consumer, site.file, project_of(run, site.file), place.consumer)?)
        } else {
            let point = self.chain_point(place, &receiver, 0, false, None, None)?;
            let Some(point) = point.filter(|point| point.type_name != Text::EMPTY && point.qualifier.is_none()) else { return Ok(()) };
            (point.type_name, point.type_file)
        };
        let Some(type_file) = file else { return Ok(()) };
        let type_name = self.declared_type_name(type_file, name)?;
        if !self.tables.class_at.has(type_file, type_name) {
            return Ok(());
        }
        let member = run.texts.keep(member);
        let write = |line| AttributeWrite { function: site.symbol, file: site.file, line, member, type_name, type_file };
        let others = site.call.site_lines(model).into_iter().flat_map(|lines| lines.of(model)).copied();
        writes.borrow_mut().iter_mut().for_each(|kept| kept.extend(std::iter::once(site.line).chain(others.clone()).map(write)));
        Ok(())
    }
}
