import type {
  FileAnalysis,
  SubComponentInfo,
  ExportInfo,
  PropertyInfo,
  ClassInfo,
  InteractiveElementInfo,
  ScreenComponentCategory,
  ScreenComponentInfo,
  ScreenConstraints,
  ScreenInfo,
} from "../types/analysis.js";
import { createEmptyAnalysis } from "../types/analysis.js";
import { binaryDfmToText, isBinaryDfm } from "./dfm-binary.js";
import { asDoubleQuotedLiteral, extractSqlStringDataSources } from "../extractors/plugins/shared/sql-string-sources.js";
import { extractDfmEntities } from "../extractors/plugins/pascal/dfm-entities.js";
import { wholeText } from "../core/cut-text.js";
import { ownValue } from "../extractors/shared/own-value.js";

/** Map Delphi VCL/FMX component types to interactive element categories */
const DFM_ELEMENT_MAP: Record<string, InteractiveElementInfo["element"]> = {
  tbutton: "button",
  tbitbtn: "button",
  tspeedbutton: "button",
  tcornerbutton: "button",
  tedit: "input",
  tlabelededit: "input",
  tmaskedit: "input",
  tnumberbox: "input",
  tspinedit: "input",
  tcombobox: "select",
  tcomboboxex: "select",
  tcolorbox: "select",
  tmemo: "textarea",
  trichedit: "textarea",
};

function resolveDfmElementType(
  componentType: string,
  isRoot: boolean,
): InteractiveElementInfo["element"] {
  if (isRoot) return "form";
  return ownValue(DFM_ELEMENT_MAP, componentType.toLowerCase()) ?? "custom";
}

/** Map Delphi VCL/FMX component types to screen component categories */
const DFM_CATEGORY_MAP: Record<string, ScreenComponentCategory> = {
  // Containers
  tpanel: "container", tgroupbox: "container", tpagecontrol: "container",
  ttabsheet: "container", tscrollbox: "container", tsplitter: "container",
  tflowpanel: "container", tgridpanel: "container", tframe: "container",
  // FMX containers
  tlayout: "container", tgridpanellayout: "container", tflowlayout: "container",
  tscaledlayout: "container", ttabcontrol: "container", ttabitem: "container",
  texpander: "container", trectangle: "container",
  // Inputs
  tedit: "input", tlabelededit: "input", tmaskedit: "input",
  tmemo: "input", trichedit: "input", tcombobox: "input",
  tcomboboxex: "input", tcheckbox: "input", tradiobutton: "input",
  tradiogroup: "input", tdatetimepicker: "input", tspinedit: "input",
  tnumberbox: "input", tcolorbox: "input",
  tswitch: "input", ttrackbar: "input", tspinbox: "input", tarcdial: "input",
  // Display
  tlabel: "display", timage: "display", tstatusbar: "display",
  tprogressbar: "display", tshape: "display", tbevel: "display",
  ttext: "display", timagecontrol: "display", tpath: "display",
  tcircle: "display", tline: "display",
  // Data
  tdbgrid: "data", tdbnavigator: "data", tdbedit: "data",
  tdbmemo: "data", tdbcombobox: "data", tdbcheckbox: "data",
  tdbimage: "data", tdblookupcombobox: "data", tstringgrid: "data",
  tdatasource: "data", tclientdataset: "data", tfdmemtable: "data",
  tquery: "data", ttable: "data",
  tfdconnection: "data", tfdquery: "data", tfdtable: "data",
  tbindsourcedb: "data", tbindnavigator: "data", tbindingslist: "data",
  // Action
  tbutton: "action", tbitbtn: "action", tspeedbutton: "action",
  ttoolbar: "action", ttoolbutton: "action", tcornerbutton: "action",
  // Navigation
  tmainmenu: "navigation", tpopupmenu: "navigation", tmenuitem: "navigation",
  ttreeview: "navigation", tlistview: "navigation", tlistbox: "navigation",
  ttreeviewitem: "navigation", tlistboxitem: "navigation",
};

/** Visual properties we capture values for (case-insensitive match) */
const VISUAL_PROPS = new Set([
  "Caption", "Text", "TextHint", "Width", "Height", "Left", "Top",
  "ClientWidth", "ClientHeight", "Align", "Visible", "Enabled", "FieldName",
  // Declared width of a persistent TStringField — the column's varchar length.
  "Size",
]);

/** String-list properties that hold SQL on data components (TQuery.SQL,
 *  TIBDataSet.SelectSQL, TADODataSet.CommandText as list, …). */
// `UpdateSQL` is FIBPlus/IBX naming for what IBX also calls `ModifySQL` — the
// dataset's UPDATE statement. It is the single most reliable table-identity
// signal on a Delphi dataset, so missing it hid both the UPDATE data access and
// the table's writable column list.
const DB_LIST_PROP_RE = /^(SQL|SelectSQL|ModifySQL|UpdateSQL|InsertSQL|DeleteSQL|RefreshSQL|CommandText)\.Strings$/;

/**
 * What a control is bound to on its screen: the action a button runs, the
 * field an editor or a grid column shows, and the DevExpress `DataBinding.`
 * spelling of the same. Recorded as the component's bindings only — a
 * `DataSource = x` on a data-aware control is a data link as well.
 */
/** Properties that constrain what a field accepts, on the control or its `Properties` (DevExpress) or as a field's own (`Required`). */
const CONSTRAINT_RE = /^(?:Properties\.)?(MinValue|MaxValue|MaxLength|ReadOnly|Required|DisplayFormat|EditFormat|EditMask|Enabled)$/;

const UI_BINDING_RE = /^(?:DataBinding\.(DataField|FieldName|DataSource)|(Action|DataField|FieldName))$/;

/** Scalar properties that name the table / statement directly. */
const DB_SCALAR_PROPS = new Set(["TableName", "CommandText"]);

/** `CUSTOMER.DB` / `orders.dbf` (BDE Paradox/dBase) → bare table name. */
function tableNameFromFile(value: string): string {
  return value.replace(/\.(db|dbf)$/i, "");
}

/** Database sources declared in the FORM: `TableName = 'customers'` or SQL
 *  text living in SQL.Strings/CommandText. The SQL is pushed through the
 *  shared SQL-string scanner so verb/table parsing (and its vetoes) match
 *  every other language. */
function dbSourcesFromObject(
  obj: { name: string; dbProps: { prop: string; value: string; line: number }[] },
): FileAnalysis["dataSources"] {
  const out: FileAnalysis["dataSources"] = [];
  for (const { prop, value, line } of obj.dbProps) {
    if (prop === "TableName") {
      const table = tableNameFromFile(value);
      if (!/^[A-Za-z_][\w .-]*$/.test(table)) continue;
      out.push({
        kind: "database",
        name: `${obj.name}.TableName`,
        target: table,
        entity: table,
        calls: [],
        line,
      });
      continue;
    }
    // SQL text (SQL.Strings list or CommandText scalar/list).
    const asLine = asDoubleQuotedLiteral(value);
    for (const src of extractSqlStringDataSources([asLine])) {
      out.push({ ...src, name: `${obj.name}: ${src.name}`, line });
    }
  }
  return out;
}

/** What a REST client component is configured with on its form. */
const REST_PROPS = new Set(["BaseURL", "Client", "Resource", "Method"]);

/**
 * The request each `TRESTRequest` of the form makes — its client's `BaseURL` with its
 * `Resource`, by its `Method` (`rmPOST` → POST, GET by default) — published as
 * `rest:<component>` → `VERB url`: the companion unit's `RESTRequest1.Execute` is it.
 */
function restRequestConstants(objects: { name: string; type: string; propValues: Map<string, string> }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const req of objects) {
    if (!/^T(?:Custom)?RESTRequest$/i.test(req.type)) continue;
    const client = objects.find((o) => o.name === req.propValues.get("Client"));
    const base = stripQuotes(client?.propValues.get("BaseURL") ?? "");
    if (!base) continue;
    const resource = stripQuotes(req.propValues.get("Resource") ?? "");
    const url = resource ? `${base.replace(/(?<!\/)\/+$/, "")}/${resource.replace(/^\/+/, "")}` : base;
    const verb = /^rm(\w+)$/i.exec(req.propValues.get("Method") ?? "")?.[1]?.toUpperCase() ?? "GET";
    out[`rest:${req.name}`] = `${verb} ${url}`;
  }
  return out;
}

/**
 * `component name → table` for data components whose query/table resolved.
 * Published as `stringConstants` so the project-wide constants pass
 * (`resolveDataSourceStringConstants`) rewrites the CODE side's
 * `qrySales.Open` (target/entity = the component name, from the companion
 * unit) to the physical table declared here in the form — one datastore node
 * instead of two, and the method attributes to the real entity.
 */
function componentTableConstants(
  objects: { name: string; dbProps: { prop: string; value: string; line: number }[] }[],
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const obj of objects) {
    if (obj.dbProps.length === 0 || !/^[A-Za-z_]\w*$/.test(obj.name)) continue;
    const table = dbSourcesFromObject(obj).find((s) => s.entity && !s.joined)?.entity;
    if (table && table !== obj.name) map[obj.name] = table;
  }
  return map;
}

/**
 * Parse a Delphi .dfm (form definition) file.
 *
 * DFM files describe a visual component tree in a custom text format:
 *   object frmMain: TfrmMain
 *     Left = 0
 *     ...
 *     object pnlTop: TPanel
 *       ...
 *     end
 *   end
 *
 * We extract:
 *   - The root form class (as a ClassInfo export)
 *   - All nested component objects (as SubComponentInfo)
 *   - Event handler wiring (OnClick = btnAddClick → captured as properties)
 *   - DataSource/DataSet linkages (as dataSources)
 *   - Screen/form structure with hierarchy and visual properties (as ScreenInfo)
 */
export function parseDfm(source: string, filePath: string): FileAnalysis {
  const analysis = createEmptyAnalysis(filePath, "dfm");
  // Delphi ≤4 saved forms as binary TWriter streams — convert to the text
  // form first so both formats share one extraction path (needs the file
  // read as latin1; see `sourceEncoding` on the dfm meta).
  if (isBinaryDfm(source)) {
    const text = binaryDfmToText(source);
    if (text === null) return analysis;
    source = text;
  }
  const lines = source.split(/\r?\n/);

  interface DfmObject {
    name: string;
    type: string;
    line: number;
    props: string[];
    propValues: Map<string, string>;
    events: { event: string; handler: string; line: number }[];
    dataLinks: { prop: string; target: string; line: number }[];
    /** DB-shaped properties (TableName, SQL.Strings, …) with their lines. */
    dbProps: { prop: string; value: string; line: number }[];
    /** What a control shows or runs (`Action`, `DataField`, `DataBinding.FieldName`, …): its screen bindings, never a data source. */
    uiBindings: { prop: string; target: string }[];
    /** Constraint properties as written (`Properties.MaxValue`, `MaxLength`, `ReadOnly`, …), keyed by their last segment. */
    constraintProps: Map<string, string>;
    /** Events set on a sub-object (`Properties.OnValidate`): the screen shows them; they are not the form's own handlers. */
    subEvents: string[];
    parentIndex: number | null;
  }

  const objectStack: DfmObject[] = [];
  const allObjects: DfmObject[] = [];
  let rootObject: DfmObject | null = null;
  let insideCollection = 0; // track depth of <...> collection blocks
  /** The collection item being read (`item … end`), its properties by name. */
  let collectionItem: { line: number; props: Map<string, string> } | null = null;
  /** Open multi-line string list (`SQL.Strings = (` … `'…')`). */
  let pendingList: {
    obj: DfmObject;
    prop: string;
    line: number;
    parts: string[];
    /** Previous line ended in `+`, so this line CONTINUES the same string. */
    continues: boolean;
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const trimmed = lines[i].trim();

    // Continuation of a captured multi-line string list.
    if (pendingList) {
      // Delphi wraps a long SQL line as `'…FIRST HALF' +` / `'SECOND HALF'`.
      // The two fragments are ONE source line, split mid-token — joining them
      // with a space would corrupt the identifier straddling the break
      // (`GARAGE1.POST' + 'CODE` → `GARAGE1.POST CODE`). Only a line NOT continued by
      // `+` starts a new SQL line, which does get a separating space.
      let first = true;
      for (const m of trimmed.matchAll(/'((?:[^']|'')*)'/g)) {
        const text = m[1]!.replace(/''/g, "'");
        if (first && pendingList.continues && pendingList.parts.length > 0) {
          pendingList.parts[pendingList.parts.length - 1] += text;
        } else {
          pendingList.parts.push(text);
        }
        first = false;
      }
      pendingList.continues = /\+\s*$/.test(trimmed);
      if (/\)\s*$/.test(trimmed)) {
        pendingList.obj.dbProps.push({
          prop: pendingList.prop,
          value: pendingList.parts.join(" "),
          line: pendingList.line,
        });
        pendingList = null;
      }
      continue;
    }

    // Track collection blocks (Columns = <...>) to avoid mismatching "end"
    if (trimmed.endsWith("= <") || trimmed.endsWith("= <>")) {
      if (!trimmed.endsWith("= <>")) insideCollection++;
      continue;
    }
    if (insideCollection > 0) {
      // "item" / "end" inside collections are not real objects; a WebBroker action
      // item (`PathInfo = '/json'`, `MethodType = mtGet`, `OnAction = …`) is a route.
      if (trimmed === "item") collectionItem = { line: lineNum, props: new Map() };
      else if (trimmed === "end" || trimmed === "end>") {
        if (collectionItem) webActionRoute(collectionItem, rootObject?.type ?? null, analysis);
        collectionItem = null;
      } else if (collectionItem) {
        const prop = /^(\w+)\s*=(.+)$/.exec(trimmed);
        if (prop) collectionItem.props.set(prop[1]!, prop[2]!.trim());
      }
      // "end>" or standalone ">" closes a collection
      if (trimmed === "end>" || trimmed === ">") {
        insideCollection--;
      }
      continue;
    }

    // Match "object Name: TType" or "inherited Name: TType" or "inline Name: TType"
    const objectMatch = trimmed.match(
      /^(?:object|inherited|inline)\s+(\w+)\s*:\s*(\w+)/,
    );
    if (objectMatch) {
      const parentIdx = objectStack.length > 0
        ? allObjects.indexOf(objectStack[objectStack.length - 1])
        : null;

      const obj: DfmObject = {
        name: objectMatch[1],
        type: objectMatch[2],
        line: lineNum,
        props: [],
        propValues: new Map(),
        events: [],
        dataLinks: [],
        dbProps: [],
        uiBindings: [],
        constraintProps: new Map(),
        subEvents: [],
        parentIndex: parentIdx,
      };

      if (!rootObject) {
        rootObject = obj;
      }

      allObjects.push(obj);
      objectStack.push(obj);
      continue;
    }

    // Match "end" closing an object
    if (trimmed === "end") {
      if (objectStack.length > 0) objectStack.pop();
      continue;
    }

    // Match property assignments within current object
    const current = objectStack[objectStack.length - 1];
    if (!current) continue;

    const propMatch = trimmed.match(/^([\w.]+)\s*=\s*(.+)/);
    if (propMatch) {
      const propName = propMatch[1];
      const propValue = propMatch[2];

      // Query/table text on data components: TableName = 'customers',
      // SQL.Strings = (…) — single-line form (binary conversion) or the
      // multi-line text form, which opens a pendingList.
      if (DB_LIST_PROP_RE.test(propName)) {
        if (propValue === "(") {
          pendingList = { obj: current, prop: propName, line: lineNum, parts: [], continues: false };
        } else {
          const parts = [...propValue.matchAll(/'((?:[^']|'')*)'/g)].map(
            (m) => m[1]!.replace(/''/g, "'"),
          );
          if (parts.length > 0) {
            current.dbProps.push({ prop: propName, value: parts.join(" "), line: lineNum });
          }
        }
        continue;
      }
      if (DB_SCALAR_PROPS.has(propName)) {
        current.dbProps.push({ prop: propName, value: stripQuotes(propValue), line: lineNum });
      }
      const constraint = CONSTRAINT_RE.exec(propName);
      if (constraint) current.constraintProps.set(constraint[1]!.toLowerCase(), propValue.trim());
      const subEvent = /^\w+(?:\.\w+)*\.(On[A-Z]\w*)$/.exec(propName);
      if (subEvent && /^[A-Za-z_]\w*$/.test(propValue.trim())) current.subEvents.push(subEvent[1]!);
      const uiBinding = UI_BINDING_RE.exec(propName);
      if (uiBinding) current.uiBindings.push({ prop: (uiBinding[1] ?? uiBinding[2])!, target: stripQuotes(propValue.trim()) });

      // Event handlers: OnClick = btnAddClick. The handler is a method name —
      // `OneOnRow = True` or `OnlyNumbers = False` are properties, not events.
      if (/^On[A-Z_]/.test(propName) && /^[A-Za-z_][\w.]*$/.test(propValue.trim()) && !/^(?:True|False|nil)$/i.test(propValue.trim())) {
        current.events.push({
          event: propName,
          handler: propValue,
          line: lineNum,
        });
      }
      // Data linkage: DataSource = dsUsers, DataSet = cdsUsers, Server = DSServer
      else if (
        /^(DataSource|DataSet|SQLConnection|Server|Connection)$/.test(propName)
      ) {
        current.dataLinks.push({
          prop: propName,
          target: propValue,
          line: lineNum,
        });
      } else if (!propName.includes(".")) {
        // Dotted props (Font.Name, …) are sub-property noise for the
        // component-shape consumers — keep props lists as before.
        current.props.push(propName);
      }

      // Capture visual property values regardless of category above, and what a REST component is configured with.
      if (VISUAL_PROPS.has(propName) || REST_PROPS.has(propName)) {
        current.propValues.set(propName, propValue);
      }
    }
  }

  // An Indy HTTP server component (`object IdHTTPServer1: TIdHTTPServer … OnCommandGet = …`) answers every
  // path in its handler: a catch-all route on the form's method.
  for (const obj of allObjects) {
    if (!/^TId(?:Custom)?HTTPServer$/.test(obj.type)) continue;
    for (const ev of obj.events) {
      if (!/^OnCommand(?:Get|Other)$/.test(ev.event)) continue;
      analysis.routes.push({
        path: "/**",
        httpMethod: null,
        kind: "api",
        handler: rootObject ? `${rootObject.type}.${ev.handler.trim()}` : ev.handler.trim(),
        calls: [],
        middleware: [],
        line: ev.line,
      });
    }
  }

  // Export the root form object as a class
  if (rootObject) {
    const properties: PropertyInfo[] = rootObject.props.map((p) => ({
      name: p,
      type: null,
      visibility: "public" as const,
      isStatic: false,
      isReadonly: false,
    }));

    const cls: ClassInfo = {
      name: rootObject.type,
      extends: null,
      implements: [],
      decorators: [],
      methods: [],
      properties,
      isExported: true,
      line: rootObject.line,
      endLine: lines.length,
    };
    analysis.classes.push(cls);

    const exp: ExportInfo = {
      name: rootObject.name,
      kind: "variable",
      line: rootObject.line,
    };
    analysis.exports.push(exp);
  }

  // All child objects become subComponents
  for (const obj of allObjects) {
    if (obj === rootObject) continue;

    const comp: SubComponentInfo = {
      name: obj.name,
      importSource: obj.type,
      props: [
        ...obj.props,
        ...obj.events.map((e) => e.event),
      ],
      line: obj.line,
    };
    analysis.subComponents.push(comp);

    // Event handlers → we record them so the companion .pas knows what's wired
    for (const ev of obj.events) {
      analysis.dataMutations.push({
        kind: "assignment",
        target: `${obj.name}.${ev.event}`,
        value: ev.handler,
        line: ev.line,
      });
      analysis.interactiveElements.push({
        element: resolveDfmElementType(obj.type, false),
        event: ev.event,
        handler: ev.handler,
        line: ev.line,
      });
    }

    // Data linkages → dataSources
    for (const link of obj.dataLinks) {
      analysis.dataSources.push({
        kind: "database",
        calls: [],
        name: `${obj.name}.${link.prop}`,
        target: link.target,
        line: link.line,
      });
    }
    // Table names / SQL statements on data components → database sources
    analysis.dataSources.push(...dbSourcesFromObject(obj));
  }

  // Root object event handlers too
  if (rootObject) {
    for (const ev of rootObject.events) {
      analysis.dataMutations.push({
        kind: "assignment",
        target: `${rootObject.name}.${ev.event}`,
        value: ev.handler,
        line: ev.line,
      });
      analysis.interactiveElements.push({
        element: resolveDfmElementType(rootObject.type, true),
        event: ev.event,
        handler: ev.handler,
        line: ev.line,
      });
    }
    for (const link of rootObject.dataLinks) {
      analysis.dataSources.push({
        kind: "database",
        calls: [],
        name: `${rootObject.name}.${link.prop}`,
        target: link.target,
        line: link.line,
      });
    }
    analysis.dataSources.push(...dbSourcesFromObject(rootObject));
  }

  // Component→table map for the project-wide constants pass (joins the
  // companion unit's `qrySales.Open` to the SQL declared on the form).
  const tableConstants = { ...componentTableConstants(allObjects), ...restRequestConstants(allObjects) };
  if (Object.keys(tableConstants).length > 0) {
    analysis.stringConstants = tableConstants;
  }

  // Physical tables + their columns, reconstructed from the SQL and persistent
  // TField children the IDE persisted on this form's datasets. A Delphi repo
  // holds no DDL, so the .dfm is the only in-repo description of the schema.
  const { entities, relations } = extractDfmEntities(allObjects);
  if (entities.length > 0) analysis.classes.push(...entities);
  if (relations.length > 0) analysis.entityRelations = relations;

  // Build screen info with hierarchy
  if (rootObject) {
    analysis.screens.push(buildScreenInfo(rootObject, allObjects, filePath));
  }

  return analysis;
}

// ─── Screen tree builder ──────────────────────────────────────────────────

/** Strip Delphi string quotes: 'Hello' → Hello */
/** The constraints a control's properties declare; null when it declares none. */
function constraintsOf(props: Map<string, string>): ScreenConstraints | null {
  if (props.size === 0) return null;
  const num = (v: string | undefined) => (v === undefined || !/^-?[\d.]+(?:[eE][-+]?\d+)?$/.test(v) ? undefined : String(Number(v)));
  const flag = (v: string | undefined) => (v === undefined ? undefined : /^true$/i.test(v));
  const out: ScreenConstraints = {};
  const min = num(props.get("minvalue"));
  const max = num(props.get("maxvalue"));
  // DevExpress leaves MinValue = MaxValue = 0 for "no limit".
  if (min !== undefined && max !== undefined && !(min === "0" && max === "0")) Object.assign(out, { min, max });
  else if (max !== undefined && max !== "0") out.max = max;
  const maxLength = Number(props.get("maxlength"));
  if (Number.isFinite(maxLength) && maxLength > 0) out.maxLength = maxLength;
  if (flag(props.get("required"))) out.required = true;
  if (flag(props.get("readonly"))) out.readOnly = true;
  if (props.get("enabled") !== undefined && flag(props.get("enabled")) === false) out.disabled = true;
  const format = props.get("displayformat") ?? props.get("editformat");
  if (format !== undefined && stripQuotes(format)) out.format = stripQuotes(format);
  const mask = props.get("editmask");
  if (mask !== undefined && stripQuotes(mask)) out.mask = stripQuotes(mask);
  return Object.keys(out).length ? out : null;
}

/** Whether `s` is a Pascal string literal (quoted parts, `''`, `#229` / `#$E5`); a linear scan, no nested quantifier. */
function isPascalStringLiteral(s: string): boolean {
  let i = 0;
  let saw = false;
  while (i < s.length) {
    if (s[i] === "'") {
      saw = true;
      i++;
      for (;;) {
        if (i >= s.length) return false;
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (s[i] === "#") {
      saw = true;
      i++;
      if (s[i] === "$") {
        i++;
        const start = i;
        while (i < s.length && /[0-9a-fA-F]/.test(s[i]!)) i++;
        if (i === start) return false;
      } else {
        const start = i;
        while (i < s.length && s[i]! >= "0" && s[i]! <= "9") i++;
        if (i === start) return false;
      }
      continue;
    }
    return false;
  }
  return saw;
}

/**
 * A property's value as text: a Pascal string literal decoded, anything else (an identifier, a number) as written. Delphi
 * writes an emoji as two codes in a row (`#55356#57286`); a code that spells no character reads as U+FFFD.
 */
function stripQuotes(s: string): string {
  if (!isPascalStringLiteral(s)) return s.replace(/^'(.*)'$/, "$1");
  const text = s.replace(/'((?:[^']|'')*)'|#\$([0-9a-fA-F]+)|#(\d+)/g, (_m, quoted: string | undefined, hex: string | undefined, dec: string | undefined) => {
    if (quoted !== undefined) return quoted.replace(/''/g, "'");
    const code = parseInt(hex ?? dec!, hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
  });
  return wholeText(text);
}

function buildScreenInfo(
  rootObject: { name: string; type: string; line: number; propValues: Map<string, string>; events: { event: string }[]; dataLinks: { prop: string; target: string }[]; uiBindings: { prop: string; target: string }[]; constraintProps: Map<string, string>; subEvents: string[]; parentIndex: number | null },
  allObjects: { name: string; type: string; line: number; propValues: Map<string, string>; events: { event: string }[]; dataLinks: { prop: string; target: string }[]; uiBindings: { prop: string; target: string }[]; constraintProps: Map<string, string>; subEvents: string[]; parentIndex: number | null }[],
  filePath: string,
): ScreenInfo {
  // Build children map: parentIndex → child objects
  const childrenMap = new Map<number, typeof allObjects>();
  for (let i = 0; i < allObjects.length; i++) {
    const obj = allObjects[i];
    if (obj.parentIndex !== null) {
      let siblings = childrenMap.get(obj.parentIndex);
      if (!siblings) {
        siblings = [];
        childrenMap.set(obj.parentIndex, siblings);
      }
      siblings.push(obj);
    }
  }

  function toScreenComponent(obj: typeof allObjects[0], objIndex: number): ScreenComponentInfo {
    const pv = obj.propValues;
    const left = parseInt(pv.get("Left") ?? "", 10);
    const top = parseInt(pv.get("Top") ?? "", 10);
    const width = parseInt(pv.get("Width") ?? "", 10);
    const height = parseInt(pv.get("Height") ?? "", 10);
    const hasPosition = !isNaN(left) && !isNaN(top) && !isNaN(width) && !isNaN(height);

    const origin = !hasPosition && !isNaN(left) && !isNaN(top) ? { left, top } : null;
    const constraints = constraintsOf(obj.constraintProps);
    const rawCaption = pv.get("Caption") ?? pv.get("Text") ?? pv.get("TextHint") ?? null;
    const caption = rawCaption ? stripQuotes(rawCaption) : null;

    const children = (childrenMap.get(objIndex) ?? []).map((child) =>
      toScreenComponent(child, allObjects.indexOf(child)),
    );

    return {
      name: obj.name,
      componentType: obj.type,
      category: ownValue(DFM_CATEGORY_MAP, obj.type.toLowerCase()) ?? "display",
      caption,
      position: hasPosition ? { left, top, width, height } : null,
      align: pv.get("Align") ?? null,
      visible: pv.get("Visible") !== "False",
      children,
      events: [...obj.events.map((e) => e.event), ...obj.subEvents],
      dataBindings: [...obj.dataLinks, ...obj.uiBindings].map((d) => `${d.prop}=${d.target}`),
      ...(origin ? { origin } : {}),
      ...(constraints ? { constraints } : {}),
      line: obj.line,
    };
  }

  const rootIndex = allObjects.indexOf(rootObject);
  const rootPv = rootObject.propValues;
  const cw = parseInt(rootPv.get("ClientWidth") ?? rootPv.get("Width") ?? "", 10);
  const ch = parseInt(rootPv.get("ClientHeight") ?? rootPv.get("Height") ?? "", 10);

  const topLevelChildren = (childrenMap.get(rootIndex) ?? []).map((child) =>
    toScreenComponent(child, allObjects.indexOf(child)),
  );

  return {
    name: rootObject.name,
    formType: rootObject.type,
    caption: rootPv.has("Caption") ? stripQuotes(rootPv.get("Caption")!) : null,
    dimensions: !isNaN(cw) && !isNaN(ch) ? { width: cw, height: ch } : null,
    components: topLevelChildren,
    filePath,
    routePath: null,
    navigatesTo: [],
    // The form's unit holds its code — the routines that open and load it as much as its handlers.
    codeFiles: [filePath.replace(/\.(?:dfm|fmx|lfm)$/i, ".pas")],
  };
}

const WEB_METHOD_TYPES: Readonly<Record<string, string>> = { mtget: "GET", mtpost: "POST", mtput: "PUT", mtdelete: "DELETE", mthead: "HEAD", mtpatch: "PATCH" };

/**
 * A WebBroker action of a web module (`TWebActionItem`: `PathInfo`, `MethodType`,
 * `OnAction`) is the server's route; its handler is the `OnAction` method of the
 * class the form declares (`TWebModule1.WebModule1getWebAction`). `mtAny` or no
 * `MethodType` serves every verb.
 */
function webActionRoute(item: { line: number; props: Map<string, string> }, rootType: string | null, analysis: FileAnalysis): void {
  const path = /^'([^']*)'$/.exec(item.props.get("PathInfo") ?? "")?.[1];
  const action = item.props.get("OnAction");
  if (path === undefined || !action || !/^\w+$/.test(action)) return;
  const method = ownValue(WEB_METHOD_TYPES, (item.props.get("MethodType") ?? "").toLowerCase()) ?? null;
  analysis.routes.push({
    path: path.startsWith("/") ? path : `/${path}`,
    httpMethod: method,
    kind: "api",
    handler: rootType ? `${rootType}.${action}` : action,
    calls: [],
    middleware: [],
    line: item.line,
  });
}
