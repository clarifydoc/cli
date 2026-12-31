import { describe, it, expect } from "vitest";
import { extractRustDataSources } from "./data-sources.js";

describe("Rust HTTP calls", () => {
  it("follow a client's chain onto the next line, and a format! URL in a local (real-repo FP)", () => {
    const src = `async fn request_quote(count: u32) -> Result<f64, anyhow::Error> {
    let client = awc::Client::new();
    let quote_addr: String = format!(
        "{}{}",
        env::var("QUOTE_ADDR")
            .unwrap_or_else(|_| "http://quote:8090".to_string()),
        "/getquote"
    );
    let mut response = client
        .post(quote_addr)
        .send_json(&body)
        .await?;
    let plain = "https://garage.example.com/cars";
    let cars = reqwest_client.get(plain).send().await?;
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target} @${c.line}`)).toEqual([
      'POST ${env::var("QUOTE_ADDR").unwrap_or_else(|_|"http://quote:8090".to_string())}/getquote @10',
      "GET https://garage.example.com/cars @14",
    ]);
  });
});

describe("Rust names in comments and texts", () => {
  const rows = (src: string) => extractRustDataSources(src.split("\n")).map((d) => `${d.line} ${d.name} ${d.target}`);

  it("are no table, and a comment ends no statement", () => {
    expect(rows(`use schema::club::dsl::{club as cup /* (all */, id};
use schema::player;
fn load() {
    // cup, player::id
    say("the cup of player::id"); // cup
    /* cup::table */ cup.load(c);
    player::id.eq(1); // one
    // two
    player::id.eq(2);
}`)).toEqual(["6 diesel club", "7 diesel player", "9 diesel player"]);
  });

  it("are no query, and a comment inside a query or a text ends nothing", () => {
    expect(rows(`async fn list(pool: &Pool) {
    sqlx::query("SELECT id FROM clubs").fetch_all(pool).await; // was "SELECT id FROM old_clubs"
/* The first version read
   "SELECT id FROM first_clubs"
   /* and "SELECT id FROM goals" */ or "SELECT id FROM kits"
   and was slow. */ run("SELECT id FROM matches");
    /// \`query("SELECT id FROM doc_clubs")\`
    sqlx::query("SELECT id -- the key
      FROM players /* all of them */
      WHERE site = 'https://league.example' AND goals > 1").fetch_all(pool).await;
    sqlx::query(r#"SELECT id /* "x" */ FROM cars -- "note" "#).execute(pool).await;
    run("https://league.example", "DELETE FROM garages");
    concat!("SELECT id ",
        // "FROM bays",
        /* one more */
        /* and
           "another" */
        "FROM mechanics");
}`)).toEqual(["2 SELECT clubs", "6 SELECT matches", "8 SELECT players", "11 SELECT cars", "12 DELETE FROM garages", "13 SELECT mechanics"]);
  });

  it("are no request, no variable and no message", () => {
    expect(rows(`fn load(url: &str) {
    /*
       client.get("/none");
       env::var("NONE"); channel.basic_publish("none", "goal");
    */
    load(); // client.get("/none")
    say("client.get(url)");
    client.get("/clubs");
}`)).toEqual(["8 GET /clubs"]);
  });
});

describe("Rust HTTP calls through a client getter", () => {
  it("read a format! handed to the getter's verb", () => {
    expect(extractRustDataSources(['    context.client().get(format!("/clubs/{id}")).send();']).map((c) => c.target)).toEqual(["/clubs/${id}"]);
  });

  it("read `ctx.client().get(url)` and a chain whose client getter ends the line above (real-repo FP)", () => {
    const src = `async fn fetch_fixtures(context: &Context) -> Result<()> {
    let fixtures_url = "https://league.example.com/fixtures";
    let res = context.client().get(fixtures_url).send().await?;
    let purge_url = format!("{}/purge", "https://garage.example.com");
    context
      .garage_client()
      .post(&purge_url)
      .send()
      .await?;
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target} @${c.line}`)).toEqual([
      "GET https://league.example.com/fixtures @3",
      "POST https://garage.example.com/purge @7",
    ]);
  });
});

describe("Rust HTTP calls through a URL helper", () => {
  it("read a bracket in a text argument, and a helper whose self has a lifetime", () => {
    const src = `fn club_url(id: &str) -> String { format!("/clubs/{}", id) }
impl<'a> Api<'a> {
    fn kit_url(&'a self, id: &str) -> String { format!("/kits/{}", id) }
    fn load(&self) {
        client.get(club_url("1)"));
        client.get(self.kit_url("2"));
    }
}`;
    expect(extractRustDataSources(src.split("\n")).map((c) => c.target)).toEqual(["/clubs/1)", "/kits/2"]);
  });

  it("read `client.get(club_url(&self.base, id))` as the helper's format! with the arguments in place", () => {
    const src = `fn club_url(base: &str, id: u32) -> String {
    format!("{}/api/clubs/{}", base, id)
}
fn player_url(f: impl Fn(u32) -> u32, id: u32) -> String {
    format!("/api/players/{}", id)
}
fn plain_url(id: u32) -> String {
    let n = id + 1;
    format!("/api/players/{}", n)
}
impl Api {
  async fn load(&self, id: u32) {
    let r = self.client.get(club_url(&self.base, id)).send().await;
    let s = self.client.get(club_url("http://x.example.com", 3)).send().await;
    let t = self.client.get(unknown_url(id)).send().await;
    let u = self.client.get(plain_url(id)).send().await;
    let v = self.client.get(player_url(|n| n + 1, 7)).send().await;
  }
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual([
      "GET ${self.base}/api/clubs/${id}",
      "GET http://x.example.com/api/clubs/3",
      "GET null",
      "GET null",
      "GET /api/players/7",
    ]);
  });
});

describe("Rust Diesel tables", () => {
  it("read a table a dsl import names, and mark inserts, updates and deletes as writes (real-repo FP)", () => {
    const src = `use league_schema::{
  schema::{
    club::dsl::club,
    club_badge::dsl::{club_id, club_badge},
  },
};

impl Crud for Club {
  async fn create(pool: &mut DbPool<'_>, form: &ClubForm) -> Result<Self> {
    insert_into(club)
      .values(form)
      .get_result::<Self>(conn)
  }
  async fn update(pool: &mut DbPool<'_>, id: ClubId, form: &ClubForm) -> Result<Self> {
    diesel::update(club.find(id)).set(form).get_result::<Self>(conn)
  }
  async fn drop_badges(pool: &mut DbPool<'_>, id: ClubId) -> Result<usize> {
    diesel::delete(club_badge.filter(club_id.eq(id))).execute(conn)
  }
  async fn badges(pool: &mut DbPool<'_>, id: ClubId) -> Result<Vec<Badge>> {
    let badges = club_badge.filter(club_id.eq(id)).load(conn);
    badges
  }
  async fn release(pool: &mut DbPool<'_>, id: PlayerId) -> Result<usize> {
    delete(
      player::table.filter(player::id.eq(id)),
    )
    .execute(conn)
  }
}`;
    const rows = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "database");
    expect(rows.map((r) => `${r.name} ${r.target} ${r.access} @${r.line}`)).toEqual([
      "diesel: insert_into club write @10",
      "diesel: update club write @15",
      "diesel: delete club_badge write @18",
      "diesel club_badge read @21",
      "diesel: delete player write @26",
    ]);
  });

  it("read a table named through its dsl module, qualified or imported", () => {
    const src = `use garage_db::schema::car_table;
use garage_db::schema::car_table::dsl;

pub fn update_car(conn: &mut Conn, changeset: CarChangeset) -> Result<()> {
  diesel::update(dsl::car_table)
    .filter(car_table::id.eq(changeset.id))
    .execute(conn)?;
}
pub fn select_car(conn: &mut Conn, id: &str) -> Result<Car> {
  let car = dsl::car_table.filter(dsl::id.eq(id)).first::<Car>(conn)?;
  diesel::delete(engine_table::dsl::engine_table.filter(engine_table::car_id.eq(id))).execute(conn)?;
}`;
    const rows = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "database");
    expect(rows.map((r) => `${r.name} ${r.target} ${r.access} @${r.line}`)).toEqual([
      "diesel: update car_table write @5",
      "diesel car_table read @10",
      "diesel: delete engine_table write @11",
    ]);
  });

  it("read the table a query's column paths name when its source comes from a helper (real-repo FP)", () => {
    const src = `use league_schema_file::schema::{match_report, club_actions};
use league_views_sql::match_report_joins;

impl MatchReportView {
  pub async fn read(pool: &mut DbPool<'_>, id: MatchReportId) -> Result<Self> {
    let res = match_report_joins(id)
      .filter(match_report::id.eq(id))
      .filter(match_report::resolved.eq(false))
      .select(MatchReportView::as_select())
      .first(conn)
      .await?;
    res
  }
  pub fn from_cursor(query: Query, kind: char, id: i32) -> Query {
    match kind {
      'C' => query.filter(match_report::club_report_id.eq(id)),
      _ => query.filter(club_actions::club_id.eq(id)),
    }
  }
}`;
    const rows = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "database");
    expect(rows.map((r) => `${r.name} ${r.target} ${r.access} @${r.line}`)).toEqual([
      "diesel match_report read @7",
      "diesel match_report read @16",
      "diesel club_actions read @17",
    ]);
  });

  it("read the table an aliased dsl module stands for (real-repo FP)", () => {
    const src = `fn limit_kits(conn: &mut Conn, league: LeagueId) {
    use league_schema_file::schema::{
      club::dsl as c,
      club_kit::dsl as ck,
    };
    let kits: Vec<KitId> = ck::club_kit
      .inner_join(c::club)
      .filter(c::league_id.eq(league))
      .select(ck::kit_id)
      .get_results(conn);
}`;
    const rows = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "database");
    expect(rows.map((r) => r.entity)).toEqual(expect.arrayContaining(["club_kit"]));
    expect(rows.some((r) => r.entity === "ck" || r.entity === "c")).toBe(false);
  });
});

describe("Rust ureq and surf calls", () => {
  it("reads their module verbs, and no namesake module", () => {
    const src = `fn load() {
    let r = ureq::get("https://api.example.com/api/clubs").call();
    let p = ureq::post("https://api.example.com/api/players").send_json(1);
    let s = surf::get("https://api.example.com/api/matches").await;
    let x = request::get("/api/decoy");
    let y = surfboard::get("/api/decoy2");
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual([
      "GET https://api.example.com/api/clubs",
      "POST https://api.example.com/api/players",
      "GET https://api.example.com/api/matches",
    ]);
  });
  it("read a verb's own `format!` argument: the base a field holds stays a hole, the path a literal", () => {
    const src = `impl HttpClubsClient {
    async fn list(&self) -> Result<Vec<Club>, Error> {
        let response = self
            .client
            .get(format!("{}/v1/clubs", self.league_service_url))
            .send()
            .await?;
    }
    async fn bench(&self, id: u32) -> Result<(), Error> {
        self.client
            .put(
                format!(
                    "{}/v1/clubs/{}/bench",
                    self.league_service_url,
                    id,
                ),
            )
            .send()
            .await?;
        self.client.delete(&format!("{}/v1/players/{}", self.league_service_url, "retired")).send().await?;
        self.client.get(format!("{}", self.league_service_url)).send().await?;
    }
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual([
      "GET ${self.league_service_url}/v1/clubs",
      "PUT ${self.league_service_url}/v1/clubs/${id}/bench",
      "DELETE ${self.league_service_url}/v1/players/retired",
      "GET null",
    ]);
  });
  it("places named captures, explicit indexes and brace escapes; refuses an operator after format! and a cache key", () => {
    const src = `impl C {
    async fn a(&self, id: u32, a: &str, b: &str) {
        self.client.get(format!("{base}/clubs/{}", id)).send().await;
        self.client.get(format!("{1}/clubs/{0}", id, self.base)).send().await;
        self.client.get(format!("{:?}/clubs/{:>5}", self.base, id)).send().await;
        self.client.get(format!("{}/y/{:>5}", self.base, id)).send().await;
        self.redis_client.get(format!("{}:{}", a, b)).await;
        self.redis_client.get(format!("user:{}", id)).await;
        self.client.get(format!("{{}}/z/{}", id)).send().await;
        self.client.get(format!("{}/w", id) + "/q").send().await;
        self.client.get(format!("{}/v", self.base).as_str()).send().await;
        self.client.get(format!("{base}/clubs/{id}", base = self.base)).send().await;
    }
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.target}`)).toEqual([
      "${base}/clubs/${id}",
      "${self.base}/clubs/${id}",
      "${self.base}/clubs/${id}",
      "${self.base}/y/${id}",
      "null",
      "null",
      "null",
      "null",
      "null",
      "null",
    ]);
  });
  it("reads a placeholder name as text, never as a pattern", () => {
    const src = `impl C {
    async fn a(&self, id: u32) {
        self.client.get(format!("/clubs/{(}", id)).send().await;
        self.client.get(format!("/clubs/{a.b}", a = id)).send().await;
    }
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.target}`)).toEqual(["/clubs/${(}", "/clubs/${a.b}"]);
  });
});

describe("Rust HTTP calls whose format! starts at a local base", () => {
  it("put the base a `let` of the same fn holds in front, never a parameter's or another fn's (real-repo FP)", () => {
    const src = `async fn sign(client: &reqwest::Client, base: &str) -> Value {
    client.post(format!("{base}/sign")).send().await
}

async fn transfer_window_closes(server: &Server) {
    let base = format!(
        "http://localhost:{}/api/leagues/premier/clubs",
        server.port()
    );
    let listed = client
        .get(format!("{base}/list"))
        .send()
        .await;
    let one = client.get(format!("{}/get/{id}", base)).send().await;
    let root = "/api/garage";
    let cars = client.get(format!("{root}/cars")).send().await;
    let slug = "clubs";
    let odd = client.get(format!("{slug}/x")).send().await;
}

async fn shadowed(server: &Server) {
    let base = format!("http://localhost:{}/api/cars", server.port());
    let base = pick(base);
    let cars = client.get(format!("{base}/list")).send().await;
}`;
    const calls = extractRustDataSources(src.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target} @${c.line}`)).toEqual([
      "POST ${base}/sign @2",
      "GET http://localhost:${server.port()}/api/leagues/premier/clubs/list @11",
      "GET http://localhost:${server.port()}/api/leagues/premier/clubs/get/${id} @14",
      "GET /api/garage/cars @16",
      "GET ${slug}/x @18",
      "GET ${base}/list @24",
    ]);
  });
});

describe("Rust HTTP calls through a URL helper that is a method, ends in `?` or joins onto a base", () => {
  const impl = `impl LeagueClient {
    fn make_url(&self, path: &str) -> Result<Url, url::ParseError> { self.base.join(path) }
    fn fmt_url(&self, path: &str) -> String { format!("{}/{}", self.root, path) }
    fn fmt_pair(&self, club: &str, path: &str) -> String { format!("{}/{}/{}", self.root, club, path) }
    pub fn a(&self) { self.client.post(self.make_url("v2/clubs")?).send(); }
    pub fn b(&self) { self.client.post(self.fmt_url("v2/clubs")).send(); }
    pub fn c(&self, id: &str) { self.client.post(self.fmt_url(&format!("v2/players/{id}/suspend"))).send(); }
    pub fn c2(&self) { self.client.get(Self::fmt_url(self, "v2/leagues/me")).send(); }
    pub fn g(&self, path: &str) {
        self.client.get(self.fmt_url(path)).send();
    }
    pub fn h(&self) { self.client.get(self.make_url("https://other.example.com/x")?).send(); }
    pub fn i(&self, id: &str) { self.client.get(self.fmt_url("v2/clubs").join(id)).send(); }
    pub fn j(&self) { self.client.get(self.unknown_url("v2/clubs")).send(); }
}
fn api_q(path: &str) -> Result<String, E> { Ok(format!("{}/{}", ROOT, path)) }
fn joined(path: &str) -> Url { BASE.join(path).unwrap() }
pub fn e(client: &Client) { client.post(api_q("v2/clubs")?).send(); }
pub fn k(client: &Client) { client.post(joined("v2/clubs")).send(); }`;

  it("reads the method, `Self::` and `?` forms and a join as base + path (the real-repo shape)", () => {
    const calls = extractRustDataSources(impl.split("\n")).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.line}: ${c.target}`)).toEqual([
      "5: ${self.base}/v2/clubs",
      "6: ${self.root}/v2/clubs",
      "7: ${self.root}/v2/players/${id}/suspend",
      "8: ${self.root}/v2/leagues/me",
      "10: ${path}",
      "12: null",
      "13: null",
      "14: null",
      "18: ${ROOT}/v2/clubs",
      "19: ${BASE}/v2/clubs",
    ]);
  });
});
