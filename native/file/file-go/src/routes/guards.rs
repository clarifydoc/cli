//! What stands before a handler, and what its name says of who may pass.

use std::borrow::Cow;

use file_core::Auth;
use js_regex::js_regex;
use model::{trim, Writer};

use super::At;

/// A step before a handler.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Guard<'t> {
    /// As it is written, with one space for each run of white space.
    pub text: &'t str,
    asks: Asks<'t>,
}

/// What a step asks of the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asks<'t> {
    Nothing,
    /// One of the roles that it is given.
    Roles,
    /// To prove who it is in a way that has a name.
    Scheme(&'t str),
    Policy(&'t str),
}

impl<'t> Guard<'t> {
    // port: src/extractors/plugins/go/routes.ts#classifyGuard@0d231b0426e1
    pub fn of(written: &'t str, at: At<'t, '_>) -> Self {
        let written = trim(written);
        let one = js_regex!(r"\s+", "g").replace(written, " ");
        let text = if one == written { written } else { at.hold(one) };
        let name = js_regex!(r"^[\w.]+").exec(text, 0).map_or(text, |found| found.as_str());
        Guard { text, asks: asks(name, text) }
    }

    fn roles(&self) -> impl Iterator<Item = &'t str> {
        let text = if self.asks == Asks::Roles { self.text } else { "" };
        role_names().match_all(text).filter_map(|found| found.get(1))
    }

    /// Whether it asks for anything.
    ///
    // port: src/extractors/shared/route-metadata.ts#isAuthGuard@70df04f5473a
    fn is_auth(&self) -> bool {
        self.asks != Asks::Nothing
    }

    pub fn write(&self, out: &mut Writer) {
        out.object(|out| {
            out.key("text").text(self.text);
            match self.asks {
                Asks::Nothing => {}
                Asks::Roles => out.key("roles").list(self.roles(), |out, role| out.text(role)),
                Asks::Scheme(name) => out.key("schemes").list([name], |out, name| out.text(name)),
                Asks::Policy(name) => out.key("policies").list([name], |out, name| out.text(name)),
            }
        });
    }
}

fn role_names() -> &'static js_regex::JsRegex {
    js_regex!(r#"["'`]([^"'`]+)["'`]"#, "g")
}

fn asks<'t>(name: &'t str, text: &str) -> Asks<'t> {
    // port: src/extractors/plugins/go/routes.ts#AUTH_NAME_RE@d9a1b7a149dd
    let checks = js_regex!(r"auth|jwt|token|session|login|guard|protect|permission|role|admin|verify|require", "i").test(name);
    // A check whether something is on asks nothing of the caller, unless its name demands it.
    // port: src/extractors/plugins/go/routes.ts#SWITCH_NAME_RE@6ae83a0fa86f
    // port: src/extractors/plugins/go/routes.ts#DEMAND_NAME_RE@d4e1d69f18e0
    if !checks || (name.ends_with("Enabled") && !js_regex!(r"req|must|check|verif|ensure", "i").test(name)) {
        return Asks::Nothing;
    }
    if js_regex!(r"role", "i").test(name) && role_names().test(text) {
        return Asks::Roles;
    }
    // port: src/extractors/plugins/go/routes.ts#SCHEME_NAME_RE@ab3be63ee19c
    if js_regex!(r"jwt|basic|bearer|oauth", "i").test(name) {
        return Asks::Scheme(name);
    }
    Asks::Policy(name)
}

/// The steps that a group names behind its function.
///
// port: src/extractors/plugins/go/routes.ts#groupGuards@f2c852bacc5a
pub fn group_guards<'t>(arguments: &[&'t str], at: At<'t, '_>) -> Vec<Guard<'t>> {
    let named = |argument: &&&str| !is_string(argument) && !js_regex!(r"^func\b").test(**argument);
    arguments.iter().filter(named).map(|argument| Guard::of(argument, at)).collect()
}

/// Whether an argument is one string and nothing else.
pub fn is_string(argument: &str) -> bool {
    super::paths::string().test(argument)
}

/// Who may call what stands behind steps that it is declared under and its own ones.
pub fn auth<'t>(inherited: &[Guard<'t>], own: &[Guard<'t>]) -> Option<Auth<'t>> {
    let mut auth = Auth { inherited: !own.iter().any(Guard::is_auth), ..Auth::default() };
    let mut is_guarded = false;
    let take = |all: &mut Vec<Cow<'t, str>>, name: &'t str| {
        if !all.iter().any(|known| known == name) {
            all.push(name.into());
        }
    };
    for guard in inherited.iter().chain(own).filter(|guard| guard.is_auth()) {
        is_guarded = true;
        match guard.asks {
            Asks::Nothing => {}
            Asks::Roles => guard.roles().for_each(|role| take(&mut auth.roles, role)),
            Asks::Scheme(name) => take(&mut auth.schemes, name),
            Asks::Policy(name) => take(&mut auth.policies, name),
        }
    }
    is_guarded.then_some(auth)
}

/// The functions among the steps, each once.
///
// port: src/extractors/plugins/go/routes.ts#middlewareCallees@c69dc0d7c26d
pub fn called<'t>(steps: impl IntoIterator<Item = &'t str>) -> Vec<Cow<'t, str>> {
    let mut names: Vec<Cow<str>> = Vec::new();
    for step in steps {
        let Some(name) = js_regex!(r"^([A-Za-z_][\w.]*)\s*(\(|$)").first_group(trim(step)) else { continue };
        let is_none = name.ends_with('.') || name == "func" || is_value_word(name) || is_transparent(name);
        if !is_none && !names.iter().any(|known| known == name) {
            names.push(name.into());
        }
    }
    names
}

/// A name that is a value and never a function.
pub fn is_value_word(name: &str) -> bool {
    // port: src/extractors/plugins/go/routes.ts#NOT_A_FUNCTION@04c8467d876e
    matches!(name, "nil" | "true" | "false" | "iota")
}

/// A call around a handler that makes a handler of another kind of it and does nothing before.
pub fn is_transparent(name: &str) -> bool {
    // port: src/extractors/plugins/go/routes.ts#TRANSPARENT_WRAPPERS@f76b58fdfe24
    const NAMES: [&str; 7] = ["http.HandlerFunc", "HandlerFunc", "http.Handler", "gin.WrapH", "gin.WrapF", "echo.WrapHandler", "adaptor.HTTPHandler"];
    NAMES.contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(written: &str) -> String {
        with_text(written, |text| {
            let mut out = Writer::default();
            Guard::of(text.served.row(0), At { text, row: 0 }).write(&mut out);
            out.finish()
        })
    }

    #[test]
    fn a_name_says_what_is_asked() {
        assert_eq!(told("  gin.Logger( 1,\t2 )"), r#"{"text":"gin.Logger( 1, 2 )"}"#);
        assert_eq!(told("RequireRole('coach', `staff`)"), r#"{"text":"RequireRole('coach', `staff`)","roles":["coach","staff"]}"#);
        assert_eq!(told("RequireRole(coach)"), r#"{"text":"RequireRole(coach)","policies":["RequireRole"]}"#);
        assert_eq!(told("jwtauth.Verifier(key)"), r#"{"text":"jwtauth.Verifier(key)","schemes":["jwtauth.Verifier"]}"#);
        assert_eq!(told("badgeAuthEnabled"), r#"{"text":"badgeAuthEnabled"}"#);
        assert_eq!(told("requireTokenEnabled"), r#"{"text":"requireTokenEnabled","policies":["requireTokenEnabled"]}"#);
    }

    #[test]
    fn who_may_call_is_what_all_steps_ask() {
        with_text("", |text| {
            let of = |written: &'static str| Guard::of(written, At { text, row: 0 });
            let (role, jwt, log) = (of("hasRole(\"coach\", \"coach\")"), of("jwt()"), of("log"));
            assert_eq!(auth(&[log], &[log]), None);
            let one = auth(&[role, jwt, jwt], &[log]).unwrap();
            assert_eq!((one.roles.len(), one.schemes.len(), one.policies.len(), one.inherited), (1, 1, 0, true));
            assert!(!auth(&[], &[jwt]).unwrap().inherited);
        });
    }

    #[test]
    fn a_step_can_be_a_function() {
        let steps = ["auth.Session(db)", " login ", "login", "mws...", "nil", "func() {", "http.HandlerFunc(a)", "a.b[0]", "1"];
        assert_eq!(called(steps), ["auth.Session", "login"]);
    }
}
