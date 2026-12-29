use model::LINE_ENDS;

/// Whether a route answers the verb of a request: it is the same, the route takes any, or they are PUT and PATCH, which Rails and
/// Phoenix bring to one action.
// port: src/extractors/plugins/erb/rails-view-resolver.ts#sameVerb@e971408078cb
// port: src/extractors/plugins/elixir/phoenix-event-resolver.ts#sameVerb@e971408078cb
pub fn same_verb(route: Option<&str>, request: &str) -> bool {
    route.is_none_or(|route| route == request || [route, request].iter().all(|verb| matches!(*verb, "PUT" | "PATCH")))
}

/// Whether a request for a path comes to a route: step by step they are equal, or the step of the route is a parameter and that of
/// the request is not empty. The request may end with one slash more. The TypeScript makes a pattern of the route for this,
/// `^/clubs/[^/]+/?$` of `/clubs/:id`.
pub fn is_served(route: &str, request: &str, is_parameter: impl Fn(&str) -> bool) -> bool {
    let serves = |request: &str| {
        let mut asked = request.split('/');
        route.split('/').all(|step| asked.next().is_some_and(|asked| if is_parameter(step) { !asked.is_empty() } else { asked == step }))
            && asked.next().is_none()
    };
    serves(request) || request.strip_suffix('/').is_some_and(serves)
}

/// A step of a route in Laravel that stands for any: `{club}`, `{club?}`.
pub fn is_braced(step: &str) -> bool {
    step.len() > 1 && step.starts_with('{') && step.ends_with('}') && !step.contains(LINE_ENDS)
}

/// The same in Rails and Phoenix: `:id`, `*path`.
pub fn is_marked(step: &str) -> bool {
    step.starts_with([':', '*'])
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROUTES: [&str; 19] = [
        "",
        "/",
        "//",
        "/clubs",
        "/clubs/",
        "clubs",
        "/clubs/:id",
        "/clubs/:id/kits",
        "/clubs/*path",
        "/:id",
        ":id",
        "/:",
        "/clubs/{club}",
        "/clubs/{club?}/kits",
        "/clubs/{}",
        "/clubs/{",
        "/clubs/{a}b",
        "/clubs/{a\nb}",
        "/a.b/c+(d)|[e]$",
    ];
    const REQUESTS: [&str; 23] = [
        "",
        "/",
        "//",
        "///",
        "/clubs",
        "/clubs/",
        "/clubs//",
        "/Clubs",
        "clubs",
        "x",
        "/x",
        "/x/",
        "/clubs/x",
        "/clubs/x/",
        "/clubs/x//",
        "/clubs/x/kits",
        "/clubs//kits",
        "/clubs/{",
        "/clubs/{}",
        "/clubs/{a}b",
        "/clubs/{a\nb}",
        "/clubs/\n",
        "/a.b/c+(d)|[e]$",
    ];

    #[test]
    fn a_route_serves_what_its_pattern_finds() {
        let mut served = 0;
        for is_parameter in [is_braced, is_marked] {
            for route in ROUTES {
                let steps: Vec<_> = route.split('/').map(|step| if is_parameter(step) { "[^/]+".to_owned() } else { js_regex::escape(step) }).collect();
                let pattern = js_regex::dynamic(&format!("^{}/?$", steps.join("/")), "").unwrap();
                for request in REQUESTS {
                    assert_eq!(is_served(route, request, is_parameter), pattern.test(request), "{route:?} {request:?}");
                    served += usize::from(pattern.test(request));
                }
            }
        }
        assert!(served > 50, "{served}");
    }

    #[test]
    fn a_step_in_braces_is_what_the_pattern_says() {
        for step in ["{a}", "{}", "{", "}", "", "{a", "a}", "{a}b", "{a\nb}", "{a\u{2028}}", "{{a}}"] {
            assert_eq!(is_braced(step), js_regex::js_regex!(r"^\{.*\}$").test(step), "{step:?}");
        }
    }

    #[test]
    fn two_verbs_of_an_edit_are_one() {
        let verbs = ["GET", "PUT", "PATCH", "POST"];
        let alike: Vec<_> = verbs.iter().flat_map(|a| verbs.map(|b| (*a, b))).filter(|(a, b)| same_verb(Some(a), b)).collect();
        assert_eq!(alike, [("GET", "GET"), ("PUT", "PUT"), ("PUT", "PATCH"), ("PATCH", "PUT"), ("PATCH", "PATCH"), ("POST", "POST")]);
        assert!(same_verb(None, "GET"));
    }
}
