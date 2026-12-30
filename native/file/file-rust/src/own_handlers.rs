//! Whether a handler answers by itself: it calls only libraries and functions of its test, and waits for nobody else's answer.

use file_program::{code_of, Language};
use js_regex::{dynamic, js_regex};
use model::{trim, trim_end};

use crate::bindings::path_before;
use crate::own_servers::{OwnServers, MOST_STEPS};
use crate::text::last_units;
use crate::Rust;

/// A crate whose functions a prepared answer can call.
///
// port: src/extractors/plugins/rust/own-servers.ts#LIBRARY_CRATES@9049ac094449
fn is_library(name: &str) -> bool {
    #[rustfmt::skip]
    let is_one = matches!(
        name,
        "std" | "core" | "alloc" | "tokio" | "serde_json" | "axum" | "http" | "futures" | "futures_util" | "chrono" | "uuid" | "base64" | "bytes" | "hyper"
    );
    is_one
}

/// A word before a bracket that is no function.
///
// port: src/extractors/plugins/rust/own-servers.ts#WORDS_BEFORE_PAREN@4710289d8611
fn is_keyword(word: &str) -> bool {
    #[rustfmt::skip]
    let is_one = matches!(
        word,
        "if" | "while" | "for" | "match" | "return" | "loop" | "in" | "as" | "let" | "fn" | "move" | "async" | "await" | "unsafe" | "else" | "mut" | "ref"
    );
    is_one
}

/// What a handler can wait for that is no other server: a lock, a channel, a stream.
///
// port: src/extractors/plugins/rust/own-servers.ts#WAIT_METHODS@31fc3ae9bbdb
fn is_waited_for(method: &str) -> bool {
    #[rustfmt::skip]
    let is_one = matches!(
        method,
        "lock" | "read" | "write" | "send" | "recv" | "next" | "notified" | "acquire" | "acquire_owned" | "wait" | "changed" | "reserve" | "collect"
    );
    is_one
}

// port: src/extractors/plugins/rust/own-servers.ts#CLOSURE_RE@9ec14c30c3e5
fn is_closure(value: &str) -> bool {
    js_regex!(r"^(?:async\s+)?(?:move\s+)?\|").test(value)
}

impl OwnServers<'_> {
    /// Whether a value is a handler of the test: a closure, the name of one, or the name of an async function.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isOwnHandler@4ac7d48a5cc1
    pub fn is_handler(&self, function: usize, value: &str, at: usize) -> bool {
        let value = trim(value);
        let value = value.strip_suffix(',').unwrap_or(value);
        if is_closure(value) {
            return self.is_own_closure(function, value);
        }
        if !js_regex!(r"^[a-z_]\w*$").test(value) {
            return false;
        }
        // A variable hides a function of its name.
        let names = self.names(function);
        if names.has(value) {
            return names.binding(value, at).is_some_and(|bound| is_closure(bound.value) && self.is_own_closure(function, bound.value));
        }
        self.function_named(function, value).is_some_and(|handler| self.is_async(handler) && self.is_own_function(handler, 0))
    }

    /// One without `async` can hand out what another one answers.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isCannedClosure@80a67ef57551
    fn is_own_closure(&self, function: usize, text: &str) -> bool {
        let code = code_of(text, &Rust::LEXICON);
        js_regex!(r"\basync\b").test(&*code) && self.answers_itself(function, &code, 0)
    }

    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isAsync@835c4784dd13
    fn is_async(&self, function: usize) -> bool {
        let before = &self.code.forms.code_text[..self.code.functions[function].at];
        js_regex!(r"\basync\s+(?:unsafe\s+)?$").test(last_units(before, 40))
    }

    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isCannedFn@2b44e0de2c22
    fn is_own_function(&self, function: usize, steps: u32) -> bool {
        if steps > MOST_STEPS {
            return false;
        }
        let of = &self.code.functions[function];
        let known = self.handlers.borrow().get(&of.from).copied();
        known.unwrap_or_else(|| {
            // What one that calls itself is told.
            self.handlers.borrow_mut().insert(of.from, false);
            let is_own = self.answers_itself(function, &self.code.forms.code_text[of.from..=of.to], steps);
            self.handlers.borrow_mut().insert(of.from, is_own);
            is_own
        })
    }

    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isCanned@e5c335d58ac5
    // port: src/extractors/plugins/rust/own-servers.ts#PASSES_ON_RE@edd01cccae68
    fn answers_itself(&self, function: usize, code: &str, steps: u32) -> bool {
        let passes_on = js_regex!(r"\.\s*(?:oneshot|call|execute|request)\s*\(|\.\s*send\s*\(\s*\)|\bRedirect::|\b(?:try_)?join!|\bselect(?:_biased)?!");
        if passes_on.test(code) || !self.waits_for_itself(function, code) {
            return false;
        }
        js_regex!(r"(?<![\w.:!])((?:\w+::)*)([a-z_]\w*)\s*(?:::<[^()]*?>)?\(", "g").match_all(code).all(|call| {
            let (path, name) = (call.get(1).unwrap_or_default(), call.get(2).unwrap_or_default());
            let first = path.split("::").next().unwrap_or_default();
            if !first.is_empty() {
                let is_module = first.starts_with(|c: char| c.is_ascii_lowercase() || c == '_');
                return !is_module || is_library(first) || js_regex!(r"::[A-Z]\w*::$").test(path);
            }
            // A closure that the handler has itself.
            let is_bound = || dynamic(&[r"\blet\s+(?:mut\s+)?", name, r"\s*=\s*(?:move\s+)?\|"].concat(), "").expect("a name is a pattern").test(code);
            is_keyword(name) || is_bound() || self.function_named(function, name).is_some_and(|own| self.is_own_function(own, steps + 1))
        })
    }

    /// Whether each `.await` waits for a lock, a channel, a clock of a library, the rest of its router (`next.run(request)`), or
    /// for code that is read here.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.waitsForItself@6ad850cef168
    // port: src/extractors/plugins/rust/own-servers.ts#WAIT_FUNCTIONS@bea9780521e2
    fn waits_for_itself(&self, function: usize, code: &str) -> bool {
        let mut opened = Vec::new();
        // The brackets that were closed last.
        let mut group = None;
        for found in js_regex!(r"[([{]|[)\]}]|\.\s*await\b", "g").match_all(code) {
            match found.as_str() {
                "(" | "[" | "{" => opened.push(found.start()),
                ")" | "]" | "}" => group = Some((opened.pop().unwrap_or(0), found.start())),
                _ => {
                    // `answer.await` waits for a value that nobody read.
                    let Some((open, _)) = group.filter(|(_, close)| trim(&code[close + 1..found.start()]).is_empty()) else { return false };
                    if !self.is_awaited(function, code, open) {
                        return false;
                    }
                }
            }
        }
        true
    }

    /// Whether what ends in the brackets at `open` waits for nobody else.
    fn is_awaited(&self, function: usize, code: &str, open: usize) -> bool {
        let (path, at) = path_before(code, open);
        match code.as_bytes()[open] {
            b'{' => (if path == "move" { path_before(code, at).0 } else { path }) == "async",
            b'(' => {
                let name = path.split("::").last().unwrap_or_default();
                if let Some(of) = trim_end(&code[..at]).strip_suffix('.') {
                    return is_waited_for(name) || name == "run" && path_before(code, of.len()).0 == "next";
                }
                let Some((module, _)) = path.split_once("::") else {
                    return self.function_named(function, name).is_some_and(|own| self.is_async(own));
                };
                matches!(name, "from_request" | "from_request_parts")
                    || matches!(name, "sleep" | "sleep_until" | "yield_now" | "to_bytes" | "pending" | "ready") && is_library(module)
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::own_servers::tests::{is_own, is_own_after};

    fn answers(handler: &str, beside: &str) -> bool {
        is_own(&["Router::new().fallback(", handler, ")"].concat(), beside)
    }

    #[test]
    fn a_handler_is_a_closure_or_a_function_of_the_test() {
        assert!(answers("move |req: Request| async move { \"[]\" }", ""));
        assert!(!answers("|| \"[]\"", ""));
        assert!(!answers("list_matches", ""));
        assert!(!answers("super::list_matches", ""));
        assert!(!answers("Kit", ""));
        assert!(answers("one", "async fn one() -> String { two() }\nfn two() -> String { three!(); String::new() }"));
        assert!(!answers("one", "fn one() -> String { String::new() }"));
        assert!(!answers("one", "async fn one() -> String { list_matches().await }"));
        assert!(!answers("one", "async fn one() {}\nasync fn one() {}"));
        assert!(!answers("one", "impl Kit { async fn one() {} }"));
        assert!(!answers("one", "async fn one() { two(1) }\nfn two(at: u8) { two(at) }"));
        // A variable hides a function of its name.
        assert!(!is_own_after("let one = league::cup;", "Router::new().fallback(one)", "async fn one() {}"));
        assert!(is_own_after("let one = || async { 1 };", "Router::new().fallback(one)", ""));
    }

    #[test]
    fn a_handler_calls_libraries_and_the_test_alone() {
        for own in [
            "Json(1)",
            "serde_json::to_string(&a)",
            "Kit::new()",
            "kit::Club::new()",
            "a.b(1)",
            "if (a) { return (b) }",
            "{ let one = |a| a; one(1) }",
            "vec![1]",
            "format!(\"a(\")",
        ] {
            assert!(answers(&["|| async { ", own, " }"].concat(), ""), "{own}");
        }
        for other in
            ["kit::club()", "club(1)", "a.oneshot(b)", "a . request (b)", "a.send()", "Redirect::to(LIVE)", "join!(a, b)", "tokio::select! { a = b => a }"]
        {
            assert!(!answers(&["|| async { ", other, " }"].concat(), ""), "{other}");
        }
    }

    #[test]
    fn a_handler_waits_for_nobody_else() {
        for own in [
            "seen.lock().await.push(1)",
            "tx.send(body) . await",
            "tokio::time::sleep(PAUSE).await",
            "next.run(req).await",
            "async move { 1 }.await",
            "async { 1 }.await",
            "beside().await",
            "Kit::from_request(req, &()).await",
        ] {
            assert!(answers(&["|| async { ", own, " }"].concat(), "async fn beside() {}"), "{own}");
        }
        for other in [
            "league.forward(req).await",
            "Kit::forward(req).await",
            "answer.await",
            "a[0].await",
            "{ 1 }.await",
            "last.run(req).await",
            "Kit::sleep(1).await",
            "tokio::time::timeout(LIMIT, a.forward(b)).await",
            "beside().await",
        ] {
            assert!(!answers(&["|| async { ", other, " }"].concat(), "fn beside() {}"), "{other}");
        }
    }
}
