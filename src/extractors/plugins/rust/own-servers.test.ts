import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { rustSpec } from "./index.js";
import { rustMeta } from "./meta.js";

const CANNED = `Router::new().route("/v1/matches", get(|| async { "[]" }))`;

/** The statements of a test that serves `router` on a free port. */
const serve = (router: string) => `
        let app = ${router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();`;

const REQUEST = `client.get(format!("http://{address}/v1/matches")).send().await.unwrap();`;

/** A source file whose inline test module holds one test with `body`; `beside` stands next to the test. */
const inTest = (body: string, beside = "") => `use axum::{routing::get, Router};

pub async fn list_matches() -> &'static str { "[]" }

#[cfg(test)]
mod tests {
    use super::*;
    ${beside}

    #[tokio::test]
    async fn reads_matches() {${body}
    }
}
`.split("\n");

const requests = (lines: string[]) =>
  (rustSpec.extractDataSources!(lines, []) ?? []).filter((r) => r.kind === "api-call" && r.target?.includes("matches"));
const refs = (lines: string[]) => requests(lines).map((r) => r.baseRef ?? null);
const OWN = { kind: "own-server", key: "address" };

describe("a test requesting the server it starts itself", () => {
  it("states it on a request to the address of its listener", () => {
    expect(refs(inTest(`${serve(CANNED)}\n        ${REQUEST}`))).toEqual([OWN]);
  });

  it("states it per argument on a call handing the address to a wrapper", () => {
    const lines = inTest(`${serve(CANNED)}
        let base = format!("http://{address}");
        fetch_matches(&client, &format!("http://{address}"), "token").await;
        fetch_matches(&client, &live_host(), &format!("{base}/v1/matches")).await;`);
    const sites = rustSpec.extractPathArgCalls!(lines).filter((s) => s.callee === "fetch_matches");
    expect(sites.map((s) => s.argBaseRefs)).toEqual([[null, OWN, null], [null, null, expect.objectContaining({ kind: "own-server" })]]);
  });

  it("follows the port, a nested router and handlers of the test or its module", () => {
    const body = `
        async fn one() -> String { canned() }
        let api = Router::new().route("/matches", get(one).post(beside));
        let app = Router::new()
            // canned answers only
            .nest("/v1", api)
            .fallback(|| async { "none" });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        client.get(format!("http://127.0.0.1:{port}/v1/matches")).send().await;`;
    const beside = `fn canned() -> String { "[]".to_string() }\n    async fn beside() -> String { canned() }`;
    expect(refs(inTest(body, beside))).toEqual([{ kind: "own-server", key: "port" }]);
  });

  it("states it for the server of a mock library", () => {
    const body = `
        let server = MockServer::start().await;
        client.get(format!("{}/v1/matches", server.uri())).send().await;`;
    expect(refs(inTest(body, "use wiremock::MockServer;"))).toEqual([{ kind: "own-server", key: "server.uri()" }]);
    // One the file declares may be anything.
    expect(refs(inTest(body, "struct MockServer;"))).toEqual([null]);
  });

  it.each([
    ["the application's own router", serve("league_gateway::app()")],
    ["a router some function builds", serve("build_app()")],
    ["a project router merged in", serve(`${CANNED}.merge(league_gateway::app())`)],
    ["a project service as fallback", serve(`${CANNED}.fallback_service(league_gateway::app())`)],
    ["a project handler", serve(`Router::new().route("/v1/matches", get(list_matches))`)],
    ["a project handler by path", serve(`Router::new().route("/v1/matches", get(super::list_matches))`)],
    ["a handler passing on to the project", serve(`Router::new().route("/v1/matches", get(|| async { list_matches().await }))`)],
    ["a handler passing on through the module's helper", serve(`Router::new().route("/v1/matches", get(beside))`)],
    ["a base bound a second time", `${serve(CANNED)}\n        let address = live_host().await;`],
    ["a base assigned later", `${serve(CANNED).replace("let address", "let mut address")}\n        address = live_host().await;`],
    ["another host", `${serve(CANNED).replace("let address", "let mock")}\n        let address = live_host().await;`],
    ["a local hiding the handler's name", `async fn one() -> String { String::new() }\n        let one = league_gateway::list_matches;${serve(`Router::new().route("/v1/matches", get(one))`)}`],
    ["a listener handed to a helper", serve(CANNED).replace("axum::serve(listener, app).await.unwrap()", "launch(listener).await")],
  ])("states nothing for %s", (_name, setup) => {
    const beside = "async fn beside() -> String { list_matches().await.to_string() }";
    expect(refs(inTest(`${setup}\n        ${REQUEST}`, beside))).toEqual([null]);
  });

  it.each([
    ["a match arm", `match live_host().await {\n            Some(address) => { ${REQUEST} }\n            None => {}\n        }`],
    ["a loop variable", `for address in live_hosts() { ${REQUEST} }`],
    ["an if let", `if let Ok(address) = live_host() { ${REQUEST} }`],
    ["a closure's parameter", `let read = |address: String| client.get(format!("http://{address}/v1/matches")).send();`],
    ["a struct pattern in an arm", `match kickoff() { Live { address } => { ${REQUEST} } _ => {} }`],
    ["an arm after a block arm", `match kickoff() { Off => {} Live { address, .. } => { ${REQUEST} } }`],
    ["an arm after a block-like arm", `match kickoff() { Off => match 1 { _ => {} } Live { address, .. } => { ${REQUEST} } }`],
    ["a tuple pattern in an arm", `match kickoff() { (address, _) => { ${REQUEST} } }`],
    ["an arm with a guard", `match kickoff() { Some(address) if ready(&address, 3) => { ${REQUEST} } _ => {} }`],
    ["an arm of a variant by path", `match kickoff() { Live::Up(address) => { ${REQUEST} } _ => {} }`],
    ["a renamed field", `if let Some(Live { host: address }) = kickoff() { ${REQUEST} }`],
    ["a let else", `let Live::Up { address } = kickoff() else { return };\n        ${REQUEST}`],
    ["a pattern with a range", `if let Live { minute: 1..=45, address } = kickoff() { ${REQUEST} }`],
    ["a struct pattern of a loop", `for Live { address, .. } in kickoffs() { ${REQUEST} }`],
    ["a struct pattern of a closure", `let read = |Live { address, .. }| ${REQUEST}`],
    ["a closure in an arm of two literals", `match word { "home" | "away" => hosts.map(|address| ${REQUEST.slice(0, -1)}), _ => none }`],
    ["a closure after a bitwise or", `run(Kind::A | Kind::B, |address: String| ${REQUEST.slice(0, -1)});`],
  ])("states nothing where %s takes the name", (_name, use) => {
    expect(refs(inTest(`${serve(CANNED)}\n        ${use}`))).toEqual([null]);
  });

  it("states nothing for a router a pattern takes the name of", () => {
    const body = `
        let app = ${CANNED};
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        match boot() { Boot::Ready(app) => { tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }); } }
        ${REQUEST}`;
    expect(refs(inTest(body))).toEqual([null]);
  });

  const PASS_ON = `async fn pass_on(uri: Uri) -> String { reqwest::Client::new().get(format!("{LIVE}{uri}")).send().await.unwrap().text().await.unwrap() }`;
  it.each([
    ["a fallback fn requesting another server", `Router::new().fallback(pass_on)`],
    ["a fallback closure requesting another server", `Router::new().fallback(move |uri: Uri| async move { http.get(format!("{live}{uri}")).send().await.unwrap() })`],
    ["a handler awaiting a client of the project", `Router::new().fallback(|State(league): State<League>, req: Request| async move { league.forward(req).await })`],
    ["a handler awaiting a function of a project type", `Router::new().fallback(|req: Request| async move { League::forward(req).await })`],
    ["a handler awaiting what it was given", `Router::new().fallback(|req: Request| async move { let answer = league.forward(req); answer.await })`],
    ["a handler returning a project future", `Router::new().fallback(move |req: Request| league.forward(req))`],
    ["a handler racing a project future", `Router::new().fallback(move |req: Request| async move { tokio::select! { answer = league.forward(req) => answer, _ = off() => none } })`],
    ["a handler with a deadline on a project future", `Router::new().fallback(move |req: Request| async move { tokio::time::timeout(LIMIT, league.forward(req)).await })`],
    ["a handler redirecting", `Router::new().fallback(|| async { Redirect::temporary(LIVE) })`],
    ["middleware requesting another server", `${CANNED}.layer(axum::middleware::from_fn(pass_on))`],
    ["an unknown layer", `${CANNED}.layer(ForwardLayer::new(real))`],
    ["an unknown layer on one route", `Router::new().route("/v1/matches", get(|| async { "[]" }).layer(ForwardLayer::new(real)))`],
  ])("states nothing for %s", (_name, router) => {
    expect(refs(inTest(`${serve(router)}\n        ${REQUEST}`, PASS_ON))).toEqual([null]);
  });

  it.each([
    ["shared state and a wait", `Router::new().route("/v1/matches", get(move |State(seen): State<Seen>| async move { seen.lock().await.push(1); tokio::time::sleep(PAUSE).await; "[]" })).with_state(seen)`],
    ["a channel and the request's body", `Router::new().route("/v1/matches", get(move |req: Request| async move { let body = axum::body::to_bytes(req.into_body(), 99).await.unwrap(); tx.send(body).await.unwrap(); "[]" }))`],
    ["known layers", `${CANNED}.layer(Extension(seen)).layer(TraceLayer::new_for_http()).layer(axum::middleware::from_fn(beside))`],
  ])("states it for a router with %s", (_name, router) => {
    const beside = "use axum::Extension;\n    use tower_http::trace::TraceLayer;\n    async fn beside(req: Request, next: Next) -> Response { next.run(req).await }";
    expect(refs(inTest(`${serve(router)}\n        ${REQUEST}`, beside))).toEqual([OWN]);
  });

  it("lets the import decide whose server or router a bare name is", () => {
    const kit = `
        let server = MockServer::start().await;
        client.get(format!("{}/v1/matches", server.uri())).send().await;`;
    const own = [{ kind: "own-server", key: "server.uri()" }];
    expect(refs(inTest(kit, "use league_kit::MockServer;\n    use wiremock::matchers::method;"))).toEqual([null]);
    expect(refs(inTest(kit, "use wiremock::matchers::method;"))).toEqual([null]);
    expect(refs(inTest(kit, "use wiremock::{matchers::method, Mock, MockServer};"))).toEqual(own);
    expect(refs(inTest(kit, "use httpmock::prelude::*;"))).toEqual(own);
    const lines = inTest(`${serve(CANNED)}\n        ${REQUEST}`);
    expect(refs(lines.map((l) => l.replace("use axum::{routing::get, Router};", "use axum::routing::get;\nuse league_kit::Router;")).join("\n").split("\n"))).toEqual([null]);
  });

  it("states it in a file of which strings are blanked, and which is read again for that", () => {
    const text = inTest(`${serve(CANNED)}\n        ${REQUEST}`, 'const LINEUP: &str = "one\n  two";').join("\n");
    const read = rustMeta.preprocess!(text, "src/league.rs") as { sourceText: string; postExtract(analysis: object, raw: string): void };
    expect(read.sourceText).not.toBe(text);
    const analysis = extractWithRegex(read.sourceText, "src/league.rs", "rust");
    read.postExtract(analysis, text);
    expect(analysis.dataSources.filter((r) => r.kind === "api-call").map((r) => r.baseRef)).toEqual([OWN]);
  });

  it("states nothing outside a test", () => {
    const lines = `use axum::{routing::get, Router};\npub async fn check() {${serve(CANNED)}\n        ${REQUEST}\n}`.split("\n");
    expect(refs(lines)).toEqual([null]);
  });

  it("reads a file of many servers in one pass per function", () => {
    const servers = Array.from({ length: 1500 }, (_, i) => `
        let app${i} = ${CANNED};
        let listener${i} = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address${i} = listener${i}.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener${i}, app${i}).await.unwrap() });
        client.get(format!("http://{address${i}}/v1/matches")).send().await;`).join("");
    const started = performance.now();
    expect(refs(inTest(servers)).every((r) => r?.kind === "own-server")).toBe(true);
    expect(performance.now() - started).toBeLessThan(5000);
  }, 20000);
});
