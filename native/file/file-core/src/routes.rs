//! What a route has besides its path, whatever framework declares it: who may call it, what its parameters are bound to,
//! and what stands before its handler.

use std::borrow::Cow;

use js_regex::{js_regex, JsRegex};
use model::{RouteFilterKind, Value, Writer};

use crate::records::{write_record, Record};

/// What guards a route, as it is declared.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Guard {
    /// As a reader would know it: `@hasRole(role: "COACH")`.
    pub text: String,
    /// What its name says that it does besides. A guard is made once and stands at every route below it.
    pub kind: Option<RouteFilterKind>,
    /// It lets everyone in, whatever the other guards say.
    pub anonymous: bool,
    pub policies: Vec<String>,
    pub roles: Vec<String>,
    pub schemes: Vec<String>,
    /// The classes of which a method is asked before the route runs: those of `@UseGuards(…)`.
    pub classes: Vec<String>,
}

impl Guard {
    /// A guard that says no more than its text.
    pub fn of(text: impl Into<String>) -> Self {
        let text = text.into();
        Guard { kind: filter_kind(&text), text, ..Guard::default() }
    }

    /// Whether it asks the caller for anything.
    // port: src/extractors/shared/route-metadata.ts#isAuthGuard@70df04f5473a
    pub fn is_auth(&self) -> bool {
        !(self.policies.is_empty() && self.roles.is_empty() && self.schemes.is_empty())
    }
}

/// A parameter and the part of the request that it is read from.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RouteParam<'t> {
    pub name: &'t str,
    /// Its type as it is written, where one is.
    pub kind: Option<Cow<'t, str>>,
    pub binding: Option<&'static str>,
    /// Where it is declared, if that is another file.
    pub declared_in: Option<&'t str>,
    /// The binding is worked out from the path or the type: nothing in the declaration says it.
    pub inferred: bool,
}

impl Record for RouteParam<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("type").text_or_null(self.kind.as_deref());
        out.key("binding").text_or_null(self.binding);
        if let Some(file) = self.declared_in {
            out.key("ref").text(file);
        }
        if self.inferred {
            out.key("inferred").boolean(true);
        }
    }
}

/// What every route says first.
pub struct RouteHead<'t> {
    pub path: &'t str,
    pub method: &'t str,
    pub handler: Option<&'t str>,
    pub line: u32,
}

impl RouteHead<'_> {
    /// Writes it. In `middleware` stand the guards, and behind them what the language itself says there.
    pub fn write<'s>(&self, meta: &'s RouteMeta, besides: impl IntoIterator<Item = &'s str>, out: &mut Writer) {
        out.key("path").text(self.path);
        out.key("httpMethod").text(self.method);
        out.key("kind").text("api");
        out.key("handler").text_or_null(self.handler);
        out.key("calls").empty_list();
        out.key("middleware").list(meta.guards().map(|guard| &*guard.text).chain(besides), |out, text| out.text(text));
        out.key("line").whole(self.line.into());
    }
}

/// The keys of a route that say who may call it and with what.
#[derive(Default)]
pub struct RouteMeta<'t> {
    /// The guards of what the route is declared in, and those of its own.
    pub inherited: &'t [Guard],
    pub own: &'t [Guard],
    /// The version of the interface that it belongs to, and whether it is on its way out of that one.
    pub version: Option<&'t str>,
    pub deprecated: bool,
    pub params: Vec<RouteParam<'t>>,
}

impl RouteMeta<'_> {
    fn guards(&self) -> impl Iterator<Item = &Guard> {
        self.inherited.iter().chain(self.own)
    }

    /// Writes `auth`, `versions`, `deprecatedVersions`, `params` and `filters`, those that there are.
    // port: src/extractors/shared/route-metadata.ts#applyRouteMeta@d4ebb285d996
    pub fn write(&self, out: &mut Writer) {
        if let Some(auth) = Auth::of(self.inherited, self.own) {
            auth.write(out);
        }
        if let Some(version) = self.version {
            out.key("versions").list([version], |out, version| out.text(version));
            if self.deprecated {
                out.key("deprecatedVersions").list([version], |out, version| out.text(version));
            }
        }
        out.some_list("params", &self.params, write_record);
        // port: src/extractors/shared/route-metadata.ts#routeFilters@3e9a852bd990
        let each = self.inherited.iter().map(|guard| (guard, true)).chain(self.own.iter().map(|guard| (guard, false)));
        let filters: Vec<_> = each.filter_map(|(guard, inherited)| Some((guard.kind?, &guard.text, inherited))).collect();
        out.some_list("filters", &filters, |out, (kind, text, inherited)| {
            out.object(|out| {
                out.key("text").text(text);
                kind.write(out.key("kind"), &());
                if *inherited {
                    out.key("inherited").boolean(true);
                }
                if disables_filter(text) {
                    out.key("enabled").boolean(false);
                }
            });
        });
    }
}

/// Who may call a route, by its guards.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Auth<'g> {
    pub policies: Vec<Cow<'g, str>>,
    pub roles: Vec<Cow<'g, str>>,
    pub schemes: Vec<Cow<'g, str>>,
    /// It lets everyone in.
    pub anonymous: bool,
    /// All of it comes from what the route is declared in.
    pub inherited: bool,
}

impl<'g> Auth<'g> {
    /// What the guards of what a route is declared in and its own ones ask for, each once. None without a guard.
    // port: src/extractors/shared/route-metadata.ts#buildAuth@3411c6472c4a
    pub fn of(inherited: impl IntoIterator<Item = &'g Guard>, own: impl IntoIterator<Item = &'g Guard>) -> Option<Self> {
        let mut auth = Auth { inherited: true, ..Auth::default() };
        let mut is_guarded = false;
        let mut take = |guard: &'g Guard| {
            is_guarded = true;
            auth.anonymous |= guard.anonymous;
            for (all, of) in [(&mut auth.policies, &guard.policies), (&mut auth.roles, &guard.roles), (&mut auth.schemes, &guard.schemes)] {
                for text in of {
                    if !all.iter().any(|known| known == text) {
                        all.push(Cow::Borrowed(text));
                    }
                }
            }
        };
        inherited.into_iter().for_each(&mut take);
        let mut has_own = false;
        own.into_iter().for_each(|guard| {
            has_own = true;
            take(guard);
        });
        auth.inherited = !has_own;
        is_guarded.then_some(auth)
    }

    /// The same, held on its own.
    pub fn into_owned(self) -> Auth<'static> {
        let own = |all: Vec<Cow<str>>| all.into_iter().map(|text| Cow::Owned(text.into_owned())).collect();
        Auth { policies: own(self.policies), roles: own(self.roles), schemes: own(self.schemes), anonymous: self.anonymous, inherited: self.inherited }
    }

    /// Writes the key `auth`.
    pub fn write(&self, out: &mut Writer) {
        out.key("auth").object(|out| {
            for (key, all) in [("policies", &self.policies), ("roles", &self.roles), ("schemes", &self.schemes)] {
                out.key(key).list(all, |out, text| out.text(text));
            }
            out.key("anonymous").boolean(self.anonymous);
            out.key("inherited").boolean(self.inherited);
        });
    }
}

type Pattern = fn() -> &'static JsRegex;

/// Words that stand one behind the other in a name.
struct Run {
    words: &'static [Pattern],
    /// It says something only of a name that is called.
    called: bool,
}

const fn run(words: &'static [Pattern]) -> Run {
    Run { words, called: false }
}

/// The words of each kind of filter, in the order in which they are tried.
// port: src/extractors/shared/route-metadata.ts#FILTER_VOCABULARY@45f9746d1e9c
static VOCABULARY: [(RouteFilterKind, &[Run]); 8] = [
    (
        RouteFilterKind::RateLimit,
        &[
            run(&[|| js_regex!(r"^rate$"), || js_regex!(r"^limit(?:s|er|ers|ing)?$")]),
            run(&[|| js_regex!(r"^ratelimit(?:s|er|ers|ing)?$")]),
            run(&[|| js_regex!(r"^throttl\w*$")]),
            run(&[|| js_regex!(r"^slowdown$")]),
            run(&[|| js_regex!(r"^slow$"), || js_regex!(r"^down$")]),
            run(&[|| js_regex!(r"^bucket4j$")]),
            run(&[|| js_regex!(r"^resilience4j$"), || js_regex!(r"^ratelimiter$")]),
        ],
    ),
    (RouteFilterKind::Cors, &[run(&[|| js_regex!(r"^cors$")])]),
    (
        RouteFilterKind::Csrf,
        &[
            run(&[|| js_regex!(r"^anti$"), || js_regex!(r"^forgery$")]),
            run(&[|| js_regex!(r"^antiforgery$")]),
            run(&[|| js_regex!(r"^[cx]srf$")]),
            run(&[|| js_regex!(r"^csurf$")]),
            run(&[|| js_regex!(r"^lusca$")]),
        ],
    ),
    (
        RouteFilterKind::Validation,
        &[
            run(&[|| js_regex!(r"^valid(?:ate|ates|ated|ating|ation|ations|ator|ators)?$")]),
            run(&[|| js_regex!(r"^celebrate$")]),
            run(&[|| js_regex!(r"^zvalidator$")]),
            run(&[|| js_regex!(r"^use$"), || js_regex!(r"^pipes$")]),
            Run { words: &[|| js_regex!(r"^pipe$")], called: true },
        ],
    ),
    (
        RouteFilterKind::Cache,
        &[
            run(&[|| js_regex!(r"^(?:no|api)?cach(?:e|es|ed|ing|eable)$")]),
            run(&[|| js_regex!(r"^etag$")]),
            run(&[|| js_regex!(r"^e$"), || js_regex!(r"^tag$")]),
        ],
    ),
    (
        RouteFilterKind::Transaction,
        &[
            run(&[|| js_regex!(r"^transaction(?:s|al)?$")]),
            run(&[|| js_regex!(r"^unit$"), || js_regex!(r"^of$"), || js_regex!(r"^work$")]),
            run(&[|| js_regex!(r"^unitofwork$")]),
            run(&[|| js_regex!(r"^atomic$")]),
        ],
    ),
    (
        RouteFilterKind::Logging,
        &[
            run(&[|| js_regex!(r"^morgan$")]),
            run(&[|| js_regex!(r"^logging$")]),
            run(&[|| js_regex!(r"^logger$")]),
            run(&[|| js_regex!(r"^audit(?:s|ed|ing|able)?$")]),
            run(&[|| js_regex!(r"^request$"), || js_regex!(r"^log$")]),
            run(&[|| js_regex!(r"^requestlog$")]),
            run(&[|| js_regex!(r"^tracing$")]),
        ],
    ),
    (
        RouteFilterKind::Error,
        &[
            run(&[|| js_regex!(r"^exception$"), || js_regex!(r"^filter$")]),
            run(&[|| js_regex!(r"^exceptionfilter$")]),
            run(&[|| js_regex!(r"^error$"), || js_regex!(r"^handler$")]),
            run(&[|| js_regex!(r"^errorhandler$")]),
            run(&[|| js_regex!(r"^use$"), || js_regex!(r"^filters$")]),
            Run { words: &[|| js_regex!(r"^catch$")], called: true },
        ],
    ),
];

/// What a name of a filter says it does, by the whole words in it: `rateLimit()`, `throttle:60,1`. Only the name before
/// the first `(` or `:` is read, and what is behind it where that name says that filters are given there.
// port: src/extractors/shared/route-metadata.ts#filterKind@96005b6fe034
fn filter_kind(text: &str) -> Option<RouteFilterKind> {
    let Some(cut) = text.find(['(', ':']) else { return kind_of(&name_words(text), false) };
    let callee = &text[..cut];
    let own = kind_of(&name_words(callee), text.as_bytes()[cut] == b'(');
    if own.is_some() {
        return own;
    }
    let open = text.find('(');
    let head = open.map_or(callee, |open| &text[..open]);
    // port: src/extractors/shared/route-metadata.ts#CARRIER_WORDS@5faba6c65b77
    let carries = name_words(head).iter().any(|word| js_regex!(r"^(?:interceptors?|middlewares?|filters?|pipes?)$").test(word.as_str()));
    carries.then(|| kind_of(&name_words(&text[open.unwrap_or(cut)..]), true)).flatten()
}

// port: src/extractors/shared/route-metadata.ts#kindOfWords@841a4e21cb01
fn kind_of(words: &[String], called: bool) -> Option<RouteFilterKind> {
    let stands = |run: &Run| {
        (called || !run.called) && words.windows(run.words.len()).any(|words| run.words.iter().zip(words).all(|(pattern, word)| pattern().test(word.as_str())))
    };
    VOCABULARY.iter().find(|(_, runs)| runs.iter().any(stands)).map(|(kind, _)| *kind)
}

/// The words of a name, in small letters: it is cut at what is neither a letter nor a digit and where a capital begins a
/// word (`ETagCache` is `e tag cache`).
// port: src/extractors/shared/route-metadata.ts#nameWords@34d240da34f2
fn name_words(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let is = |at: usize, class: fn(&u8) -> bool| bytes.get(at).is_some_and(class);
    let small = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let mut spaced = String::new();
    for (at, sign) in text.char_indices() {
        let begins = sign.is_ascii_uppercase() && at > 0 && (is(at - 1, small) || (is(at - 1, u8::is_ascii_uppercase) && is(at + 1, u8::is_ascii_lowercase)));
        if begins {
            spaced.push(' ');
        }
        spaced.push(sign);
    }
    let words = spaced.to_lowercase();
    words.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|word| !word.is_empty()).map(str::to_string).collect()
}

/// Whether a filter turns off what its name says: `SkipThrottle`.
// port: src/extractors/shared/route-metadata.ts#disablesFilter@984e418aacd4
pub fn disables_filter(text: &str) -> bool {
    js_regex!(r"^\s*(?:Disable|Ignore|Skip|Without)", "i").test(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    #[test]
    fn a_filter_is_known_by_its_whole_words() {
        use RouteFilterKind::*;
        for (text, kind) in [
            ("EnableRateLimiting(\"fixed\")", RateLimit),
            ("throttle:60,1", RateLimit),
            ("slow-down", RateLimit),
            ("resilience4jRatelimiter", RateLimit),
            ("cors()", Cors),
            ("ValidateAntiForgeryToken", Csrf),
            ("csrf", Csrf),
            ("validate(schema)", Validation),
            ("pipe(kit)", Validation),
            ("ETagCache", Cache),
            ("UnitOfWork", Transaction),
            ("request_log", Logging),
            ("UseFilters(HttpExceptionFilter)", Error),
            ("catch(goal)", Error),
            // Where the name says that filters are given, those are read.
            ("UseInterceptors(CacheInterceptor)", Cache),
            ("league::middleware('throttle:60,1')", RateLimit),
            ("filter: audit", Logging),
        ] {
            assert_eq!(filter_kind(text), Some(kind), "{text}");
        }
        for text in ["", "getAgeGroups", "scorecard", "pipe", "catch", "scoped('read', validateKit)", "hasRole(\"CORS\")", ":cors", "rate the limit"] {
            assert_eq!(filter_kind(text), None, "{text}");
        }
    }

    #[test]
    fn a_name_is_cut_where_the_patterns_cut_it() {
        const PIECES: [&str; 9] = ["A", "B", "a", "b", "9", "_", "é", "İ", "K"];
        each_text(&PIECES, 6, |name| {
            let spaced = js_regex!(r"([a-z0-9])([A-Z])", "g").replace(name, "$1 $2");
            let spaced = js_regex!(r"([A-Z])([A-Z][a-z])", "g").replace(spaced.as_str(), "$1 $2").to_lowercase();
            let plain: Vec<_> = js_regex!(r"[^a-z0-9]+").split(spaced.as_str(), None).into_iter().flatten().filter(|word| !word.is_empty()).collect();
            assert_eq!(name_words(name), plain, "{name:?}");
        });
    }

    fn guard(text: &str, policies: &[&str], roles: &[&str]) -> Guard {
        let owned = |texts: &[&str]| texts.iter().map(|text| text.to_string()).collect();
        Guard { policies: owned(policies), roles: owned(roles), ..Guard::of(text) }
    }

    fn written(meta: &RouteMeta) -> String {
        Writer::text_of(|out| out.object(|out| meta.write(out)))
    }

    #[test]
    fn the_guards_of_a_route_say_who_may_call_it() {
        let open = Guard { anonymous: true, ..guard("@public", &[], &[]) };
        let coach = guard("@hasRole(role: COACH)", &[], &["COACH", "COACH"]);
        let league = guard("@auth", &["auth"], &["COACH", "REFEREE"]);
        let meta = RouteMeta {
            inherited: std::slice::from_ref(&coach),
            own: &[league, open],
            params: vec![RouteParam { name: "club", kind: Some("ID!".into()), binding: Some("body"), ..RouteParam::default() }],
            ..RouteMeta::default()
        };
        let mut out = Writer::default();
        out.object(|out| RouteHead { path: "/clubs", method: "GET", handler: None, line: 3 }.write(&meta, ["old"], out));
        assert_eq!(
            out.finish(),
            r#"{"path":"/clubs","httpMethod":"GET","kind":"api","handler":null,"calls":[],"middleware":["@hasRole(role: COACH)","@auth","@public","old"],"line":3}"#
        );
        assert_eq!(
            written(&meta),
            r#"{"auth":{"policies":["auth"],"roles":["COACH","REFEREE"],"schemes":[],"anonymous":true,"inherited":false},"params":[{"name":"club","type":"ID!","binding":"body"}]}"#
        );
        let inherited = RouteMeta { inherited: &[coach], ..RouteMeta::default() };
        assert!(written(&inherited).ends_with(r#""anonymous":false,"inherited":true}}"#));
        assert_eq!(written(&RouteMeta::default()), "{}");
    }

    #[test]
    fn a_route_says_its_version_and_where_a_parameter_is_declared() {
        let of = |version, deprecated| RouteMeta { version, deprecated, ..RouteMeta::default() };
        assert_eq!(written(&of(Some("2.1"), false)), r#"{"versions":["2.1"]}"#);
        assert_eq!(written(&of(Some("2.1"), true)), r#"{"versions":["2.1"],"deprecatedVersions":["2.1"]}"#);
        assert_eq!(written(&of(None, true)), "{}");
        let params = vec![RouteParam { name: "limit", declared_in: Some("common/limit.yaml"), ..RouteParam::default() }];
        let params = RouteMeta { params, ..RouteMeta::default() };
        assert_eq!(written(&params), r#"{"params":[{"name":"limit","type":null,"binding":null,"ref":"common/limit.yaml"}]}"#);
    }

    #[test]
    fn a_guard_asks_for_what_it_names() {
        let scheme = Guard { schemes: vec!["bearer".into()], ..Guard::default() };
        assert_eq!([guard("a", &["b"], &[]), guard("a", &[], &["b"]), scheme, Guard::of("auth")].map(|guard| guard.is_auth()), [true, true, true, false]);
    }

    #[test]
    fn a_guard_that_filters_is_a_filter_too() {
        let meta = RouteMeta { inherited: &[guard("throttle:60,1", &[], &[])], own: &[guard("SkipThrottle", &[], &[])], ..RouteMeta::default() };
        let filters =
            r#""filters":[{"text":"throttle:60,1","kind":"rate-limit","inherited":true},{"text":"SkipThrottle","kind":"rate-limit","enabled":false}]}"#;
        assert!(written(&meta).ends_with(filters), "{}", written(&meta));
    }
}
