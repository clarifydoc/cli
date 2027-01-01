/** A file of a language with a grammar comes out of its module in Rust as it comes out of TypeScript, to the byte. */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFor } from "../extractors/registry.js";
import { getLanguageForFile } from "../parsers/language-map.js";
import type { FileAnalysis } from "../types/analysis.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { analyzeFileOutcome, type FileTask } from "./file-analyzer.js";
import { hasNativeModule } from "./native-module.js";

/** The modules that were opened, and whether the unit `files` was loaded. */
const { opened, unit } = vi.hoisted(() => ({ opened: new Set<string>(), unit: { isLoaded: false } }));
vi.mock("./regex-file.js", (original) => {
  unit.isLoaded = true;
  return original();
});
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  const nativeInstance = (...given: Parameters<typeof real.nativeInstance>) => {
    opened.add(given[0]);
    return real.nativeInstance(...given);
  };
  return { ...real, nativeInstance };
});

/** What the lines of a Go file say of data, clients, containers and handlers. */
const GO_LINES: Record<string, string> = {
  "garage/lines-data.go": [
    "package garage", "", "import (", '\t"github.com/dapr/go-sdk/client"', '\t"gorm.io/gorm"', ")", "", 'const Topic = "matches"', "const (", '\tbase = "/v1"', '\tClubs = base + "/clubs"', ")", "",
    "func (r *Repo) Find(ctx context.Context, id int, club *Club) error {", '\tr.db.Where("id = ? AND name = ?", id, club.Name).First(&club)', '\trows, err := r.db.Query("SELECT id FROM players WHERE id = $1", id)', "\tdb.Get[Match](ctx, id)", "\treturn r.db.Model(&Match{}).",
    '\t\tWhere("a").', "\t\tUpdate(club)", "}", "", "func send(ctx context.Context) {", '\tq, err := ch.QueueDeclare("goals", true)', '\tch.Consume(q.Name, "")', "\tnc.Publish(Topic, body)", '\tnc.Subscribe(fmt.Sprintf("cup.%d", id), kick)', '\tnc.Publish(goalTopic(id), body)',
    '\tdapr.PublishEvent(ctx, "kit", Topic, body)', '\thttp.Get("https://league.example/v1/clubs")', '\ts.call(ctx, "POST", "/v1/clubs/" + id, nil)', '\tcall(ctx, "POST", "/v1/clubs/" + id, nil)', '\tkey := os.Getenv("CUP_KEY")', "}", "",
    "func (s *Kit) call(ctx context.Context, method, path string, body any) error {", "\treq, _ := http.NewRequest(method, s.baseURL+path, nil)", "\treturn nil", "}", "", 'var api = resty.New().SetBaseURL("https://cup.example")', "",
  ].join("\n"),
  "garage/lines-jobs.go": [
    "package garage", "", 'var set = wire.NewSet(wire.Bind(new(Keeper), new(*Club)), wire.Bind(new(Club), new(Club)))', "var cup = wire.InterfaceValue(new(Keeper), &league.Cup{})",
    'var home = fx.Annotate(NewClub, fx.As(new(Keeper)), fx.ResultTags(`name:"home"`))', "var bay = fx.Annotate(func(a int) *Bay { return nil }, fx.As(new(Mover)))", "var car = fx.Annotate(league.NewCar, fx.As(new(Mover)))", "", "func start() {",
    '\tc.Provide(NewCup, dig.As(new(Keeper)), dig.Name("away"))', '\tc.Provide(NewCup, dig.As(new(Keeper)), dig.Group("all"))', "\tc.Provide(NewBus, dig.As(new(Mover)))", '\tc.AddFunc("@daily", league.Close)', '\tc.AddJob("0 30 * * *", func() { kick() })',
    '\ts.Every(1).Day().At("10:30").Do(closeBooks)', "\ts.NewJob(gocron.DurationJob(10*time.Second), gocron.NewTask(&report, 1))", "}", "", "func NewClub() Keeper { return &Club{} }", "func NewCup() (Cup, error) { return c, nil }", "func NewBus() Mover { return b }", "type Cup struct{}", "",
  ].join("\n"),
  "garage/src/requests.rs": [
    "use reqwest::Client;", "use crate::schema::clubs::dsl::*;", "", "pub struct Api;", "impl Api {",
    '    fn at(&self, origin: &str, path: &str) -> String { format!("{origin}/v1{path}") }', "    pub async fn ask(&self, client: &Client, method: Method, path: &str) -> Response {", "        client.request(method, self.at(LIVE, path)).send().await", "    }",
    "    pub async fn every(&self, client: &Client, id: u8) {", '        let url = format!("{}/v1/cups/{}?all=1", LIVE, id);', "        client", "            .get(&url)", "            .send().await;", '        client.post(self.at(LIVE, "/é/🏆")).send().await;', '        self.ask(client, Method::PUT, "/cars").await;', "    }", "}", "",
    "fn told(conn: &mut Connection) {", "    clubs.filter(id.eq(1)).load::<Club>(conn);", "    diesel::update(players::table).set(a);", '    let sql = r#"', "        SELECT name", '        FROM shirts"#;', '    channel.basic_publish("", "goals");', '    std::env::var("CUP_URL");', "}", "",
  ].join("\n"),
  "garage/src/own.rs": [
    "#[cfg(test)]", "mod tests {", "    use wiremock::{matchers::method, MockServer};", "    #[tokio::test]", "    async fn asks_itself() {", "        let server = MockServer::start().await;", '        client.get(format!("{}/v1/clubs", server.uri())).send().await;',
    "        let app = axum::Router::new().fallback(|| async { canned() });", '        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();', "        let address = listener.local_addr().unwrap();", "        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });",
    '        client.get(format!("http://{address}/v1/cars")).send().await;', '        fetch_clubs(&client, &format!("http://{address}"), "/cars").await;', '        client.get(format!("http://{live}/v1/cars")).send().await;', "    }", '    fn canned() -> &\'static str { "[]" }', "}", "",
  ].join("\n"),
  // No tree is made of it, so what is no Go is read as well.
  "garage/lines-made.go": '// Code generated by kit. DO NOT EDIT.\npackage garage\n\nfunc start() {\n\tc.AddFunc("@hourly", a.)\n}\n',
  // A `//` before a U+2028 cuts nothing of its line.
  "garage/lines-ends.go": [
    "package garage", "", "func open() {} // \u2028{", 'const Base = "/api"', "", "func visit(clubURL string, club *Club) {", '\tuse("/clubs") // a\u2028 use("/cars")', "\tx := 1 // a\u2028 }", '\treq, _ := http.NewRequest("GET", clubURL, nil)',
    "\tsess.Get(club) // a\u2028 club = x", '\tsess.Where("a = ?", club.Name). // a\u2028', "\t\tFind(&all)", "}", "",
  ].join("\n"),
  // A string that an apostrophe opens and nothing closes, in every reader that counts braces, and raw strings that end with a backslash.
  "garage/lines-open.go": [
    "package garage", "", 'import (\n\t"net/http"\n\n\t"github.com/gin-gonic/gin"\n)', "", "func topic() string {", `\t// The kit's card: {${'\\"a\\": '.repeat(100)}}`, '\treturn "goals"', "}", "", "var Topic = topic()", "",
    "func Serve(r *gin.Engine) {", '\tcup := r.Group("/cup")', "\t{", `\t\t// The kit's card: {${'\\"a\\": '.repeat(100)}}`, '\t\tcup.GET("/clubs", List)', "\t\tkick(`{\\`, '}', `\\`)", '\t\tcup.GET("/cars", List)', "\t}", "}", "",
    "func ask(path string) {", "\tkick(`{\\`)", '\thttp.Get("http://league.example" + path)', "}", "", 'func rest() { ask("/bays") }', "",
  ].join("\n"),
  // Addresses of requests that are put together, over lines, with marks inside of texts, and some that say nothing.
  "garage/lines-addresses.go": [
    "package garage", "", 'import (\n\t"fmt"\n\t"net/http"\n\n\t"github.com/go-resty/resty/v2"\n)', "", 'const carsPath = "/cars"', "", "func (g *Garage) load(ctx context.Context, id, address string) {",
    '\thttp.Get("http://garage.example/cars/" + id + "/bays")', '\tg.http.Post(fmt.Sprintf("%s/cars/%05d/%[2]d%%20km/%[9]s", g.base+"/v1", id), "é🚗", nil)', '\tclient.Get("/cars/" + // a car, here\r', '\t\tname("a+b\\"", `)`, \')\') + "/bays")',
    '\thttp.Get(\n\t\tfmt.Sprintf(\n\t\t\t"/cars/%s/%d",\n\t\t\tid, // which\n\t\t\tcount(\n\t\t\t\tid),\n\t\t),\n\t)', '\thttp.Get("/cars?sort=a+b,c)")', "\thttp.Get(`/cars/${all}`)", '\thttp.Get("")', '\thttp.Get("/cars/" + key{id}.text)',
    '\thttp.Get(fmt.Sprintf("%s%s", g.base, id))', "\thttp.Get(fmt.Sprintf(layout, id))", '\thttp.Get(fmt.Sprintf("/cars/%s/%s", all...))', '\thttp.Get("/cars/" + "open)', "\taddress = g.base + `/cars/` +\n\t\tid // one", "\tclient.Delete(address)", "\tpath :=\n\t\t\"/bays/\" + id",
    '\treq, err := http.NewRequest("GET", path, nil)', '\treq, err = http.NewRequestWithContext(ctx, http.MethodPut, fmt.Sprintf("%s/bays/%v", g.base, id), body)', '\treq, err = http.NewRequest("POST",\n\t\tg.base+"/bays", body)', '\treq, err = http.NewRequest("POST", id, body)',
    '\tclient.R().SetBody(car).Put("/cars/" + id)', "\tclient.R().\n\t\tSetBody(car).\n\t\tPost(carsPath)", '\tclient.R().\n\t\tGet("/cars/" +\n\t\t\tid)', "\tclient.R().Get(GetAddress())", '\task(fmt.Sprintf("/api/bays/%[1]s/%s/%%", id, g.name()))', "}", "",
  ].join("\n"),
  // Addresses that a local holds: set in blocks that are closed or stand beside, bound to something else, added to; and clients of a store.
  "garage/lines-held.go": [
    "package garage", "", 'import (\n\t"fmt"\n\t"net/http"\n)', "", 'func early(path string) {', '\tpath = "/first" + path', "}", 'func one(path string) { http.Get(path) }', "", "func (g *Garage) held(id, address string) {",
    '\tpath := g.base + "/cars"', "\tif id == \"\" {", '\t\tpath := "/errors"', "\t\tlog(path)", "\t}", "\thttp.Get(path)", '\tpath += "/é🚗" // more', "\tpath = fmt.Sprintf(\"%s/%*d/%[1]s\", path, 5, id)", "\tg.client.Get(path)", '\thttp.Get(path + "/bays")',
    "\tif old {", '\t\tpath = "/old"', "\t} else if path := next(); path != \"\" {", "\t\tlog(path)", "\t} else {", "\t\thttp.Get(path)", "\t}", "\tswitch id {", '\tcase "a":', '\t\tpath = "/a"', "\t\thttp.Get(path)", '\tcase "b":', "\t\thttp.Get(path)", "\tdefault:", "\t\tif id > path {\r", "\t\t\thttp.Get(path)\r", "\t\t}", "\t}",
    "\teach(func(id int, path string) {", "\t\thttp.Get(path)", "\t})", "\tfor _, path := range g.all {", "\t\thttp.Get(path)", "\t}", "\thttp.Get(path)", "\tpath, err := g.build()", "\thttp.Get(path)", '\tpath += "/late"', "\thttp.Get(path)", "\tvar path string", "\tg.client.Get(path)", '\tpath = path + path + "/x"', "\thttp.Get(path)",
    '\tg.cacheClient.Get("cars/" + id)', '\tg.Redis.client.Get("/cars/" + id)', '\tg.cacheClient.Get("https://garage.example/" + id)', '\tcarKey := "/cars/" + id', "\tg.client.Get(carKey)", '\tg.client.Get("")', '\thttp.Get("/cars/" + ids[i+1] + cut(id, \'"\') + "/bays")', '\thttp.Get(/* the "first" */ fmt.Sprintf(g.base+"/cars/%s", id))',
    "\thttp.Get(\"/cars/\" +", ...Array.from({ length: 9 }, (_, part) => `\t\tpart${part} +`), '\t\t"/bays")', ...Array.from({ length: 40 }, (_, part) => `\taddress = address + address + "/${part}"`), "\thttp.Get(address)", "}", "",
  ].join("\n"),
  "garage/lines-handlers.go": [
    "package garage", "", "func Show(c *gin.Context) {", "\tvar club Club", "\tif err := c.ShouldBindJSON(&club); err != nil {", '\t\tc.JSON(http.StatusBadRequest, gin.H{"message": "é", "code": 1})', "\t}", '\tid, page := c.Param("id"), c.Query("page")',
    "\tc.JSON(200, gin.H{})", "\tc.Status(201).JSON(club)", "\tc.Status(204)", "}", "", "func List(w http.ResponseWriter, r *http.Request) {", "\tvars := mux.Vars(r)", "\tq := r.URL.Query()", '\tuse(vars["club"], q.Get("size"))', "\tw.WriteHeader(http.StatusAccepted)", "\tjson.NewEncoder(w).Encode([]Club{a})", "}", "",
  ].join("\n"),
};
/** Go files with routes and models that no fixture has. */
const REGISTERING: Record<string, string> = {
  "garage/models.go": [
    "package garage", "", 'import "example.com/league/orm"', "", "type Club struct {", '\tID      int       `orm:"auto"`', '\tCoach   *Coach    `orm:"rel(fk);column:coach_id"`', '\tPlayers []*Player `orm:"reverse(many)"`', "\tBays    []Bay", "}", "",
    'type Coach struct {\n\tClub *Club `orm:"reverse(one)"`\n}', "", "type Player struct {\n\tName string\n}", "", 'type Bay struct {\n\tName string `xorm:"unique"`\n}', "", "type Car struct {\n\tName string\n}", "",
    'func (*Bay) TableName() string {\n\treturn "bays"\n}', "", "func init() {\n\torm.RegisterModel(new(Player),\n\t\t&Club{})\n}", "",
  ].join("\n"),
  "garage/routes.go": [
    "package garage", "", 'import (\n\t"net/http"\n\n\t"github.com/gorilla/mux"\n)', "", "func Serve(h *Hall) {", "\tr := mux.NewRouter()", '\tr.Methods("get", http.MethodPut, "KICK").Path("/clubs").HandlerFunc(h.List)', '\tr.HandleFunc("/cars", h.Cars).Methods(http.MethodPost)', "}", "",
  ].join("\n"),
  "garage/operations.go": [
    "package garage", "", 'import (\n\t"net/http"\n\n\t"github.com/danielgtaylor/huma/v2"\n)', "", "func Serve(api huma.API, of func() Club, hall string) {", "\tname := of().Name()", "\tlast := of().Name()", '\tlast = low(last)',
    '\thuma.Register(api, huma.Operation{Method: http.MethodGet, Path: "/a/" + name}, Show)', '\thuma.Post(api, "/b/"+hall+"/"+last, Add)', "}", "",
  ].join("\n"),
  // The second path is a call of a member, the third one holds white space of its own.
  "garage/samples.go": [
    "package garage", "", 'import "github.com/gin-gonic/gin"', "", "func Serve(r *gin.Engine) {", '\tg := r.Group("/漢 d.x(")', '\tg.GET("🏆 b.f(", Show)', '\tr.GET("/a\u00a0b", Show)', '\tclubs.Serve(r.Group("é a.b("))', "}", "",
  ].join("\n"),
  // No tree is made of it, so white space that is no Go is read as well.
  "garage/made.go": [
    "// Code generated by kit. DO NOT EDIT.", "package garage", "", "func Serve(s *Server) {", "\tadd(Show\u00a0/* é */, /* 漢\u00a0 */ List)", "\tpb.RegisterClubServer(s, &Hall\u00a0/* é */{})", "\tpb.RegisterCarServer(s, &Hall/* é */{})", "}", "",
  ].join("\n"),
};
/** What a Rust file says of its modules, types, functions and calls; nothing that is not read there yet (native/file/file-rust/src/program.rs). */
const RUST_LINES: Record<string, string> = {
  "garage/src/club.rs": [
    "//! The clubs of a league.", "use std::sync::{Arc, Mutex};", "use crate::league::{self, Table as Standings};", "pub use super::kit::*;", "extern crate cup_core as cup;", "", "mod shirts;", '#[path = "../bays/first.rs"]', "pub(crate) mod bay;", "",
    "/// One club. And more.", "#[derive(Debug, Clone)]", "pub struct Club<'a, T> {", "    pub name: String,", "    /// Who trains it.", '    #[serde(rename = "é🏆")]', "    coach: Option<Arc<Coach>>,", "    players: HashMap<String, Vec<Player>>, // all of them", "    table: Mutex<Standings>,", "}", "",
    "pub struct Shirt(u8, String);", "enum Goal { Case(u8), Return, Own { by: Player } }", "", "pub trait Ranked: Send + Sync {", "    const TOP: u8 = 1;", "    fn rank(&self) -> u8;", "    fn is_first(&self) -> bool {", "        self.rank() == Self::TOP", "    }", "}", "",
    "impl<'a, T: Clone> Club<'a, T> {", "    /// Builds one.", "    pub fn new(name: &str, coach: Arc<Coach>) -> Self {", '        let table = league::Table::open(name).unwrap_or_default();', "        Self { name: name.to_string(), coach: Some(coach), players: HashMap::new(), table: Mutex::new(table) }", "    }",
    "    pub async fn kick_off(&mut self, at: u64) -> Result<Goal, Error> {", "        if let Some(coach) = self.coach() {", "            coach.shout(at)?;", "        }", "        for (name, squad) in self.players().iter_mut() {", "            squad.iter().filter(|p| p.fit && !p.banned).for_each(|p| p.run(name));", "        }",
    "        match self.table().lock().unwrap().first() {", "            Some(1..=3) if at > 3 => Ok(Goal::Case(1)),", '            None | Some(_) => { log::warn!("none of {}", self.name()); Err(Error::late(at)) }', "        }", "    }", "}", "",
    "impl<T> Ranked for Club<'_, T> {", "    fn rank(&self) -> u8 { <Self as Ranked>::TOP + self::count(&self.name()) }", "}", "", "pub(super) fn count(name: &str) -> u8 { name.len() as u8 }", "",
    "type Squad = Vec<Player>;", "static LAST: Option<Squad> = None;", 'const SONG: &str = r#"', "fn sung() { loud(); }", '"#;', "",
  ].join("\n"),
  "garage/src/bay.rs": [
    "macro_rules! park {", "    ($car:expr) => { $car.park() };", "}", "", "mod inner {", "    use super::*;", "    pub fn wash(car: &Car) { car.rinse().dry::<Air>(2).unwrap(); super::wax(car) }", "    pub mod deep { pub fn wax() {} }", "}", "",
    '#[cfg(feature = "wax")]', "fn wax(car: &Car) { inner::deep::wax(); park!(car); }", '#[cfg(not(feature = "wax"))]', "fn wax(_: &Car) {}", "",
    "fn open(garage: &Garage) -> impl Iterator<Item = Car> + '_ {", "    let cars = garage.cars();", "    let Car { wheels, .. } = &cars[0];", "    let first = cars.get(0).cloned().unwrap_or_else(|| Car::with(wheels.len()));", "    while let Some(car) = garage.next() { if car.is_new() { break; } else { continue } }",
    "    let turn = move |car: Car| async move { car.turn().await };", '    std::fs::read_to_string(include_str!("../kits/é.txt")).ok();', "    unsafe { rust(LAST) }", "    turn(first); cars.into_iter()", "}", "",
    "#[cfg(test)]", "mod tests {", "    use super::*;", "", "    #[test]", '    #[should_panic(expected = "full")]', "    fn parks_a_car() { let garage = Garage::default(); assert_eq!(open(&garage).count(), 1); }", "", "    #[tokio::test]", "    async fn turns() {}", "}", "",
  ].join("\n"),
  // No tree is made of it, so what is no Rust is read as well.
  "garage/src/made.rs": "// @generated by kit. DO NOT EDIT.\npub struct Car { pub name: String, }\nimpl Car {\n    fn park(&self) { self.bay().open(a.); }\n}\nmod a { mod b;\n",
  "garage/src/marked.rs": "\ufeffpub fn kick(a: &'static str) -> u8 {\r\n    pass(a)\r\n}\r\n",
  // The tree has an error: the functions and calls are those of the lines.
  "garage/src/torn.rs": "fn park(club: &Club) -> u8 {\n    if club.full() { return wash(club); }\n    club.fold(\n}\n",
  "garage/src/empty.rs": "",
};
/** The tables of Rust files, and what their functions store and read. */
const RUST_TABLES: Record<string, string> = {
  // No tree is made of this one and the models: a table that nothing closes and a type of nothing are errors.
  "garage/src/schema.rs": [
    "// @generated by kit. DO NOT EDIT.", "diesel::table! {", "    #[cfg(any())]", "    // clubs (id) {", "    club_kits (id) {", "        id -> Int4, // the key", "        size -> Nullable<", "            Array<Text>>,", "        #[max_length = 9]", "        id -> Text,", "        city -> Text", "    }", "}",
    "table! { /* } */", "  Press { /*", " } */ id -> Int4, // }", "    a -> Text, b -> Int4,", "    c -> ,", '    name -> "}", /* a */', "    d -> Nullable<Text>, e -> Vec<Text>,", "  }", "}", "", "// table!", "car {", "}", "table! {", "  goals {", "/*", " }", "}", "*/ }", "}", "table! { bays (id) { id -> Int4, } }",
    "joinable!(players -> clubs (club_id));", "diesel::joinable!(", "  goals -> matches(played_in)", ");", "joinable!(a -> b);", "allow_tables_to_appear_in_same_query!(clubs, press,);", "allow_tables_to_appear_in_same_query!(a, b, c);",
    "table! {", "  trainers (id) {", "    id -> Int4,", "",
  ].join("\n"),
  "garage/src/players.rs": [
    "use diesel::prelude::*;", "", "#[derive(Queryable)]", "#[belongs_to(super::clubs::HomeClub)]", '#[table_name = "players"]', "pub struct Player {", "    id: i32,", "}", "", '#[belongs_to(Car, foreign_key = "main_car")]', "struct Garage;", "",
    "#[belongs_to(::)]", "#[belongs_to(Club)]", "",
  ].join("\n"),
  "garage/src/models.rs": [
    "// @generated by kit. DO NOT EDIT.", "use sea_orm::entity::prelude::*;", "", "#[derive(Clone,", "  DeriveEntityModel)]", '#[sea_orm(table_name = "match_reports")]', "pub struct Model {", "    #[sea_orm(primary_key)]", "    pub id: i32,", "    pub(crate) note: Option<String>,",
    "    pub kits: Vec<Box<league::Kit>>, pub shirt: &'static mut str,", '    #[sea_orm(has_many = "x")]', "    pub goals: i32,", "    pub club: Related<Club>,", "    pub id: i64,", "    pub by: HashMap<String, Player>,", "    pub at: (i32, i32),", "    pub none: Option< >,", "}", "",
    "#[derive(DeriveEntityModel)] struct player { name: String, age: i32 }", "struct Car { id: i32 }", "", "pub enum Relation {", "    #[sea_orm(", '        belongs_to = "super::clubs::Entity",', '        from = "Column::HomeClubId",', '        to = "super::clubs::Column::Id",', "        optional", "    )]", "    HomeClub,",
    '    #[sea_orm(has_many = "super::clubs::Entity")]', "    Clubs,", '    #[sea_orm(has_one = "crate::car::Entity")] Car,', '    #[sea_orm(relation = "Entity")]', "    Own,", '    #[sea_orm(has_one = "::")]', "    Garages,", '    #[other(has_one = "a")]', "    Bay,", "    Plain,", "}", "",
    "#[sea_orm(table_name = NAME)]", "struct Model;", "",
  ].join("\n"),
  "garage/src/counts.rs": [
    "use league::{stats, cup as round, TOTAL};", "", "static mut GOALS: u32 = 0;", "", "impl Club {", "    fn score(&mut self, kit: &mut Kit, soft: &Soft) {", "        self.name = n; *self.goals += 1;", "        self.list[i] = x; if a { self.stats.goals <<= 1 }", "        self.stats.borrow_mut().goals += 1;",
    "        kit.size = 1; kit.write().expect(\"no\").size = 1;", "        unsafe { GOALS += 1; stats::TOTAL = 0; round::a::TOTAL = 1; crate::cup::TOTAL = 1; TOTAL = 1; }", "        let a = self.stats.goals + kit.name.len(); self.kick(kit.city);", "    }", "}", "",
    "trait Ranked<T> { fn rank(&self) -> T; }", "impl dyn Ranked<u8> {", "    #[cfg(any())]", "    fn first(&self, kit: &Kit) -> u8 { self.rank() + kit.size }", "}", "",
  ].join("\n"),
};
/** Routers, applications and handlers of Rust, with what a request brings into them. */
const RUST_WEB: Record<string, string> = {
  "garage/src/web.rs": [
    "use axum::{extract::{Json, Path, Query, State}, routing::get, Router};", "use crate::league::{kits::router as kit_router, bays};", "use rocket::form::Form;", "pub use bays::routes as bay_routes;", "",
    "pub fn clubs() -> Router<App> {", "    Router::new()", '        .route("/", get(list).post(handlers::add))', '        .route(', '            "/:id", // one', "            get(club).delete(|| async { 1 }),", "        )", "        .route_layer(from_fn_with_state(app, require_auth))", '        .route("/open/{*rest}", get(open))', "}", "",
    "pub fn app() -> Router {", '    let kits = Router::new().route("/kits", get(kits)).layer(TraceLayer::new());', "    let kits = kits.merge(bays::router());", '    let api = Router::new().nest("/clubs", clubs()).merge(kits);', '    Router::new().nest("/api/", api).nest_service("/é🏆", kit_router(1))', "        .merge(crate::pitch::routes())", "}", "",
    '#[get("/{id}?a")]', "/// One of them.", "async fn find(id: web::Path<u32>, web::Query(q): web::Query<Kit>, who: Option<Claims>) {}", "async fn kick() {}", "fn serve() {", "    App::new()", "        .wrap(Logger::default())", "        .service(", '            web::scope("/cars")', "                .wrap(HttpAuthentication::bearer(check))", "                .service(find)", "                .configure(bays::config)", '                .route("/kick", web::post().to(kick)),', "        )", '        .service(web::resource("/fans").route(web::get().to(fans)))', "}", "",
    '#[rocket::post("/clubs/<id>/<rest..>?<page>", data = "<form>")]', '#[has_role("admin")]', "fn add(id: u32, rest: PathBuf, page: u8, form: Form<Kit>, who: CoachToken) {}", '#[route("/any", method = "GET", method = "put")]', "fn any() {}", "",
    "fn rocket() -> _ {", '    rocket::build().mount("/v1", routes![add, league::any]).mount([BASE, "/v2"].concat(), rocket_kits())', "}", "fn rocket_kits() -> Vec<rocket::Route> { let mut all = routes![any]; all.append(&mut bay_routes()); all }", "",
  ].join("\n"),
  "garage/src/handlers.rs": [
    "use axum::response::Redirect;", "",
    "async fn club(Path((q, page)): Path<(String, u32)>, State(db): State<Db>, body: String) -> impl IntoResponse {", '    let mut line = format!("é🏆 {}", q);', '    line.push_str("a");', "    Command::new(&line);", '    Command::new("sh").arg("-c")', '        .arg(format!("kick {body}"));', "    if !is_valid_kit(&body) { return Err(1); }", "    Command::new(body);", "    wash(1, &q);", "    bays::store(page, q.trim());",
    '    let to = match page { 1 => "/", _ => &q };', "    Redirect::to(to)", "}", "", "fn wash(turns: u8, car: &str) {", "    let name = car.to_owned();", "    Command::new(name);", "}", "",
  ].join("\n"),
  // A path is cut from its start: three colons stand in what a macro is given.
  "garage/src/odd.rs": '#[derive(kits:::Home, league::Away)]\nstruct Car;\npass! {\nuse kits:::home;\n}\nfn app() -> Router {\n    Router::new().nest("/a", clubs::all())\n}\n',
  // The grammar alone takes `&raw.len()` for an error.
  "garage/src/raw.rs": "async fn club(axum::Json(q): axum::Json<String>) {\n    pass(&raw.len());\n    Command::new(q);\n}\n",
};
/** The files of a project, those that are read by a grammar and those that they name. */
const FILES: Record<string, string> = {
  "garage/kickoff.sh": [
    "#!/bin/bash", "", "# Kicks the match off. Then more.", "# @param none", "kickoff() {", "  sudo -u coach docker ps; env CUP=1 make -s", '  echo "$(whistle)" | tee log', "  if away && home || draw; then", "    for club in a b; do (while rain; do wait_for \"$club\"; done); done",
    "  elif [[ -n $x ]]; then case $x in a) shoot;; b|c) pass;; esac", "  fi", "  inner() { throw_in; }", "}", "function rest ( halftime )", 'swap() { :; } > "$(target)"', "Club.find; kit.map; 🏆 \"é\"; go-far", "",
  ].join("\n"),
  "garage/imports.sh": 'DIR=$(cd "$(dirname "$0")" && pwd)\nsource "$DIR/lib/kit.sh"\n. ./lines.sh\nsource pitch/goal.sh\nsource ./\nsource /etc/profile\nbash tidy.sh\n./run/away.sh a\nsource pitch/goal.sh\nsource vue/x.sh\n',
  "garage/folders.sh": [
    "#!/bin/bash", "# Says which club plays.", "kick_off() { play; }", "DIR=$(dirname \"$0\")", "$DIR/tools/wash.sh", '"${DIR}"/tools/dry.sh --all', 'sudo "$DIR/park.sh"', "HERE=\"$( cd -P -- \"$(dirname -- \"${BASH_SOURCE[0]:-$0}\")\" >/dev/null 2>&1 && pwd -P )/\"",
    'ROOT="$(cd "$HERE/../.." && pwd)"', 'KIT="$ROOT/kits/kit.sh"', 'source "$KIT"', '"${0%/*}/stop.sh"', '"./tools/tow.sh"', 'DIR="$(readlink -f "${DIR}")"', "$DIR/é.sh; $DIR/still.sh", "DIR=/opt/car wash", "$DIR/tidy.sh", "DIR=/opt/garage", "$DIR/none.sh; $GARAGE/none.sh; $DIR",
    'CAR=$(cd "$(dirname "$1")" && pwd)', "$CAR/none.sh", "",
  ].join("\n"),
  "garage/ways.sh": [
    'FILE="${BASH_SOURCE[0]}"', 'while [ -h "$FILE" ]; do', '  HERE=$(cd -P "$(dirname "$FILE")" && pwd)', '  FILE=$(readlink "$FILE")', "done",
    'HERE=$(cd -P "$(dirname "$FILE")" && pwd)', '. "$HERE/a1.sh"', 'if [ ! -d "$HERE" ]; then HERE=$PWD; . "$HERE/none.sh"; fi', '. "$HERE/a2.sh"',
    '[ -d "$HERE" ] || HERE=/opt', "pack() { local HERE=/tmp KIT; KIT=$HERE; }", "( HERE=/tmp; $HERE/none.sh )", "X=$(HERE=/tmp; wash)", '. "$HERE/a3.sh"',
    "case $1 in", "  a) UP=$(dirname $HERE) ;;", "  *) UP=/opt ;;", "esac", "$UP/b1.sh", 'if [ "$1" ]; then UP=/opt; elif wash; then UP=/srv; else UP=/tmp; fi', "$UP/none.sh",
    "while wash; do HERE=$(dirname $HERE); done", "$HERE/none.sh", "KIT=${0%/*}", "KIT+=/kits", "$KIT/b2.sh", "KIT=${KIT%/*}", "KIT=${KIT%/*}", "$KIT/b3.sh",
    "for KIT in /opt/*; do $KIT/none.sh; done", "KIT=${0%/*}; read -r KIT", "$KIT/none.sh", "KIT=${0%/*}", "unset KIT", "$KIT/none.sh", "$(dirname ${BASH_SOURCE[1]})/none.sh",
    '$(dirname "$0" | xargs dirname)/none.sh', "'${0%/*}/none.sh'", '"$(dirname "${0%/*}")/b4.sh"', "${0%/x}/none.sh", "",
  ].join("\n"),
  "garage/spelled.sh": [
    'KITS="$(dirname "$0")/kits"', 'if wash; then KITS="$(realpath "$KITS")"; else KITS="${KITS%/}/"; fi', 'source "$KITS/a1.sh"', '"${KITS}a2.sh"', 'KITS=$( cd "$KITS" || exit 1 ; pwd -P )', 'bash "$KITS/a3.sh"',
    "HERE=`dirname $0`", "HERE=`cd $HERE && pwd || exit 1`", 'SCRIPT="$HERE/b1.sh"', "sh $SCRIPT --fast", "`dirname $0`/b2.sh", '. "$(dirname "${BASH_SOURCE[@]}")/b3.sh"', ". `dirname $0)/none.sh",
    '[ -d /opt ] && HERE=/opt && . "$HERE/none.sh" && wash || . "$HERE/c1.sh"', 'wash || HERE=/opt && . "$HERE/c2.sh"',
    "case $1 in a) HERE=/opt ;; b) HERE=/srv ;; esac", "$HERE/d1.sh", "case $1 in a) HERE=/opt ;; b|*) HERE=/srv ;; esac", "$HERE/none.sh", "",
  ].join("\n"),
  "garage/tables.sh": 'psql -c "DELETE FROM \\"Laps\\""\npsql <<SQL\nUPDATE "Players" SET cups = 1;\nSQL\n',
  "garage/requests.sh": 'curl -X POST -d x "$API_URL/clubs/$ID"\nwget --method=delete https://league.example/a\nhttp PUT /b\ncurl -sS "${api:-http://x}/v1/${B}"\n',
  "garage/statements.sh": 'psql -c "SELECT * FROM clubs JOIN players ON 1 = 1; DELETE FROM kits"\ncat <<SQL | mysql -e "INSERT INTO shirts VALUES (1)"\nUPDATE clubs\n  SET a = 1;\nSELECT 1 FROM kits k, shirts;\nSQL\nsqlite3 x.db "CALL train(1)"\n',
  "garage/handed.sh": 'source <<< "$kit" ./kit.sh\nbash <<< "x" tidy.sh\ncat <<EOF\nSELECT * FROM fans\nEOF\nmysql -e "x"\n',
  "garage/broken.sh": "pass\nfor (( ;;\nkickoff() {\n",
  "garage/broken-letters.sh": 'pass "é🏆"\nfor (( ;; é "🏆"\nkickoff() {\n',
  "garage/broken-twice.sh": "f() ) ",
  "garage/line-ends.sh": "a() {\r\n  b\r\n}\r\nsource kit.sh\r\nc\rd\n",
  "garage/secret.sh": "api_key='Zx81kPq0vLw3TnB7'\n# TODO: tidy the pitch\neval \"$1\"\n",
  "garage/empty.sh": "",
  "garage/marked.sh": "\ufeffkickoff\n",
  "tests/kit_test.sh": "kickoff() { pass; }\nkickoff\n",
  "tests/club.bats": 'load kit\nload "tools.sh"\nsetup() { wash; }\n@test "parks  the \\"club\\"" {\n  A=1 run -1 club-park a\n  run ./bin/table\n  club-sell\n  run kickoff\n  run wash\n}\n\t@test \'é\' { pass; }\n@test "" { pass; }\ncat <<\'EOF\'\n@test "none" {\nEOF\n',
  "tests/kit.bash": 'PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\nwash() { :; }\n',
  "tests/tools.sh": "PATH=$BATS_TEST_DIRNAME/bin:$PATH\n",
  "tests/over.bats": 'PATH="$BATS_TEST_DIRNAME/../../clarifydoc-trees/libexec:$PATH"\n@test "a" {\n  run club-park\n}\n',
  "tests/own.bats": '@test "a" {\n  pass() { :; }\n  PATH="$BATS_TEST_DIRNAME/../libexec:$PATH"\n}\n@test "b" {\n  run club-park\n}\n',
  "root.bats": 'PATH="$BATS_TEST_DIRNAME/libexec:$BATS_TEST_DIRNAME:$PATH"\n@test "a" {\n  run club-park\n  run car-park\n}\n',
  "car-park": "#!/bin/sh\n",
  "tests/bin/kickoff": "#!/bin/sh\n",
  "libexec/club-park": "#!/bin/sh\n",
  "garage/club.go": [
    "// Package garage keeps the cars.", "package garage", "", 'import (', '\t"fmt"', '\tkit "example.com/league/kit"', '\t_ "example.com/league/bay"', ")", "", "// Player is one of a club. And more.", "type Player struct {",
    '\tName string `json:"name"`', "\tClub *Club // the one of now", "\t*Shirt", "}", "", "type (", "\tClub[T any] struct{ players []T }", "\tSquad = []*Player", "\tClubs map[string]*Player", ")", "",
    "// Referee looks on.", "type Referee interface{}", "", 'var best = kit.New("é🏆")', "",
  ].join("\n"),
  "garage/club-marked.go": "\ufeffpackage garage\r\n\r\ntype Club struct {\r\n\tName string\r\n}\r\n",
  "garage/club-made.go": "// Code generated by kit. DO NOT EDIT.\n\npackage garage\n\ntype Club struct{ Name string }\n",
  // A build for Linux leaves these out: by the name, by a line above the package clause, by the older ones.
  "garage/wash_darwin_arm64.go": "package garage\n\ntype wash struct{ water int }\n",
  "garage/wash-elsewhere.go": "// The wash of a garage.\n\n//go:build !linux && (windows || darwin)\n// +build !linux\n\npackage garage\n\ntype washer struct{ water int }\n",
  "garage/wash-older.go": "//  +build windows,!cgo darwin \n// +build cup\n\npackage garage\n\ntype dryer struct{ air int }\n",
  // The tree has an error: the functions and calls are those of the lines.
  "garage/club-torn.go": "package garage\n\nfunc Park(c *Club) error {\n\tif c == nil {\n\t\treturn wash(c)\n\t}\n\treturn c.Fold(\n}\n\ntype Club struct {\n",
  "garage/club_test.go": "package garage\n\ntype clubSuite struct{ club *Club }\n",
  "libexec/club-sell": "#!/bin/sh\n",
  "libexec/wash": "#!/bin/sh\n",
  ...GO_LINES,
  ...RUST_LINES,
  ...RUST_TABLES,
  ...RUST_WEB,
  ...REGISTERING,
};
const ROOT = join(tmpdir(), "clarifydoc-trees");
for (const [path, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  writeFileSync(join(ROOT, path), text);
}
const read = Object.keys(FILES).filter((path) => manifestFor(getLanguageForFile(path)!)?.readInRust);

/** The JSON of a file, as a run with this engine has it. */
async function json(engine: string, path: string, further: Partial<FileTask> = {}): Promise<string> {
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const outcome = await analyzeFileOutcome({
    file: { absolutePath: join(ROOT, path), relativePath: path, language: getLanguageForFile(path)! },
    frameworkIds: [], projectId: "league", outputOpts: { outputDir: join(ROOT, "none"), pretty: false }, verbose: false, projectRoot: ROOT, deferWrite: true, testDirectories: ["drills"],
    tsconfigAliases: new Map([["pitch/*", [join(ROOT, "a/pitch/*")]]]),
    ...further,
  });
  if (!outcome || "skipped" in outcome || !outcome.json) throw new Error(`${path} is not read`);
  const text = new TextDecoder().decode(outcome.json);
  // What is in memory is what is written.
  expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(outcome.analysis)));
  return text;
}

// The first of the tests: what is loaded stays.
it("a run in TypeScript alone loads nothing of the unit, unless it writes the calls down", async () => {
  const plain = await json("", "garage/kickoff.sh");
  expect(unit.isLoaded).toBe(false);
  const folder = mkdtempSync(join(tmpdir(), "clarifydoc-calls-"));
  vi.stubEnv("CLARIFYDOC_RECORD_SEAM", folder);
  expect(await json("ts", "garage/kickoff.sh")).toBe(plain);
  vi.unstubAllEnvs();
  expect(readdirSync(join(folder, "files")).length).toBe(1);
});

describe("the languages whose grammar is in a module in Rust", () => {
  beforeEach((context) => context.skip(!["file-bash", "file-go", "file-rust"].every(hasNativeModule), "a module is not built: node scripts/build-engine.mjs"));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.each(read)("give the bytes of the TypeScript for %s", async (path) => {
    const warn = vi.spyOn(console, "warn");
    for (const pretty of [false, true]) {
      const layout = { outputOpts: { outputDir: join(ROOT, "none"), pretty } };
      const ts = await json("ts", path, layout);
      expect(await json("rust", path, layout)).toBe(ts);
      expect(await json("both", path, layout)).toBe(ts);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(opened).toContain(manifestFor(getLanguageForFile(path)!)!.readInRust);
    warn.mockRestore();
  });

  it("find something of each kind in these files", async () => {
    const all = new Map<string, FileAnalysis>();
    for (const path of read) all.set(path, JSON.parse(await json("rust", path)) as FileAnalysis);
    const of = (path: string) => all.get(path)!;
    expect(of("garage/kickoff.sh").functions.map(({ name, doc }) => [name, doc])).toEqual([["<setup>", undefined], ["kickoff", "Kicks the match off."], ["inner", undefined], ["rest", undefined], ["swap", undefined]]);
    expect(of("garage/kickoff.sh").complexities![0]!.complexity).toBeGreaterThan(6);
    // A name that the project gives a file comes from here, and the module is asked again with it.
    expect(of("garage/imports.sh").imports.map(({ source, rewritten }) => (rewritten ? `=${source}` : source))).toEqual(["./lib/kit.sh", "lines.sh", "=a/pitch/goal.sh", "tidy.sh", "run/away.sh", "=a/pitch/goal.sh", "vue/x.sh"]);
    expect(of("garage/requests.sh").dataSources.map(({ name }) => name)).toEqual(["POST /clubs/{ID}", "DELETE https://league.example/a", "PUT /b", "GET /v1/{B}"]);
    expect(of("garage/statements.sh").dataSources.length).toBeGreaterThan(5);
    expect(of("garage/broken.sh").parseErrors!.nodes).toBeGreaterThan(0);
    expect(of("garage/secret.sh").securityIssues!.map(({ category }) => category)).toContain("hardcoded-secret");
    // An error in an error is part of it, and a letter counts as many units as JavaScript gives it.
    expect(of("garage/broken-letters.sh").parseErrors).toEqual({ nodes: 1, missing: 0, ratio: 0.975 });
    expect(of("garage/broken-twice.sh").parseErrors!.nodes).toBe(1);
    expect(of("garage/handed.sh").imports.map(({ source }) => source)).toEqual(["kit.sh", "tidy.sh"]);
    expect(of("garage/handed.sh").dataSources).toEqual([]);
    expect(of("garage/folders.sh").functions.map(({ doc }) => doc).filter(Boolean)).toEqual(["Says which club plays."]);
    expect(of("garage/folders.sh").imports.map(({ source }) => source)).toEqual(["./tools/wash.sh", "./tools/dry.sh", "./park.sh", "../../kits/kit.sh", "./stop.sh", "tools/tow.sh", "./é.sh", "./still.sh", "./tidy.sh"]);
    expect(of("garage/ways.sh").imports.map(({ source }) => source)).toEqual(["./a1.sh", "./a2.sh", "./a3.sh", "../b1.sh", "./kits/b2.sh", "../b3.sh", "../b4.sh"]);
    expect(of("garage/tables.sh").dataSources.map(({ name, target }) => `${name} ${target}`)).toEqual(["DELETE FROM Laps", "UPDATE Players"]);
    expect(of("root.bats").imports.map(({ source }) => source)).toEqual(["libexec/club-park", "car-park"]);
    const test = of("tests/club.bats");
    expect(test.functions.flatMap(({ testCase }) => (testCase ? [testCase.title] : []))).toEqual(["setup", 'parks the "club"', "é"]);
    expect(test.imports.filter(({ executes }) => executes).map(({ source }) => source)).toEqual(["libexec/club-park", "bin/table", "libexec/club-sell", "tests/bin/kickoff"]);
    expect(["wash_darwin_arm64", "wash-elsewhere", "wash-older"].map((name) => of(`garage/${name}.go`).excludedFromDefaultBuild)).toEqual(
      ["file name _darwin_arm64", "//go:build !linux && (windows || darwin)", "// +build windows,!cgo darwin; // +build cup"],
    );
    const club = of("garage/club.go");
    expect(club.classes.map(({ name, properties, doc }) => [name, properties.length, doc])).toEqual([["Player", 3, "Player is one of a club."], ["Club", 1, undefined], ["Clubs", 0, undefined], ["Referee", 0, "Referee looks on."]]);
    expect(club.frontEnd).toEqual({ parser: "tree-sitter", grammar: "go" });
    expect(of("garage/club-made.go").frontEnd!.fallback).toBe("generated");
    expect(of("garage/club-torn.go").frontEnd).toEqual({ parser: "tree-sitter", grammar: "go", fallback: "syntax-errors", syntaxErrors: 1 });
    expect(of("tests/own.bats").imports).toEqual([]);
    expect(of("tests/over.bats").imports.map(({ source }) => source)).toEqual(["libexec/club-park"]);
  });

  it("say what the lines of a Rust file hold", async () => {
    const of = async (path: string) => JSON.parse(await json("rust", path)) as FileAnalysis;
    const club = await of("garage/src/club.rs");
    expect(club.frontEnd).toEqual({ parser: "tree-sitter", grammar: "rust" });
    expect(club.classes.map(({ name, implements: traits, methods, properties }) => [name, traits, methods.map((method) => method.name), properties.length])).toEqual([["Club", ["Debug", "Clone", "Ranked"], ["new", "kick_off", "rank"], 4], ["Shirt", [], [], 0], ["Goal", [], [], 0], ["Ranked", [], ["rank", "is_first"], 0]]);
    expect(club.imports.map(({ source, specifiers }) => `${source} ${specifiers.join()}`)).toEqual(["self shirts", "../bays/first.rs bay", "std::sync Arc,Mutex", "crate league", "crate::league Standings", "super::kit "]);
    const kickOff = club.classes[0]!.methods[1]!;
    expect(kickOff.calls.map(({ name }) => name)).toContain("self.table().lock().unwrap().first");
    expect(kickOff.calls.filter(({ receiverType }) => receiverType).map(({ name, receiverType }) => `${receiverType}: ${name}`)).toEqual(["Goal: Goal.Case", "Error: Error.late"]);
    const bay = await of("garage/src/bay.rs");
    expect(bay.functions.map(({ name, cfg, testCase }) => [name, cfg, testCase?.title])).toEqual([
      ["wash", undefined, undefined], ["inner::deep::wax", undefined, undefined], ["wax", 'feature = "wax"', undefined], ["wax", 'not(feature = "wax")', undefined], ["open", undefined, undefined],
      ["parks_a_car", undefined, "parks_a_car"], ["turns", undefined, "turns"],
    ]);
    expect([bay.inlineModules?.map(({ path }) => path), bay.filePathReads?.flatMap(({ parts }) => parts)]).toEqual([["inner", "inner::deep", "tests"], ["../kits/é.txt"]]);
    const told = async (path: string) => (await of(path)).dataSources.map(({ kind, name, target, baseRef }) => [kind, name, target, baseRef?.key].filter(Boolean).join(" "));
    expect(await told("garage/src/requests.rs")).toEqual([
      "database SELECT shirts", "api-call request ${path}", "api-call GET ${LIVE}/v1/cups/${id}?all=1", "api-call POST", "database diesel clubs", "database diesel: update players", "queue-publish AMQP: basic_publish", "env env::var CUP_URL",
    ]);
    expect(await told("garage/src/own.rs")).toEqual(["api-call GET ${server.uri()}/v1/clubs server.uri()", "api-call GET http://${address}/v1/cars address", "api-call GET http://${live}/v1/cars"]);
    const handed = async (path: string) => (await of(path)).pathArgCalls?.map(({ callee, args, argBaseRefs }) => [callee, args.at(-1), argBaseRefs?.map((base) => base?.key ?? null)]);
    expect(await handed("garage/src/requests.rs")).toEqual([["at", null, undefined], ["at", "/é/🏆", undefined], ["ask", "/cars", undefined]]);
    expect(await handed("garage/src/own.rs")).toEqual([["fetch_clubs", "/cars", [null, "address", null]]]);
    expect((await of("garage/src/made.rs")).frontEnd!.fallback).toBe("generated");
    expect((await of("garage/src/torn.rs")).frontEnd).toEqual({ parser: "tree-sitter", grammar: "rust", fallback: "syntax-errors", syntaxErrors: 1 });
  });

  it("say the tables of a Rust file and what its functions store", async () => {
    const of = async (name: string) => {
      const analysis = JSON.parse(await json("rust", `garage/src/${name}.rs`)) as FileAnalysis;
      // Of a file with an error the lines say less.
      expect(analysis.frontEnd!.fallback, name).not.toBe("syntax-errors");
      return analysis;
    };
    const relations = ({ entityRelations }: FileAnalysis) => entityRelations?.map(({ fromEntity, fromField, toEntity, foreignKey, inverseField, optional }) => [`${fromEntity}.${fromField}`, toEntity, foreignKey ?? "-", inverseField ?? "-", ...(optional ? ["optional"] : [])].join(" "));
    const schema = await of("schema");
    expect(schema.classes.map(({ name, properties }) => [name, ...properties.map((property) => property.name)].join(" "))).toEqual(["Club_kit id size city", "Press id c name d", "Goal", "Trainer id"]);
    expect(relations(schema)).toEqual(["Player.club Club club_id -", "Goal.played_in Matche played_in -", "Club.press Press - -"]);
    expect(relations(await of("players"))).toEqual(["Player.homeClub HomeClub home_club_id -", "Garage.car Car main_car -"]);
    const models = await of("models");
    expect(models.classes.map(({ name, properties }) => [name, ...properties.map((property) => property.name)].join(" "))).toEqual(["Model id note kits goals club id by none", "Car id", "Relation", "Model", "Match_report id note kits shirt by at none", "Player name age"]);
    expect(relations(models)).toEqual(["Model.homeClub Club home_club_id clubs optional", "Model.clubs Club - homeClub", "Model.car Car - -", "Model.own Entity - -", "Model.garages Garage - -"]);
    const score = (await of("counts")).classes[0]!.methods[0]!;
    expect(score.fieldWrites?.map(({ line, receiver, member }) => `${line} ${receiver}.${member}`)).toEqual([
      "7 this.name", "7 this.goals", "8 this.list", "8 this.stats.goals", "9 this.stats.goals", "10 kit.size", "11 .GOALS", "11 league::stats.TOTAL", "11 league::cup::a.TOTAL", "11 crate::cup.TOTAL", "11 league.TOTAL",
    ]);
    expect(score.fieldReads?.map(({ line, receiver, member }) => `${line} ${receiver}.${member}`)).toEqual(["7 this.goals", "8 this.list", "8 this.stats", "8 this.stats.goals", "12 kit.name", "12 kit.city"]);
  });

  it("say the routes of a Rust file and where a request goes in it", async () => {
    const of = async (path: string) => JSON.parse(await json("rust", path)) as FileAnalysis;
    const web = await of("garage/src/web.rs");
    expect(web.routes.map(({ httpMethod, path, handler, middleware, auth }) => `${httpMethod} ${path} ${handler} ${middleware.length}${auth ? " asks" : ""}`)).toEqual([
      "GET /api/clubs list 1 asks", "POST /api/clubs add 1 asks", "GET /api/clubs/:id club 1 asks", "DELETE /api/clubs/:id null 1 asks", "GET /api/clubs/open/{*rest} open 0", "GET /api/kits kits 1", "GET /cars/{id} find 3 asks",
      "POST /cars/kick kick 2 asks", "GET /fans fans 1", "POST /clubs/{id}/{rest} add 1 asks", "GET /any any 0", "PUT /any any 0",
    ]);
    expect(web.routeFacts!.map(({ kind }) => kind)).toEqual(["rust:rocket", "rust:nest"]);
    const handlers = await of("garage/src/handlers.rs");
    expect(handlers.securityIssues!.filter(({ message }) => message.startsWith("Request input")).map(({ line, category }) => `${line} ${category}`)).toEqual(["6 command-injection", "7 command-injection", "19 command-injection", "14 open-redirect"]);
    expect([handlers.taintFacts!.summaries.map(({ name }) => name), handlers.taintFacts!.calls.map(({ callee }) => callee)]).toEqual([["wash"], ["bays::store"]]);
    expect((await of("garage/src/raw.rs")).taintFacts).toBeUndefined();
  });

  it("say what the lines of a Go file hold", async () => {
    const facts = async (path: string) => {
      const { frontEnd, dataSources, httpClientRegistrations, pathArgCalls, moduleValues, diBindings, entryPoints, functions } = JSON.parse(await json("rust", path)) as FileAnalysis;
      expect(frontEnd!.parser, path).toBe("tree-sitter");
      return { dataSources, httpClientRegistrations, pathArgCalls, moduleValues, diBindings, entryPoints, handlers: functions.map(({ name, responses, requestAccess }) => ({ name, responses, requestAccess })) };
    };
    const data = await facts("garage/lines-data.go");
    expect(data.dataSources.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "database SELECT", "database GORM: Model", "queue-consume MQ: Consume", "queue-publish MQ: Publish", "queue-consume MQ: Subscribe", "queue-publish MQ: Publish", "queue-publish Dapr: PublishEvent", "api-call GET", "env os.Getenv",
      "database GORM: First", "database GORM: Update",
    ]);
    expect([data.httpClientRegistrations?.length, data.pathArgCalls?.length, data.moduleValues]).toEqual([1, 1, { Topic: "matches", base: "/v1", Clubs: "${base}/clubs" }]);
    const jobs = await facts("garage/lines-jobs.go");
    expect(jobs.diBindings?.map(({ service, implementation, via, qualifier }) => [service, implementation, via, qualifier])).toEqual([
      ["Keeper", "Club", "wire.Bind", undefined], ["Keeper", "Cup", "wire.InterfaceValue", undefined], ["Keeper", "Club", "fx.As", "home"], ["Mover", "Bay", "fx.As", undefined], ["Mover", "NewCar", "fx.As", undefined],
      ["Keeper", "Cup", "dig.As", "away"],
    ]);
    expect(jobs.entryPoints?.map(({ name, schedule }) => [name, schedule])).toEqual([
      ["Close", "@daily"], ["0 30 * * *", "0 30 * * *"], ["closeBooks", "every 1 day at 10:30"], ["report", "duration 10*time.Second"],
    ]);
    expect((await facts("garage/lines-made.go")).entryPoints?.map(({ name, handler }) => [name, handler])).toEqual([["", undefined]]);
    const ends = await facts("garage/lines-ends.go");
    expect([ends.pathArgCalls?.flatMap(({ args }) => args), ends.moduleValues]).toEqual([["/clubs", "/cars"], undefined]);
    const handlers = await facts("garage/lines-handlers.go");
    expect(handlers.handlers.map(({ responses, requestAccess }) => [responses?.map(({ status, type, keys }) => [status, type ?? keys]), requestAccess?.map(({ binding, name }) => `${binding} ${name}`)])).toEqual([
      [[[400, ["code", "message"]], [200, []], [201, "Club"], [204, undefined]], ["body club", "route id", "query page"]],
      [[[202, "[]Club"]], ["route club", "query size"]],
    ]);
  });

  it("say the routes and the models of a Go file", async () => {
    const of = new Map<string, FileAnalysis>();
    for (const path of Object.keys(REGISTERING)) {
      of.set(path, JSON.parse(await json("rust", path)) as FileAnalysis);
    }
    const relations = of.get("garage/models.go")!.entityRelations!.map(({ fromField, toEntity, cardinality, foreignKey, confidence }) => [fromField, toEntity, cardinality, foreignKey, confidence]);
    expect(relations).toEqual([["Coach", "Coach", "many-to-one", "coach_id", "EXTRACTED"], ["Players", "Player", "one-to-many", null, "AMBIGUOUS"], ["Bays", "Bay", "one-to-many", null, "INFERRED"], ["Club", "Club", "one-to-one", null, "AMBIGUOUS"]]);
    expect(of.get("garage/models.go")!.classes.map(({ name, markers, tableName }) => [name, markers?.[1], tableName])).toEqual([["Club", "beego-orm", undefined], ["Coach", "beego-orm", undefined], ["Player", "beego-orm", undefined], ["Bay", "xorm", "bays"], ["Car", undefined, undefined]]);
    expect(of.get("garage/routes.go")!.routes.map(({ httpMethod, path }) => `${httpMethod} ${path}`)).toEqual(["GET /clubs", "PUT /clubs", "POST /cars"]);
    expect(of.get("garage/operations.go")!.routes.map(({ path, registrarHoles }) => [path, registrarHoles])).toEqual([["/a/{name}", [{ hole: "{name}", param: 1, method: "Name" }]], ["/b/{hall}/{last}", [{ hole: "{hall}", param: 2 }]]]);
    expect(of.get("garage/samples.go")!.routes.map(({ path }) => path)).toEqual(["/       /       ", "/a\u00a0b"]);
    expect(of.get("garage/made.go")!.routeFacts!.map(({ data }) => data)).toEqual([{ service: "Car", class: "Hall" }, { names: ["List"] }]);
  });
});

/** Components and what their markup says, with the forms that a project seldom writes. */
const MARKUP: Record<string, string[]> = {
  "club.vue": [
    "<script lang=\"ts\">", "export default { name: 'ClubPage', mixins: [kit], components: { Shirt } };", "</script>",
    "<template src=\"./club.html\"></template>", "<template>", "  <!-- <Lost @click=\"none\" /> -->", "  <Shirt v-for=\"(player, at) in players\" :key=\"at\" :player=\"player\" @pick.once=\"pick(player); show = false\" />",
    "  <component :is=\"isHome ? Home : away\" ref=\"stand\" @done=\"finish\" />", "  <button @click=\"axios.post('/clubs', { a: 1 })\">é🏆</button>", "  <button @click=\"axios.post('/cars'); close()\">b</button>", "  <button @click=\"fetch('/kits; all')\" />",
    "  <button @click=\"fetch('/it)\" />", "  <Car v-slot=\"{ door: { colour }, ...rest }\" v-model:size.trim=\"size\"><p v-if=\"rest.open(colour)\">{{ paint(colour) | upper }}</p></Car>", "  <a :href=\"`/clubs/${club.id}`\" v-on=\"{ focus: look, blur() { leave(); } }\">{{ club.name }}</a>",
    "  <RouterLink :to=\"{ name: 'car', params: { id } }\">{{ t('car.é') }}</RouterLink>", "</template>",
    "<script setup lang=\"ts\">", "import Home from './Home.vue';", "import Shirt from './Shirt.vue';", "import { useClub } from './use-club';", "const props = withDefaults(defineProps<{ club: Club; onSave?: () => void }>(), { size: 1 });",
    "const emit = defineEmits<{ (e: 'pick', at: number): void; done: [] }>();", "const { players, finish: end } = useClub(props.club);", "const stand = ref<InstanceType<typeof Home>>();", "const size = defineModel<number>('size');", "function pick(player) { emit('pick', player.id); stand.value?.open(); }",
    "const finish = () => end();", "watch(() => props.club, load, { immediate: true });", "defineExpose({ pick });", "</script>", "<script src=\"./club-old.ts\"></script>", "<style src='./club.css'></style>",
  ],
  // The splitter knows `ts` and `js`; a script of any other language is JavaScript.
  "typed.vue": ["<script lang=\"tsx\">", "export default { render() { return <Shirt onClick={() => park(kit)} />; } };", "</script>"],
  "old.vue": [
    "<template>", "  <div @click='park'><club-kit :on-save=\"save\" @input=\"value = $event\"/></div>", "</template>", "<script>", "import parks from './parks';", "export default {", "  mixins: [parks], props: { club: Object, 'size': { type: Number, default: 1 } }, emits: ['pick', \"done\"],",
    "  data() { return { value: 1 }; }, computed: { ...mapState(['kit']), name() { return this.club.name; } },", "  methods: { park() { this.$refs.bay.open(); this.save(); this.$emit('pick'); }, save: debounce(function () { store(this.value); }, 5) },", "};", "</script>",
  ],
  // What a mixin has is called as if it were the component's own.
  "mixin.js": ["import { base } from './base';", "export const parks = { data: () => ({ bay: null }), methods: { park(car) { this.wash(car); this.bay = this.find(car.id); }, wash: () => tidy() }, mounted() { this.park(own); } };", "export default { mixins: [parks, base], methods: { leave() { this.park(); this.$emit('left'); } } };"],
  "none.vue": ["<!-- <script>park();</script> -->", "<script></script>", "<template lang=\"pug\">", "div(@click=\"park\") é🏆", "</template>", "<i18n>{ \"a\": 1 }</i18n>"],
  "torn.vue": ["<template>", "  <div @click=\"park(\"><Club :kit=\"{\" @pick='go(\")'></div", "<script setup>", "const park = () => {"],
  "torn.svelte": ["<script>", "  let { club", "{#if club}{#each kits as kit}<Kit on:pick={() => {pick(} />{/if}"],
  "empty.vue": ["<template><Club /></template>"],
  "club.svelte": [
    "<script context=\"module\">", "  export const prerender = true;", "</script>", "<script lang=\"ts\">", "  import Shirt from './Shirt.svelte';", "  export let club: Club;", "  let { size = 1, ...rest } = $props();", "  $: total = club.players.length;", "  function park() { save(total); }", "</script>",
    "<svelte:head><title>{club.name}</title></svelte:head>", "{#each club.players as { name, id }, at (id)}", "  <Shirt {name} on:pick={() => pick(id)} bind:size />", "{:else}", "  <p>{none('é🏆')}</p>", "{/each}", "{#await load(club) then kit}<button on:click|once={park}>{kit.name}</button>{/await}",
    "{#snippet row(car)}<Car {...car} onclick={() => { drive(car); }} />{/snippet}", "{@render row(own)}", "{@html wash(club.text)}", "<svelte:component this={isHome ? Home : Away} />",
  ],
  "club.component.ts": [
    "@Component({", "  selector: 'league-club', standalone: true,", "  template: `", "    <league-kit *ngFor=\"let kit of kits\" [size]=\"kit.size\" (pick)=\"onPick(kit); this.tidy()\" [(ngModel)]=\"value\"></league-kit>",
    "    <button (click)=\"save($event)\" i18n>é🏆</button><a [routerLink]=\"['/clubs', club.at(1, 2), 'kit/']\">a</a><a [routerLink]=\"[here, 'b']\">b</a><a routerLink=\"/cars\">c</a>",
    "    <a [routerLink]=\"'/fans'\">d</a>@if (isOpen()) { <p>{{ name() | upper }}</p> }", "  `,", "})", "export class ClubComponent { onPick(kit: Kit) { this.kits.add(kit); } save(e) {} tidy() {} }",
  ],
  "register.js": [
    "import Shirt from './Shirt.vue';", "import Boot from './Boot.vue';", "import Ball from './Ball.vue';", "const all = [Shirt, Boot, 'none', ...others];", "all.forEach((part) => Vue.component(part.name, part));", "for (const part of [Ball]) app.component(part.name, part);",
    "const kit = { Shirt, Kick: Boot, none: 1 };", "for (const key in kit) app.component(`club-${key}`, kit[key]);", "Object.entries(kit).forEach(([key, part]) => app.component(key, part));", "const twice = [Shirt]; { const twice = [Boot]; twice.forEach((part) => Vue.component(part.name, part)); }",
    "export default { Ball, install(Vue) { Object.keys(this).forEach((key) => Vue.component(key, this[key])); } };", "app.component('the-ball', Ball).component(\"LostBall\", () => import('./Lost.vue'));",
  ],
  // The tree of a file of Svelte is that of its markup alone, which this one has none of.
  "Shirts.svelte": ["<script>", "  const shirt = <Shirt size={1} />;", "</script>"],
  // A line of a blanked comment ends as it did.
  "Crest.vue": ["<template>", "  <b>{{ club.crest(<!-- home\r", "  -->).all() }}</b>", "</template>"],
  "torn-register.ts": ["import Shirt from './Shirt.vue';", "app.component(\"shirté", ", Shirt);"],
  // A comment of HTML is an argument, which JavaScript has alone.
  "dialogs.js": ["function open() {", "  const kit = this.modals.open(<!-- one", "    KitDialog);", "  const car = this.modals.open(CarDialog);", "  kit.closed.subscribe((size) => 1);", "  car.closed.subscribe(<!-- two", "    (size) => 1);", "}"],
  "register.ts": ["import Shirt from './Shirt.vue';", "const kit = { Shirt };", "Object.entries(kit).forEach(([key, part]) => app.component(key, part));"],
  "wired.js": [
    "import { LightningElement, wire } from 'lwc';", "import findClubs from '@salesforce/apex/ClubController.findClubs';", "import { a as b } from '@salesforce/apex/Kit.a';",
    "export default class Clubs extends LightningElement {", "  @wire(findClubs, { size: '$size' }) clubs;", "  // @wire(findClubs) none;", "  /* é🏆 */ @wire( findClubs ) more({ data }) { show(data); }", "}",
  ],
  "loaded.test.ts": [
    "const kit = await vi.importActual<typeof import('./kit')>('./kit');", "const club = load<import(\"./club\").Club, Record<string, import('./car').Car>>(1);", "const other = x.map < import('./none');", "const last = (await import('./last')).default;", "load<typeof import('./é🏆')>(kit);",
  ],
  "escapes.ts": ["const path = String.raw`C:\\users\\xclub\\u0041 ${pick({ a: `\\u{1F3C6}\\u{x}` })} \\xe9`;", "const kept = '\\u0041'; // `\\u", "export function park() { return wash(path); }"],
  "elements.ts": [
    "customElements.define('club-kit', ClubKit);", "window . customElements . define( \"club-car\" , Car, { extends: 'a' });", "customElements.define('club-kit', Other);", "customElements.define('Nope-kit', Kit);", "@customElement('é-kit') class A {}",
    "@customElement('league-table')", "export default class LeagueTable extends LitElement { render() { return html`<p @click=${this.sort}>é🏆</p>`; } }",
  ],
  "reads.js": [
    "const fs = require('fs');", "fs.readFileSync('./league.json', 'utf8');", "fs.promises . readFile(`./kits.json`);", "fs.existsSync(path.join(__dirname, 'é', \"🏆.json\"));", "fsp.readFile(path.resolve('a', 'b'),);", "fs.readFileSync(`${dir}/none`);", "cache.readFile('none');", "fs.readFile('');", "fs.readFile(path.join(dir, 'none'));",
  ],
  "queries.ts": [
    "const order = `ORDER BY ${asked}`;", "const where = 'WHERE id = ' + id;", "const kits = { by: `${asked}`, all: sql`SELECT 1` };", "class Clubs {", "  table = `clubs_${this.year}`;", "  get filter() { return `AND a = ${asked}`; }",
    "  all() { return this.db.execute(sql`SELECT * FROM clubs WHERE id = ${id}`); }", "  some() { return this.db.query(sql.raw(`SELECT * FROM clubs ${this.filter} ${order}`)); }", "  more() { return this.db.$queryRawUnsafe(`SELECT * FROM ${this.table} ${where} ${kits.by}`); }",
    "  async rows() { const rows = await db.query(`SELECT ${asked}`); return db.query(`SELECT * FROM kits WHERE id = ${rows.length}`); }", "}", "const sql = (parts, ...values) => ({ text: parts.join('?'), values });", "const loose = (parts, ...values) => parts.reduce((all, part, at) => all + part + values[at]);", "loose`SELECT * FROM cars WHERE id = ${asked}`;",
  ],
  "page.tsx": [
    "import * as Kit from './kit';", "const Lazy = lazy(() => import('./Lazy'));", "const parts = { home: Home, away: Away };", "export function Club({ club, onSave }: Props) {", "  const Part = parts[club.side];", "  const stand = useRef<HTMLDivElement>(null);", "  return (<>",
    "    <Part key={1} onPick={onSave} />", "    <Kit.Shirt {...club} render={() => <Boot />}>{club.players.map((p) => <li key={p.id} onClick={() => { pick(p); close(); }}>{p.name}</li>)}</Kit.Shirt>",
    "    <button type=\"submit\" disabled={!club} onClick={isOpen ? shut : () => open(club)}>é🏆 {label}</button><input name='size' onChange={(e) => setSize(e.target.value)} aria-label=\"Size\" />", "    <Suspense fallback={<Wait />}><Lazy /></Suspense>", "    <a href={`/clubs/${club.id}`} onClick={track}>go</a>", "  </>);", "}",
  ],
  "deep.vue": ["<template>", "<ClubCard>".repeat(200), "<KitCard><BallCard/></KitCard><FanCard/>", "</ClubCard>".repeat(200), "<CarCard/>", "</template>"],
  "circle.vue": ["<template><ClubCard :club=\"club\" /></template>", "<script setup lang=\"ts\">", "type Home = Away & { kit: Kit };", "type Away = Home;", "interface Away { club: string }", "defineProps<Home>();", "</script>"],
};

it.skipIf(!hasNativeModule("file-javascript"))("a constant that is a secret is in neither answer, whoever writes the file", async () => {
  const url = "postgres://league:kx81kPq0vLw3TnB7@db:5432/clubs";
  for (const engine of ["ts", "rust", "both"]) {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const folder = mkdtempSync(join(tmpdir(), "clarifydoc-secret-"));
    const outcome = await analyzeFileOutcome({
      file: { absolutePath: join(ROOT, "league/db.ts"), relativePath: "league/db.ts", language: "typescript" }, sourceText: `export const url = "${url}";\nexport const pitch = "https://pitch.example.com";\n`,
      frameworkIds: [], projectId: "league", outputOpts: { outputDir: folder, pretty: false }, verbose: false, projectRoot: ROOT, tsconfigAliases: new Map(),
    });
    if (!outcome || "skipped" in outcome) throw new Error(`${engine} reads it not`);
    expect([outcome.json, outcome.analysis.moduleValues]).toEqual([undefined, { pitch: "https://pitch.example.com" }]);
  }
  vi.unstubAllEnvs();
  expect(takeEngineDifferences()).toEqual([]);
});

describe("the components and the markup of a script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const markup = (engine: string, path: string): Promise<string> => json(engine, `league/markup/${path}`, { sourceText: `${MARKUP[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await markup(inRust ? "rust" : "ts", path)) as FileAnalysis;
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(MARKUP))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await markup("ts", path);
    expect(await markup("rust", path)).toBe(ts);
    expect(await markup("both", path)).toBe(ts);
  });

  it("follow from what the file says", async () => {
    const setup = async (path: string) => (await of(path)).functions.find(({ name }) => name === "<setup>")?.calls.map(({ name }) => name);
    const elements = async (path: string) => (await of(path)).interactiveElements?.map(({ event, handler, calls, request }) => [event, handler, ...(calls ?? []), ...(request ? [request.target] : [])]);
    const club = await of("club.vue");
    expect([club.language, club.componentName, club.pathReferences, club.imports.map(({ source }) => source)]).toEqual(["typescript", "ClubPage", ["./club.html", "./club.css"], ["./Home.vue", "./Shirt.vue", "./use-club", "./club-old.ts"]]);
    // A handler of one statement that sends a request is an expression; of more, or with a string that does not end, a function's calls.
    expect((await setup("club.vue"))!.slice(-4)).toEqual(["finish", "axios.post", "close", "fetch"]);
    expect((await of("typed.vue")).language).toBe("javascript");
    expect(await elements("typed.vue")).toEqual([["onClick", "park"]]);
    expect((await of("old.vue")).imports.map(({ inScope }) => inScope)).toEqual([{ module: "./parks", transitive: true }]);
    expect((await of("mixin.js")).imports.map(({ inScope }) => inScope)).toEqual([{ module: "./base", transitive: true }]);
    expect((await of("old.vue")).declaredEmits).toEqual(["pick", "done"]);
    expect(await elements("club.svelte")).toEqual([["on:pick", "pick"], ["bind:size", null], ["on:click|once", "park"], ["onclick", "drive"]]);
    expect(await elements("club.component.ts")).toEqual([["(pick)", "onPick", "tidy"], ["[(ngModel)]", null], ["(click)", "save"], ["click", null, "/clubs/{}/kit"], ["click", null, "/cars"], ["click", null, "/fans"]]);
    const registered = async (path: string) => (await of(path)).subComponents?.map(({ name, importSource }) => `${name} ${importSource}`);
    expect(await registered("register.js")).toEqual([
      "Shirt ./Shirt.vue", "Boot ./Boot.vue", "Ball ./Ball.vue", "club-Shirt ./Shirt.vue", "club-Kick ./Boot.vue", "Shirt ./Shirt.vue", "Kick ./Boot.vue", "Ball ./Ball.vue", "the-ball ./Ball.vue",
    ]);
    // The parameter of a typed file is no list of names to the grammar, so nothing is registered there.
    expect(await registered("register.ts")).toEqual([]);
    expect((await of("wired.js")).functions[0]!.calls.map(({ name, line, column }) => [name, line, column])).toEqual([["findClubs", 5, 8], ["findClubs", 7, 19]]);
    expect((await of("loaded.test.ts")).imports.map(({ source, line }) => `${source} ${line}`)).toEqual(["./kit 1", "./club 2", "./car 2", "./none 3", "./last 4", "./é🏆 5"]);
    expect((await of("escapes.ts")).parseErrors).toBeUndefined();
    expect((await of("elements.ts")).customElements).toEqual([{ tag: "club-kit", className: "ClubKit", line: 1 }, { tag: "club-car", className: "Car", line: 2 }, { tag: "league-table", className: "LeagueTable", line: 6 }]);
    expect((await of("reads.js")).filePathReads).toEqual([{ parts: ["./league.json"], line: 2 }, { parts: ["./kits.json"], line: 3 }, { parts: ["é", "🏆.json"], line: 4, anchor: "file" }, { parts: ["a", "b"], line: 5 }]);
    expect((await of("queries.ts")).securityIssues?.map(({ line }) => line)).toEqual(expect.arrayContaining([8, 9, 14]));
    expect((await of("page.tsx")).templateTree?.map(({ name }) => name).slice(0, 2)).toEqual(["Part", "Kit.Shirt"]);
    let last = (await of("deep.vue")).templateTree!;
    for (let depth = 0; depth < 200; depth++) last = last[0]!.children;
    expect(last.map(({ name, children }) => `${name} ${children.length}`)).toEqual(["KitCard 0", "BallCard 0", "FanCard 0"]);
  });
});

/** Files whose routes and facts follow from where they lie, by the frameworks of their part of the project. */
const SCREENS: Record<string, Record<string, string[]>> = {
  nextjs: {
    "pages/api/clubs/index.ts": [
      "export default function handler(req, res) {", "  switch (req.method) {", "    case 'GET': return res.json(clubs);", '    case "POST": return res.json(added);', "  }", "}",
    ],
    "pages/api/clubs/[id].ts": ["export default async function club(req, res) {", "  if (req.method === 'POST') {", "    if (kit) { save(); }", "    return res.json(kit);", "  }", "  res.json(find(req.query.id));", "}"],
    "pages/api/clubs/only.ts": ["export default function only(req, res) {", "  if (req.method === 'POST') {", "    return res.json(kit);", "  }", "  res.status(405).end();", "}"],
    "pages/api/clubs/both.ts": ["const both = (req, res) => {", "  if (req.method === `PUT`) save(); else res.json(kit);", "};", "export default withClub(both);"],
    "pages/api/clubs/open.ts": ["export default function open(req, res) {", "  if (req.method === 'OPTIONS') return res.end();", "  res.json(kit);", "}"],
    "pages/api/clubs/helper.ts": ["export function helper() {}"],
    "pages/api/cars/[...all].ts": ["import connect from 'next-connect';", "export default connect().get(list).post(add) . delete (drop);"],
    "pages/api/cars/wrapped.ts": ["export default garage.withMethods(wrap({", "  GET: { POST: 1 }, PUT(req) {}, xGET: 1, DELETE, PATCHED: 2, HEAD: [OPTIONS],", "}));"],
    "pages/api/cars/table.ts": ["const doors: Doors = { GET: list, POST: (a = { PUT: 1 }) => add };", "const $away = { DELETE: drop };", "export default (req, res) => (doors[req.method] ?? $away[req.method.toUpperCase()])(req, res);"],
    "pages/api/trpc/[trpc].ts": ["export default createNextApiHandler({ router: leagueRouter, createContext });"],
    "src/app/api/cup/[...trpc]/route.ts": ["const handler = (req) => fetchRequestHandler({ endpoint: '/api/cup//', req, router });", "export { handler as GET, handler as POST };"],
    "app/(league)/clubs/[id]/route.ts": ["export async function GET() {}", "export const POST = () => {};"],
    "app/(league)/clubs/[[...rest]]/page.tsx": ["export const dynamic = 'force-static';", "export const revalidate: number = 60;", "export function generateStaticParams() {}", "export default function Club() { return <p />; }"],
    "app/_kit/page.tsx": ["export const revalidate = 0;", "export default function Kit() {}"],
    "app/clubs/(.)photo/page.tsx": ["export const revalidate = 0;"],
    "app/layout.tsx": ["// export const dynamic = 'error';", "export const revalidate = false;", "export const dynamic = `auto`;"],
    "pages/_app.tsx": ["class League extends App { static async getInitialProps() {} }", "export default League;"],
    "src/pages/_app.jsx": ["export * from './league';"],
    "pages/clubs/[id].tsx": ["export async function getStaticProps() { return { props, revalidate: hour }; }", "export const getStaticPaths = () => ({ revalidate: false });", "export default Club;"],
    "pages/clubs/still.tsx": ["const getStaticProps = () => ({ revalidate: false });", "export { getStaticProps };"],
    "pages/clubs/now.tsx": ["export const getStaticProps = () => ({ revalidate: 0 });"],
    "pages/clubs/live.tsx": ["const load = () => {};", "export { load as getServerSideProps };"],
    "pages/clubs/other.tsx": ["export { default } from '../club';"],
    "pages/clubs/plain.jsx": ["export default () => null;"],
    "middleware.ts": [
      "export default async function requirePlayer(req) {}",
      "export const config = {", "  matcher: ['/clubs/:path*', { source: \"/cars/(.*)\", missing: [{ type: 'header' }] }, { source: '/a\\\\.b' }, `/é🏆`],", "};",
    ],
    "src/proxy.js": ["export function proxy(req) {", "  if (!req.cookies.get('club-session')) return NextResponse.redirect(new URL('/login', req.url));", "}", "export const config = { matcher: '/cars' };"],
    "src/middleware.ts": ["export default withAuth(kit);", "export const config = { matcher: [...open, '/a'] };"],
  },
  nuxt: {
    "server/api/clubs/[id].put.ts": ["export default defineEventHandler(async (event) => {", "  await save(event);", "});"],
    "server/routes/feed.dev.ts": ["const read = () => {};", "export default eventHandler((event) => {", "  read(event);", "});"],
    "server/api/live.ts": ["export default defineWebSocketHandler({ open() {} });"],
    "server/api/[...].ts": ["export default defineEventHandler((event) => proxyRequest(event, 'https://league.example.com'));"],
    "src/server/api/index.get.mjs": ["export { load as default };"],
    "server/api/none.ts": ["export const kit = 1;"],
    "nuxt.config.ts": [
      "export default defineNuxtConfig({", "  ssr: false, // of all", "  routeRules: {", "    '/clubs/**': { isr: 3600, ssr: true },", "    \"/cars\": { swr: false, prerender: true, ssr: x },", "    '/kits': { swr: 0.5, cors: true },",
      "    'away': { ssr: false },", "    '/none': { cors: true },", "    '/é🏆': { isr: 0, isr: true, ssr: false },", "  },", "});",
    ],
    "garage/nuxt.config.mjs": ["export default { ssr: true, routeRules: rules, routeRules: { '/a': {ssr: false} } }"],
    "pages/clubs/[id].vue": ["<script setup>", "defineRouteRules({ prerender: true, isr: 60 })", "</script>", "<template><p /></template>"],
    "pages/cars.vue": ["<script setup>", "defineRouteRules({ swr: 60, ssr: false })", "</script>", "<template><p /></template>"],
  },
  sveltekit: {
    "src/routes/clubs/[id]/+server.ts": ["export async function GET() {}", "export const DELETE = () => {};"],
    "src/routes/(league)/clubs/+page.server.ts": [
      "export const prerender = false;", "export const ssr: boolean = true;", "export const actions: Actions = {", "  default: async (event) => { await save(event); },", "  rename, // , away: 1",
      "  'move-in': async () => {", "    park({ a: '}', b: \"\\\"\" });", "  }, /* { */", "  async remove({ request }) { drop(request); },", "  ...others,", "  [kit]: 1, é: 1,", "} satisfies Actions;", "function rename() {}",
    ],
    "src/routes/[[lang]]/cars/[...rest]/+layout.ts": ["export const csr = true;", "export const ssr = false;"],
    "routes/kit/+page.js": ["export const prerender = true;", "export const prerender = 'auto';"],
    "src/routes/clubs/+page.svelte": ["<p>goal</p>"],
  },
  astro: {
    "src/pages/clubs/[id].astro": [
      "---", "import Layout from '../../layouts/Layout.astro';", "import Kit from '../../Kit.tsx';", "export async function getStaticPaths() { return (await loadClubs()).map(pathOf); }", "const club = await findClub(Astro.params.id);",
      "if (!club) return Astro.redirect('/clubs');", "if (club.isOld) return Astro.redirect(`/old`);", "const none = Astro.redirect(`/old/${club.id}`) ?? Astro.redirect('/clubs');", "---",
      "<Layout title={titleOf(club)} {...rest(club)}>", "  <!-- {hidden()} <a href=\"/hidden\">no</a> --><a href=\"/clubs?by=name\">All é🏆 <b>clubs</b></a>", "  {club.isOpen ? <Kit client:load club={club} onPick={(kit) => pick(kit)} /> : <p class:list={[toneOf(club)]}>{don't}</p>}",
      "  {kitsOf(club, { by: ['year'] }).map((kit) => (", "    <li class={tone(kit)}>{labelOf(kit)}</li>", "  ))}", "  <button onclick=\"park(1)\" bind:value={drive()}>Park</button><slot name=\"end\" />", "</Layout>",
      "<style>.club { color: red; }</style>", "<script>", "  import { park } from '../../park.ts';", "  document.querySelector('#save').addEventListener('click', () => fetch('/api/clubs', { method: 'POST' }));", "</script>",
      "<script is:inline>sort();</script><script src=\"/kit.js?v=1\"></script><script src='./é.ts'></script><script src=\"https://league.example/a.js\"></script>", "<link rel=\"stylesheet\" href=\"/club.css#a\"><link rel=\"icon\" href=\"/a.ico\"><!-- <script src=\"/none.js\"></script> -->",
    ],
    "src/pages/old.astro": ["---", "return Astro.redirect(\"/clubs\");", "---", ""],
    "src/pages/twice.astro": ["---", "if (Astro.locals.fan) return Astro.redirect('/fans');", "return Astro.redirect('/clubs');", "---"],
    "src/pages/asked.astro": ["---", "return Astro.redirect(next);", "---", "<p>Astro.redirect('/none')</p>"],
    "src/pages/open.astro": ["---", "return Astro.redirect('/none');", "<p>{none()}</p>", "<script>kick();</script>"],
    "src/pages/_kit/index.astro": ["<h1>Kit</h1>"],
    "src/pages/feed.xml.js": ["export const GET = () => feed();"],
    "src/pages/index.astro": [
      "<form action=\"/clubs\" method=\"post\" id=\"add\"><input name=\"club\"><input type=\"hidden\" name=\"id\"><select id=\"side\"></select><textarea class=\"wide note\"></textarea>", "  é🏆 <button>Add</button><button formaction='/kits' formmethod=\"put\">Kits</button><button type=\"reset\">Clear</button></form>",
      "<form method=\"post\"><input type=\"submit\" value=\" Send \"></form><form method=\"dialog\"><button>Close</button></form>", "<div x-data=\"clubForm()\"><div><button @click.prevent=\"save()\">Save</button></div><i @click=\"kick\"></i></div><i @click=\"kick\"></i>",
      "<button", "  type=\"button\"", "  data-club=\"7\">Wide</button><a href=\"#top\">Top</a><a href=\"/kit.pdf\">Kit</a><a href=\"/clubs/1/drop\" onclick=\"return confirm('Drop?')\">Drop</a>", "<!-- a", "-->é🏆<a href={`/clubs/${club.id}`}>None</a> <a href=\"/late\">Late</a>",
    ],
    "src/components/Kit.astro": ["\ufeff--- ", "const { club } = Astro.props;", " --- ", "<p title={club.name}>{club.kits.length > 0 && <Kits {...club} />}</p>", "<fragment set:html={render(club)}></fragment>"],
    "src/pages/feed.json.ts": ["export const GET = () => {};", "export function POST() {}"],
    "src/pages/_kit/feed.ts": ["export const GET = () => {};"],
    "site/src/pages/clubs/[...slug].js": ["export async function DELETE() {}"],
    "src/middleware.ts": ["export const onRequest = sequence(log, requirePlayer, kit());"],
    "src/middleware/index.ts": ["const onRequest = (context, next) => {", "  if (!context.locals.user) return context.redirect('/login');", "  return next();", "};", "export { onRequest };"],
    "src/middleware.js": ["export const onRequest = checkAuth;"],
    "src/middleware/index.js": ["export const onRequest = (context, next) => next();"],
  },
  "expo-router": {
    "app/(tabs)/clubs/[id].tsx": ["export default function Club() {}"],
    "app/(tabs)/_layout.tsx": ["export default function Layout() {}"],
    "src/app/clubs/find+api.ts": ["export function GET() {}", "export async function POST() {}"],
    "app/+not-found.tsx": ["export default function None() {}"],
    "app/index.jsx": ["export default () => null;"],
  },
  remix: {
    "app/routes/clubs.$id_.edit.tsx": ["export default function Edit() {}"],
    "app/routes/($lang).sitemap[.]xml.ts": ["export const loader = () => {};", "export async function action() {}"],
    "app/routes/cars.(old).$.tsx": ["export { default } from '../car';"],
    "app/routes/_auth.tsx": ["export default function Auth() {}"],
    "app/routes/_index.tsx": ["export default function Home() {}"],
    "app/routes/cars.$id/route.tsx": ["export function loader() {}"],
    "app/routes/cars.$id/car.tsx": ["export default function Car() {}"],
    "src/routes/[_kit].index.js": ["export default 1;"],
  },
  "react-router-framework": {
    "app/routes.ts": [
      "export default [", "  index('./home.tsx'), // the first", "  route('/clubs', \"clubs/all.tsx\", { id: 'a' }, [", "    index('clubs/list.tsx'),", "    route(':id', 'clubs/one.tsx'),", "    /* none */ ...(live ? [route('x', 'y')] : []),", "    ...prefix('kit/', [layout('kit.tsx', [route('a\\'b', './a.tsx')])]),",
      "  ]),", "  ...cars,", "  route(path, 'cars.tsx'),", "  layout('auth.tsx', [route(`login`, './login.tsx')]),", "  ...(await flatRoutes()),", "] satisfies RouteConfig;",
    ],
    "app/routes/clubs.$id.tsx": ["export default function Club() {}"],
    "src/routes/clubs.$id.tsx": ["export default function Club() {}"],
  },
  // What the text says, wherever the file lies.
  none: {
    "garage/jobs.ts": [
      "cron.schedule('*/5 * * * *', close);", "queue.schedule('goals', close);", "cron.schedule(`@daily`, () => {});", "schedule.scheduleJob('nightly', rule, league.close);", "nodeSchedule.scheduleJob({ hour: 3 }, () => {});", "schedule.scheduleJob(open);",
      "CronJob.from({ 'cronTime': '0 * * * *', onTick: this.close, start: true });", "CronJob.from({ ...rest });", "new CronJob('0 3 * * *', close);", "new CronJob({ cronTime: hour, onTick() {} });", "new CronJob;",
      "agenda.define('send kits', { a: 1 }, sendKits);", "agenda.every('5 minutes', 'send kits');", "agenda.define('stop');",
      "class Club {", "  @Cron('0 0 * * *', { name: 'nightly' })", "  @Log()", "  async close() {}", "  @Interval(5000)", "  tick() {}", "  @Interval()", "  tock() {}", "  @Cron(CronExpression.EVERY_HOUR) kit = 1;", "}",
    ],
    "garage/commands.ts": [
      "server.tool('find-club', schema, league.find);", "mcp.registerTool('park', {}, async () => {});", "kit.tool('none', a);", "vscode.commands.registerCommand('league.open', open);", "commands.registerTextEditorCommand(`league.sort`, this.sort);",
      "vscode.lm.registerTool('league_find', new Find());", "program.command('deploy <env>').description('é').action(deploy);", "program.command('wash');", "program.command('$0', 'all', b, run);", "yargs.command('serve[port]', 'starts', (y) => y, serve).command('stop', 'stops');", "program.command(' ').action(none);",
    ],
    "garage/moves.spec.ts": [
      "const base = '/clubs', away = \"/cars\";", "export const kit = `/kits/\\${id}/${kit}x/a?b=1`;", "test('é🏆', async ({ page }) => {", "  const base = `${root}/own#a`;", "  await page.goto(base);", "  await this.adminPage.goto(kit);", "  await page.goto(/* to */ away);", "  await page.goto(late);",
      "  await page.goto('http://localhost:3000');", "  await page.goto('https://league.example.com/a');", "  await page.goto(`https://127.0.0.1/clubs/${id}?a`);", "  await stage.goto('/no');", "  cy.visit('//league.example.com/a');", "  browser.url('/a');", "  await page.goto(``);", "  const late = '/late';", "});",
    ],
    "garage/buttons.js": [
      "const save = document.getElementById('save'), kit = $('.kit');", "let twice = $('#a'); twice = 1; { let twice = $('#b'); twice.click(a); }", "save.addEventListener('click', this.save);", "kit.on('Click.kit submit', '.car', park);", "kit.on('change', park);", "$(document).on('click', park);", "jQuery('#a').submit(() => {});",
      "document.querySelectorAll('[data-é]').forEach((button) => button.addEventListener('click', park));", "document.getElementsByClassName('b').map(button => { button.onclick = park; });", "$('p').each(function (row) { row.on('keyup', park); });", "list.forEach((row) => row.on('keyup', park));",
      "(await page.querySelector('#c')).onchange = league.change;", "save.onKit = park;", "save.on(event, park);", "save.click();", "$(`#t`).click(park);",
    ],
    "garage/routes.tsx": [
      "const page = (", "  <Routes>", "    <Route path=\"/clubs\" element={<Guard><Clubs /></Guard>}>", "      <Route index element={<First />} />", "      <Route path=\":id\" Component={Club} />", "      <Route path={`/a/${LOST}`} render={() => <Redirect to=\"/clubs\" />} />",
      "      <Route element={<><p /></>}><Route path={paths.kit} component={lazy(() => import('./kits/Kit.tsx'))} /></Route>", "    </Route>", "    <Route index={false} path='/é🏆'><Car.Door /></Route>", "    <Route path={LOST} element={<Navigate to={away} />} />",
      "    {rows.map((row) => <Route key={row.at} path={'/' + row.at} element={<row.view />} />)}", "    {rows.map(function (row: Row) { return <Route path={`/a/${row.at}`} Component={row.page} />; })}", "    {rows.map((row) => <Route path={kit.at} />)}",
      "    {Object.entries(table).map(([key, Value]) => <Route path={key} element={<Value.page />} />)}", "    {Object.entries(table).map(([key, value]) => <Route path={key} Component={value} />)}", "    <Switch><Club path=\"/own\" exact /><p /></Switch>", "  </Routes>", ");", "const LOST = '/lost/$&';",
      "export const rows = [{ at: 'a', view: Club, page: () => <Kit /> }, ...others, { at: LOST, view: league.Car }];", "const table = { '/x': { page: Club }, y: Kit };",
      "createRoot(document.body).render(page);", "import { createRoot } from 'react-dom/client';",
    ],
    "garage/router.ts": [
      "import { createApp } from 'vue';", "const HOME = '/home$&', ROOT = { path: '/root', a: { 'b': (`/deep`) } } as const;", "const routes = [", "  { path: '/clubs/', component: () => import('./views/Clubs.vue'), name: 'clubs', redirect: '/clubs/all', props: true, children: [",
      "    { path: '', component: List, props: { a: 1, 'b': two } },", "    { path: ':id', component: Club, props: (route) => ({ id: Number(route.params.id), page: route.query.page, ...route.params }) },", "    { path: `a/${HOME}/${LOST}`, component: Kit },", "    { component: Shell, children: [{ path: helper('a', `b`), component: Kit }, { path: paths?.kit.one, component: Kit }] },",
      "    { index: true, element: <any>kit },", "  ] },", "  { path: ROOT.a.b, redirect: { name: 'clubs' } },", "  { path: `/x${HOME}`, loadChildren: () => import('./club/club.routes').then((m) => m.ROUTES), canActivate: [guard, () => 1] },", "  { ...ROOT, children: [{ path: 'own', loadComponent: () => import('./own').then((m) => m.Own) }] },",
      "  { path: 'away', component: Away, meta: { roles: ['é🏆'], auth: true } },", "  { path: '/none', data: 1 },", "];", "createApp(League).use(routes);",
    ],
    "garage/tables.js": [
      "export const screens = [", "  { path: '/clubs', screen: 'Clubs', name: 'all' }, { 'path': '/cars', screen: `Cars`, view: 'car' },", "  { path: 'no', screen: 'No' }, { path: '/kit', screen: 'Kit', component: Kit },", "];",
      "export const Route = createFileRoute('/_auth/clubs/$id_/(kit)/$')({ component: Club });", "export const Lazy = createLazyFileRoute('/cars/{-$kit}/')({ component: () => <Car /> });", "const root = createRootRoute({});", "const clubs = createRoute({ getParentRoute: () => root, path: 'clubs', component: Clubs });",
      "const club = createRoute({ getParentRoute: () => clubs, path: '$id' }).lazy(() => import('./club'));", "const loop = createRoute({ getParentRoute: () => loop, path: 'loop' });",
      "const Stack = createNativeStackNavigator();", "const all = <Stack.Navigator><Stack.Screen name=\"Clubs\" component={Clubs} /><Stack.Screen name={'é'} getComponent={() => require('./Car').default} />", "  <Stack.Screen name=\"Kit\">{(p) => <Kit {...p} />}</Stack.Screen></Stack.Navigator>;",
      "const Tabs = createBottomTabNavigator({ screens: { Home, Kit: { screen: KitScreen, if: isOn }, 'é': league.Car, ...others } });",
    ],
    "garage/league.js": [
      "const app = angular.module('league', ['ngRoute']);", "app.config(['$routeProvider', '$stateProvider', function ($routeProvider, $stateProvider) {", "  $routeProvider.when('/clubs/:id', { templateUrl: 'club.html', controller: 'ClubController as club' }).otherwise({ redirectTo: '/clubs' });",
      "  $stateProvider.state('cars', { url: '/cars?kit', controller: CarController, templateUrl: '/é.html' }).state({ name: 'cars.one', url: '/:id' });", "}]);", "app.controller('ClubController', ['$scope', 'clubService', function ($scope, clubs) {", "  $scope.save = function () { clubs.save(); };", "  this.open = () => {};", "  $scope.away = save;", "}]);",
      "app.factory('clubService', clubService);", "clubService.$inject = ['$http'];", "function clubService(http) { var kit = {}; kit.save = function () {}; return { save: kit.save, find: function () {} }; }", "angular.module('league').service('cars', class Cars { find() {} });", "app.directive('car', () => ({ scope: {}, link(scope) { scope.park = function () {}; } }));",
    ],
    "garage/switch.vue": [
      "<template>", "  <Home v-if=\"screen === 'Home'\" />", "  <club-list v-else-if=\"screen == 'Clubs'\" kit /><Car v-show=\"screen==='é'\"></Car>", "</template>", "<script setup>", "import Home from './Home.vue';", "const ClubList = defineAsyncComponent(() => import('./ClubList.vue'));", "</script>",
    ],
  },
};

describe("the routes and the screens of a script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const files = Object.entries(SCREENS).flatMap(([framework, all]) => Object.keys(all).map((path) => [framework, path] as const));
  // The names of the files are the routes where the configuration says so.
  const config = join(ROOT, "league/app/routes.mjs");
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, "export default flatRoutes();\n");
  const screen = (engine: string, framework: string, path: string): Promise<string> =>
    json(engine, `league/${path}`, { sourceText: `${SCREENS[framework]![path]!.join("\n")}\n`, routeScope: { relativePath: path, frameworkIds: framework === "none" ? [] : [framework] } });
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(files)("are those of the TypeScript in Rust for %s, %s", async (framework, path) => {
    const ts = await screen("ts", framework, path);
    expect(await screen("rust", framework, path)).toBe(ts);
    expect(await screen("both", framework, path)).toBe(ts);
  });

  it("follow from where a file lies and from what it says", async () => {
    const of = async (framework: string, path: string) => JSON.parse(await screen(inRust ? "rust" : "ts", framework, path)) as FileAnalysis;
    const routes = async (framework: string, path: string) => (await of(framework, path)).routes.map(({ httpMethod, path: at, handler, calls }) => [httpMethod, at, handler, ...calls.map(({ name }) => name)]);
    const facts = async (framework: string, path: string) => (await of(framework, path)).routeFacts?.map(({ data }) => data);
    expect(await routes("nextjs", "pages/api/clubs/[id].ts")).toEqual([["POST", "/api/clubs/:id", "club"], [null, "/api/clubs/:id", "club"]]);
    expect(await routes("nextjs", "pages/api/clubs/only.ts")).toEqual([["POST", "/api/clubs/only", "only"]]);
    expect((await routes("nextjs", "pages/api/cars/wrapped.ts")).map(([method]) => method)).toEqual(["GET", "PUT", "DELETE", "HEAD"]);
    expect(await facts("nextjs", "src/app/api/cup/[...trpc]/route.ts")).toEqual([{ base: "/api/cup/", router: "router", route: "/api/cup/*" }]);
    expect(await facts("nextjs", "middleware.ts")).toEqual([{ guard: { text: "middleware.ts" }, matchers: ["/clubs/:path*", "/a\\\\.b", "/é🏆"], dir: "" }]);
    expect(await routes("nuxt", "server/api/clubs/[id].put.ts")).toEqual([["PUT", "/api/clubs/:id", "default", "save"]]);
    expect(await routes("nuxt", "server/api/[...].ts")).toEqual([]);
    expect(await facts("nuxt", "nuxt.config.ts")).toMatchObject([{ rules: [{ rule: { isr: true, ssr: true } }, { rule: { isr: false, prerender: true } }, { rule: { isr: true } }, { rule: { isr: true, ssr: false } }], ssr: false }]);
    expect(await routes("sveltekit", "src/routes/(league)/clubs/+page.server.ts")).toEqual([["POST", "/clubs", "actions.default"], ["POST", "/clubs?/rename", "rename"]]);
    expect(await facts("astro", "src/middleware.ts")).toEqual([{ guard: { text: "onRequest" } }]);
    const club = await of("astro", "src/pages/clubs/[id].astro");
    expect(club.imports.map(({ source, line }) => `${source} ${line}`)).toEqual(["../../layouts/Layout.astro 2", "../../Kit.tsx 3", "../../park.ts 20", "public/kit.js 23", "./é.ts 23", "public/club.css 24"]);
    expect(club.functions[0]!.calls.filter(({ fromTemplate }) => fromTemplate).map(({ name, line }) => `${name} ${line}`)).toEqual(["titleOf 10", "rest 10", "toneOf 12", "kitsOf 13", "tone 14", "labelOf 14"]);
    expect(club.functions[0]!.calls.at(-1)).toMatchObject({ name: "getStaticPaths", line: 4 });
    expect(club.subComponents?.map(({ name, importSource }) => `${name} ${importSource}`)).toEqual(["Layout ../../layouts/Layout.astro", "Kit ../../Kit.tsx"]);
    expect(club.interactiveElements?.map(({ handler, line, column, caption }) => [handler, line, column, caption])).toEqual([["clubs", 11, 2, "All é🏆 clubs"], ["park", 16, undefined, "Park"]]);
    // A page that is a redirect and nothing else is one; any other leads on to there.
    const leads = async (path: string) => (await of("astro", `src/pages/${path}.astro`)).routes.map(({ path: at, redirectTo, leadsTo }) => [at, redirectTo, leadsTo?.map((to) => to.path)]);
    expect(await leads("clubs/[id]")).toEqual([["/clubs/:id", undefined, ["/clubs", "/old"]]]);
    expect(await leads("old")).toEqual([["/old", "/clubs", undefined]]);
    expect(await leads("twice")).toEqual([["/twice", undefined, ["/fans", "/clubs"]]]);
    expect([...(await leads("asked")), ...(await leads("open")), ...(await leads("_kit/index"))]).toEqual([["/asked", undefined, undefined], ["/open", undefined, undefined]]);
    const home = await of("astro", "src/pages/index.astro");
    expect(home.interactiveElements?.filter(({ request }) => request).map(({ request, line, column }) => `${request!.method} ${request!.target} ${line}:${column}`)).toEqual([
      "POST /clubs 1:0", "POST /clubs 2:6", "PUT /kits 2:26", "GET /clubs/1/drop 7:77", "GET /late 9:undefined",
    ]);
    expect(home.interactiveElements?.filter(({ componentScope }) => componentScope).map(({ handler, componentScope }) => `${handler} ${componentScope}`)).toEqual(["save clubForm", "kick clubForm"]);
    expect((await of("astro", "src/components/Kit.astro")).functions.map(({ name, calls }) => [name, ...calls.map((call) => call.name)])).toEqual([["<setup>", "render"]]);
    expect(await routes("remix", "app/routes/($lang).sitemap[.]xml.ts")).toEqual([["GET", "/:lang?/sitemap.xml", "loader"], ["POST", "/:lang?/sitemap.xml", "action"]]);
    expect((await routes("react-router-framework", "app/routes.ts")).map(([, at]) => at)).toEqual(["/", "/clubs", "/clubs", "/clubs/:id", "/clubs/kit/a\\'b", "/login"]);
    // The configuration beside it says that the names of the files are the routes.
    expect(await routes("react-router-framework", "app/routes/clubs.$id.tsx")).toEqual([[null, "/clubs/:id", null]]);
    expect(await routes("react-router-framework", "src/routes/clubs.$id.tsx")).toEqual([]);
    expect((await of("none", "garage/jobs.ts")).entryPoints?.map(({ name, schedule }) => [name, schedule]).slice(-4)).toEqual([["send kits", "every 5 minutes"], ["nightly", "0 0 * * *"], ["Club.tick", "every 5000 ms"], ["Club.tock", undefined]]);
    expect((await of("none", "garage/commands.ts")).entryPoints?.map(({ kind, handler }) => [kind, handler]).slice(0, 5)).toEqual([["mcp-tool", "find"], ["mcp-tool", undefined], ["editor-command", "open"], ["editor-command", "sort"], ["lm-tool", undefined]]);
    expect((await of("none", "garage/moves.spec.ts")).browserNavigations?.map(({ path }) => path)).toEqual(["/own", "/kits/${id}/{}/a", "/cars", "/", "/clubs/{}", "/a"]);
    expect((await of("none", "garage/buttons.js")).domBindings?.map(({ selector, event }) => `${selector} ${event}`)).toEqual(["#save click", ".car click", ".kit change", "#a submit", "[data-é] click", "p keyup", ".b click", "#c change"]);
    expect((await of("none", "garage/router.ts")).appMount).toEqual({ line: 17 });
    expect((await facts("none", "garage/switch.vue"))?.length).toBe(3);
  });
});

/** Files whose values run something when they change, and files that send and hear events. */
const CELLS: Record<string, string[]> = {
  "page.vue": [
    "<script setup lang=\"ts\">",
    "import { computed, reactive, ref, watch, watchEffect } from \"vue\";",
    "import { storeToRefs } from \"pinia\";",
    "import { mapState, useStore } from \"vuex\";",
    "import { useClubStore } from \"../stores/club\";",
    "const emit = defineEmits([\"saved\", \"é🏆\"]);",
    "const club = useClubStore(), store = useStore();",
    "const { page, filters } = storeToRefs(club);",
    "const row = ref(1), kit = reactive({ away: false });",
    "const { list } = mapState(\"clubs\", [\"list\"]);",
    "const all = computed(list.bind({ $store: store }));",
    "const wide = computed(() => row.value + kit.away);",
    "watch([all, page], () => load(), { immediate: true });",
    "watch(() => [all.value, 1], () => load());",
    "watch(wide, load);",
    "watch(() => club.filters.league, () => load());",
    "watchEffect(() => { if (kit.away) load(row.value); });",
    "store.watch((state) => state.cars.open, () => load());",
    "function load() {",
    "  row.value = 0; kit.away = true; club.page++; filters.value.league = null;",
    "  club.$patch({ picked: [] });",
    "  emit(\"saved\", row.value);",
    "}",
    "</script>",
    "<template><button @click=\"row = 2; club.open = false\" @blur=\"$emit('é🏆')\">é🏆 {{ wide }}</button></template>",
  ],
  "options.vue": [
    "<script>",
    "import { mapGetters, mapState } from \"vuex\";",
    "export default {",
    "  emits: { sold: null }, data() { return { page: 1, kit: {} }; },",
    "  computed: { ...mapState({ rows: (state) => state.clubs.rows.length }), ...mapGetters(\"cars\", [\"speed\"]), next() { return this.page + 1; } },",
    "  watch: { page() { this.load(); }, \"kit.home\": { handler: \"load\", immediate: true }, next: [\"load\", function () { this.load(); }], rows: \"load\", speed() { this.load(); }, \"$store.state.é\": \"load\" },",
    "  created() {",
    "    this.$watch(\"$store.state.clubs.open\", () => this.load());",
    "    this.$root.$on(\"kick-off\", this.load); this.$bus.$emit(\"kick-off\", 1); window.addEventListener(\"resize\", this.load);",
    "  },",
    "  methods: { load() { this.page = 0; this.kit.home = null; this.$emit(\"sold\", this.page); this.$emit(`kit-${this.page}`); } },",
    "};",
    "</script>",
    "<template><p @click=\"page++\">{{ rows }}</p></template>",
  ],
  "stores.js": [
    "import { defineStore } from \"pinia\";",
    "import { set } from \"vue\";",
    "export const useClubStore = defineStore(\"club\", {",
    "  state: () => ({ list: [], filters: {}, open: false }),",
    "  actions: {",
    "    load(rows) {",
    "      this.list = rows; this.filters.é = \"\"; this.picked[rows].push(1);",
    "      this.$patch((state) => { state.open = null; state.list.push(rows); });",
    "      this.$patch({ page: rows, ...rows }); this.$reset();",
    "    },",
    "  },",
    "});",
    "export const useCarStore = defineStore(\"car\", () => {",
    "  const speed = ref(1), hidden = ref(2);",
    "  const fast = computed(() => speed.value + hidden.value);",
    "  const race = () => { speed.value++; hidden.value = 0; };",
    "  return { pace: speed, fast, race };",
    "});",
    "const open = ref(false);",
    "export function useKits() { const kits = ref([]); const wash = () => { kits.value.push(1); open.value = true; }; return { kits, wash }; }",
    "export const clubMutations = {",
    "  add(state, club) { state.list.push(club); state[club] = 1; Object.assign(state.filters, club); set(state.byId, 1, club); },",
    "  drop: (state) => { state.list = []; },",
    "};",
    "export const clubGetters = { all: (state, getters, rootState, rootGetters) => [state.list, getters.size, rootState.cars.speed, rootGetters[\"cars/fast\"]], size: (state) => state.list.length };",
  ],
  "page.tsx": [
    "import { useEffect, useState } from \"react\";",
    "export function Club({ id }: Props) {",
    "  const [page, setPage] = useState(1), [é, setÉ] = useState(\"🏆\");",
    "  useEffect(() => { load(page); }, [page]);",
    "  useEffect(() => { window.addEventListener(\"kick-off\", load); return () => window.removeEventListener(\"kick-off\", load); }, []);",
    "  const next = () => { setPage(page + 1); setÉ(\"\"); };",
    "  return <button onClick={next}>{é}</button>;",
    "}",
  ],
  "club.service.ts": [
    "import { BehaviorSubject, Subject } from \"rxjs\"; import { effect, signal } from \"@angular/core\";",
    "@Injectable({ providedIn: \"root\" })",
    "export class ClubService {",
    "  private readonly changes = new BehaviorSubject<Club | null>(null);",
    "  readonly changes$ = this.changes.asObservable();",
    "  goals$ = new Subject<number>();",
    "  constructor() { this.goals$.pipe(debounceTime(1)).subscribe((goal) => this.count(goal)); }",
    "  save(club: Club) { this.changes.next(club); this.goals$.next(1); }",
    "  count(goal: number) {}",
    "}",
    "@Component({ selector: \"club\", template: \"<p *ngIf=\\\"rows$ | async\\\"></p>\" })",
    "export class ClubPage {",
    "  @Output() saved = new EventEmitter<Club>();",
    "  page = signal(1);",
    "  rows$ = this.clubs.changes$.pipe(map((club) => this.sort(club)));",
    "  constructor(private clubs: ClubService) {",
    "    effect(() => this.load(this.page()));",
    "    this.clubs.changes$.subscribe((club) => this.load(club));",
    "  }",
    "  load(club) { this.page.set(2); this.saved.emit(club); this.clubs.goals$.next(3); }",
    "  sort(club) {}",
    "}",
  ],
  "bus.ts": [
    "import { EventEmitter } from \"node:events\";",
    "const bus = new EventEmitter(), GOAL = \"goal\";",
    "bus.on(GOAL, count); bus.once(\"é🏆\", () => count(1));",
    "export function kick(name: \"red\" | \"blue\") { bus.emit(GOAL, 1); bus.emit(`card:${name}`); bus.emit(name); }",
    "export class League extends EventEmitter { start() { this.emit(\"start\"); this.on(\"start\", () => count(2)); } }",
    "function count(goal) {}",
  ],
  "around.vue": [
    "<script>", "export default { data() { return { page: 1 } }, computed: { around() { return this.round }, round() { return this.around + this.page },",
    ...Array.from({ length: 300 }, (_, at) => `size${at}() { return this.${at < 299 ? `size${at + 1}` : "page"} },`), "}, watch: { size0() { this.load() }, round: 'load' }, methods: { load() {}, go() { this.page = 2 } } }", "</script>",
  ],
  "patches.ts": [
    "export const useClubStore = defineStore(\"club\", { state: () => ({ page: 0 }), getters: { size() { return this.width; }, width() { return this.page + this.size; } }, actions: { go() {",
    ...Array.from({ length: 12 }, (_, at) => `this.$patch((home${at}) => { home${at}.at${at} = 1; ${at ? `home${at - 1}.in${at} = 1;` : ""}`), "home0.page = 1; this.rows = [];", ...Array.from({ length: 12 }, () => "});"), "} } });",
  ],
};

describe("the values of a script that run something", () => {
  const inRust = Object.keys(CELLS).every((path) => manifestFor(getLanguageForFile(path)!)?.readInRust);
  const cells = (engine: string, path: string): Promise<string> => json(engine, `garage/cells/${path}`, { sourceText: `${CELLS[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await cells(inRust ? "rust" : "ts", path)) as FileAnalysis;
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(CELLS))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await cells("ts", path);
    expect(await cells("rust", path)).toBe(ts);
    expect(await cells("both", path)).toBe(ts);
  });

  it("say what a cell runs and who gives it a value", async () => {
    const shown = async (path: string) => {
      const { writes, triggers } = (await of(path)).reactiveCells!;
      return [writes.map(({ cell, function: name, falsy }) => [cell, name, falsy && "off"].filter(Boolean).join(" ")), triggers.map(({ cells: read, function: name, immediate }) => [...read, name, immediate && "now"].filter(Boolean).join(" "))];
    };
    expect(await shown("page.vue")).toEqual([["2:row load off", "2:kit.away load", "2:row <setup>"], ["2:kit.away 2:row* 2:wide load", "2:kit.away 2:row* <watchEffect@17> now"]]);
    expect(await shown("options.vue")).toEqual([["3:page load off", "3:kit.home load off", "3:page <setup>"], ["3:page page", "3:kit.home load now", "3:next 3:page load", "3:next 3:page <watch@6>", "3:rows load", "3:speed speed"]]);
    expect(await shown("around.vue")).toEqual([["2:page <watch@303>"], ["2:page 2:size0 <watch@303>", "2:page 2:round load"]]);
    expect(await shown("page.tsx")).toEqual([["2:page next"], ["2:page <useEffect@4>"]]);
    expect(await shown("club.service.ts")).toEqual([["12:page ClubPage.load"], ["12:page <effect@17>"]]);
  });

  it("say what is watched of a store and given a value in it", async () => {
    const watched = async (path: string) => (await of(path)).storeWatch!.watchers!.map(({ reads, function: name }) => [...reads.map(({ factory, path: at }) => `${factory}:${at}`), name].join(" "));
    expect(await watched("page.vue")).toEqual(["useClubStore:page <watch@13>", "useClubStore:filters.league <watch@16>", "$vuex:clubs.list <watch@14>", "$vuex:cars.open <watch@18>"]);
    expect(await watched("options.vue")).toEqual(["$vuex:clubs.rows* load", "$vuex:@getter:cars/speed speed", "$vuex:clubs.open <watch@8>"]);
    const { writes, derived, stateWrites, getterReads } = (await of("stores.js")).storeWatch!;
    expect(writes!.map(({ store, path, function: name }) => `${store} ${path} ${name}`)).toEqual(["ClubStore list ClubStore.load", "ClubStore filters.é ClubStore.load", "ClubStore picked.[] ClubStore.load", "ClubStore open ClubStore.load", "ClubStore list.[] ClubStore.load", "ClubStore page ClubStore.load", "ClubStore  ClubStore.load", "CarStore pace race", "useKits kits.[] useKits", "useKits ~open useKits"]);
    expect(derived!.map(({ store, member, reads }) => `${store} ${member} ${reads.join(" ")}`)).toEqual(["CarStore fast pace*"]);
    expect(stateWrites!.map(({ path, function: name }) => `${path} ${name}`)).toEqual(["list.[] clubMutations.add", " clubMutations.add", "filters.[] clubMutations.add", "byId.[] clubMutations.add", "list clubMutations.drop"]);
    expect(Object.keys(getterReads![0]!)).toEqual(["name", "table", "paths", "getters", "rootPaths", "rootGetters"]);
  });

  it("say who sends and who hears", async () => {
    const { subjects, nexts, listens } = (await of("club.service.ts")).subjectFlows!;
    expect(subjects!.map(({ class: name, field, observes }) => [name, field, observes].filter(Boolean).join(" "))).toEqual(["ClubService changes", "ClubService changes$ changes", "ClubService goals$", "ClubPage rows$ changes$"]);
    expect(nexts!.map(({ function: name, field, via }) => [name, field, via].filter(Boolean).join(" "))).toEqual(["ClubService.save changes", "ClubService.save goals$", "ClubPage.load goals$ clubs"]);
    expect(listens!.map(({ function: name, field, via }) => [name, field, via].filter(Boolean).join(" "))).toEqual(["<subscribe@18> changes$ clubs", "<pipe@15> changes$ clubs"]);
    expect((await of("bus.ts")).busEvents!.map(({ kind, event, handler }) => [kind, event, handler].filter(Boolean).join(" "))).toEqual(["listen 'goal' count", "emit 'goal'", "emit #0"]);
    const events = async (path: string) => (await of(path)).events.map(({ name, line, params }) => `${name} ${line} ${params.length}`);
    expect(await events("bus.ts")).toEqual(["start 5 0"]);
    expect(await events("options.vue")).toEqual(["kick-off 9 0", "sold 11 0"]);
    expect(await events("page.tsx")).toEqual([]);
  });
});

/** Scripts whose values, dispatches and registrations go through names. */
const FLOWS: Record<string, string[]> = {
  "values.ts": [
    "import { archive, ClubContext } from './club';", "let onSign: (() => void) | null = null;", "const garage = { wash: archive, ...{ dry: archive }, wash: other };", "function setSign(run: () => void) { onSign = run; }",
    "function kick(report, season: string, handlers) {", "  const { onSell, sold: gone } = useContext(ClubContext);", "  const kits = { home: { wash: archive }, away: report, [season]: gone };",
    "  handlers.push(archive); handlers.forEach((run) => run()); handlers[0]();", "  for (const run of handlers) run();", "  kits[season].wash(); /* é🏆 */ kits.away(); onSign(); onSell.call(this, 1);",
    "  const pick = season ? report : load() ?? archive; pick();", "  sign(archive, season ? archive : other(), { run: archive, ...report });", "  return pick;", "}",
    "class Car { onSave = this.save.bind(this); doors = [archive, reactive({ a: archive })]; load = (go) => go.bind(this); }",
  ],
  "page.tsx": [
    "import { archive } from './club';", "import { Board, Table } from './board';", "export function Page({ report, clubs }: Props) {", "  const [kit, setKit] = useState<Kit | null>(null);", "  const [car] = useState(() => new Car());", "  const open = () => setKit(clubs[0]);",
    "  return <><Board report={report} kit={kit} car={car} {...{ onSave: archive }} onOpen={open} /><Table {...clubs} /><p a={kit} /></>;", "}",
  ],
  "panel.vue": [
    "<script setup lang=\"ts\">", "import { ref, watch, watchEffect } from 'vue';", "const props = defineProps<{ team: string; bay: number }>();", "const page = ref(1);", "function load() { page.value = 2; }",
    "function open() {", "  watch(() => props.team, () => load());", "}", "watch(() => props.team, load);", "watchEffect(() => { load(props.bay); });", "</script>", "<template><ClubList :page=\"page\" :rows=\"[page]\" @open=\"open\" /></template>",
  ],
  "dispatch.js": [
    "import * as types from './types';", "const KINDS = { a: 'clubs/load', 'b': 'clubs/drop' };", "export default {", "  save({ dispatch, commit }, kind, action = 'move') {",
    "    let step = 'create';", "    if (kind) step = 'update';", "    dispatch(`clubs/${step}`); dispatch('cars/' + (kind ? 'wash' : 'dry'), 1, { root: true });", "    dispatch(KINDS[kind]); dispatch(KINDS.b); dispatch('kits/' + types.SAVE); dispatch(`kits/${kind ?? 'none'}`);",
    "    dispatch(action); dispatch(kind); commit('SET_CLUB');", "  },", "};",
  ],
  "store.js": [
    "import { createStore } from 'vuex';", "import { base, more, late } from './base';", "const baseMutations = { ...base, SET() {} };", "const crudActions = Object.assign({}, base, { ...more, save() {} }, (late));",
    "export const makeActions = (api, { path } = {}) => ({ load: api.list, save() {}, ...more(path) });", "export const clubs = { namespaced: true, state: {}, actions: Object.assign({}, crudActions, { ...late }), mutations: { ...baseMutations } };",
    "export default createStore({ modules: { clubs, 'cars': base, kits: more() } });",
  ],
  "bindings.ts": [
    "container.bind<Keeper>(TYPES.Keeper).to(league.Club).whenTargetNamed('home');", "container.bind(Mover).toDynamicValue(() => { const a = () => { return 1; }; if (a) { return new Car(); } });",
    "container.bind(Bay).toDynamicValue(function () { if (a) return new Car(); return new Bay(); });", "container.register('Kit', { useFactory: instanceCachingFactory((c) => new Shirt(c)) });",
    "export const providers = [{ provide: Keeper, useExisting: TOKENS.club }, { provide: 'Referee', useClass: Referee }, { provide: Trainer, useFactory: async () => new Coach() }];",
    "@registry([{ token: 'Cup', useClass: GoldCup }])", "@injectable({ token: ['Player', Runner] })", "export class Striker {}", "@Injectable({ providedIn: 'root', useExisting: Striker })", "export abstract class Forward {}",
  ],
  "opened.ts": [
    "class Club {", "  open() {", "    const modal = this.modals.open(ClubDialog, 1);", "    modal.componentInstance.saved.pipe(first()).subscribe(() => this.load());", "    (ref.componentInstance as KitDialog).worn.subscribe(this.load);",
    "    modal.result.then((kit) => kit); modal.dismissed.subscribe(() => {}); modal.afterClosed().pipe(a).subscribe(kit => kit);", "  }", "  edit() {", "    let modal = this.modals.open(this.dialog); modal = null; modal.closed.subscribe();", "  }", "}",
  ],
  "paths.js": ["const bay = require.context('./bays', true, /\\.js$/);", "const load = (name) => import(`./clubs/${name}.vue`);", "render('pages/club.html'); path.join(__dirname, 'views', 'é🏆', 'club.pug');"],
  "maps.js": [
    ...Array.from({ length: 4 }, (_, level) => `const map${level} = { ${Array.from({ length: 12 }, (_entry, at) => `k${at}: ${level ? `map${level - 1}[kit]` : `"club/${at % 3}"`}`).join(", ")} };`),
    "const few = { home: 'club/home', away: 'club/away' }, rows = { a: few[kit], b: few[kit] };",
    "function go() { dispatch(few[kit]); dispatch(rows[kit]); dispatch(map1[kit]); dispatch(map3[kit]); dispatch(map0.k3); dispatch(`cars/${map0.k2}`); }",
  ],
  // 16 MB is the longest name, in bytes.
  "long-name.js": [
    `const kit = "${"é".repeat(256)}", cup = \`${"${kit}".repeat(128)}\`, end = "b";`, `function go() { dispatch(\`${"${cup}".repeat(256)}\`); dispatch(\`${"${cup}".repeat(256)}\${end}\`); }`,
  ],
  "diamond.ts": [
    "interface Home0 { club: Club }", "interface Away0 { kit: Kit; club: Cup }",
    ...Array.from({ length: 12 }, (_, at) => `interface Home${at + 1} extends Home${at}, Away${at} {}\ninterface Away${at + 1} extends Home${at}, Away${at}, Away${at + 1} {}`),
    "export function wash({ club, kit }: Home12) { club.find(1); kit.fold(2); }",
  ],
};

describe("the ways of values in a script", () => {
  const inRust = Object.keys(FLOWS).every((path) => manifestFor(getLanguageForFile(path)!)?.readInRust);
  const flow = (engine: string, path: string): Promise<string> => json(engine, `garage/flows/${path}`, { sourceText: `${FLOWS[path]!.join("\n")}\n` });
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(FLOWS))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await flow("ts", path);
    expect(await flow("rust", path)).toBe(ts);
    expect(await flow("both", path)).toBe(ts);
  });

  it("go from name to name", async () => {
    const of = async (path: string) => JSON.parse(await flow(inRust ? "rust" : "ts", path)) as FileAnalysis;
    const kick = (await of("values.ts")).functions.find(({ name }) => name === "kick")!;
    const run = kick.valueFlow!.flatMap((fact) => (fact.kind === "invoke" ? [fact.call] : []));
    expect(run).toEqual(["run", "handlers[]", "run", "onSign", "onSell", "pick", "kits[].wash", "kits.away"]);
    expect(kick.valueFlow!.filter((fact) => fact.kind === "seed").map(({ to }) => `${to.name}.${to.member ?? ""}`)).toEqual([
      "<arg@6#0>.", "kits.home.wash", "kits.home[]", "kits.[].wash", "kits.[][]", "handlers.[]", "pick.", "<arg@12#1>.", "<arg@12#2>.", "<arg@12#4>.run", "<arg@12#4>.[]",
    ]);
    const page = (await of("page.tsx")).propFlows!.bindings!;
    expect(page.map(({ component, prop, local, state }) => [component, prop, local, state?.type].filter(Boolean).join(" "))).toEqual(["Board *", "Board report report", "Board kit kit Kit", "Board car car Car", "Board ...", "Table *", "Table ..."]);
    const panel = (await of("panel.vue")).propFlows!;
    expect(panel.watchers!.map(({ prop, function: name, registeredBy }) => [prop, name, registeredBy?.function])).toEqual([["team", "<watch@7>", "open"], ["team", "load", undefined], ["bay", "<watchEffect@10>", "<setup>"]]);
    expect(panel.bindings!.map(({ prop, local, writes }) => [prop, local, writes.length])).toEqual([["page", "page", 1], ["rows", "", 0]]);
  });

  it("say what a store is made of and what is dispatched to it", async () => {
    const of = async (path: string) => JSON.parse(await flow(inRust ? "rust" : "ts", path)) as FileAnalysis;
    const keys = (await of("dispatch.js")).functions.flatMap(({ calls }) => calls.map(({ key }) => key));
    expect(keys).toEqual(["clubs/create|clubs/update", "/cars/wash|/cars/dry", "clubs/load|clubs/drop", "clubs/drop", "kits/${types.SAVE}", "kits/none", "move", undefined, "SET_CLUB"]);
    const inMaps = async (path: string) => (await of(path)).functions.find(({ name }) => name === "go")!.calls.map(({ key }) => key);
    expect(await inMaps("maps.js")).toEqual(["club/home|club/away", undefined, "club/0", "cars/club/2"]);
    expect((await inMaps("long-name.js")).map((key) => key?.length)).toEqual([2 ** 23, undefined]);
    const { storeShapes, storeModules } = await of("store.js");
    expect(storeShapes!.spreads).toEqual({ baseMutations: ["base"], crudActions: ["base", "more", "late"], actions: ["crudActions", "late"], mutations: ["baseMutations"] });
    expect([storeShapes!.root, storeShapes!.namespaced, Object.keys(storeShapes!.functions!), storeModules!.map(({ name, ref }) => `${name} ${ref}`)]).toEqual([true, ["clubs"], ["makeActions"], ["clubs clubs", "cars base"]]);
  });

  it("say what a container gives and who listens to a dialog", async () => {
    const of = async (path: string) => JSON.parse(await flow(inRust ? "rust" : "ts", path)) as FileAnalysis;
    expect((await of("bindings.ts")).diBindings!.map(({ line, service, implementation, qualifier }) => [line, service, implementation, qualifier].filter(Boolean).join(" "))).toEqual([
      "1 TYPES.Keeper Club home", "1 Keeper Club home", "2 Mover Car", "4 Kit Shirt", "5 Keeper TOKENS.club", "5 Trainer Coach", "6 Cup GoldCup", "7 Player Striker", "7 Runner Striker", "9 Forward Striker",
    ]);
    expect((await of("opened.ts")).componentSubscriptions!.map(({ component, event, result, takesResult }) => [component, event, result, takesResult].filter(Boolean).join(" "))).toEqual([
      "ClubDialog saved", "KitDialog worn", "ClubDialog result close true", "ClubDialog dismissed dismiss", "ClubDialog afterClosed close true",
    ]);
    expect((await of("paths.js")).pathReferences).toEqual(["./bays/**/*", "./clubs/**/*.vue"]);
  });
});

/** At one part more than the second, the address is given up. */
const PARTS_READ = [-2, -1, 0].map((more) => (1 << 20) + more);

/** A file with an address that is made of so many parts: `y1` is `y0 || y0`, and each name after it twice the one before. */
function addressOfParts(count: number): string[] {
  const names = Array.from({ length: 15 }, (_, i) => `const y${i + 1} = y${i} || y${i};`);
  const arms: string[] = [];
  let left = count;
  for (let at = 15; at >= 0; ) {
    const parts = 4 * 2 ** at - 1;
    if (parts > left) at--;
    else {
      left -= parts;
      arms.push(`y${at}`);
    }
  }
  return ["function load() {", "const y0 = club;", ...names, `const url = '/clubs' || ${arms.join(" || ")}${" + club".repeat(left)};`, "axios.get(url);", "}"];
}

/** Functions that give an address, a request or an answer, and names that stand for something of a module. */
const ORIGINS: Record<string, string[]> = {
  "addresses.ts": [
    "const API = process.env.API_URL ?? 'https://league.example/';", "const pages = { club: '/clubs', car: '/cars' };", "export const clubUrl = (id: string) => `${API}/clubs/${id}/é🏆`;",
    "export function matchUrl(league: string, id?: number) { let url = `/leagues/${league}`; if (id) url += `/matches/${id}`; return url; }",
    "export function sideUrl(isHome: boolean) { let url; if (isHome) { url = '/home'; } else { url = '/away'; } return url; }", "export function pageUrl(page: string) { return pages[page]; }",
    "export const search = (size: number) => ({ url: `/players?size=${size}`, method: 'GET' });", "export function send(path: string) { const url = new URL(path, API); return url.toString(); }",
    "export class ClubApi {", "  constructor(private base: string) {}", "  addressOf(id: string) { return `${this.base}/clubs/${id}`; }", "  photo(id: string) { return this.addressOf(id) + '/photo'; }", "  segment() { return 'clubs'; }", "  size(id: number) { return id > 1 ? '/big' : `/small/${id}`; }", "}",
  ],
  "arms.ts": [
    "import { useClubApi, usePublicApi, useCars } from './apis';", "export function load(isPublic: boolean, kind: string) {", "  const api = isPublic ? usePublicApi() : useClubApi();", "  let cars;", "  switch (kind) { case 'a': case 'b': cars = useCars(); break; default: cars = usePublicApi(); }",
    "  let kit;", "  if (isPublic) { kit = useCars(); log(kit); } else { kit = usePublicApi(); }", "  { const own = useCars(); own.wash(); }", "  api.list(); cars.park(); kit.wear();", "}",
  ],
  "answers.js": [
    "export async function show(req, res) {", "  const { id } = req.params; const { page = 1, ...rest } = req.query;", "  if (!id) return res.status(400).json({ code: 'é🏆', message: 'none' });", "  const club = await Club.findById(id, req.headers['x-league']);",
    "  if (!club) { res.sendStatus(404); return; }", "  res.status(201).json({ club, page });", "}", "export const drop = (req, res) => { remove(req.body.name, req.body['size']); res.status(204).end(); };",
  ],
  "handed.ts": [
    "import { useRoute } from 'vue-router';", "import { api } from './kit';", "export function save(clubId: string, player: Player) {", "  const route = useRoute(); const { id } = useParams();", "  api.load(Number(clubId), 'é🏆', { club: player.club.id, at: route.query.page });",
    "  api.show(route.params.id!, `${id}`, () => player.id);", "  api.wear(clubStore.clubs[clubId].kit); api.none('a', 1); api.all(...player.kits);", "  watch(() => player.side, (side) => api.turn(side as string));", "}",
  ],
  "options.js": ["export default { props: ['clubId', 'side'], methods: { load() { api.load(this.clubId); api.load(this.other); } } };"],
  "described.ts": [
    "export class ClubActions {", "  tasks: Task[] = [{ name: 'é🏆', api: this.server.wash() }, { name: 'b', 'api': this.server.park() }];", "  buttons = { save: { callback: (club) => this.clubs.save(club) } };",
    "  run(task: Task) { task.api.subscribe(); }", "  act(button: Button) { button.callback(1); this.callback(2); }", "}",
  ],
  "names.ts": [
    "import { PrismaClient } from '@prisma/client';", "import { useClubStore, useSquad } from './stores';", "import type { useKit } from './kit';", "export const prisma = new PrismaClient();", "const store = isOwn ? useClubStore() : null;", "const { sign, release: drop } = useSquad();", "const [first, setFirst] = useSquad();",
    "const props = defineProps<{ kit: ReturnType<typeof useKit>['kit'] }>();", "const { wash } = require('./garage');", "export const TOPIC = 'league.é🏆';", "export const ROUTES = { club: '/clubs/:id', cars: { all: '/cars' } } as const;", "export enum Paths { Home = '/home', Kit = '/kit' }",
    "register('/clubs', ROUTES.club, handler);", "open(isHome ? '/home' : '/away', TOPIC);",
  ],
  // Values that are made of themselves and of each other, and as much of them as is read.
  "circles.ts": [
    "const both = `/${side}${side}`;", "const side = `/${both}${both}`;", "const u = " + "u || ".repeat(12) + "u;", "axios.get(u);",
    "function load(a) { const url = new URL(url, base); fetch(url); const c = new URL(d, base); const d = new URL(c, base); fetch(c); a = a ?? a ?? a; fetch(a); axios.get('/a'" + " + b".repeat(300) + "); }",
    "class Club {", "  home = signal(this.away()); away = signal(this.home());", "  load() { fetch(this.home()); this.home.set(this.away()); this.away.set(this.home()); fetch(this.a0()); }",
    ...Array.from({ length: 24 }, (_, i) => `  a${i} = signal(''); set${i}() { this.a${i}.set(this.a${i + 1}()); this.a${i}.set(this.a${i + 1}()); }`), "}",
  ],
  // `b` is 16 KB long, `c` 1 MB and `d` 29 MB, so that one `b` more than `e` has goes over 32 MB.
  ...Object.fromEntries([61, 62].map((count) => [`full-${count}.ts`, [
    `const a = '/${"x".repeat(254)}é';`, `const b = \`${"${a}".repeat(64)}\`;`, `const c = \`${"${b}".repeat(64)}\`;`, `const d = \`${"${c}".repeat(29)}\`;`, `const e = \`${"${b}".repeat(count)}\`;`,
  ]])),
  ...Object.fromEntries(PARTS_READ.map((count) => [`parts-${count}.ts`, addressOfParts(count)])),
  "store.ts": ["export const makeStore = (x) => { const { a, b: c, d = 1 } = useClub(x, [x]); return { namespaced: true, actions: a, mutations: { c, d } }; };"],
};

describe("the addresses, answers and values of a script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const told = (engine: string, path: string): Promise<string> => json(engine, `league/origins/${path}`, { sourceText: `${ORIGINS[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await told(inRust ? "rust" : "ts", path)) as FileAnalysis;
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(ORIGINS))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await told("ts", path);
    expect(await told("rust", path)).toBe(ts);
    expect(await told("both", path)).toBe(ts);
  });

  it("follow from what the file says", async () => {
    const all = async (path: string) => { const { functions, classes } = await of(path); return [...functions, ...classes.flatMap(({ methods }) => methods)]; };
    expect((await all("addresses.ts")).map((fn) => [fn.name, fn.urlTemplate, ...(fn.urlTemplateAlternatives ?? [])].filter(Boolean).join(" "))).toEqual([
      "clubUrl ${API}/clubs/{id}/é🏆", "matchUrl /leagues/{league} /leagues/{league}/matches/{id}", "sideUrl /home /away", "pageUrl", "search", "send",
      "constructor", "addressOf ${this.base}/clubs/{id}", "photo /photo", "segment", "size /big /small/{id}",
    ]);
    const addresses = await all("addresses.ts");
    expect(addresses.map(({ urlTemplateBase, returnsEntryOf, requestDescriptor }) => urlTemplateBase ?? returnsEntryOf ?? requestDescriptor).filter(Boolean)).toEqual([
      { table: "pages", param: "page" }, { key: "url", urlTemplates: ["/players?size={size}"] }, "this.addressOf(id)",
    ]);
    // An arm that does more than give the name its value leaves the name unknown.
    expect((await all("arms.ts"))[0]!.localTypes!.map(({ name, from, choice }) => [name, from, choice])).toEqual([
      ["api", "usePublicApi()", 124], ["api", "useClubApi()", 124], ["cars", "useCars()", 178], ["cars", "usePublicApi()", 178], ["own", "useCars()", undefined],
    ]);
    expect((await all("answers.js")).map(({ requestAccess, responses }) => [requestAccess?.map(({ binding, name }) => `${binding} ${name}`), responses?.map(({ status, keys }) => [status, ...(keys ?? [])].join(" "))])).toEqual([
      [["route id", "query page", "query rest", "header x-league"], ["400 code message", "404", "201 club page"]], [["body name", "body size"], ["204"]],
    ]);
    const origins = async (path: string) => (await all(path)).flatMap(({ calls }) => calls).filter(({ argOrigins }) => argOrigins)
      .map(({ name, argOrigins }) => [name, ...argOrigins!.map(({ index, origin, transform }) => `${index} ${origin.kind} ${"name" in origin ? origin.name : "value" in origin ? origin.value : ""}${transform ? ` ${transform}` : ""}`)].join(", "));
    expect(await origins("handed.ts")).toEqual([
      "api.load, 0 param clubId Number, 1 literal é🏆", "Number, 0 param clubId", "api.show, 0 route-param id, 1 route-param id template", "api.wear, 0 param clubId", "api.turn, 0 param side",
    ]);
    expect(await origins("options.js")).toEqual(["api.load, 0 prop clubId"]);
    expect((await all("described.ts")).map(({ calls }) => calls.map(({ name, confidence }) => `${name} ${confidence ?? ""}`.trim()))).toEqual([
      ["task.api.subscribe", "this.server.wash AMBIGUOUS", "this.server.park AMBIGUOUS"], ["button.callback", "this.callback"],
    ]);
    const names = await of("names.ts");
    expect(names.moduleValues).toEqual({ "Paths.Home": "/home", "Paths.Kit": "/kit", "ROUTES.club": "/clubs/:id", "ROUTES.cars.all": "/cars" });
    expect(names.pathArgCalls).toEqual([{ callee: "register", args: ["/clubs", null, null], line: 13 }]);
    expect(Object.entries((await of("circles.ts")).moduleValues!).map(([name, { length }]) => [name, length])).toEqual([["both", 255], ["side", 255]]);
    expect(await Promise.all(PARTS_READ.map(async (count) => (await of(`parts-${count}.ts`)).dataSources.map(({ target }) => target)))).toEqual([["/clubs"], ["/clubs"], []]);
    expect([(await of("full-61.ts")).moduleValues!["e"]!.length, (await of("full-62.ts")).moduleValues!["e"]!.length]).toEqual([61 * 16_384, 61 * 16_384 + 4]);
  });
});

/** Files whose classes, stores, components and objects have members. */
const MEMBERS: Record<string, string[]> = {
  "schemas.js": [
    "const Joi = require('joi');", "const kit = Joi.object({ a: Joi.toString(), b: Joi.constructor().allow(null).required(), c: Joi.array().items(Joi.__proto__()), d: Joi.any(), e: Joi.string().valid('home', 'away'), deep: Joi.object({ size: Joi.number() }) });",
  ],
  "classes.ts": [
    "/** Buys and sells players. It is the only one that does. */",
    "@Injectable({ scope: 'é🏆' })",
    "export abstract class ClubService<T extends Club> extends league.Service<T> implements Buyer<T>, Seller {",
    "  private readonly base = '/api/clubs';",
    "  static home = new Stadium();",
    "  #kit?: Kit;",
    "  private fans = inject(FanService);",
    "  handlers = [kick];",
    "  onSave = (club: T) => { this.sell(club); };",
    "  cup: Cup;",
    "  constructor(@Inject('CUP') cup: Cup, public stand: Stand, private name = 'é') { super('/clubs', cup); this.cup = cup; this.away = new Pitch(); this.onKick = (ball) => ball.kick(); this.onSave(); }",
    "  async sell<P extends Player>(player: P, by?: string): Promise<P> { if (!player) throw new SaleError('none'); this.last = player; return this.stand.find(player); }",
    "  get pitch() { return this.away; }",
    "  set pitch(pitch: Pitch) { this.away = pitch; }",
    "  abstract buy(player: Player): Promise<void>;",
    "  getClubPath() { return 'clubs'; }",
    "  static { ClubService.home.open(); }",
    "}",
    "function kick(ball) { ball.roll(); }",
    "abstract class Buyer<T> { abstract buy(player: Player): Promise<void>; }",
    "export const Coupe = class extends Car { park() {} };",
    "function build() { class Local { run() { this.stop(); } } return new Local(); }",
    "ClubService.prototype.buy = Coupe.park; Object.assign(Coupe.prototype, { buy, run() {} });",
  ],
  "types.ts": [
    "export interface Match<T> extends Game<T>, league.Event { readonly score: number; end?: Date; play<P>(player: P): Promise<T>; onEnd: (match: Match<T>) => void }",
    "export type Club = Readonly<{ name: string; sign(player: Player): Fee; sell: (player: Player) => Fee }> & Named;",
    "type Side = 'home' | 'away';",
    "export enum Stand { North = 'é🏆', South = 4, East, 'West' = 1 << 2 }",
    "export namespace Pitch { export function mow() { cut(); } const roll = () => press(); export class Turf { wet() {} } export namespace Line { export interface Mark { width: number } export enum Kind { Goal } } }",
    "declare module 'league' { interface Hidden { a: string } }",
    "declare namespace Outer { class Shown { a(): void } }",
    "Pitch.Turf.wet = 1; Object.assign(Pitch.Turf.prototype, { mark() {} });",
  ],
  "prototypes.js": [
    "function Match(home) {",
    "  this.home = home;",
    "  this.end = function () { whistle.blow(); };",
    "  this.start();",
    "}",
    "Match.prototype.start = function () { return this.home.enter(); };",
    "Match['prototype'].stop = () => clock.stop();",
    "function Cup() {}",
    "Cup.prototype = { draw: function () { lots.mix(); }, 'no-name': 1, crown(winner) { winner.lift(); } };",
    "Object.defineProperty(Cup.prototype, 'winner', { get: function () { return this.last; } });",
    "util.inherits(Cup, Match);",
    "function plain() { this.a = function () {}; }",
  ],
  "component.js": [
    "export default { name: 'ClubPage', data() { return { club: null, size: 4 }; },",
    "  computed: { all() { return this.club.players; }, one: { get() { return this.club; }, set(club) { this.sign(club); } } },",
    "  watch: { club(now) { this.load(now); }, 'club.name': { handler() { this.rename(); }, deep: true }, size: 'load' },",
    "  methods: { async load() { this.club = await api.clubs.load(this.id); }, sign: (club) => api.sign(club), nested: { deep() {} } },",
    "  created() { this.load(); }, beforeDestroy: function () { this.stop(); }, other() {} };",
  ],
  "stores.js": [
    "export const useClubs = defineStore('clubs', { state: () => ({ base: '/api/clubs', all: [] }), getters: { count: (state) => state.all.length }, actions: { async load() { this.all = await http.get(`${this.base}/é`); } } });",
    "export const useKits = defineStore('kits', () => { const wash = async () => washer.start(); function fold() { hands.fold(); } const size = 4; return { wash, dry: fold, size }; });",
    "const league = createStore({ actions: { start({ commit }) { commit('begin'); }, end: () => whistle.blow() }, mutations: { [BEGIN](state) { state.began.set(true); } } });",
    "export const useSquad = create((set, get) => ({ size: 11, pick(player) { set({ player }); get().warm(player); }, bench: { sit: () => coach.nod() } }));",
    "const SIGN = 'sign'; const SELL = 'sell';",
    "const handlers = handleActions({ [SIGN]: (state, club) => state.add(club), [SELL]: remove }, {});",
    "export const signPlayer = createThunk(SIGN);",
    "const creators = { loadClubs, 'sellPlayer': sell }; const mapped = (dispatch) => ({ onSave: () => dispatch(save()), club: 4 });",
    "class ClubList extends Component { onOpen = track('open'); render() { this.props.loadClubs(); this.props.sellPlayer(4); return <Row onOpen={this.onOpen} />; } }",
    "const Row = (props) => { props.onSave(); return null; };",
    "connect(null, creators)(ClubList); connect(null, mapped)(Row);",
  ],
  "contracts.ts": [
    "import thrift from 'thrift';",
    "const handlers = { getClub: (id: string) => clubs.find(id), kick } satisfies ClubHandlers;",
    "thrift.createServer(ClubService, handlers);",
    "export class League { start(club: Club) { const car: Car = make(); server.addService(MatchService.service, { play(call) { club.enter(car); }, stop: this.stop.bind(this), 'pause': clock.pause }); } stop() {} }",
    "function late(handlers) { server.addService(CupService.service, handlers); }",
  ],
  "angular.js": [
    "angular.module('league').service('ClubService', function ($http) { this.load = function (id) { return $http.get('/clubs/' + id); }; });",
    "angular.module('league').controller('ClubController', ['$scope', 'ClubService', function ($scope, clubs) {",
    "  var vm = this;",
    "  vm.save = function () { clubs.load(vm.id); };",
    "  $scope.close = () => { door.shut(); };",
    "}]);",
    "angular.module('league').factory('Kits', function (ClubService) { return { wash: function () { ClubService.load(1); } }; });",
  ],
};

describe("the members of classes, stores and objects in a script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const told = (engine: string, path: string): Promise<string> => json(engine, `league/members/${path}`, { sourceText: `${MEMBERS[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await told(inRust ? "rust" : "ts", path)) as FileAnalysis;
  const functions = async (path: string) => (await of(path)).functions.filter(({ name }) => name !== "<setup>").map(({ name, calls }) => `${name}: ${calls.map((call) => call.name).join(", ")}`.trim());
  const methods = async (path: string) => (await of(path)).classes.map(({ name, methods: own }) => `${name}: ${own.map((method) => method.name).join(" ")}`.trim());
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(MEMBERS))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await told("ts", path);
    expect(await told("rust", path)).toBe(ts);
    expect(await told("both", path)).toBe(ts);
  });

  it("are those of a class, a type and a namespace", async () => {
    const { classes } = await of("classes.ts");
    const [club] = classes;
    expect(club).toMatchObject({
      name: "ClubService", extends: "league.Service", implements: ["Buyer", "Seller"], typeParameterNames: ["T"], abstract: true,
      fieldValues: { base: "/api/clubs", cup: "${cup}" }, superArgs: ["/clubs", "${cup}"], assignedMembers: ["buy"],
    });
    expect(club!.properties.map(({ name, type }) => `${name} ${type ?? ""}`.trim())).toEqual([
      "base", "home Stadium", "#kit Kit", "fans FanService", "handlers", "onSave", "cup Cup", "stand Stand", "name", "away Pitch",
    ]);
    expect(await methods("classes.ts")).toEqual(["ClubService: onSave constructor sell pitch pitch buy getClubPath onKick", "Buyer: buy", "Coupe: park", "Local: run"]);
    expect(classes.map(({ kind }) => kind)).toEqual([undefined, "interface", undefined, undefined]);
    expect(club!.methods.filter(({ accessor }) => accessor).map(({ name, accessor }) => `${accessor} ${name}`)).toEqual(["get pitch", "set pitch"]);
    expect((await of("types.ts")).classes.map(({ name, kind, owner, methods: own, properties }) => [owner, name, kind, ...own.map((method) => `${method.name}()`), ...properties.map((property) => property.name)].filter(Boolean).join(" "))).toEqual([
      "Match interface play() score end onEnd", "Club interface sign() sell() name sell", "Stand enum North South East West", "Pitch Turf wet()", "Pitch.Line Mark interface width", "Pitch.Line Kind enum Goal", "Outer Shown",
    ]);
    expect(await functions("types.ts")).toEqual(["Pitch.mow: cut", "Pitch.roll: press"]);
  });

  it("are those of a schema", async () => {
    expect((await of("schemas.js")).classes.map(({ name, properties }) => [name, ...properties.map((property) => `${property.name}: ${property.type}`)])).toEqual([
      ["kit_deep", "size: number"], ["kit", "a: unknown", "b: unknown | null", "c: unknown[]", "d: unknown", "e: 'home' | 'away'", "deep: kit_deep"],
    ]);
  });

  it("are those given to a prototype and to the services of AngularJS", async () => {
    expect(await functions("prototypes.js")).toEqual(["Match: this.start", "Cup:", "plain:"]);
    expect(await methods("prototypes.js")).toEqual(["Match: end start stop", "Cup: draw crown winner"]);
    expect((await of("prototypes.js")).classes[1]!.extends).toBe("Match");
    expect(await methods("angular.js")).toEqual(["ClubService: load", "ClubController: save close", "Kits: wash"]);
    expect((await of("angular.js")).classes.map(({ registered, methods: own }) => [registered, own[0]!.localTypes?.map(({ name, type }) => `${name} ${type}`)])).toEqual([
      [true, undefined], [true, ["clubs ClubService"]], [true, ["ClubService ClubService"]],
    ]);
  });

  it("are those of a component, a store and the handlers of a contract", async () => {
    expect(await functions("component.js")).toEqual([
      "data:", "all:", "club: this.load", "<watch@3>: this.rename", "load: api.clubs.load, this.id", "sign: api.sign", "created: this.load", "beforeDestroy: this.stop",
    ]);
    expect((await of("component.js")).functions.map(({ reactiveGetter }) => reactiveGetter).filter(Boolean)).toEqual(["computed", "watch", "watch"]);
    expect(await methods("stores.js")).toEqual(["Clubs: count load", "Kits: wash dry", "ClubList: onOpen render"]);
    expect(await functions("stores.js")).toEqual([
      "useClubs:", "useKits: wash, fold", "wash: washer.start", "fold: hands.fold", "actions.start: commit", "actions.end: whistle.blow", "mutations.[BEGIN]: state.began.set", "league:",
      "useSquad.pick: set, get().warm, get", "useSquad.bench.sit: coach.nod", "mapped: dispatch, save", "mapped.onSave: dispatch, save", "Row: props.onSave, mapped.onSave",
      "[SIGN]: state.add", "[SELL]: remove", "signPlayer: [SIGN]",
    ]);
    // What a component calls on its props is also a call of the function `connect` gives it.
    expect((await of("stores.js")).classes[2]!.methods[1]!.calls.map(({ name }) => name)).toEqual(["this.props.loadClubs", "this.props.sellPlayer", "Row", "this.onOpen", "loadClubs", "sell"]);
    expect(await functions("contracts.ts")).toEqual([
      "handlers.getClub:", "late: server.addService", "handlers.kick: kick", "addService.play: club.enter, car", "addService.stop: League.stop", "addService.pause: clock.pause",
    ]);
    // A handler knows the names of the method around it.
    expect((await of("contracts.ts")).functions.find(({ name }) => name === "addService.play")!.localTypes!.map(({ name, type }) => `${name} ${type}`)).toEqual(["club Club", "car Car"]);
  });
});

/** What a file says of its queues, tables of vectors, generated clients and the scripts it runs. */
const STORES: Record<string, string[]> = {
  "league.types.ts": [
    "export type Database = {",
    "  public: {",
    "    Tables: {",
    "      clubs: {",
    "        Row: { id: number; name: string | null; league_id: string }",
    '        Relationships: [{ columns: ["league_id"], referencedRelation: "leagues", referencedColumns: ["id"] }]',
    "      }",
    "      leagues: { Row: { id: string }; Relationships: [] }",
    "    }",
    "  }",
    "}",
  ],
  "twice.ts": [
    'import { pgTable, text } from "drizzle-orm/pg-core";',
    'export const players = pgTable("players", { id: text("id") });',
    'export function late() { const players = pgTable("games", { id: text("id"), name: text("name") }); return players; }',
  ],
  "thrift.js": ["const thrift = require('thrift');", "thrift.createServer(ClubService, {", "  ,(id, result) { result(null, {}); },", "  clubs: async (limit) => [],", "});"],
  "kubb.config.ts": [
    'import { defineConfig } from "@kubb/core";',
    "export default defineConfig([",
    '  { root: "./league", input: { path: "./spec.yaml" }, output: { path: "./src/api/" }, plugins: [pluginClient(), pluginSwr({ output: { path: "./swr" } })] },',
    '  { input: { path: "https://league.example/spec.json" }, output: "far", plugins: [pluginClient()] },',
    "]);",
  ],
  "convex.ts": [
    'import { mutation } from "./_generated/server"; import { useQuery } from "convex/react";',
    "useQuery(api.clubs.list, {}); useQuery(other.clubs.list);",
    'export const close = mutation({ args: { clubId: v.id("clubs") }, handler: async (ctx, args) => {',
    '  await ctx.db.delete(args.clubId); await ctx.db.query("matches").collect(); await ctx.db.get(unknown);',
    "} });",
  ],
  "dynamo.ts": [
    'import AWS from "aws-sdk";',
    'const TABLE = "clubs"; const SQUADS = process.env.SQUADS_TABLE!; const load = { TableName: "players" };',
    'db.put({ TableName: TABLE }); send(new ScanCommand({ TableName: SQUADS })); db.query(load); db.find({ TableName: "cards" });',
  ],
  "unnamed.ts": ['import { DynamoDB } from "@aws-sdk/client-dynamodb";', "const TABLE = '';", "client.get({ TableName: TABLE });", "load(/* a. b */ clubRepository.all).close(); db.close(); clubs.close();"],
  "topics.ts": [
    'import mqtt from "mqtt";',
    'const LEAGUE = "league/news"; const TOPICS = { goals: "goals" } as const;',
    'const client = mqtt.connect("mqtt://stadium");',
    'client.subscribe(["stadium/+/light", LEAGUE]); client.publish(`stadium/${id}/light`, "on"); client.publish(TOPICS.goals);',
    'client.on("message", (topic, message) => { light(message); });',
  ],
  "channels.ts": [
    'import { Socket } from "phoenix"; import { QdrantClient } from "@qdrant/js-client-rest";',
    'const chan = socket.channel("club:lobby", {}); chan.push("new_goal", { a: 1 }); chan.on("goal", (p) => { add(p); }); match = socket.channel(`match:${id}`); match.push("kick");',
    'const vectors = new QdrantClient({}); vectors.search("clubs", { v }); vectors.delete({ collection_name: "seats" });',
  ],
  "workers.ts": [
    'import { fork } from "node:child_process"; import { join } from "node:path";',
    'export function start() { fork("./worker.js"); fork(join(__dirname, "jobs", "goals.js")); return new Worker(new URL("./cards.js", import.meta.url)); }',
  ],
};

describe("the stores, queues and scripts of a file", () => {
  const inRust = !!manifestFor("typescript")?.readInRust;
  const told = (engine: string, path: string): Promise<string> => json(engine, `league/stores/${path}`, { sourceText: `${STORES[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await told(inRust ? "rust" : "ts", path)) as FileAnalysis;
  const rows = async (path: string) => (await of(path)).dataSources.map(({ name, target, topic, envRef, access }) => [name, target ?? envRef, topic, access].filter(Boolean).join(" "));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(STORES))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await told("ts", path);
    expect(await told("rust", path)).toBe(ts);
    expect(await told("both", path)).toBe(ts);
  });

  it("follow from what the file says", async () => {
    expect((await of("league.types.ts")).entityRelations?.map(({ fromEntity, fromField, toEntity }) => [fromEntity, fromField, toEntity])).toEqual([["clubs", "league_id", "leagues"]]);
    expect((await of("kubb.config.ts")).generatedClients?.map(({ spec, outputs }) => [spec, ...(outputs ?? []).map(({ dir, kind }) => `${kind} ${dir}`)])).toEqual([
      ["league/stores/league/spec.yaml", "client league/stores/league/src/api/clients", "hook league/stores/league/src/api/swr"],
    ]);
    expect(await rows("convex.ts")).toEqual(["GET /convex/clubs.list", "useQuery convex/react", "ctx.db.delete clubs write", "ctx.db.query matches read", "ctx.db.get read"]);
    expect(await rows("dynamo.ts")).toEqual(["SQUADS_TABLE process.env.SQUADS_TABLE", "DynamoDB: put clubs write", "DynamoDB: ScanCommand SQUADS_TABLE read", "DynamoDB: query players read", "db.find"]);
    expect(await rows("unnamed.ts")).toEqual(["DynamoDB: get read", "load( clubRepository.all).close", "db.close"]);
    expect((await of("thrift.js")).functions.map(({ name }) => name)).toEqual(["<setup>", "createServer.clubs"]);
    expect(await rows("topics.ts")).toEqual([
      "MQTT: subscribe stadium/+/light", "MQTT: subscribe league/news", "MQTT: publish stadium/${id}/light", "MQTT: publish goals", "MQTT: message stadium/+/light", "MQTT: message league/news",
    ]);
    expect(await rows("channels.ts")).toEqual([
      "Phoenix.Channel: push new_goal club:lobby", "Phoenix.Channel: on goal club:lobby", "Phoenix.Channel: push kick match:*", "vectors.search clubs read", "vectors.delete seats write",
    ]);
    expect((await of("workers.ts")).imports.filter(({ executes }) => executes).map(({ source }) => source)).toEqual(["./worker.js", "./jobs/goals.js", "./cards.js"]);
  });
});

/** Files that send requests, load something or stand between a page and its server. */
const REQUESTS: Record<string, string[]> = {
  "addresses.ts": [
    "import axios from 'axios';", "import { api } from './api';", "const API = '/api';", "const clubs = `${API}/clubs`;", "const client = axios.create({ baseURL: process.env.LEAGUE_API });",
    "export async function show(id: number, side: 'home' | 'away', all = false) {",
    "  await fetch(`${clubs}/${id}/é🏆`);", "  await axios.get(all ? clubs : `${clubs}/${id}`);", "  let url = '/kits';", "  if (all) url = '/kits/all';", "  await client.post(url, { name: 'kit', size: 1.5, tags: [1], owner: { id }, ...rest });",
    "  await fetch(`/sides/${side}`, { method: 'DELETE' });", "  await api.get('/cars');", "  const at = new URL('/matches', location.origin);", "  at.searchParams.set('page', '1');", "  await fetch(at);", "  $.post('clubs/order', { id });",
    "  await fetch('data:text/plain,club');", "  await fetch(process.env.CARS + '/cars', { method: 'PUT', body: JSON.stringify({ side: null, isOwn: true }) });", "}",
    "export const send = (url: string, method?: string) => fetch('/clubs', { ...(method === undefined ? {} : { method }) });",
  ],
  "described.js": [
    "const verb = 'PATCH';", "send({ method: verb, url: '/clubs/1' });", "request({ url: '/clubs' });", "show({ url: '/cars', data: { wheels: 4 } });", "show({ url: '/none' });",
    "const url = id ? `/kits/${id}` : '/kits';", "send({ method: id ? 'PUT' : 'POST', url: url });", "app.route({ method: 'GET', url: '/routes', handler });",
    "const options = { url: '/matches', type: 'post' };", "$.ajax(options);", "http.request({ method: 'GET', path: '/garages' });",
    "export const getClub = (options) => league.get({ url: '/clubs/{id}', ...options });",
  ],
  "loaded.ts": [
    "import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';", "import { createApi } from '@reduxjs/toolkit/query/react';", "import { httpResource } from '@angular/common/http';", "new EventSource('/goals');", "new SSE('/scores', { payload: '{}' });", "SwaggerUI({ url: '/openapi.json' });",
    "sqs.send(new SendMessageCommand({ QueueUrl: process.env.GOALS_QUEUE }));", "const league = httpResource(() => `/leagues/${id()}`);",
    "export const clubApi = createApi({", "  baseQuery: fetchBaseQuery({ baseUrl: '/api' }),", "  endpoints: (build) => ({ getClub: build.query({ query: (id) => `/clubs/${id}` }), addClub: build.mutation({ query: (body) => ({ url: '/clubs', method: 'POST', body }) }) }),", "});",
    "export const { useGetClubQuery } = clubApi;", "export const Page = () => { useGetClubQuery(1); return process.env.CLUB_NAME; };",
  ],
  "vite.config.ts": ["export default defineConfig({ server: { proxy: { '/api': { target: 'http://clubs:80', rewrite: (path) => path.replace(/^\\/api/, '/v1') }, '/cup': 'http://cup' } } });"],
  "server.ts": ["const app = express();", "app.listen(Number(process.env.PORT) || 8080, () => log('é'));", "export const serve = () => Bun.serve({ port: 3000, fetch: app.fetch });"],
  "paths.ts": [
    "import fs from 'fs';", "const clubs = fs./* kit */readFileSync('./clubs.json') + fs.readFileSync('./kits.json');",
    "function show(id) { const path = `/clubs/\\🏆/${id}`; fetch(apiUrl(path)); const other = `/clubs/\\-/${id}`; fetch(apiUrl(other)); }",
  ],
  "read.ts": [
    "interface Club { name: string; goals: number }", "export async function load(): Promise<string> {", "  const { data } = await axios.get<Club>('/clubs/1');", "  const res = await fetch('/clubs/2');", "  const { name, kit } = await res.json();", "  setClub(data.name);", "  this.club.name = name;", "  clubs.push(kit);", "  return data.goals;", "}",
  ],
};

describe("the requests of a script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const told = (engine: string, path: string): Promise<string> => json(engine, `league/requests/${path}`, { sourceText: `${REQUESTS[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await told(inRust ? "rust" : "ts", path)) as FileAnalysis;
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(REQUESTS))("are those of the TypeScript in Rust for %s", async (path) => {
    const ts = await told("ts", path);
    expect(await told("rust", path)).toBe(ts);
    expect(await told("both", path)).toBe(ts);
  });

  it("follow from what the file says", async () => {
    const sent = async (path: string) => (await of(path)).dataSources.filter(({ kind }) => kind !== "env").map(({ name, target, targetAlternatives, endpoint }) => [name, target ?? endpoint, ...(targetAlternatives ?? [])].join(" "));
    expect(await sent("addresses.ts")).toEqual([
      "get /api/clubs/${id}/é🏆", "get /api/clubs /api/clubs/${id}", "post /kits /kits/all", "delete /sides/home /sides/away", "get /cars", "get /matches", "post /clubs/order", "put ${process.env.CARS}/cars", "fetch /clubs",
    ]);
    expect(await sent("described.js")).toEqual(["patch /clubs/1", "request /clubs", "request /cars", "put /kits/${id}", "post /kits", "post /matches", "get /garages", "get /clubs/{id}"]);
    expect(await sent("loaded.ts")).toEqual(["get /goals", "post /scores", "get /openapi.json", "SQS: send GOALS_QUEUE", "get /leagues/${id()}", "GET /api/clubs/${id}", "POST /api/clubs"]);
    const { dataSources, httpClientRegistrations } = await of("addresses.ts");
    expect(dataSources.find(({ target }) => target === "/kits")!.requestBody).toEqual({
      type: "object", additionalProperties: true, properties: { name: { type: "string" }, size: { type: "number" }, tags: { type: "array", items: { type: "integer" } }, owner: { type: "object", properties: { id: {} } } },
    });
    expect(dataSources.at(-1)!.methodParam).toBe(1);
    expect(httpClientRegistrations).toEqual([{ client: "client", scope: "file", base: { kind: "env", key: "LEAGUE_API" }, line: 5 }]);
    expect((await of("vite.config.ts")).proxyRules!.map(({ pathPrefix, target, rewriteTo }) => [pathPrefix, target, rewriteTo])).toEqual([["/api", "http://clubs:80", "/v1"], ["/cup", "http://cup", undefined]]);
    expect((await of("server.ts")).serverListens).toEqual([{ line: 2 }]);
    expect(await sent("paths.ts")).toEqual(["get apiUrl(path)", "get apiUrl(`/clubs/-/${id}`)"]);
    expect((await of("paths.ts")).filePathReads).toEqual([{ parts: ["./kits.json"], line: 2 }]);
    const read = await of("read.ts");
    expect(read.dataSources.map(({ responseReads, expectedResponseFields }) => [responseReads, expectedResponseFields])).toEqual([[["goals", "name"], ["goals", "name"]], [["kit", "name"], undefined]]);
    expect(read.dataMutations!.map(({ kind, target }) => `${kind} ${target}`)).toEqual(["setState setClub", "assignment this.club.name"]);
  });
});

/** Servers by the framework that they are written with. */
const SERVERS: Record<string, Record<string, string[]>> = {
  express: {
    "express/clubs.ts": [
      "import express, { Router } from 'express';", "import { requireCoach, clubRoutes, loadClub } from './league';", "import fanRouter from './fans';",
      "const app = express();", "const clubs = Router();",
      "app.use(express.json(), requireCoach);", "app.use('/admin/*', passport.authenticate('jwt', { session: false }));",
      "clubs.get('/', listClubs).post('/', validate(ClubSchema), addClub);",
      "clubs.get('/:id', loadClub, async (req, res) => { const { season } = req.query; res.status(404).json({ error: 'no club' }); res.json(await findClub(req.params.id)); });",
      "clubs.post('/crest', upload.fields([{ name: 'crest' }, { name: `kit` }]), rateLimit(5), asyncHandler(async (req, res) => { save(req.body.name, req.files); res.sendStatus(201); }));",
      "clubs.route('/table').get(showTable).all(authorize('coach', 'referee'), changeTable);",
      "app.use('/api/clubs', requireCoach, clubs);", "app.use('/fans', fanRouter);", "app.use('/kits', require('./kits'));", "app.use(clubRoutes);",
      "app.use('/docs', express.static(path.join(__dirname, 'site/')));",
      "app.all('/admin/*', (req, res) => res.redirect('/login'));", "app.get(['/one', '/two'], [loadClub, requireRole('fan')], kit.show);",
      "app.get(/^\\/(clubs|leagues)\\/(\\d+)$/, kit.show);", "app.get(ClubPaths.DETAIL, kit.show);", "app.get(`${BASE}/cups/${SEASON}`, kit.show);",
      "app.post('/goals', (req, res) => { const goal = GoalSchema.parse(req.body); res.status(201).send(goal); });",
      "app.delete('/goals/:id', requirePermission('goals:delete'), wrap(removeGoal));", "client.get('/no', kit.show);", "axios.get('/no', kit.show);",
      "module.exports = app;",
    ],
    "express/mounted-first.ts": ["const app = express(), api = Router(), v1 = Router();", "app.use('/api', requireCoach, api);", "api.use('/v1', limit, v1);", "v1.get('/clubs', list);", "api.get('/cars', list);", "app.use('/again', api);", "app.get('/late', list);"],
    "express/mounted-last.ts": ["const app = express(), api = Router(), v1 = Router();", "v1.use(checkAuth); v1.get('/clubs', list);", "api.get('/cars', list);", "api.use('/v1', requireFan, v1);", "app.use('/api', requireCoach, api);", "app.use('/two', api);"],
    "express/helpers.js": [
      "const express = require('express');", "function mountClubs(router) { router.get('/list', listClubs); router.use('/deep', requireFan, deep); }",
      "const mountCups = (router, base) => { router.post(base, addCup); mountClubs(router); };", "const clubs = express.Router(), app = express();",
      "mountClubs(clubs);", "mountCups(clubs, '/cups');", "mountCups(app, '/top');", "league.mount(app, `/x`, undefined);", "app.use('/clubs', requireCoach, clubs);", "app.use('/all', passport.authenticate('local'), clubs);",
      "module.exports = { mountClubs, start(server) { server.get('/ping', (req, res) => res.end()); } };",
    ],
    "express/conditions.js": ["var router = require('express').Router();", "isLive && router.use(requireCoach);", "isLive && log && router.use('/cars', rateLimit());", "router.get('/cars/:id', get);", "router.use(compose([authenticate, helmet()]));", "router.put('/cars/:id', put);", "exports.router = router;"],
    "express/wired.ts": [
      "import express from 'express';", "import clubs, { cars as garage } from './routes';", "import * as fans from './fans';", "const shared = [requireCoach];",
      "const app = express();", "function setup() { app.use('/clubs', clubs); app.use('/cars', requireCoach, garage); app.use(fans.router); }",
      "for (const [path, router] of Object.entries({ '/a': clubs, '/b': garage })) app.use(path, router);", "[clubs, garage].forEach((router) => app.use('/each', router));", "export const createApp = () => { const inner = express(); inner.use('/in', clubs); return inner; };",
    ],
    // Routers that are used on themselves and on each other, and one that is reached in more ways than are followed.
    "express/circle.ts": [
      "const app = express(), clubs = Router(), cars = Router(), own = Router();", "clubs.get('/one', list); cars.get('/two', list); own.get('/three', list);",
      "clubs.use('/cars', requireFan, cars);", "cars.use('/clubs', requireCoach, clubs);", "own.use('/own', checkSeason, own);", "app.use('/own', store, app);", "app.get('/own/four', list);",
    ],
    "express/many.ts": [
      "const app = express(), club = Router(), cup = Router();", "club.get('/a', list);", ...Array.from({ length: 17 }, (_, at) => `cup.use('/m${at}', club);`), ...Array.from({ length: 241 }, (_, at) => `app.use('/q${at}', cup);`),
    ],
    "express/plugin.ts": ["export default function (app: Express, config) {", "  app.get('/a', config.show);", "  app.post('/b', multer().single('crest'), (req, res, next) => next());", "}", "export class League { constructor(private app) { this.app.get('/c', this.list.bind(this)); this.router.get('/d', this.list); this.router.use(this.guard.check); } }"],
    "express/chained.ts": ["export default Router().use(clubs).use('/x', players).get('/y', list);", "const r = express.Router().use(checkSession).get('/z', list);", "module.exports = express.Router().use('/w', w);"],
    "express/requests.ts": [
      "import { api } from './api';", "import { save } from '~/store';", "const http = axios.create({ baseURL: '/api' });",
      "export const add = (club) => api.post('/clubs', club);", "export const load = () => api.get('/clubs', { params });", "api.put('/clubs', save);", "axios.create().post('/x', body);", "http.get('/clubs').then((all) => all);",
      "export async function plugin(instance: FastifyInstance) { instance.get('/p', show); }", "export async function other(instance, opts) { instance.get('/q', show); instance.get('/one'); }",
    ],
  },
  hono: {
    "hono/clubs.ts": [
      "import { Hono } from 'hono';", "import { zValidator } from '@hono/zod-validator';", "import cups from './cups';", "const app = new Hono<{ Variables: Kit }>().basePath('/api');", "const v1 = app.basePath('/v1');",
      "app.use('*', logger()); app.use('/coach/*', jwt({ secret }));", "app.get('/coach/clubs/:id', (c) => { const id = c.req.param('id'); return c.json({ id }, 404); });", "v1.post('/clubs', zValidator('json', ClubSchema), async (c) => c.json(await add(c.req.valid('json')), 201));",
      "app.route('/cups', cups);", "const fans = new Hono().get('/', list).post('/', requireFan, add);", "app.route('/fans', fans);", "export default new Hono().basePath('/deep').basePath('/er').get('/x', list).route('/y', cups);", "export type League = typeof fans;", "new Hono().get(`/t/:id`, (c) => c.text('x'));",
    ],
  },
  koa: {
    "koa/server.js": [
      "const Koa = require('koa');", "const Router = require('@koa/router');", "const app = new Koa();", "const router = new Router({ prefix: '/garages' });", "const cars = new KoaRouter();", "cars.prefix('/cars');",
      "app.use(session(app)).use(bodyParser());", "app.use(compose([kit.check, authenticate]));", "isLive && app.use(helmet());", "router.use(requireCoach);", "router.get('/:id', async (ctx) => { ctx.status = 201; ctx.body = await find(ctx.params.id, ctx.query.season); });",
      "router.get('named', '/x', list);", "cars.post('/', koaBody(), add);", "router.use('/deep', cars.routes(), cars.allowedMethods());", "app.use(router.routes());", "app.use(cars.middleware());", "http.createServer(app.callback()).listen(1);",
    ],
  },
  fastify: {
    "fastify/server.ts": [
      "import Fastify from 'fastify';", "import cups from './cups';", "const app = Fastify({ logger: true });", "app.addHook('preHandler', requireCoach);", "app.addHook('onSend', requireNothing);",
      "app.route({ method: ['GET', 'HEAD', 'get'], url: '/clubs/:id', schema: { body: Club }, preHandler: [app.requireCoach, rateLimit(5)], handler: async (request, reply) => { reply.code(404).send({ error: 1 }); return find(request.params.id); } });",
      "app.get('/fans', { preHandler: app.auth, schema: { body: FanSchema }, onRequest: [log, requireFan] }, listFans);", "app.register(clubs, { prefix: '/api' });", "app.register(clubs, { prefix: 'v2' });", "app.register(cups, { prefix: '/cups' });", "app.register(require('./kits'), { prefix: '/kits' });", "app.register(import('./no'), { prefix: '/no' });",
      "async function clubs(instance: FastifyInstance, opts) {", "  instance.addHook('onRequest', instance.requireSession);", "  instance.get('/clubs', list);", "  instance.register(async (deep) => {", "    deep.post('/deep', add);", "    deep.route({ method: 'DELETE', url: '/', handler: kit.drop });", "  }, { prefix: '/inner' });", "}",
      "app.route({ method, url: '/no', handler });", "app.route({ method: '*', url: '/any', handler });",
    ],
  },
  hapi: {
    "hapi/server.js": [
      "const Hapi = require('@hapi/hapi');", "const server = Hapi.server({ port: 1 });", "server.route([", "  { method: 'GET', path: '/clubs/{id?}', options: { auth: 'jwt', handler: (request, h) => h.response(find(request.params.id)).code(404) } },", "  { method: ['PUT', 'POST'], path: '/clubs', config: { auth: { mode: 'required', strategies: ['jwt', 'session'], scope: ['coach'] }, pre: [{ method: load }] }, handler: club.save },",
      "  { method: 'GET', path: '/open', options: { auth: false, handler: open } },", "  { method: 'GET', path: '/try', options: { auth: { mode: 'try', strategy: 'jwt' } }, handler: open },", "]);", "server.route({ method: 'DELETE', path: '/fans', handler: { proxy: {} } });", "await server.register([{ plugin: cups, routes: { prefix: '/cups' } }, { plugin: require('./goals') }, kits], { routes: { prefix: '/all' } });", "const cups = (server) => { server.route({ method: 'GET', path: '/', handler: list }); };",
    ],
  },
  adonisjs: {
    "start/names.ts": [
      "import router from '@adonisjs/core/services/router';", "router.get('/clubs/:id', show).where('(', /\\d+/).where('i.', /\\d+/);", "router.get('/cups/:id/:kit', show).where('id|kit', /\\d+/).where('kit', /\\d+/);",
      "router.get('/cars/:-id', show).where('-id', /\\d+/);",
    ],
    "start/routes.ts": [
      "import router from '@adonisjs/core/services/router';", "import { middleware } from './kernel';", "const ClubsController = () => import('#controllers/clubs_controller');",
      "router.get('/', [ClubsController, 'index']).as('home').use(middleware.auth());", "router.post('/clubs/:id', '#controllers/clubs_controller.store').where('id', router.matchers.number());", "router.get('/fans/:id/:kit', async ({ params }) => params.id).where('id', /^[0-9]+$/).where('kit', { match: /^[a-z]+$/ });",
      "router.group(() => {", "  router.get('/table', [ClubsController, 'table']).as('table').middleware(['auth', requireFan]);", "  router.group(() => {", "    router.resource('clubs.players', PlayersController).apiOnly().except(['destroy']).where('id', matchers.uuid());", "    router.resource('goals', kit.GoalsController).only(['index', 'update']).as('g').use(['index'], middleware.guard());", "  }).prefix('/inner').as('deep');", "  router.any('/any', list);", "}).prefix('/league').as('league').use([middleware.auth({ guards: ['web'] }), log]);",
      "router.shallowResource('clubs.cups', CupsController);", "Route.resource('kits', 'KitsController');", "router.on('/about').render('about');", "router.where('id', matchers.slug());", "router.group(list).prefix('/no');",
    ],
  },
  none: {
    "azure/cars.ts": [
      "import { app, HttpMethod } from '@azure/functions';", "app.http('getCar', { methods: ['GET', 'post', HttpMethod.Put], route: ' /cars/{id}', authLevel: 'function', handler: getCar });", "app.http('ping', { authLevel: 'anonymous', handler: async (request, context) => { if (!request.query.get('id')) return { status: 400 }; return { jsonBody: await list() }; } });", "app.http('no', { route: path, handler: getCar });", "app.http(`tick`, { methods: [], handler: kit.tick });", "app.timer('night', { schedule: '0 0 * * *', handler: tick });",
    ],
    "node/listener.js": [
      "const http = require('http'), BASE = '/api', CLUBS = `${BASE}/clubs`;", "http.createServer(async (req, res) => {", "  const { pathname } = new URL(req.url, 'http://league');", "  if (req.method === 'GET' && pathname === CLUBS) return listClubs(res);", "  if (pathname === (BASE + '/cars') && (req.method === 'PUT' || req.method === 'PATCH')) { save(); } else if (pathname === '/fans') { fans(); }", "  if (req.method === 'POST') { if ('/goals' === req.url) add(); const m = pathname.match(/^\\/goals\\/(\\d+)\\/?$/); if (/^\\/cups\\/([^/]+)$/.test(pathname)) cup(); if (pathname.startsWith('/no')) no(); }", "  switch (pathname) { case '/one': one(); break; case BASE: base(); default: none(); }", "  if (req.method !== 'GET') return;", "  if (pathname === '/') home();", "}).listen(1);", "http.createServer(serve);", "function serve(request, reply) { if (request.url == '/serve') reply.end(); if (request.url === '/serve' && request.method === 'GET') show(); }",
    ],
    "node/function.js": ["export function plain(req, res) { if (req.method === 'GET' && req.url === '/plain') return list(); if (req.url === '/no') no(); }", "class League { serve(a, req) { if (req.method === 'POST') { if (url === `/deep`) deep(); } } }", "const all = (req) => { if (req.method === 'GET' && req.method === 'POST' && pathname === '/never') x(); if (!(req.method === 'GET') && pathname === '/not') x(); if (pathname === '/a' || pathname === '/b') x(); };"],
    "node/typed.ts": ["export function typed(req: IncomingMessage, res: ServerResponse) { if (req.method === 'GET' && req.url === '/typed') return list(); }"],
    "node/doubled.js": [
      "const http = require('http'), a0 = '/é🏆';", ...Array.from({ length: 40 }, (_, at) => `const a${at + 1} = ${at % 2 ? `a${at} + a${at}` : `\`\${a${at}}\${a${at}}\``};`), `const b0 = '/${"é".repeat(16_383)}', b1 = b0 + '/a', c0 = '/${"é".repeat(16_384)}', c1 = c0 + '/a';`,
      "http.createServer((req, res) => {", "  if (req.url === a1) one();", "  if (req.url === a13) last();", "  if (req.url === a14) none();", "  if (req.url === b1 || req.url === b1) none();", "  if (req.url === b1) two();", "  if (req.url === c1) none();", "  if (req.url === c0) three();", "  if (req.url === '/b' + c0) four();", "});",
    ],
    "node/table.ts": [
      "const PRE = '/api';", "const routes: Row[] = [", "  { method: 'GET', path: '/clubs', handler: listClubs },", "  { method: 'POST', path: PRE + '/clubs', handler: async (req) => { add(await read(req)); } },", "  { method: 'DELETE', path: `${PRE}/clubs/:id`, handler: kit.drop },", "  { method: 'GET', path: name, handler: no }, { path: '/no' }, ...more,", "];", "const rows = [{ method: 'GET', path: '/rows', handler() { rows(); } }];",
      "export async function serve(req, res) {", "  const { pathname } = new URL(req.url);", "  const route = routes.find((route) => route.method === req.method && route.path === pathname);", "  if (route) await route.handler(req, res);", "  for (const row of rows) { if (row.method == req.method && pathname == row.path) row.handler(req); }", "}",
    ],
  },
};

describe("the routes of a server in a script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const files = Object.entries(SERVERS).flatMap(([framework, all]) => Object.keys(all).map((path) => [framework, path] as const));
  const told = (engine: string, framework: string, path: string): Promise<string> =>
    json(engine, `league/${path}`, { sourceText: `${SERVERS[framework]![path]!.join("\n")}\n`, routeScope: { relativePath: path, frameworkIds: framework === "none" ? [] : [framework] } });
  const of = async (framework: string, path: string) => JSON.parse(await told(inRust ? "rust" : "ts", framework, path)) as FileAnalysis;
  /** The method, the path and the handler of each route. */
  const routes = async (framework: string, path: string) => ((await of(framework, path)).routes ?? []).map(({ httpMethod, path, handler }) => [httpMethod ?? "USE", path, handler ?? "-"].join(" "));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(files)("are those of the TypeScript in Rust for %s: %s", async (framework, path) => {
    const ts = await told("ts", framework, path);
    expect(await told("rust", framework, path)).toBe(ts);
    expect(await told("both", framework, path)).toBe(ts);
  });

  it("stand where their routers are mounted", async () => {
    expect(await routes("express", "express/mounted-last.ts")).toEqual(["GET /api/v1/clubs list", "GET /two/v1/clubs list", "GET /api/cars list", "GET /two/cars list"]);
    expect((await routes("express", "express/circle.ts")).filter((route) => !route.startsWith("USE"))).toEqual(["GET /cars/clubs/one list", "GET /cars/two list", "GET /three list", "GET /own/four list"]);
    expect((await routes("express", "express/many.ts")).slice(4_094)).toEqual(["GET /q238/m16/a list", "GET /q239/m16/a list"]);
    expect(await routes("koa", "koa/server.js")).toEqual(["GET /garages/:id -", "POST /cars add"]);
    expect(await routes("hapi", "hapi/server.js")).toEqual([
      "GET /clubs/{id?} -", "PUT /clubs club.save", "POST /clubs club.save", "GET /open open", "GET /try open", "GET /cups list", "USE /all require('./goals')", "USE /all kits",
    ]);
    expect((await routes("fastify", "fastify/server.ts")).slice(1, 5)).toEqual(["GET /api/clubs list", "GET /v2/clubs list", "POST /api/inner/deep add", "POST /v2/inner/deep add"]);
    expect((await routes("adonisjs", "start/routes.ts")).slice(3, 7)).toEqual([
      "GET /league/table ClubsController.table", "GET /league/inner/clubs/:club_id/players PlayersController.index", "POST /league/inner/clubs/:club_id/players PlayersController.store", "GET /league/inner/clubs/:club_id/players/:id PlayersController.show",
    ]);
  });

  it("are read without a framework too", async () => {
    expect(await routes("none", "azure/cars.ts")).toEqual(["GET /cars/{id} getCar", "POST /cars/{id} getCar", "ALL /ping -"]);
    expect(await routes("none", "node/listener.js")).toEqual([
      "GET /api/clubs -", "PUT /api/cars -", "PATCH /api/cars -", "ALL /fans -", "POST /goals -", "POST /cups/{param} -", "ALL /one -", "ALL /api -", "GET /serve -",
    ]);
    expect((await routes("none", "node/doubled.js")).map((route) => route.length)).toEqual([14, 32_774, 16_392, 16_391, 16_393]);
    expect(await routes("none", "node/table.ts")).toEqual(["GET /clubs listClubs", "DELETE /api/clubs/:id drop"]);
  });

  it("say who may call them", async () => {
    const guarded = (await of("express", "express/mounted-last.ts")).routes!.map(({ auth }) => auth?.policies);
    expect(guarded).toEqual([["requireCoach", "requireFan"], ["requireFan"], ["requireCoach"], undefined]);
  });
});

/** What a script serves, creates and sends: services of frameworks, objects of libraries, markup made of values. */
const SERVICES: Record<string, string[]> = {
  "club.controller.ts": [
    "import { Controller, Get, Post } from '@nestjs/common';", "import { CupController } from './cup.controller';", "", "abstract class LeagueController extends CupController {", "  @Get('table')", "  table() { return this.clubs.table(); }", "}", "",
    "@Controller({ path: 'clubs', version: '2' })", "@UseGuards(JwtGuard, new RoleGuard('é🏆'))", "@UseInterceptors(CacheInterceptor)", "export class ClubController extends LeagueController {", "  constructor(private readonly clubs: ClubService) { super(); }",
    "  @Get(['all', `old/${kit}`])", "  @Roles('coach', 'referee')", "  all(@Query('page') page: number, @Query() rest: ClubQuery) { return this.clubs.all(page); }", "  @Public() @Post(':id/kit')", "  @UsePipes(new ValidationPipe())", "  kit(@Param('id') id: string, @Body() body: KitDto, @Req() req) {}",
    "  @Get(/* the first */ 'first')", "  first() {}", "  @MessagePattern({ cmd: 'goal' })", "  goal(@Payload() goal: Goal) { return this.clubs.goal(goal); }", "  @EventPattern('kick')", "  kick() {}", "  none() {}", "}",
  ],
  "main.ts": [
    "async function bootstrap() {", "  const app = await NestFactory.create(LeagueModule);", "  app.setGlobalPrefix('api', { exclude: ['health'] });", "  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });", "  app.useGlobalGuards(new JwtGuard(), app.get(RoleGuard));", "  app.useGlobalPipes(new ValidationPipe());", "  await app.listen(3000);", "}",
    "@Module({ controllers: [ClubController], providers: [{ provide: APP_GUARD, useClass: JwtGuard }, ...others, ...[{ provide: APP_INTERCEPTOR, useExisting: Log }], ClubService] })", "export class LeagueModule implements NestModule {",
    "  configure(consumer) { consumer.apply(Auth, wash).exclude('health').forRoutes('clubs', { path: 'cars', method: RequestMethod.GET }); }", "}",
  ],
  "schema.ts": [
    "const typeDefs = gql`", "  type Query { clubs(page: Int): [Club!]! é }", "  extend type Mutation { save(club: ClubInput!): Club }", "  type Club { id: ID!, players: [Player] }", "`;", "const resolvers = { Query: { clubs: () => find(), 'cars': cars }, Club: { players } };",
    "const Q = gql`query Clubs($x: Boolean) { clubs(page: 1) { id } cars }`;",
  ],
  "resolver.ts": [
    "import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';", "@Resolver(() => Club)", "export class ClubResolver {", "  @Query(() => [Club], { name: 'allClubs' })", "  all(@Args('page') page: number) { return this.clubs.all(page); }", "  @Mutation()", "  save() {}", "  @ResolveField() players(@Parent() club: Club) {}", "}",
  ],
  "fields.ts": [
    "import SchemaBuilder from '@pothos/core';", "import { queryField } from 'nexus';", "builder.queryField('kits', (t) => t.field({ type: Kit, resolve: () => kits() }));", "builder.mutationFields((t) => ({ wash: t.boolean({ resolve: wash }), 'é': t.int({}) }));",
    "export const Car = queryField('car', { type: 'Car', resolve(root, args) { return car(args.id); } });", "const More = extendType({ type: 'Query', definition(t) { t.nonNull.list.field('cars', { resolve: () => cars() }); } });",
    "const Root = new GraphQLObjectType({ name: 'Mutation', fields: () => ({ goal: { type: Goal, resolve: score } }) });",
  ],
  "router.ts": [
    "const t = initTRPC.create();", "export const clubRouter = router({", "  all: publicProcedure.input(z.object({ page: z.number() })).query(({ input }) => find(input.page)),", "  save: coachProcedure.use(log).mutation(save),", "  players: router({ 'é': t.procedure.query(() => []) }),", "  cars: carRouter, ...others,", "});",
  ],
  "convex/clubs.ts": [
    "import { query, mutation } from './_generated/server';", "export const all = query({ args: {}, handler: async (ctx) => ctx.db.query('clubs').collect() });", "export const save = mutation({ handler: async (ctx, club) => { await ctx.db.insert('clubs', club); } });", "export const goal = internalAction(async (ctx) => { await ctx.runMutation(internal.clubs.save, {}); });",
  ],
  "convex/http.ts": ["import { httpRouter } from 'convex/server';", "const http = httpRouter();", "http.route({ path: '/goal', method: 'POST', handler: goal });", "http.route({ pathPrefix: '/clubs/', method: 'GET', handler: httpAction(async () => new Response()) });", "export default http;"],
  "grpc.ts": ["const server = new grpc.Server();", "server.addService(league.ClubService.service, { find: findClub, save: (call, done) => { store(call.request); }, 'kit': this.kit });", "server.addService(services.CarService, new Cars());"],
  "stack.ts": [
    "import * as cdk from 'aws-cdk-lib';",     "export class LeagueStack extends cdk.Stack {", "  constructor(scope: Construct, id: string) {", "    super(scope, id);", "    const clubs = new dynamodb.Table(this, 'Clubs', { tableName: 'clubs-é🏆', partitionKey: { name: 'id', type: STRING } });", "    const goals = new sqs.Queue(this, 'Goals');",
    "    const find = new NodejsFunction(this, 'Find', { entry: 'src/find.ts', handler: 'main', environment: { TABLE: clubs.tableName, QUEUE: goals.queueUrl, SIDE: 'home' } });", "    clubs.grantReadData(find);", "    find.addEventSource(new SqsEventSource(goals));", "    const api = new apigateway.RestApi(this, 'Api');",
    "    const all = api.root.addResource('clubs');", "    all.addMethod('GET', new apigateway.LambdaIntegration(find));", "    all.addResource('{id}').addMethod('PUT', new LambdaIntegration(find), { authorizer: coach });", "    http.addRoutes({ path: '/cars', methods: [HttpMethod.GET, HttpMethod.POST], integration: new HttpLambdaIntegration('Cars', find) });",
    "    new events.Rule(this, 'Nightly', { schedule: events.Schedule.rate(Duration.days(1)), targets: [new LambdaFunction(find)] });", "  }", "}",
  ],
  "taken.js": [
    "const store = { wash: (kit) => db.query('SELECT * FROM kits WHERE id = ' + kit), dry(kit) { eval(kit); } };", "const run = function (side) { exec(`ls ${side}`); };", "const safe = (side) => { exec(`ls ${escape(side)}`); };",
    "app.get('/kits/:id', (req, res) => {", "  const { id } = req.params;", "  store.wash(id);", "  store.dry(req.query.é);", "  run(id);", "  safe(id);", "  res.redirect(req.query.to);", "  db.query(`SELECT * FROM clubs WHERE id = ${Number(id)}`);", "  db.query(`SELECT * FROM clubs WHERE id = ${id}`);", "});",
    "app.post('/clubs', async (req) => { let club = 'a'; if (req.body.kit) club = req.body.kit; await fetch(club); fs.readFile(path.join('/kits', club), done); });",
  ],
  "markup.js": [
    "const escapeHtml = (text) => text.replace(/</g, '&lt;');", "const row = (club) => `<li>${escapeHtml(club.name)}</li>`;", "list.innerHTML = clubs.map(row).join('');", "list.innerHTML = `<b>${club.name}</b>`;", "list.innerHTML = `<b>${escapeHtml(club.name)}</b>é🏆`;",
    "const { svg } = await mermaid.render('kit', text);", "chart.innerHTML = svg;", "spawn('git', ['log', side], { shell: true });", "spawn(tool, [], { shell: true });",
  ],
  "table.tsx": [
    "import { useReactTable } from '@tanstack/react-table';", "import { useMutation, useQuery as ask } from '@tanstack/react-query';", "import { useFormik } from 'formik';", "import { sortClubs } from './clubs';", "",
    "export function ClubTable({ clubs }) {", "  const table = useReactTable({ data: clubs, onPaginationChange: (page) => load(page), onSortingChange: sortClubs });", "  const { mutate, mutateAsync: go } = useMutation({ mutationFn: (club) => save(club) });", "  const all = ask({ queryKey: ['é🏆'], queryFn: sortClubs });", "  const form = useFormik({ onSubmit: (club) => mutate(club) });",
    "  function next(mutate) { mutate(1); table.nextPage(); go(clubs[0]); all.refetch(); }", "  return <form onSubmit={form.handleSubmit}><Pager table={table} />", "    {table.getHeaderGroups().map((group) => group.headers.map((header) => <Cell header={header} onClick={() => header.column.toggleSorting()} />))}</form>;", "}",
  ],
  "table.svelte": ["<script lang=\"ts\">", "  import { createSvelteTable } from '@tanstack/svelte-table';", "  const table = createSvelteTable({ onPaginationChange: (page) => load(page) });", "</script>", "<button on:click={() => $table.nextPage()}>é🏆</button>"],
  "table.vue": [
    "<template>", "  <tr v-for=\"(group, i) in table.getHeaderGroups()\"><th v-for=\"header in group.headers\" @click=\"header.column.toggleSorting()\" /></tr>", "</template>", "<script setup lang=\"ts\">", "import { useVueTable } from '@tanstack/vue-table';", "const table = useVueTable({ onSortingChange: (order) => sort(order) });", "provide('club', { table, save });", "const kit = inject<Kit>('kit');", "</script>",
  ],
  "aura/club/clubController.js": ["// the club", "({", "  doInit: function (component, event, helper) { helper.load(component); },", "  save: function (component) { var ask = component.get('c.saveClub'); $A.enqueueAction(ask); }", "})"],
};

describe("what a script serves, creates and sends", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const served = (engine: string, path: string): Promise<string> => json(engine, `league/services/${path}`, { sourceText: `${SERVICES[path]!.join("\n")}\n` });
  const of = async (path: string) => JSON.parse(await served(inRust ? "rust" : "ts", path)) as FileAnalysis;
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(SERVICES))("is that of the TypeScript in Rust for %s", async (path) => {
    const ts = await served("ts", path);
    expect(await served("rust", path)).toBe(ts);
    expect(await served("both", path)).toBe(ts);
  });

  it("follows from what the file says", async () => {
    const routes = async (path: string) => (await of(path)).routes.map(({ httpMethod, path: at, handler, middleware }) => [httpMethod, at, handler, ...middleware].join(" "));
    const calls = async (path: string) => { const { functions, classes } = await of(path); return [...functions, ...classes.flatMap(({ methods }) => methods)].flatMap(({ calls }) => calls); };
    const library = async (path: string) => (await calls(path)).filter(({ libraryOption }) => libraryOption).map(({ name, returnedAs, libraryOption }) => `${returnedAs} ${name} ${libraryOption}`);
    const issues = async (path: string) => (await of(path)).securityIssues?.map(({ line, message }) => `${line} ${message}`);
    const guard = "UseGuards(JwtGuard, new RoleGuard('é🏆'))";
    expect(await routes("club.controller.ts")).toEqual([
      "GET /table table", `GET /clubs/all all ${guard} Roles('coach', 'referee')`, `GET /clubs all ${guard} Roles('coach', 'referee')`, `POST /clubs/:id/kit kit ${guard} Public()`, `GET /clubs first ${guard}`,
    ]);
    const [table, , , kit, first] = (await of("club.controller.ts")).routes;
    expect([table!.auth, kit!.auth, kit!.versions]).toEqual([undefined, { policies: ["JwtGuard", "RoleGuard"], roles: [], schemes: [], anonymous: true, inherited: false }, ["2"]]);
    expect(kit!.filters?.map(({ text, kind }) => `${kind} ${text}`)).toEqual(["cache UseInterceptors(CacheInterceptor)", "validation UsePipes(new ValidationPipe())"]);
    expect(kit!.params?.map(({ name, binding }) => `${binding} ${name}`)).toEqual(["route id", "body body", "services req"]);
    // The first thing in the brackets is the path, and that is the comment.
    expect(first!.pathTemplate).toBe("/clubs/${/* the first */}");
    expect((await of("club.controller.ts")).routeFacts?.map(({ kind, owner }) => `${kind} ${owner}`)).toEqual([
      "class-routes LeagueController", "class-guards ClubController", "inherited-routes LeagueController", "inherited-routes ClubController",
    ]);
    expect((await of("main.ts")).routeFacts?.map(({ line, data }) => [line, ...(data as { calls: string[] }).calls])).toEqual([[5, "JwtGuard.canActivate", "RoleGuard.canActivate"], [9, "JwtGuard.canActivate"]]);
    expect(await routes("schema.ts")).toEqual(["POST /graphql/clubs clubs", "POST /graphql/save save"]);
    expect((await of("schema.ts")).dataSources.map(({ target }) => target)).toEqual(["/graphql/clubs", "/graphql/cars"]);
    expect(await routes("resolver.ts")).toEqual(["POST /graphql/allClubs ClubResolver.all", "POST /graphql/save ClubResolver.save"]);
    expect((await of("fields.ts")).routes.map(({ path }) => path)).toEqual(["/graphql/kits", "/graphql/wash", "/graphql/é", "/graphql/car", "/graphql/cars", "/graphql/goal"]);
    expect((await routes("router.ts")).map((route) => route.trimEnd())).toEqual(["GET /trpc/all", "POST /trpc/save save coachProcedure", "GET /trpc/players.é"]);
    expect(await routes("convex/clubs.ts")).toEqual(["GET /convex/clubs.all all", "POST /convex/clubs.save save", "POST /convex/clubs.goal goal"]);
    expect((await routes("convex/http.ts")).map((route) => route.trimEnd())).toEqual(["POST /goal goal", "GET /clubs/*"]);
    expect((await of("grpc.ts")).routes.map(({ path, handler }) => `${path} ${handler}`)).toEqual(["ClubService#Find addService.find", "ClubService#Save addService.save"]);
    expect((await of("stack.ts")).deployedResources?.map(({ name, family, edges }) => [name, family, ...(edges ?? []).map(({ to, via }) => `${to} ${via}`)])).toEqual([
      ["clubs-é🏆", "dynamodb"], ["Goals", "sqs"], ["Find", "lambda", "clubs-é🏆 TABLE", "Goals QUEUE", "clubs-é🏆 grantReadData", "Goals event source"],
    ]);
    // What is called through an object or a variable is told by the call; what goes through `escape` or `Number` is not told.
    expect((await issues("taken.js"))?.filter((issue) => issue.includes("Request input"))).toEqual([
      "1 Request input (from line 5) reaches the SQL text of db.query() unsanitized.", "1 Request input (from line 7) reaches the code of eval() unsanitized.", "2 Request input (from line 5) reaches the command of exec() unsanitized.",
      "10 Request input reaches the redirect target of res.redirect() unsanitized.", "12 Request input (from line 5) reaches the SQL text of db.query() unsanitized.",
      "14 Request input reaches the URL of fetch() unsanitized.", "14 Request input reaches the file path of fs.readFile() unsanitized.",
    ]);
    expect((await issues("markup.js"))?.map((issue) => issue.split(" ").slice(0, 3).join(" "))).toEqual(["3 Direct innerHTML", "4 Direct innerHTML", "5 innerHTML assignment", "7 innerHTML assignment", "8 A process", "9 A process"]);
    const held = await library("table.tsx");
    expect(held.length).toBe(32);
    expect(held.slice(-5)).toEqual([
      "mutate.mutate <useMutation:mutationFn@8> useMutation:mutationFn", "go.mutateAsync <useMutation:mutationFn@8> useMutation:mutationFn", "all.refetch sortClubs useQuery:queryFn",
      "form.handleSubmit <useFormik:onSubmit@10> useFormik:onSubmit", "form.submitForm <useFormik:onSubmit@10> useFormik:onSubmit",
    ]);
    expect(held).toContain("header.column.toggleSorting sortClubs useReactTable:onSortingChange");
    expect((await calls("table.svelte")).map(({ name }) => name)).toContain("table.nextPage");
    expect(await library("table.vue")).toContain("header.toggleSorting <useVueTable:onSortingChange@6> useVueTable:onSortingChange");
    expect((await calls("aura/club/clubController.js")).map(({ target }) => target).filter(Boolean)).toEqual(["aura-helper:load", "aura-action:saveClub"]);
  });
});

/** Files that are almost as deep as the Rust reads them, and one where very many names stand around each callback. */
const DEEP: Record<string, string> = {
  "chain.ts": `export function play(cars) {\n  return cars${".where((car) => car.isNew())".repeat(900)};\n}\n`,
  "callbacks.ts": `export function play(club) {\n${"run((club) => {\n".repeat(380)}kick(club);${"});\n".repeat(380)}}\n`,
  "blocks.js": `function play() {${"{ ".repeat(1_800)}const kit = new Kit(); kit.wash();${" }".repeat(1_800)}}\n`,
  "elements.tsx": `export const Club = () => ${"<div>".repeat(1_900)}<Kit onClick={kick} />${"</div>".repeat(1_900)};\n`,
  "dialogs.tsx": `import { Dialog } from "./é";\nexport function play(club: Club, { kit }: Kits) {\n  const ü = new Car(), garage = ü;\n${Array.from({ length: 1_001 }, (_, i) => `  const car${i} = garage.find(club);\n  modal.open(Dialog, { onSave: (kit) => car${i}.wash(ü, kit) });\n`).join("")}}\n`,
  "schemas.ts": `import { z } from "zod";\nexport const club = ${"z.object({ kit: ".repeat(400)}z.string()${" })".repeat(400)};\n`,
};

describe("a deep or long script", () => {
  const inRust = !!manifestFor("typescript")?.readInRust && !!manifestFor("javascript")?.readInRust;
  const deep = (engine: string, path: string): Promise<string> => json(engine, `league/deep/${path}`, { sourceText: DEEP[path]! });
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.skipIf(!inRust).each(Object.keys(DEEP))("is read by both engines, and alike: %s", async (path) => {
    expect(await deep("rust", path)).toBe(await deep("ts", path));
  });
});
