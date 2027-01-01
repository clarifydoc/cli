//! What an application of Koa does before each route: `app.use(checkSession)` on what `new Koa()` makes. Each route of the
//! project stands behind it.

use js_regex::js_regex;
use lookup::LookupSet;
use model::Writer;

use super::express::{composed_middleware, named_callees};
use super::verb_shapes::is_no_router;
use crate::index::Index;
use crate::records::{Json, RouteFact, Text};
use crate::shared::node_helpers::given;
use crate::syntax::{fields, kinds, Steps};
use file_tree::Node;

/// Tells of what is used by name. The file has to start the server or to mount its routers too, as Express is written like this.
///
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#collectKoaAppMiddleware@58135a14b6e0
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#KOA_IMPORT@5caf30b0f8a3
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#KOA_BOOT@ebf3710d617d
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#KOA_APP@44d218a4da93
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#koaAppNames@e706880a3b33
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#KOA_APP_MIDDLEWARE@f67af66078d2
pub fn collect_koa_app_middleware<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    let (k, f, text) = (kinds(), fields(), index.text);
    let is_koa = js_regex!(r#"(?:from|import)\s+['"]koa['"]|require\s*\(\s*['"]koa['"]\s*\)"#).test(text);
    if !is_koa || !js_regex!(r"\.\s*callback\s*\(|mountRouters\s*\(|createServer\s*\(").test(text) {
        return;
    }
    let made = js_regex!(r"\b(?:const|let|var)\s+(\w+)\s*=\s*new\s+Koa\s*\(", "g").match_all(text);
    let apps: LookupSet<String> = made.filter_map(|app| app.get(1)).map(str::to_lowercase).collect();
    if apps.is_empty() {
        return;
    }
    let mut calls: Vec<Text> = Vec::new();
    for node in index.of_kinds(&[k.call_expression, k.binary_expression]) {
        // What is used on a condition is named before what stands left of the condition.
        let is_condition = node.is(k.binary_expression) && node.text_of(f.operator) == Some("&&");
        let call = if is_condition { node.child_of(f.right, k.call_expression) } else { Some(node).filter(|node| node.is(k.call_expression)) };
        for name in call.map(|call| used_names(call, &apps)).unwrap_or_default() {
            if !calls.contains(&name) {
                calls.push(name);
            }
        }
    }
    if !calls.is_empty() {
        let data = Writer::text_of(|out| out.object(|out| out.key("calls").list(&calls, |out, name| out.text(name))));
        facts.push(RouteFact { kind: "koa-app-middleware", line: 1, data: Json(data), ..RouteFact::default() });
    }
}

/// What `app.use(…)` names, unless it is used for a path only.
///
// port: src/extractors/plugins/javascript/routes/koa-middleware.ts#visitKoaUse@6def100d106e
fn used_names<'t>(call: Node<'t>, apps: &LookupSet<String>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let member = call.child_of(f.function, k.member_expression).filter(|member| member.text_of(f.property) == Some("use"));
    let Some(app) = member.and_then(|member| member.child_of(f.object, k.identifier)).map(|app| app.text().to_lowercase()) else { return Vec::new() };
    if !apps.contains(&app) || is_no_router(&app) {
        return Vec::new();
    }
    let given: Vec<Node> = given(call).collect();
    if given.first().is_none_or(|first| first.is_one_of(&[k.string, k.template_string])) {
        return Vec::new();
    }
    named_callees(&given.into_iter().flat_map(composed_middleware).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn told(text: &str) -> Option<String> {
        with_tree(text, |index| {
            let mut facts = Vec::new();
            collect_koa_app_middleware(index, &mut facts);
            facts.pop().map(|fact| fact.data.0)
        })
    }

    #[test]
    fn an_application_names_what_it_uses() {
        let text = "import Koa from 'koa';\nconst App = new Koa();\nApp.use(session(keys)).use(no);\nApp.use(compose([kit.check, kick]));\nApp.use('/club', no);\nApp.use(async (ctx) => ctx.body);\nfan.use(no);\nApp.use(play), App.use(first) && App.use(second);\nApp.use(play);\nApp.listen(createServer(App.callback()));";
        assert_eq!(told(text).as_deref(), Some(r#"{"calls":["session","kit.check","kick","play","second","first"]}"#));
        for (part, other) in [("'koa'", "'koa-next'"), ("new Koa", "make"), ("const App", "App")] {
            assert_eq!(told(&text.replacen(part, other, 1)), None, "{other}");
        }
        assert_eq!(told(&text.replace("createServer", "make").replace("callback", "make")), None);
        assert_eq!(told("const Koa = require( 'koa' );\nlet map = new Koa();\nmap.use(play);\nmountRouters(map);"), None);
    }
}
