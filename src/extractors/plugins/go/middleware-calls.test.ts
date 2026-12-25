import { describe, it, expect } from "vitest";
import type { RouteFact } from "../../../types/analysis.js";
import { ROUTER_CALL, type RouterCall } from "../shared/router-functions.js";
import { extractGoRoutes } from "./routes.js";

const names = (src: string) => extractGoRoutes(src.split("\n")).map((r) => `${r.httpMethod} ${r.path} [${(r.middlewareCalls ?? []).join(", ")}]`);

describe("Go routes name the functions their middleware calls", () => {
  it("gin group arguments and Use reach only the routes of their own group", () => {
    expect(names(`package main

func setup(r *gin.Engine, db *gorm.DB) {
\tapi := r.Group("/api", auth.SessionRequired(db), gin.Logger())
\tapi.GET("/clubs", handlers.ListClubs)
\topen := r.Group("/public")
\topen.GET("/ping", handlers.Ping)
\tadm := r.Group("/admin")
\tadm.Use(authStaff)
\tadm.GET("/staff", handlers.ListStaff)
}`)).toEqual([
      "GET /api/clubs [auth.SessionRequired, gin.Logger]",
      "GET /public/ping []",
      "GET /admin/staff [authStaff]",
    ]);
  });

  it("chi With and Use, Echo's trailing middleware, and no inline closure or the handler's own name", () => {
    expect(names(`package main

func setup(r chi.Router) {
\tr.With(auth.Session).Get("/clubs", ListClubs)
\tr.Group(func(r chi.Router) {
\t\tr.Use(staffOnly)
\t\tr.Get("/staff", ListStaff)
\t})
\tr.Use(func(next http.Handler) http.Handler { return next })
\tr.Get("/ping", Ping)
}`)).toEqual([
      "GET /clubs [auth.Session]",
      "GET /staff [staffOnly]",
      "GET /ping []",
    ]);
  });

  it("a forge's group names its middleware after the closure: every route inside runs it, outer groups first", () => {
    const src = `package main

func Routes() *web.Router {
\tm := web.NewRouter()
\tm.Get("/ping", Ping)
\tm.Group("/clubs", func() {
\t\tm.Get("", clubs.List)
\t\tm.Group("/{club}", func() {
\t\t\tm.Combo("").Get(clubs.Show).
\t\t\t\tPut(reqCaptain, clubs.Edit)
\t\t}, loadClub("club }"),
\t\t\treqMember())
\t\tm.Group("/shop", func() { m.Get("/shirts", shop.Shirts) }, reqOpen)
\t\tm.Get("/table", clubs.Table)
\t}, reqSeasonPermission("read"), func(ctx *web.Context) {
\t\tctx.Data["season"] = 1
\t})
\tm.Get("/news", News)
\tm.Group("/extra", func() {
\t\tm.Get("/kits", Kits)
\t}, extra...)
\treturn m
}`;
    expect(names(src)).toEqual([
      "GET /ping []",
      "GET /clubs [reqSeasonPermission]",
      "GET /clubs/{club} [reqSeasonPermission, loadClub, reqMember]",
      "PUT /clubs/{club} [reqSeasonPermission, loadClub, reqMember, reqCaptain]",
      "GET /clubs/shop/shirts [reqSeasonPermission, reqOpen]",
      "GET /clubs/table [reqSeasonPermission]",
      "GET /news []",
      "GET /extra/kits []",
    ]);
    const show = extractGoRoutes(src.split("\n")).find((r) => r.path === "/clubs/{club}")!;
    expect(show.auth).toMatchObject({ policies: ["reqSeasonPermission"], inherited: true });
  });

  it("a router handed on inside such a group takes the group's middleware along", () => {
    const facts: RouteFact[] = [];
    extractGoRoutes(`package main

func Setup(m chi.Router) {
\tm.Group("/players", func() {
\t\taddPlayers(m)
\t}, reqStaff())
\taddKits(m)
}`.split("\n"), facts);
    const guards = facts.filter((f) => f.kind === ROUTER_CALL).map((f) => (f.data as RouterCall)).map((c) => [c.callee, c.guards.map((g) => g.text)]);
    expect(guards).toEqual([["addPlayers", ["reqStaff()"]], ["addKits", []]]);
  });
});
