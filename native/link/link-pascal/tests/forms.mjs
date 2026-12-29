/** Forms and their units: handlers in the unit beside the form, in a form above it, in one of several of a name, and none. */
let line = 0;
const type = (name, methods, extends_ = null) => ({ name, kind: "class", extends: extends_, line: ++line, methods: methods.map((own) => ({ name: own, isExported: true, line: ++line })) });
const unit = (path, ...classes) => ({ path, language: "pascal", classes });
const form = (path, name, ...handlers) => ({ path, language: "dfm", ...(name === null ? {} : { classes: [type(name, ["OnlyInForm"])] }), facts: { interactiveElements: handlers.map((handler) => ({ element: "button", event: "click", handler, line: ++line })) } });
const ask = [["dispatch", ["dfm-ui.pascal"]]];

const files = [
  form("league/Match.dfm", "TMatchForm", "CloseClick", "SAVECLICK", "BaseClick", "TopClick", "Missing", "OnlyInForm", null, "", "a b", "1st", "OnÄClick", "Twice"),
  unit("app/Match.pas", type("TMatchForm", ["CloseClick", "Elsewhere"])), unit("league/other/Match.pas", type("TMatchForm", ["CloseClick"])), unit("LEAGUE/match.PAS", type("tmatchform", ["closeClick", "SaveClick", "Twice", "TWICE"], "TBaseForm"), type("TMatchForm", ["Twice"])),
  unit("league/Base.pas", type("TBaseForm", ["CloseClick", "BaseClick"], "TTOPFORM"), type("TOther", ["Missing"])), unit("league/Top.pp", type("TTopForm", ["TopClick"], "TBaseForm")),
  // Without a unit beside the form the nearest path counts, and the first of two that are as near.
  form("garage/cars/Car.lfm", "TCarForm", "Park", "Wash", "Sell", "Gone"), unit("garage/Other.pas", type("TCarForm", ["Park", "Wash"], null)), unit("garage/cars/b/Cars.pas", type("TCarForm", ["Park"], "TSellForm")), unit("garage/cars/a/Cars.pas", type("TCarForm", ["Park"], "TGoneForm")), unit("garage/Sell.pas", type("TSellForm", ["Sell"], "TLibraryForm")), unit("garage/Gone.pas", type("TGoneForm", ["Gone"])),
  form("garage/Nobody.fmx", "TNobody", "Park"), form("garage/Bare.dfm", null, "Park"), form("garage/Empty.dfm", "", "Park"), form("garage/Quiet.dfm", "TCarForm"),
  form("garage/Loop.dfm", "TLoop", "Park"), unit("garage/Loop.pas", type("TLoop", [], "TLoop")), form("garage/End.dfm", "TEnd", "Park"), unit("garage/End.dpr", type("TEnd", [], "")), unit("garage/End.pas", type("TEnd", [], "TCarForm")),
  form("garage/Straße.dfm", "TÄnderung", "Speichern", "SPEICHERN"), unit("garage/STRAßE.pas", type("tänderung", ["speichern"])), unit("garage/Straße.txt.pas", type("TÄnderung", ["Speichern"])),
  { ...unit("garage/Same.pas", type("TSame", ["Park", "Wash"])) }, form("garage/Same.dfm", "TSame", "Park", "park", "Wash"),
];
// Two events at one line that run one method are one link.
for (const element of files.at(-1).facts.interactiveElements) element.line = 7;

export const FORMS = [{ files, ask }, { files: files.filter(({ language }) => language === "dfm"), ask }];
