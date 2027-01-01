use super::*;
use crate::testkit::with_tree;

fn routes<R>(text: &str, ask: impl FnOnce(&[Route], &[RouteFact]) -> R) -> R {
    with_tree(text, |index| {
        let (mut routes, mut facts) = (Vec::new(), Vec::new());
        index.tree.nodes().for_each(|node| visit_express_route(index, node, &mut routes));
        apply_router_level_guards(index, &mut routes, &mut facts);
        ask(&routes, &facts)
    })
}

/// The method, the path and the handler of each route.
fn told(text: &str) -> Vec<String> {
    let told = |route: &Route| [route.http_method.as_deref().unwrap_or("USE"), &*route.path, route.handler.as_deref().unwrap_or("-")].join(" ");
    routes(text, |routes, _| routes.iter().map(told).collect())
}

/// The path of each route with what stands before it, who may call it and what filters it.
fn before(text: &str) -> Vec<String> {
    let told = |route: &Route| {
        let auth = route.auth.as_ref().map(|auth| [&auth.policies[..], &auth.roles, &auth.schemes].concat().join("+"));
        let filters: Vec<&str> = route.filters.iter().map(|filter| &*filter.text).collect();
        [&*route.path, &route.middleware.join("+"), auth.as_deref().unwrap_or("open"), &filters.join("+")].join(" | ")
    };
    routes(text, |routes, _| routes.iter().map(told).collect())
}

#[test]
fn a_verb_registers_a_route() {
    let text = "app.get('/clubs', listClubs);\napp.POST('/a', add);\napp.post(['/no'], add);\napp.post(`/b`, load, [check, club.add]);\napp.all(/^\\/(cars|vans)$/, show);\napp.head(...paths, show);\napp.get('one', show);\napp.get('/two');\napp.get('/three', rateLimit());\napp.get('/four', withLeague(rateLimit()));\naxios.get('/no', show);\nkitClient.get('/no', show);\napp.put(ClubPaths.EDIT, edit);\nfan.put(ClubPaths.EDIT, edit);\napp.patch('/five', make(5));";
    let expected =
        ["GET /clubs listClubs", "POST /a add", "POST /b club.add", "ALL /cars show", "ALL /vans show", "PUT ${ClubPaths.EDIT} edit", "PATCH /five make"];
    assert_eq!(told(text), expected);
}

#[test]
fn a_wrapper_hands_over_its_handler() {
    let text = "app.get('/a', asyncHandler(list));\napp.get('/b', kit.wrap(safe(club.list)));\napp.get('/c', make(list));\napp.get('/d', other(async (req) => load()));\napp.get('/e', wrap(list, 1));";
    assert_eq!(told(text), ["GET /a list", "GET /b club.list", "GET /c make", "GET /d -", "GET /e wrap"]);
    routes(text, |routes, _| assert_eq!(routes[3].calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["load"]));
}

#[test]
fn a_controller_of_adonis_is_a_handler() {
    let text = "router.get('/a', [ClubsController, 'index']);\nrouter.get('/b', '#controllers/away_clubs_controller.show');\nrouter.get('/c', 'League/ClubsController.show');\nrouter.get('/d', 'clubs.show');\nrouter.get('/e', kit.auth, [league.Cups, \"all\"]);";
    let expected = ["GET /a ClubsController.index", "GET /b AwayClubsController.show", "GET /c ClubsController.show", "GET /e Cups.all"];
    assert_eq!(told(text), expected);
    assert_eq!(before(text)[3], "/e | kit.auth | kit.auth | ");
}

#[test]
fn a_handler_in_place_tells_what_it_takes() {
    let params = |text: &str| {
        routes(text, |routes, _| {
            let told = |param: &RequestParam| [param.binding.unwrap_or("-"), &*param.name, param.of.as_deref().unwrap_or("-")].join(" ");
            routes[0].params.iter().map(told).collect::<Vec<_>>()
        })
    };
    let text = "app.post('/clubs/:id', upload.single('crest'), upload.fields([{ name: 'kit' }]), (req, res) => { find(req.params.id, req.query.page); });";
    assert_eq!(params(text), ["route id -", "query page -", "form crest -", "form kit -"]);
    for (written, schema) in [
        ("validate(Club), save", "Club"),
        ("zValidator('json', Club), save", "Club"),
        ("celebrate({ [Segments.BODY]: Club }), save", "Club"),
        ("valid.body(Club), save", "Club"),
        ("{ schema: { body: Club } }, save", "Club"),
        ("(req) => Club.parse(req.body)", "Club"),
        ("{ schema: { body: } }, validate({ body: }), (req) => Club.parse(req.body)", "Club"),
    ] {
        let params = params(&format!("app.post('/clubs/:id', {written});"));
        assert_eq!(params, [["body body", schema].join(" "), "route id -".into()], "{written}");
    }
    assert!(params("app.post('/clubs/:id', validate(Club, 1), validate('query', Club), save);").is_empty());
}

#[test]
fn guards_and_filters_stand_before_the_routes_below() {
    let text = "app.get('/early', show);\napp.use(requireCoach, express.json(), rateLimit(5));\napp.use('/admin/*', passport.authenticate('jwt'));\napp.get('/clubs', authorize('fan', \"coach\"), show);\napp.get('/admin/kits', show);\napp.get('/:any', show);\nother.get('/x', show);";
    let expected = [
        "/early |  | open | ",
        "/clubs | requireCoach+authorize('fan', \"coach\") | requireCoach+fan+coach | rateLimit(5)",
        "/admin/kits | requireCoach+passport.authenticate('jwt') | requireCoach+jwt | rateLimit(5)",
        "/:any | requireCoach+passport.authenticate('jwt') | requireCoach+jwt | rateLimit(5)",
        "/x |  | open | ",
    ];
    assert_eq!(before(text), expected);
}

#[test]
fn routers_and_guards_have_names_that_say_so() {
    let text = "import fanRouter, { clubRoutes, protectRoutes } from './league';\napp.use('/a', fanRouter);\napp.use('/b', clubRoutes, protectRoutes, compose([requireFan, kit.compose(verifyCup)]));\napp.get('/b/c', show);";
    assert_eq!(before(text).last().unwrap(), "/b/c | protectRoutes+requireFan+verifyCup | protectRoutes+requireFan+verifyCup | ");
}

#[test]
fn a_hook_of_fastify_guards_the_routes_of_its_function() {
    let text = "app.get('/x', show);\nasync function clubs(app) {\n  app.addHook('onRequest', app.requireFan);\n  app.addHook('onSend', requireNothing);\n  app.get('/a', { preHandler: [verifyCoach, () => 1], onSend: verifyNo }, show);\n}\napp.get('/y', show);";
    assert_eq!(before(text), ["/x |  | open | ", "/a | app.requireFan+verifyCoach | app.requireFan+verifyCoach | ", "/y |  | open | "]);
}

#[test]
fn routers_of_a_file_are_put_together() {
    let text = "const clubs = Router(), cups = Router();\ncups.get('/', list);\nclubs.use('/cups', requireFan, cups);\nclubs.get('/:id', show);\napp.use('/api', requireCoach, clubs);\napp.use('/v2', clubs);\napp.use('/far', far);";
    let expected = [
        "/api/cups | requireCoach+requireFan | requireCoach+requireFan | ",
        "/v2/cups | requireFan | requireFan | ",
        "/api/:id | requireFan+requireCoach | requireCoach+requireFan | ",
        "/v2/:id | requireFan | requireFan | ",
        "/far |  | open | ",
    ];
    assert_eq!(before(text), expected);
    // Each on the other: that says nothing of where they stand.
    let circle = "a.get('/x', show);\na.use('/b', b);\nb.use('/a', a);\nb.get('/y', show);";
    assert_eq!(told(circle), ["GET /b/a/x show", "GET /b/y show"]);
    // Each mounted twice on the next: the ways double with every router.
    let doubled: String = (0..30).map(|at| format!("r{}.use('/a', r{at});\nr{}.use('/b', r{at});\n", at + 1, at + 1)).collect();
    assert_eq!(told(&format!("r0.get('/x', show);\n{doubled}")).len(), 4096);
}

#[test]
fn a_router_has_a_prefix() {
    let koa = "const cars = new Router({ prefix: '/cars' });\nconst vans = new KoaRouter();\nvans.prefix('/vans');\ncars.get('/', list);\nvans.get('/:id', show);\nother.prefix('no');\nother.get('/', show);";
    assert_eq!(told(koa), ["GET /cars list", "GET /vans/:id show", "GET / show"]);
    let hono = "import { Hono } from 'hono';\nconst app = new Hono().basePath('/api');\nconst v1 = app.basePath('/v1');\nv1.get('/clubs', list);\napp.route('/cups', cups);\nconst fans = new Hono().get('/', list).post('/', add);\napp.route('/fans', fans);\nexport default new Hono().basePath('/a').basePath('/b').get('/c', list);";
    let mut routes = told(hono);
    routes.sort();
    assert_eq!(routes, ["GET /a/b/c list", "GET /api/fans list", "GET /api/v1/clubs list", "POST /api/fans add", "USE /api/cups cups"]);
    assert!(!told(&hono.replace("'hono'", "'cup'")).contains(&"USE /api/cups cups".to_string()));
}

#[test]
fn a_chain_of_routers_is_the_router_of_its_name_or_module() {
    let text = "const kit = Router().use(clubs).use('/x', players);\nexport default express.Router().use('/y', cups);\nmodule.exports = Router().use(fans);\nmake().use('/z', no);";
    let mut routes = told(text);
    routes.sort();
    assert_eq!(routes, ["USE  clubs", "USE  fans", "USE /x players", "USE /y cups", "USE /z no"]);
}

#[test]
fn a_router_is_known_by_its_type_or_by_what_makes_it() {
    let text = "import express from 'express';\nimport { kit } from './kit';\nfunction one(fans: Router) { fans.get(Paths.A, show); }\nfunction two() { const cups = kit.init('cup'); cups.get(Paths.B, show); return cups; }\nkit.make((cars) => { cars.get(Paths.C, show); });\nfunction no(vans) { vans.get(Paths.D, show); }";
    assert_eq!(told(text), ["GET ${Paths.A} show", "GET ${Paths.B} show", "GET ${Paths.C} show"]);
    assert_eq!(told(&text.replace("'express'", "'hapi'")), ["GET ${Paths.A} show"]);
}

#[test]
fn the_calls_of_a_function_give_its_path_and_its_router() {
    let text = "function show(app, path) { app.get(path, list); }\nfunction clubs(router) { router.get('/list', list); more(router); }\nconst own = express.Router();\nclubs(own);\napp.use('/clubs', requireCoach, own);";
    routes(text, |routes, facts| {
        assert_eq!(routes[0].path_template.as_deref(), Some("${path}"));
        assert_eq!(routes.iter().map(|route| route.owner.as_deref().unwrap_or("-")).collect::<Vec<_>>(), ["fn:show", "fn:clubs", "-"]);
        let told: Vec<_> = facts.iter().map(|fact| [fact.kind, fact.owner.as_deref().unwrap_or("-"), &fact.data.0].join(" ")).collect();
        let expected = [
            r#"express-path-param - {"fn":"show","index":1}"#,
            r#"router-call clubs {"callee":"more","relative":true,"guards":[],"prefix":""}"#,
            r#"router-call - {"callee":"clubs","relative":false,"guards":[{"text":"requireCoach","policies":["requireCoach"]}],"prefix":"/clubs","mounted":{"router":"own","line":5}}"#,
        ];
        assert_eq!(told, expected);
    });
}

#[test]
fn a_chain_of_many_links_is_read() {
    let many = 20_000;
    let chained = ["app", &".get('/a', b)".repeat(many / 10)].concat();
    assert_eq!(told(&chained).len(), many / 10);
    let hono = ["import { Hono } from 'hono';\nconst app = new Hono()", &".get('/a', b)".repeat(300)].concat();
    assert_eq!(told(&hono).len(), 300);
    let composed = ["app.use(", &"compose(".repeat(many), "requireFan", &")".repeat(many + 1), ";\napp.get('/a', b);"].concat();
    assert_eq!(before(&composed), ["/a | requireFan | requireFan | "]);
    let wrapped = ["app.get('/a', ", &"wrap(".repeat(many), "b", &")".repeat(many + 1)].concat();
    assert_eq!(told(&wrapped), ["GET /a b"]);
    let mounts: String = (0..many / 10).map(|at| format!("r{at}.use('/', r{});\n", at + 1)).collect();
    assert_eq!(told(&[&mounts, "r2000.get('/a', b);"].concat()), ["GET /a b"]);
}
