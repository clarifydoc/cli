//! What a file tells of the routers that it hands on or sets.

use std::borrow::Cow;

use file_program::RouteFact;
use model::Writer;

use super::guards::Guard;

/// A router with what is registered on it already, handed on or set.
pub struct Told<'t> {
    /// From 1.
    pub line: u32,
    pub prefix: String,
    pub guards: Vec<Guard<'t>>,
    pub of: Of<'t>,
}

pub enum Of<'t> {
    /// A function registers routes on it.
    Call {
        /// The function that the call stands in.
        owner: Option<&'t str>,
        callee: &'t str,
        /// The router is one that the function is given itself.
        relative: bool,
        /// The variable of the package that holds the router, where another file sets it.
        via: Option<&'t str>,
    },
    /// A variable of the package holds it from here on.
    Variable(&'t str),
}

impl<'t> Told<'t> {
    pub fn fact(self) -> RouteFact<'t> {
        let mut out = Writer::default();
        out.object(|out| {
            match self.of {
                Of::Call { callee, .. } => out.key("callee").text(callee),
                Of::Variable(name) => out.key("name").text(name),
            }
            out.key("prefix").text(&self.prefix);
            if let Of::Call { relative, .. } = self.of {
                out.key("relative").boolean(relative);
            }
            out.key("guards").list(&self.guards, |out, guard| guard.write(out));
            if let Of::Call { via: Some(via), .. } = self.of {
                out.key("via").text(via);
            }
        });
        let (kind, owner) = match self.of {
            // port: src/extractors/plugins/shared/router-functions.ts#ROUTER_CALL@4f902ef1e7d7
            Of::Call { owner, .. } => ("router-call", owner.map(Cow::Borrowed)),
            // port: src/extractors/plugins/go/routes.ts#ROUTER_VAR@6efc77a52e2b
            Of::Variable(_) => ("router-var", None),
        };
        RouteFact { kind, line: self.line, owner, data: out.finish() }
    }
}
