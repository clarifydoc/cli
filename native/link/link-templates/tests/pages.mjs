/** Views of Razor: actions of controllers by the verb of the request, handlers of pages, and targets that are paths or lead nowhere. */
let line = 0;
const method = (name, ...decorators) => ({ name, isExported: true, line: ++line, decorators });
const type = (name, ...methods) => ({ name, kind: "class", line: ++line, methods: methods.map((own) => (typeof own === "string" ? method(own) : own)) });
const code = (path, ...classes) => ({ path, language: "csharp", classes });
const link = (target, verb = "GET", handler = "go") => ({ element: "link", event: "click", handler, line: ++line, ...(target === null ? {} : { request: { method: verb, target } }) });
const view = (path, ...elements) => ({ path, language: "razor", facts: { interactiveElements: elements } });
const ask = [["dispatch", ["razor-target.razor"]]];

const files = [
  view(
    "web/Pages/Club/Edit.cshtml",
    ...["GET", "POST", "DELETE", "get", ""].flatMap((verb) => ["Club#Edit", "Club#Read", "Club#Send", "page:.", "page:/Club/Edit#Remove"].map((target) => link(target, verb, `${verb}:${target}`))),
    link("Club#Edit", "GET", null), link("Club#Edit", "GET", ""), link(null), link("/club/edit"), link("/page:."), link(""), link("Club"), link("Club#"), link("#Edit"), link("Club#Missing"), link("Nobody#Edit"), link("club#Edit"), link("ClubController#Edit"), link("Garage#Park#more"), link("Club#Edit"), link("Club#Edit"), link("Garage#constructor"), link("Garage#Park", "PATCH"), link("Garage#Park"),
    link("page:.#Remove", "POST"), link("page:"), link("page:/"), link("page:#Remove", "POST"), link("page://Club/Edit"), link("page:Edit"), link("page:/Edit"), link("page:Pages/Club/Edit"), link("page:/Garage"), link("page:/Missing"), link("page:/Club/Edit#Remove#more", "POST"), link("page:/Club/Edit#"), link("page:./Edit"),
  ),
  view("web/Pages/Garage.cshtml", link("page:."), link("page:.", "POST"), link("Garage#Park")), view("web/Pages/Odd.CSHTML", link("page:.")), view("web/Pages/Idle.cshtml"), view("web/Pages/Paths.cshtml", link("/club"), link(null)),
  code("web/Controllers/ClubController.cs", type("ClubController", method("Edit", "HttpGet"), method("Edit", "Route(\"x\")", "HttpPost(\"edit\")"), method("EditAsync", "HttpPut"), "Read", "ReadAsync", method("Send", "HttpPost"), method("SendAsync", "HttpDelete"), "Edits", "EditAsyncNow"), type("Club", method("Edit", "HttpPatch"), "Edit"), type("ClubControllers", "Edit"), type("MyClubController", "Edit")),
  code("other/ClubController.cs", type("ClubController", "Edit")), code("web/Controllers/GarageController.cs", type("GarageController", method("Park", "HttpPosted"), method("Park", " HttpPost"), method("Park", "HttpPost2"), "constructor"), type("ClubControllerController", "Edit")),
  code("web/Pages/Club/Edit.cshtml.cs", type("EditModel", "OnGet", "OnGetAsync", "OnPost", "OnPostRemove", "OnPostRemoveAsync", "OnGetRemove", "OnPut", "onGet"), type("Helper", "OnGet")), code("web/Pages/Garage.cshtml.cs", type("GarageModel", "OnGetAsync", "OnPostAsync")), code("web/Areas/Pages/Garage.cshtml.cs", type("GarageModel", "OnGet")), code("web/Pages/SmallGarage.cshtml.cs", type("SmallGarageModel", "OnGet")), code("web/Pages/Odd.CSHTML.cshtml.cs", type("OddModel", "OnGet")), code("web/Pages/Garage.cs", type("Garage", "OnGet")),
];

export const PAGES = [{ files, ask }, { files: files.filter(({ language }) => language === "csharp"), ask }];
