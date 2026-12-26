import { describe, it, expect } from "vitest";
import { readTemplate } from "./index.js";
import { scanLinks } from "../../../core/scan-testkit.js";
import type { FileAnalysis } from "../../../types/analysis.js";

const analysis = (filePath: string, language: string): FileAnalysis =>
  ({ filePath, language, functions: [], classes: [], dataSources: [], imports: [], interactiveElements: [], subComponents: [], screens: [] } as unknown as FileAnalysis);

describe("server templates", () => {
  it("reads a Handlebars admin page: partials, a form posting a literal path materialized as an api-call", () => {
    const a = analysis("src/static/templates/admin/login.hbs", "handlebars");
    readTemplate(a, `<title>Garage Admin</title>
{{> header}}
<form class="form-inline" method="post" action="{{urlpath}}/admin">
  <input type="password" name="token">
  <button type="submit">Enter</button>
</form>`, "handlebars");
    expect(a.subComponents.map((s) => s.name)).toEqual(["header"]);
    expect(a.interactiveElements.find((e) => e.element === "form")).toMatchObject({ handler: "post_admin", request: { method: "POST", target: "/admin" } });
    expect(a.dataSources).toEqual([{ kind: "api-call", name: "POST /admin", target: "/admin", calls: [], line: 3 }]);
    expect(a.functions.map((f) => [f.name, f.line, f.endLine])).toEqual([["post_admin", 3, 3]]);
    expect(a.screens[0]).toMatchObject({ formType: "HandlebarsTemplate", caption: "Garage Admin" });
  });

  it("reads a FreeMarker login page: includes, its controls, and a form posting to a model-supplied URL as no app path", () => {
    const a = analysis("themes/league/login/kickoff-login.ftl", "freemarker");
    readTemplate(a, `<#import "template.ftl" as layout>
<#include "header.ftl">
<@layout.registrationLayout displayInfo=true; section>
  <#if section = "form">
    <form id="kickoff-login" action="\${url.loginAction}" method="post">
      <input type="text" name="username" value="\${(login.username!'')}">
      <button type="submit" name="login">\${msg("doLogIn")}</button>
    </form>
    <a href="/clubs/register">Register a club</a>
  </#if>
</@layout.registrationLayout>`, "freemarker");
    expect(a.subComponents.map((s) => s.name)).toEqual(["template", "header"]);
    expect(a.interactiveElements.map((e) => `${e.element} ${e.request?.target ?? "-"}`)).toEqual(expect.arrayContaining(["link /clubs/register"]));
    expect(a.interactiveElements.some((e) => e.request?.target.includes("loginAction"))).toBe(false);
    expect(a.screens[0]).toMatchObject({ formType: "FreeMarkerTemplate" });
  });

  it("reads a Thymeleaf view: th:href / th:action paths, th:replace fragments; a fragment is no screen (real-repo FP)", () => {
    const a = analysis("src/main/resources/templates/clubs/clubDetails.html", "html");
    readTemplate(a, `<html xmlns:th="https://www.thymeleaf.org" th:replace="~{fragments/layout :: layout (~{::body},'clubs')}">
<body>
  <h1>Club Information</h1>
  <td th:text="\${club.name}">[[\${club.city}]]</td>
  <a th:href="@{/clubs/{clubId}/edit(clubId=\${club.id})}" class="btn">Edit Club</a>
  <form th:object="\${player}" th:action="@{/clubs/{clubId}/players/new(clubId=\${club.id})}" method="post">
    <input th:replace="~{fragments/inputField :: input ('Name', 'name', 'text')}" />
    <button type="submit">Add Player</button>
  </form>
</body>
</html>`, "thymeleaf");
    expect(a.subComponents.map((s) => s.importSource)).toEqual(["fragments/layout", "fragments/inputField"]);
    expect(a.interactiveElements.filter((e) => e.request).map((e) => `${e.request!.method} ${e.request!.target}`)).toEqual([
      "GET /clubs/{clubId}/edit",
      "POST /clubs/{clubId}/players/new",
    ]);
    expect(a.screens[0]).toMatchObject({ formType: "ThymeleafTemplate", caption: "Club Information", routePath: null });

    const fragment = analysis("src/main/resources/templates/fragments/layout.html", "html");
    readTemplate(fragment, `<html th:fragment="layout (template, menu)"><body><a th:href="@{/clubs/find}">Find clubs</a></body></html>`, "thymeleaf");
    expect(fragment.screens).toEqual([]);
  });

  it("reads a Django template: {% url %} targets on forms, links and htmx, {% include %} partials", () => {
    const a = analysis("clubs/templates/clubs/detail.html", "html");
    readTemplate(a, `{% extends "base.html" %}
{% include "clubs/_header.html" %}
<form method="post" action="{% url 'clubs:edit' club.pk %}">{% csrf_token %}<button type="submit">Save</button></form>
<a href="{% url 'clubs:list' %}?page=2">All clubs</a>
<a href="{% url 'clubs:table' %}{% querystring sort='points' %}">Table</a>
<button hx-delete="{% url 'clubs:delete' club.pk %}">Delete</button>`, "django");
    expect(a.subComponents.map((s) => s.name)).toEqual(["_header"]);
    expect(a.interactiveElements.filter((e) => e.request).map((e) => `${e.handler} ${e.request!.method} ${e.request!.target}`)).toEqual([
      "post_clubs_edit POST route:clubs:edit",
      "clubs_list GET route:clubs:list",
      "clubs_table GET route:clubs:table",
      "delete_clubs_delete DELETE route:clubs:delete",
    ]);
    expect(a.dataSources).toEqual([]);
  });

  it("reads a Go html/template page: {{template}} partials, a form and links under {{AppSubUrl}}", () => {
    const a = analysis("templates/club/settings/profile.tmpl", "gotemplate");
    readTemplate(a, `{{template "base/head" .}}
<div class="club settings">
	{{template "club/settings/navbar" .}}
	<form class="ui form" action="{{AppSubUrl}}/club/settings" method="post">
		{{.CsrfTokenHtml}}
		<input name="name" value="{{.Club.Name}}">
		<button class="ui primary button">{{ctx.Locale.Tr "save"}}</button>
	</form>
	<a href="{{AppSubUrl}}/club/settings/players">Players</a>
	<a href="{{.Club.HomeLink}}/edit">Edit</a>
</div>
{{template "base/footer" .}}`, "gotemplate");
    expect(a.subComponents.map((s) => s.name)).toEqual(["head", "navbar", "footer"]);
    // A link relative to another page's own URL (`{{.Club.HomeLink}}/edit`) is no app path.
    expect(a.dataSources.map((d) => d.name).sort()).toEqual(["GET /club/settings/players", "POST /club/settings"]);
    expect(a.screens[0]).toMatchObject({ formType: "GoTemplate" });
  });

  it("keeps mail templates and partials off the screen list", () => {
    const mail = analysis("src/static/templates/email/welcome.html.hbs", "handlebars");
    readTemplate(mail, `<a href="{{url}}/#/login">Log in</a> <a href="{{url}}/identity/accounts/verify?t={{token}}">Verify</a>`, "handlebars");
    expect(mail.screens).toEqual([]);
    // A fragment route is the client app's, not a server request; a real path stays.
    expect(mail.interactiveElements.map((e) => e.request?.target)).toEqual(["/identity/accounts/verify"]);
    const liquid = analysis("app/views/mailers/x/_footer.liquid", "liquid");
    readTemplate(liquid, `{% render 'logo' %}`, "liquid");
    expect(liquid.subComponents.map((s) => s.name)).toEqual(["logo"]);
  });

  it("names Razor tag-helper targets and joins them to the controller action by verb", async () => {
    const view = analysis("League.Web/Views/Account/Login.cshtml", "razor");
    const page = `@model LoginViewModel
<partial name="_KitErrors" />
<form asp-route-returnUrl="@Model.ReturnUrl" method="post">
</form>
<form asp-action="Login" method="post"></form>
<a asp-controller="Home" asp-action="Index">Home</a>`;
    readTemplate(view, page, "razor");
    expect(view.interactiveElements.map((e) => [e.handler, e.request?.target])).toEqual([["post_Account_Login", "Account#Login"], ["Home_Index", "Home#Index"]]);
    expect(view.screens[0]).toMatchObject({ name: "Account#Login", formType: "RazorView" });
    const links = await scanLinks({
      "League.Web/Views/Account/Login.cshtml": page,
      "League.Web/Controllers/AccountController.cs": `public class AccountController : Controller
{
    [HttpGet]
    public IActionResult Login(string returnUrl) { return View(); }

    [HttpPost]
    [ValidateAntiForgeryToken]
    public IActionResult Login(LoginViewModel model) { return View(model); }
}
`,
      "League.Web/Pages/Kits.cshtml": `@page
<form asp-page="/Kits" asp-page-handler="Wash" method="post"></form>
<a asp-page="/Index">Home</a>
`,
      "League.Web/Pages/Kits.cshtml.cs": `public class KitsModel : PageModel
{
    public void OnGet() { }

    public IActionResult OnPostWash() { return Page(); }
}
`,
      "League.Web/Pages/Index.cshtml.cs": `public class IndexModel : PageModel
{
    public void OnGet() { }
}
`,
    }, "dispatch:razor-target");
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}:${l.targetLine}`)).toEqual([
      "post_page_Kits_Wash -> KitsModel.OnPostWash:5",
      "page_Index -> IndexModel.OnGet:3",
      "post_Account_Login -> AccountController.Login(LoginViewModel):6",
    ]);
  });
});

describe("URLs a page script reads off an element", () => {
  it("reads a data-*url attribute holding an app path or a route name as the element's request, its verb from data-method", () => {
    const a = analysis("templates/club/view.tmpl", "gotemplate");
    readTemplate(a, `<div>
<button class="link-action" data-url="{{AppSubUrl}}/clubs/transfer">Transfer</button>
<button class="ui button" data-update-url="{{AppSubUrl}}/clubs/rename" data-method="put">Rename</button>
<a class="item" data-url="{{.Link}}/edit">Edit</a>
</div>`, "gotemplate");
    expect(a.interactiveElements.filter((e) => e.request).map((e) => e.request)).toEqual([
      { method: "", target: "/clubs/transfer", attribute: "data-url" },
      { method: "PUT", target: "/clubs/rename", attribute: "data-update-url" },
    ]);
    expect(a.dataSources.map((d) => `${d.name} ${d.urlAttribute}`)).toEqual(["/clubs/transfer data-url", "PUT /clubs/rename data-update-url"]);
    const d = analysis("league/templates/home.html", "html");
    readTemplate(d, `<button id="save" data-url="{% url 'league-api:dashboard' %}">Save</button>`, "django");
    expect(d.interactiveElements.find((e) => e.request)?.request).toEqual({ method: "", target: "route:league-api:dashboard", attribute: "data-url" });
  });

  it("reads an EJS view: includes, scriptlets blanked, a form and links with output tags in their attributes", () => {
    const a = analysis("views/clubs/list.ejs", "ejs");
    readTemplate(a, `<title>Clubs</title>
<%- include('partials/header') %>
<% clubs.forEach(function (club) { %>
  <a href="/clubs/<%= club.id %>">View <%= club.name %></a>
<% }) %>
<form method="post" action="<%= basePath %>/clubs">
  <input name="name">
  <button type="submit">Add</button>
</form>
<%- include("partials/footer", { year: 2026 }) %>`, "ejs");
    expect(a.subComponents.map((s) => [s.name, s.importSource])).toEqual([["header", "partials/header"], ["footer", "partials/footer"]]);
    expect(a.interactiveElements.filter((e) => e.request).map((e) => `${e.element} ${e.request?.method} ${e.request?.target}`)).toEqual(["link GET /clubs/:param", "form POST /clubs"]);
    expect(a.dataSources.map((d) => d.name)).toEqual(["GET /clubs/:param", "POST /clubs"]);
    expect(a.screens[0]).toMatchObject({ formType: "EjsTemplate", caption: "Clubs" });
  });
});
