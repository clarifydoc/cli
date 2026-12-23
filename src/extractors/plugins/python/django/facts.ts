import type { Node } from "web-tree-sitter";
import type { RouteFact } from "../../../../types/analysis.js";
import { DJ_INSTALLED_APPS, DJ_MIGRATION_MODULES, installedAppsOf } from "./test-setup.js";
/** A Python string literal's content: `r"^api/"`, `'x'`, `"""doc"""` → what is between the quotes. */
function pyString(text: string): string {
  const m = /^[a-zA-Z]*("""|'''|"|')([\s\S]*)\1$/.exec(text);
  return m ? m[2]! : text;
}

/**
 * What one Python file says about Django / Django REST Framework routing.
 * None of it is a route on its own — a urlconf's paths are prefixes of what
 * the urlconfs including it say, a `router.register` expands into routes only
 * once its ViewSet's base classes (often in another file) are known — so the
 * file records facts and `django-urlconf` (resolver.ts) joins them.
 */
export const DJ_URLPATTERNS = "dj:urlpatterns";
export const DJ_ROOT_URLCONF = "dj:root-urlconf";
export const DRF_ROUTER = "drf:router";
/**
 * A router class whose constructor maps more verbs onto the list route
 * (`self.routes[0].mapping.update({"put": "bulk_update", …})`): every
 * viewset it registers also answers those verbs on its list path.
 */
export const DRF_ROUTER_CLASS = "drf:router-class";

export interface DrfRouterClassFact {
  /** Verb (upper case) → the viewset action it runs on the list path. */
  listActions: Record<string, string>;
}
export const DRF_REGISTER = "drf:register";
export const DJ_VIEW_CLASS = "dj:view-class";
/** `REST_FRAMEWORK = {"DEFAULT_PERMISSION_CLASSES": [...]}` in settings: what a DRF view states nothing of. */
export const DRF_SETTINGS = "drf:settings";
/** `app_name = "clubs"` in a urlconf: the namespace its route names sit in (`clubs:detail`). */
export const DJ_APP_NAME = "dj:app-name";
/**
 * `@register_model_view(Club, "edit", path="edit", detail=True)` on a view: the
 * view registers itself for a model in a project registry, and a urlconf's
 * `include(get_model_urls("league", "club"))` mounts every view registered for
 * that model (`detail` ones under the object's path, the rest under the list's).
 * The registration names no app; the model's own module does.
 */
export const DJ_MODEL_VIEW = "dj:model-view";

export interface DjModelViewFact {
  /** The model as written (`Club`, `models.Club`). */
  model: string;
  /** The view's name suffix (`edit` → route name `club_edit`); "" names the route after the model. */
  name: string;
  /** The URL segment under the mount; defaults to `name`. */
  path: string;
  detail: boolean;
  /** The view: a class or function name in this file. */
  view: string;
  viewKind: "class" | "func";
}

/** A view a urlconf entry names, as written. */
export type ViewRef =
  | { kind: "class"; name: string; actions?: Record<string, string> }
  | { kind: "func"; name: string };

export type IncludeTarget = (
  | { kind: "module"; spec: string }
  | { kind: "list"; entries: UrlEntry[] }
  | { kind: "var"; name: string }
  | { kind: "router"; name: string }
  /** `include(get_model_urls("league", "club", detail=False))`: the views registered for that model. */
  | { kind: "model-views"; app: string; model: string; detail: boolean }
  | { kind: "external" }
) & {
  /** `include(…, namespace="x")`, or the app name of `include(([…], "x"))`. */
  namespace?: string;
};

/** One urlconf entry. `route` is null when it is not a literal (`path(settings.BASE_PATH, …)`). */
export type UrlEntry =
  | { t: "view"; route: string | null; regex: boolean; line: number; view: ViewRef; name?: string }
  | { t: "include"; route: string | null; regex: boolean; line: number; target: IncludeTarget }
  | { t: "router"; name: string; line: number };

export interface DrfRouterFact {
  ctor: string;
  trailingSlash: boolean;
}

export interface DrfRegisterFact {
  prefix: string;
  viewset: string;
  /** `basename="userconfig"`: what the router names the routes after (else the queryset's model). */
  basename?: string;
}

export interface DrfSettingsFact {
  permissionClasses: string[];
}

/** Class attributes DRF reads at runtime, which the class extractor does not keep. */
export interface DjViewClassFact {
  lookupField?: string;
  lookupUrlKwarg?: string;
  httpMethodNames?: string[];
  permissionClasses?: string[];
  /** `serializer_class = ClubSerializer`: the class name, as written (dotted names keep their last part). */
  serializerClass?: string;
}

/**
 * A serializer-shaped class body: the fields it declares (`nickname = serializers.CharField(…)` —
 * an attribute given a `…Field(…)` or `…Serializer(…)`), its `Meta.fields` (`"__all__"` for all
 * the model's, also for `exclude`; absent when not a literal), and the functions its fields run on
 * their value (`validators=[no_reserved_name]`), as written. What `is_valid()` runs
 * (`DrfSerializerResolver`): `validate_<field>` for a declared field, and those validators.
 */
export const DRF_SERIALIZER_FIELDS = "drf:serializer-fields";
export interface DrfSerializerFieldsFact {
  /** `Meta.model = Club`, as written (a dotted name keeps its last part). */
  metaModel?: string;
  /** `size = serializers.SerializerMethodField()` → `{ field: "size", method: "get_size" }` (`method_name=` names another). */
  methodFields?: Array<{ field: string; method: string }>;
  /** `players = PlayerSerializer(many=True)` → `"PlayerSerializer"`: a field that is itself a serializer (its leaf class name). */
  nested?: string[];
  fields?: string[];
  metaFields?: string[] | "__all__";
  validators?: string[];
}

const MIGRATION_MODULES = /^[ \t]*MIGRATION_MODULES\s*=/m;

/** Facts read off the file's text before its tree: what no statement position decides. */
export function collectDjangoTextFacts(sourceText: string, facts: RouteFact[]): void {
  const m = MIGRATION_MODULES.exec(sourceText);
  if (m) facts.push({ kind: DJ_MIGRATION_MODULES, line: sourceText.slice(0, m.index).split("\n").length, data: {} });
  for (const { line, data } of installedAppsOf(sourceText)) facts.push({ kind: DJ_INSTALLED_APPS, line, data });
}

/** Cheap text gate: only files mentioning one of these get walked. */
export const DJANGO_GATE = /urlpatterns|\burls\s*=|register_model_view|routes\[0\]\.mapping|\.register\(|ROOT_URLCONF|lookup_field|lookup_url_kwarg|http_method_names|permission_classes|REST_FRAMEWORK|serializer_class|Serializer\b|validators\s*=/;

const URL_FUNCS = new Set(["path", "re_path", "url"]);

export function collectDjangoFacts(root: Node, facts: RouteFact[]): void {
  collectMixinModelViews(root, facts);
  for (const stmt of root.namedChildren) {
    if (stmt.type === "class_definition") {
      classFact(stmt, facts);
      continue;
    }
    if (stmt.type === "decorated_definition") {
      const def = stmt.childForFieldName("definition");
      if (def?.type === "class_definition") classFact(def, facts);
      const view = def?.childForFieldName("name")?.text;
      if (view && def) {
        const viewKind = def.type === "class_definition" ? "class" : "func";
        for (const d of stmt.namedChildren) {
          if (d.type !== "decorator") continue;
          const call = d.namedChild(0);
          const reg = call ? modelViewRegistration(call) : null;
          if (reg) facts.push({ kind: DJ_MODEL_VIEW, line: d.startPosition.row + 1, owner: view, data: { ...reg, view, viewKind } satisfies DjModelViewFact });
        }
      }
      continue;
    }
    if (stmt.type !== "expression_statement") continue;
    const expr = stmt.namedChild(0);
    if (!expr) continue;
    const line = expr.startPosition.row + 1;

    if (expr.type === "assignment" || expr.type === "augmented_assignment") {
      const left = expr.childForFieldName("left");
      const right = expr.childForFieldName("right");
      if (left?.type !== "identifier" || !right) continue;
      const name = left.text;
      if (name === "app_name" && right.type === "string") {
        facts.push({ kind: DJ_APP_NAME, line, data: { name: pyString(right.text) } });
        continue;
      }
      if (name === "REST_FRAMEWORK" && right.type === "dictionary") {
        const perms = dictList(right, "DEFAULT_PERMISSION_CLASSES");
        if (perms) facts.push({ kind: DRF_SETTINGS, line, data: { permissionClasses: perms } satisfies DrfSettingsFact });
        continue;
      }
      if (name === "ROOT_URLCONF" && right.type === "string") {
        facts.push({ kind: DJ_ROOT_URLCONF, line, data: { module: pyString(right.text) } });
        continue;
      }
      const router = routerCtor(right);
      if (router) {
        facts.push({ kind: DRF_ROUTER, line, owner: name, data: router });
        continue;
      }
      const entries = urlList(right);
      if (entries && (name === "urlpatterns" || entries.length > 0)) {
        facts.push({ kind: DJ_URLPATTERNS, line, owner: name, data: { entries } });
      }
      continue;
    }

    // `register_model_view(Club, "trace")(TraceView)`: the decorator applied by hand.
    if (expr.type === "call") {
      const inner = expr.childForFieldName("function");
      const reg = inner ? modelViewRegistration(inner) : null;
      const view = positional(expr)[0];
      if (reg && view && (view.type === "identifier" || view.type === "attribute")) {
        facts.push({ kind: DJ_MODEL_VIEW, line, owner: view.text, data: { ...reg, view: view.text, viewKind: "class" } satisfies DjModelViewFact });
        continue;
      }
    }

    // `router.register(r"tags", TagViewSet)` / `urlpatterns.append(path(…))`
    if (expr.type === "call") {
      const fn = expr.childForFieldName("function");
      if (fn?.type !== "attribute") continue;
      const obj = fn.childForFieldName("object");
      const method = fn.childForFieldName("attribute")?.text;
      const args = positional(expr);
      if (method === "register" && obj?.type === "identifier" && args[0]?.type === "string" && args[1]) {
        facts.push({
          kind: DRF_REGISTER,
          line,
          owner: obj.text,
          data: { prefix: pyString(args[0].text), viewset: args[1].text, ...registerBasename(expr) } satisfies DrfRegisterFact,
        });
      } else if ((method === "append" || method === "extend") && obj?.type === "identifier" && args[0]) {
        const entries = method === "append" ? [urlEntry(args[0])].filter((e): e is UrlEntry => !!e) : urlList(args[0]);
        if (entries?.length) facts.push({ kind: DJ_URLPATTERNS, line, owner: obj.text, data: { entries } });
      }
    }
  }
}

/**
 * `if issubclass(model, JournalingMixin): register_model_view(model, "journal")("app.views.JournalView")`
 * inside a loop over every registered model: the view is registered for each model
 * class built on that mixin — the fact's model is `@subclass:JournalingMixin`.
 */
function collectMixinModelViews(root: Node, facts: RouteFact[]): void {
  if (!/\bissubclass\s*\(/.test(root.text) || !root.text.includes("register_model_view")) return;
  for (const call of root.descendantsOfType("call")) {
    const inner = call?.childForFieldName("function");
    if (!call || inner?.type !== "call") continue;
    const reg = modelViewRegistration(inner);
    const view = positional(call)[0];
    if (!reg || !view || reg.model.includes(".")) continue;
    // The class's name: a dotted string (`"app.views.JournalView"`), or the class itself.
    const viewName = view.type === "string" ? pyString(view.text).split(".").pop()! : view.type === "identifier" || view.type === "attribute" ? view.text : null;
    if (!viewName || !/^[A-Z]\w*$/.test(viewName.split(".").pop()!)) continue;
    let mixin: string | null = null;
    for (let up: Node | null = call.parent; up && !mixin; up = up.parent) {
      if (up.type !== "if_statement") continue;
      const cond = up.childForFieldName("condition");
      const m = cond ? /^issubclass\(\s*(\w+)\s*,\s*([\w.]+)\s*\)$/.exec(cond.text.replace(/\s+/g, " ")) : null;
      if (m && m[1] === reg.model) mixin = m[2]!.split(".").pop()!;
    }
    if (!mixin) continue;
    facts.push({
      kind: DJ_MODEL_VIEW,
      line: call.startPosition.row + 1,
      owner: viewName,
      data: { ...reg, model: `@subclass:${mixin}`, view: viewName.split(".").pop()!, viewKind: "class" } satisfies DjModelViewFact,
    });
  }
}

/** `DefaultRouter()` / `SimpleRouter(trailing_slash=False)` / `LeagueRouter()` — any `*Router(...)` call. */
function routerCtor(node: Node): DrfRouterFact | null {
  if (node.type !== "call") return null;
  const fn = node.childForFieldName("function");
  const ctor = fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : fn?.text;
  if (!ctor || !/Router$/.test(ctor) || /APIRouter$/.test(ctor)) return null;
  const ts = keyword(node, "trailing_slash");
  return { ctor, trailingSlash: !(ts?.text === "False" || (ts?.type === "string" && pyString(ts.text) === "")) };
}

/** A urlconf list: `[path(…), …]`, `format_suffix_patterns([...])`, `router.urls`, a `+` of those. */
function urlList(node: Node): UrlEntry[] | null {
  if (node.type === "list" || node.type === "tuple") {
    const out: UrlEntry[] = [];
    let any = false;
    for (const el of node.namedChildren) {
      if (el.type === "list_splat") {
        const inner = el.namedChild(0);
        const router = inner ? routerUrls(inner) : null;
        if (router) {
          out.push({ t: "router", name: router, line: el.startPosition.row + 1 });
          any = true;
        }
        continue;
      }
      const e = urlEntry(el);
      if (e) {
        out.push(e);
        any = true;
      }
    }
    return any || node.namedChildren.length === 0 ? out : null;
  }
  if (node.type === "binary_operator") {
    const left = urlList(node.childForFieldName("left")!);
    const right = urlList(node.childForFieldName("right")!);
    return left || right ? [...(left ?? []), ...(right ?? [])] : null;
  }
  const router = routerUrls(node);
  if (router) return [{ t: "router", name: router, line: node.startPosition.row + 1 }];
  if (node.type === "call") {
    const fn = node.childForFieldName("function");
    if (fn?.text === "format_suffix_patterns" || fn?.text?.endsWith(".format_suffix_patterns")) {
      const arg = positional(node)[0];
      return arg ? urlList(arg) : null;
    }
  }
  return null;
}

/** `router.urls` → "router". */
function routerUrls(node: Node): string | null {
  if (node.type !== "attribute" || node.childForFieldName("attribute")?.text !== "urls") return null;
  const obj = node.childForFieldName("object");
  return obj?.type === "identifier" ? obj.text : null;
}

/** `path("x/", view)` / `re_path(r"^x/", include(...))` / `url(...)`. */
function urlEntry(node: Node): UrlEntry | null {
  if (node.type !== "call") return null;
  const fn = node.childForFieldName("function");
  const name = fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : fn?.text;
  if (!name || !URL_FUNCS.has(name)) return null;
  const args = positional(node);
  const routeNode = args[0];
  const viewNode = args[1] ?? keyword(node, "view");
  if (!routeNode || !viewNode) return null;
  const route = routeNode.type === "string" ? pyString(routeNode.text) : null;
  const regex = name !== "path";
  const line = node.startPosition.row + 1;

  const include = includeTarget(viewNode);
  if (include) return { t: "include", route, regex, line, target: include };
  // `path("api/", router.urls)` is an include of the router; `admin.site.urls` one we cannot see.
  if (viewNode.type === "attribute" && viewNode.childForFieldName("attribute")?.text === "urls") {
    const router = routerUrls(viewNode);
    return { t: "include", route, regex, line, target: router ? { kind: "router", name: router } : { kind: "external" } };
  }
  const view = viewRef(viewNode);
  const named = keyword(node, "name");
  const routeName = named?.type === "string" ? pyString(named.text) : null;
  return view ? { t: "view", route, regex, line, view, ...(routeName ? { name: routeName } : {}) } : null;
}

/** `register_model_view(Club, "edit", path="x", detail=False)` → its literal arguments; null when the model or a value is not literal. */
function modelViewRegistration(call: Node): Omit<DjModelViewFact, "view" | "viewKind"> | null {
  if (call.type !== "call") return null;
  const fn = call.childForFieldName("function");
  const callee = fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : fn?.text;
  if (callee !== "register_model_view") return null;
  const args = positional(call);
  const model = args[0];
  if (!model || (model.type !== "identifier" && model.type !== "attribute")) return null;
  const arg = (i: number, kw: string): Node | null => keyword(call, kw) ?? args[i] ?? null;
  const nameNode = arg(1, "name");
  if (nameNode && nameNode.type !== "string") return null;
  const name = nameNode ? pyString(nameNode.text) : "";
  const pathNode = arg(2, "path");
  if (pathNode && pathNode.type !== "string" && pathNode.type !== "none") return null;
  const path = pathNode?.type === "string" ? pyString(pathNode.text) : name;
  const detailNode = arg(3, "detail");
  if (detailNode && detailNode.type !== "true" && detailNode.type !== "false") return null;
  return { model: model.text, name, path, detail: detailNode?.type !== "false" };
}

/** `get_model_urls("league", "club", detail=False)` → the model-view mount it asks for. */
function modelViewsMount(node: Node): Extract<IncludeTarget, { kind: "model-views" }> | null {
  if (node.type !== "call") return null;
  const fn = node.childForFieldName("function");
  const callee = fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : fn?.text;
  if (callee !== "get_model_urls") return null;
  const args = positional(node);
  const app = keyword(node, "app_label") ?? args[0];
  const model = keyword(node, "model_name") ?? args[1];
  const detail = keyword(node, "detail") ?? args[2];
  if (app?.type !== "string" || model?.type !== "string") return null;
  if (detail && detail.type !== "true" && detail.type !== "false") return null;
  return { kind: "model-views", app: pyString(app.text), model: pyString(model.text).toLowerCase(), detail: detail?.type !== "false" };
}

function includeTarget(node: Node): IncludeTarget | null {
  if (node.type !== "call") return null;
  const fn = node.childForFieldName("function");
  if (fn?.text !== "include" && !fn?.text?.endsWith(".include")) return null;
  let arg = positional(node)[0];
  const nsArg = keyword(node, "namespace");
  let namespace = nsArg?.type === "string" ? pyString(nsArg.text) : undefined;
  // `include(([...], "app_name"), namespace=…)` — the patterns are the tuple's first item.
  if (arg?.type === "tuple") {
    const app = arg.namedChildren[1];
    if (!namespace && app?.type === "string") namespace = pyString(app.text);
    arg = arg.namedChildren[0];
  }
  const ns = namespace ? { namespace } : {};
  if (!arg) return { kind: "external" };
  if (arg.type === "string") return { kind: "module", spec: pyString(arg.text), ...ns };
  if (arg.type === "list") return { kind: "list", entries: urlList(arg) ?? [], ...ns };
  const router = routerUrls(arg);
  if (router) return { kind: "router", name: router, ...ns };
  if (arg.type === "identifier") return { kind: "var", name: arg.text, ...ns };
  const views = modelViewsMount(arg);
  if (views) return { ...views, ...ns };
  return { kind: "external" };
}

/** `ListView.as_view()`, `TagViewSet.as_view({"get": "list"})`, `views.login`. */
function viewRef(node: Node): ViewRef | null {
  if (node.type === "call") {
    const fn = node.childForFieldName("function");
    // `StatusConsumer.as_asgi()`: a Channels consumer, mounted like a class-based view.
    if (fn?.type === "attribute" && /^as_(?:view|asgi)$/.test(fn.childForFieldName("attribute")?.text ?? "")) {
      const cls = fn.childForFieldName("object")?.text;
      if (!cls) return null;
      const mapping = positional(node)[0];
      if (mapping?.type === "dictionary") {
        const actions: Record<string, string> = {};
        for (const pair of mapping.namedChildren) {
          if (pair.type !== "pair") continue;
          const k = pair.childForFieldName("key");
          const v = pair.childForFieldName("value");
          if (k?.type === "string" && v?.type === "string") actions[pyString(k.text).toLowerCase()] = pyString(v.text);
        }
        return { kind: "class", name: cls, actions };
      }
      return { kind: "class", name: cls };
    }
    // A decorated view wrapped at the call site (`csrf_exempt(views.hook)`): the view is the argument.
    const inner = positional(node)[0];
    return inner && (inner.type === "identifier" || inner.type === "attribute") ? { kind: "func", name: inner.text } : null;
  }
  if (node.type === "identifier" || node.type === "attribute") return { kind: "func", name: node.text };
  return null;
}

function classFact(cls: Node, facts: RouteFact[]): void {
  const name = cls.childForFieldName("name")?.text;
  const body = cls.childForFieldName("body");
  if (!name || !body) return;
  const data: DjViewClassFact = {};
  const validators = new Set<string>();
  const fields = new Set<string>();
  const methodFields: Array<{ field: string; method: string }> = [];
  const nested = new Set<string>();
  let metaFields: DrfSerializerFieldsFact["metaFields"];
  let metaModel: string | undefined;
  for (const stmt of body.namedChildren) {
    if (stmt.type === "class_definition" && stmt.childForFieldName("name")?.text === "Meta") {
      metaFields = metaFieldsOf(stmt) ?? metaFields;
      metaModel = metaModelOf(stmt) ?? metaModel;
      continue;
    }
    const expr = stmt.type === "expression_statement" ? stmt.namedChild(0) : null;
    if (expr?.type !== "assignment") continue;
    const left = expr.childForFieldName("left")?.text;
    const right = expr.childForFieldName("right");
    if (!right) continue;
    if (left === "lookup_field" && right.type === "string") data.lookupField = pyString(right.text);
    else if (left === "lookup_url_kwarg" && right.type === "string") data.lookupUrlKwarg = pyString(right.text);
    else if (left === "http_method_names" && (right.type === "list" || right.type === "tuple")) {
      data.httpMethodNames = right.namedChildren.filter((c) => c.type === "string").map((c) => pyString(c.text).toLowerCase());
    } else if (left === "permission_classes" && (right.type === "list" || right.type === "tuple")) {
      data.permissionClasses = right.namedChildren.map((c) => c.text);
    } else if (left === "serializer_class" && (right.type === "identifier" || right.type === "attribute")) {
      data.serializerClass = right.text.split(".").pop()!;
    } else if (right.type === "call") {
      const callee = right.childForFieldName("function")?.text ?? "";
      if (left && /^[A-Za-z_]\w*$/.test(left) && /(?:Field|Serializer)$/.test(callee)) fields.add(left);
      if (left && /^[A-Za-z_]\w*$/.test(left) && /(?:^|\.)[A-Z]\w*Serializer$/.test(callee) && !/(?:^|\.)(?:SerializerMethodField|ListSerializer)$/.test(callee)) nested.add(callee.split(".").pop()!);
      if (left && /^[A-Za-z_]\w*$/.test(left) && /(?:^|\.)SerializerMethodField$/.test(callee)) {
        const named = keyword(right, "method_name") ?? positional(right)[0];
        methodFields.push({ field: left, method: named?.type === "string" ? pyString(named.text) : `get_${left}` });
      }
      for (const arg of right.childForFieldName("arguments")?.namedChildren ?? []) {
        const list = arg.type === "keyword_argument" && arg.childForFieldName("name")?.text === "validators" ? arg.childForFieldName("value") : null;
        if (list?.type !== "list" && list?.type !== "tuple") continue;
        for (const v of list.namedChildren) if (v.type === "identifier" || v.type === "attribute") validators.add(v.text);
      }
    }
  }
  if (Object.keys(data).length > 0) {
    facts.push({ kind: DJ_VIEW_CLASS, line: cls.startPosition.row + 1, owner: name, data });
  }
  if (validators.size > 0 || fields.size > 0 || metaFields || metaModel || nested.size > 0) {
    const data: DrfSerializerFieldsFact = {
      ...(metaModel ? { metaModel } : {}),
      ...(methodFields.length > 0 ? { methodFields } : {}),
      ...(nested.size > 0 ? { nested: [...nested] } : {}),
      ...(fields.size > 0 ? { fields: [...fields] } : {}),
      ...(metaFields ? { metaFields } : {}),
      ...(validators.size > 0 ? { validators: [...validators] } : {}),
    };
    facts.push({ kind: DRF_SERIALIZER_FIELDS, line: cls.startPosition.row + 1, owner: name, data });
  }
  // `self.routes[0].mapping.update({"put": "bulk_update", …})` in a router's methods.
  const mapping = /\bself\.routes\[0\]\.mapping\.update\(\s*\{([^}]*)\}/.exec(body.text);
  if (mapping) {
    const listActions: Record<string, string> = {};
    for (const m of mapping[1]!.matchAll(/["'](get|post|put|patch|delete)["']\s*:\s*["'](\w+)["']/gi)) listActions[m[1]!.toUpperCase()] = m[2]!;
    if (Object.keys(listActions).length > 0) facts.push({ kind: DRF_ROUTER_CLASS, line: cls.startPosition.row + 1, owner: name, data: { listActions } satisfies DrfRouterClassFact });
  }
}

/** `class Meta: model = Club` / `model = league.models.Club` → `Club`. */
function metaModelOf(meta: Node): string | null {
  for (const stmt of meta.childForFieldName("body")?.namedChildren ?? []) {
    const expr = stmt.type === "expression_statement" ? stmt.namedChild(0) : null;
    if (expr?.type !== "assignment" || expr.childForFieldName("left")?.text !== "model") continue;
    const right = expr.childForFieldName("right");
    if (right?.type === "identifier" || right?.type === "attribute") return right.text.split(".").pop()!;
  }
  return null;
}

/** `class Meta: fields = ["name", "nickname"]` → those names; `"__all__"` / `exclude = …` → every field; else null. */
function metaFieldsOf(meta: Node): DrfSerializerFieldsFact["metaFields"] | null {
  for (const stmt of meta.childForFieldName("body")?.namedChildren ?? []) {
    const expr = stmt.type === "expression_statement" ? stmt.namedChild(0) : null;
    if (expr?.type !== "assignment") continue;
    const left = expr.childForFieldName("left")?.text;
    const right = expr.childForFieldName("right");
    if (!right) continue;
    if (left === "exclude") return "__all__";
    if (left !== "fields") continue;
    if (right.type === "string") return pyString(right.text) === "__all__" ? "__all__" : null;
    if (right.type !== "list" && right.type !== "tuple") return null;
    const names = right.namedChildren.filter((c) => c.type === "string").map((c) => pyString(c.text));
    return names.length === right.namedChildren.length ? names : null;
  }
  return null;
}

/** A dictionary's list of dotted class paths under `key`, as class names (`rest_framework.permissions.IsAuthenticated` → `IsAuthenticated`). */
function dictList(dict: Node, key: string): string[] | null {
  for (const pair of dict.namedChildren) {
    if (pair.type !== "pair") continue;
    const k = pair.childForFieldName("key");
    const v = pair.childForFieldName("value");
    if (k?.type !== "string" || pyString(k.text) !== key || !v || (v.type !== "list" && v.type !== "tuple")) continue;
    return v.namedChildren.filter((c) => c.type === "string").map((c) => pyString(c.text).split(".").pop()!);
  }
  return null;
}

function positional(call: Node): Node[] {
  return (call.childForFieldName("arguments")?.namedChildren ?? []).filter(
    (a) => a.type !== "keyword_argument" && a.type !== "comment",
  );
}

function keyword(call: Node, name: string): Node | null {
  for (const a of call.childForFieldName("arguments")?.namedChildren ?? []) {
    if (a.type === "keyword_argument" && a.childForFieldName("name")?.text === name) return a.childForFieldName("value");
  }
  return null;
}

/** `router.register("config", ConfigViewSet, basename="userconfig")` → its `basename`, when a literal. */
function registerBasename(call: Node): { basename?: string } {
  const args = call.childForFieldName("arguments")?.namedChildren ?? [];
  const kw = args.find((a) => a.type === "keyword_argument" && a.childForFieldName("name")?.text === "basename");
  const value = kw?.childForFieldName("value");
  const third = args.filter((a) => a.type !== "keyword_argument" && a.type !== "comment")[2];
  const v = value ?? third;
  return v?.type === "string" ? { basename: pyString(v.text) } : {};
}
