//! The functions that run before the handler of a route.

use super::{by_name_alone, RouteLinks};
use crate::{Link, Res, Site, Told};
use link_api::Text;
use model::{CallInfoKind, FileId};

impl RouteLinks<'_, '_, '_> {
    /// A middleware that the route names, found as a handler is. A name that an import of the file binds (`const { loadClub } =
    /// require("./auth")`) is a call into that import where there is something in it. `at_line`: the line of the route is one of
    /// this file. That of a mount is not stated, so where its guard is named says nothing of the nesting there.
    // port: src/core/symbol-linker.ts#resolveMiddlewareName@2cb0bed049f0
    pub(in crate::calls) fn middleware_link(&self, file: FileId, name: Text, at_line: bool) -> Res<Option<Link>> {
        let (cx, run, model, line) = (self.cx, self.cx.run, self.cx.run.model(), self.route.line);
        let site = self.site(file, name);
        let mut plain = (self.resolve)(site)?;
        // A namesake that is nested where the route does not see it is no middleware of it.
        if let Some(link) = plain.filter(|link| at_line && link.target_file == file && self.names_function(file, link)) {
            plain = match cx.handler_in_file(file, name, line) {
                Told::Unsaid => plain,
                Told::Nothing => None,
                Told::Is(found) => {
                    let function = found.function.of(model);
                    let (target_symbol, target_line, target_column) = (function.name.into(), function.line, function.column(model));
                    Some(Link { target_symbol, target_line, target_column, confidence: Some(found.confidence), ..link })
                }
            };
        }
        let head = run.texts.get(name).split('.').next().and_then(|head| run.texts.find(head));
        let imports = cx.imports_at_line(file, Some(line));
        let binds = |import: &&model::ImportInfo| !import.is_type && head.is_some_and(|head| imports.lists(cx.run, import, head));
        let Some(bound) = imports.iter().find(binds) else { return Ok(plain) };
        // The import says where the name comes from. A last name that is guessed across the project (`express.json`) says less.
        let through_import = (self.resolve)(Site { kind: CallInfoKind::CrossFile, target: Some(bound.source.into()), ..site })?;
        Ok(through_import.or_else(|| plain.filter(|link| !by_name_alone(link))))
    }
}
