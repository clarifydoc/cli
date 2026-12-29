/** Elements of windows and components whose handler is in another file: code-behind, view models, parts of a class, and names that nothing there has. */
let line = 0;
const method = (name, decorators = []) => ({ name, isExported: true, line: ++line, decorators });
const type = (name, methods, fields = {}) => ({ name, kind: "class", methods: methods.map((own) => (typeof own === "string" ? method(own) : own)), ...fields });
const element = (handler, event = "click", fields = {}) => ({ element: "button", event, handler, line: ++line, ...fields });
const property = (name, commandHandler) => ({ name, type: "ICommand", visibility: "public", isStatic: false, isReadonly: true, ...(commandHandler === undefined ? {} : { commandHandler }) });
const screen = (name, viewModel) => ({ name, formType: "Window", caption: null, dimensions: null, components: [], filePath: "x.axaml", routePath: null, navigatesTo: [], ...(viewModel === undefined ? {} : { viewModel }) });
const relay = (name, decorator = "[RelayCommand]") => method(name, [decorator]);
const file = (path, language, elements, fields = {}) => ({ path, language, facts: { interactiveElements: elements, ...fields.facts }, ...(fields.classes ? { classes: fields.classes } : {}), ...(fields.functions ? { functions: fields.functions } : {}) });

const commands = ["GoalCommand", "KeepCommand", "SaveCommand", "SellCommand", "BuyCommand", "OnlyCommand", "PlainCommand", "OddCommand", "BadCommand", "EmptyCommand", "TwiceCommand", "Command", "1Command", "Goal", "OnePlaceCommand"];
const MODEL = type("ClubModel", [
  "GoalCommand", relay("Goal"), "Keep", relay("SaveAsync"), relay("OnSell", "RelayCommand(CanExecute = x)"), relay("OnBuyAsync", " [ RelayCommand"), relay("Only", "[RelayCommands]"), "Plain", "Odd", relay("Odd"), relay("Bad"), relay("Empty"), relay("OnePlace"), relay("Oneplace"), relay("Command"),
], { properties: [property("KeepCommand", "Keep"), property("OddCommand", "Nowhere"), property("BadCommand", "not a name"), property("EmptyCommand", ""), property("TwiceCommand"), property("TwiceCommand", "Keep")] });

const files = [
  file("app/one/Garage.axaml", "xaml", [element("Copy_Click"), element("Missing"), element(null), element(""), element("a b"), element("1st"), element("Both"), element("Later"), element("GoalCommand", "command"), element("Own")], { classes: [type("Garage", ["Own"])] }),
  file("app/one/Garage.axaml.cs", "csharp", [], { classes: [type("Garage", ["Copy_Click", "Both", "Both"])] }),
  file("app/two/Garage.axaml.cs", "csharp", [], { classes: [type("Garage", ["Copy_Click", "Both", "Later"])] }),
  file("app/two/Garage.XAML", "xaml", [element("Copy_Click"), element("Both")]),
  file("app/two/Named.xaml", "xaml", [element("Copy_Click"), element("Open"), element("Open", "click", { line: 1 }), element("Open", "command", { line: 1 }), element("GoalCommand", "click")], { facts: { screens: [screen("Main", "ClubModel"), screen("Garage")] } }),
  file("app/two/Main.xaml.vb", "vb", [], { classes: [type("Main", ["Open"])] }),
  file("app/Club.xaml", "xaml", commands.map((name) => element(name, "command")), { facts: { screens: [screen("Club", "ClubModel")] } }),
  file("app/Plain.xaml", "xaml", [element("GoalCommand", "command")], { facts: { screens: [screen("Plain", "")] } }), file("app/NoModel.xaml", "xaml", [element("GoalCommand", "command")], { facts: { screens: [screen("Nobody", "Missing")] } }),
  file("app/models/ClubModel.cs", "csharp", [], { classes: [MODEL] }),
  file("app/ClubModel.cs", "csharp", [], { classes: [type("ClubModel", [relay("Save"), "SellCommand", "Keep"], { properties: [property("PlainCommand", "Keep")] })] }),
  // A component with a part beside it, one with a class elsewhere, one that has all itself.
  file("web/Match.razor", "blazor", [element("Save"), element("Mine"), element("Elsewhere"), element(null), element("Gone")], { functions: [method("Mine")], classes: [type("Match", ["Gone"])] }),
  file("web/Match.razor.cs", "csharp", [], { classes: [type("Match", ["Save", "Mine"])] }), file("web/other/Match.cs", "csharp", [], { classes: [type("Match", ["Save", "Elsewhere"])] }),
  file("web/Player.RAZOR", "blazor", [element("Kick"), element("Kick")]), file("web/a/Player.cs", "csharp", [], { classes: [type("Player", ["Kick"])] }), file("web/Player.cs", "csharp", [], { classes: [type("Player", ["Kick"]), type("Player", ["Kick"])] }), file("web/Nobody.razor", "blazor", [element("Kick")]),
  // Parts of a class.
  file("win/Main.Designer.cs", "csharp", [element("Open_Click"), element("Own_Click"), element("Second_Click"), element("Nested"), element(null), element("Open_Click", "click", { line: 1 }), element("Open_Click", "click", { line: 1 })], { classes: [type("FrmMain", ["InitializeComponent", "Own_Click"]), type("Inner", ["Nested"])] }),
  file("win/Main.cs", "csharp", [element("Own_Click"), element("Lost")], { classes: [type("FrmMain", ["Open_Click", "Nested"]), type("Inner", ["Second_Click"])] }), file("win/Main.Second.vb", "vb", [], { classes: [type("FrmMain", ["Second_Click"])] }),
  file("win/Alone.cs", "csharp", [element("Open_Click")], { classes: [type("Alone", [])] }), file("win/Script.cs", "csharp", [element("Open_Click")]),
];

const ask = [["dispatch", ["dotnet-ui.csharp"]]];
export const WINDOWS = [{ files, ask }, { files: files.filter(({ language }) => language === "xaml" || language === "blazor"), ask }];
