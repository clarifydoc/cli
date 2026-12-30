//! How an actix application is put together: the scopes that its handlers are registered in, over the ends of lines.

use std::rc::Rc;

use file_core::Guard;
use js_regex::js_regex;
use lookup::LookupMap;
use model::{is_word_byte, BRACKETS};

use super::guards::guard;
use super::Balanced;

/// `App::new()` or `web::scope("/league")`, while it is open.
struct Scope<'t> {
    /// Its own part of the path.
    prefix: &'t str,
    guards: Vec<Rc<Guard>>,
    /// The brackets that are open around it.
    depth: i32,
}

/// The scope that a handler is registered in, with those around it.
pub struct Service {
    pub prefix: String,
    pub guards: Vec<Rc<Guard>>,
}

#[derive(Default)]
pub struct Scopes<'t> {
    open: Vec<Scope<'t>>,
    depth: i32,
    services: LookupMap<&'t str, Service>,
}

/// A function that `.configure(…)` hands the scope to, and the path of that one.
pub type Configured<'t> = (&'t str, String);

impl<'t> Scopes<'t> {
    pub fn is_empty(&self) -> bool {
        self.open.is_empty()
    }

    pub fn prefix(&self) -> String {
        self.open.iter().map(|scope| scope.prefix).collect()
    }

    pub fn guards(&self) -> Vec<Rc<Guard>> {
        self.open.iter().flat_map(|scope| scope.guards.iter().cloned()).collect()
    }

    /// Where a handler is registered.
    pub fn service(&self, handler: &str) -> Option<&Service> {
        self.services.get(handler)
    }

    /// Reads one line, or a part of one.
    ///
    // port: src/extractors/plugins/rust/routes.ts#scanActix@73be226dd264
    pub fn read(&mut self, line: &'t str) -> Vec<Configured<'t>> {
        let bytes = line.as_bytes();
        let mut configured = Vec::new();
        let mut at = 0;
        while at < bytes.len() {
            let byte = bytes[at];
            match byte {
                b'"' => at = string_end(bytes, at),
                b'/' if bytes.get(at + 1) == Some(&b'/') => break,
                b'.' => at = self.call(line, at, &mut configured).unwrap_or(at + 1),
                _ if is_word_byte(byte) => at = self.scope(line, at).unwrap_or(at + 1),
                _ => {
                    self.bracket(byte);
                    at += 1;
                }
            }
        }
        configured
    }

    /// A scope that is opened at a place. The place behind it.
    fn scope(&mut self, line: &'t str, at: usize) -> Option<usize> {
        let depth = self.depth;
        if let Some(app) = js_regex!(r"App::new\s*\(\s*\)").exec_at(line, at) {
            self.open.clear();
            self.open.push(Scope { prefix: "", guards: Vec::new(), depth });
            return Some(app.end());
        }
        // `web::resource("/kits")` is one path, at which its routes are served.
        let scope = js_regex!(r#"(?:\w+::)*(?:scope|resource)\s*\(\s*"([^"]*)"\s*\)"#).exec_at(line, at)?;
        self.open.push(Scope { prefix: scope.get(1)?, guards: Vec::new(), depth });
        Some(scope.end())
    }

    /// A call that begins at a place and says something of the scope. The place behind it.
    fn call(&mut self, line: &'t str, at: usize, configured: &mut Vec<Configured<'t>>) -> Option<usize> {
        if let Some(wrap) = js_regex!(r"\.\s*wrap(?:_fn)?\s*\(").exec_at(line, at) {
            let Balanced { inside, end, .. } = Balanced::of(line, wrap.end() - 1);
            if let Some(scope) = self.open.last_mut() {
                scope.guards.push(Rc::new(guard(inside)));
            }
            return Some(end);
        }
        // port: src/extractors/plugins/rust/routes.ts#CONFIGURE_RE@e93216ec1513
        if let Some(call) = js_regex!(r"\.\s*configure\s*\(\s*((?:\w+::)*\w+)\s*\)").exec_at(line, at) {
            configured.push((call.get(1)?, self.prefix()));
            return Some(call.end());
        }
        let call = js_regex!(r"\.\s*service\s*\(\s*(?:\w+::)*([a-z_]\w*)\s*\)").exec_at(line, at)?;
        if !self.is_empty() {
            self.services.insert(call.get(1)?, Service { prefix: self.prefix(), guards: self.guards() });
        }
        Some(call.end())
    }

    fn bracket(&mut self, byte: u8) {
        match BRACKETS.bytes().position(|bracket| bracket == byte).map(|at| at % 2 == 0) {
            Some(true) => self.depth += 1,
            Some(false) => {
                self.depth -= 1;
                while self.open.last().is_some_and(|scope| self.depth < scope.depth) {
                    self.open.pop();
                }
            }
            None => {}
        }
    }
}

/// The place behind the string that begins at a place.
fn string_end(bytes: &[u8], open: usize) -> usize {
    let mut at = open + 1;
    while at < bytes.len() && bytes[at] != b'"' {
        at += 1 + usize::from(bytes[at] == b'\\');
    }
    at + 1
}
