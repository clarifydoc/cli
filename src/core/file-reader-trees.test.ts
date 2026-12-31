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
