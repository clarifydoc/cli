/**
 * Surfaces Entity Framework, Dapper, NHibernate, RepoDb and PetaPoco accesses and SQL strings (through the shared
 * SQL-string reader). MQTT (`DataSourceInfo.topicSyntax: "mqtt"`, MQTTnet) and topic names held in constants: a
 * topic argument that is a `Type.Name` constant of a project module, or a `Class.member` of this file, is a row
 * with `target: null` + `targetRef` which core's module-value pass fills from the declaring class. Dapr pub/sub
 * (the C# SDK, each file gated on importing it) keys a publish and a subscription by topic.
 *
 * Type-parameter tables: `_database.Query<TModel>` in `BasicRepository<TModel>` is
 * `DataSourceInfo.entityTypeParameter`, bound by the link's `typeArgs` from the receiver's written type or a
 * subclass's closed base.
 */
import type { Node, Tree } from "web-tree-sitter";
import { csharpWhereFields } from "./arg-origins.js";
import type { DataSourceInfo, Language, PathArgCall } from "../../../types/analysis.js";
import { DataSourceExtractor } from "../../data-sources/base.js";
import { dbAccessFor, dbVerbTable } from "../shared/db-access.js";
import { joinedTableRows, routineCalled, tableFrom } from "../shared/sql-string-sources.js";
import { csharpCallClient } from "./http-clients.js";
import { csharpResponseReads } from "./response-reads.js";
import { csharpJsonBody } from "./request-body.js";
import { escapeRegex } from "../shared/path-utils.js";
import { lineIndex } from "../shared/text-scan.js";
import { REFIT_GATE, refitInterfaceCalls } from "./refit.js";
import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";

/**
 * C# data-source extractor — surfaces Entity Framework, Dapper, NHibernate,
 * raw ADO.NET, and HTTP client calls as DataSourceInfo entries.
 *
 * EF patterns recognised:
 *   - `_context.Users.Where(...)` / `db.Users.Find(id)` (DbSet<T> access)
 *   - `_context.SaveChanges()` / `SaveChangesAsync()`
 *   - `_context.Database.ExecuteSqlRaw(...)` / `FromSqlRaw(...)`
 *   - `dbSet.Add(entity)` / `dbSet.AddRange(entities)` / `Remove(entity)`
 *
 * Dapper: `connection.Query(...)` / `QueryAsync` / `Execute` / `ExecuteScalar`
 * NHibernate: `session.Query<T>()` / `session.Get<T>(id)` / `session.Save(entity)`
 * ADO.NET: `command.ExecuteReader()` / `ExecuteNonQuery()` / `ExecuteScalar()`
 */

const EF_READ_METHODS = new Set([
  "Find", "FindAsync",
  "First", "FirstOrDefault", "FirstAsync", "FirstOrDefaultAsync",
  "Single", "SingleOrDefault", "SingleAsync", "SingleOrDefaultAsync",
  "ToList", "ToListAsync", "ToArray", "ToArrayAsync",
  "Where", "Select", "Include", "ThenInclude", "OrderBy", "OrderByDescending",
  "GroupBy", "Join", "Count", "CountAsync", "Any", "AnyAsync",
  "FromSqlRaw", "FromSqlInterpolated", "FromSql",
]);

/** The write methods of a `DbSet<T>` itself. */
const EF_SET_WRITES = new Set(["Add", "AddAsync", "AddRange", "AddRangeAsync", "Update", "UpdateRange", "Remove", "RemoveRange", "Attach", "AttachRange"]);

const EF_WRITE_METHODS = new Set([
  "Add", "AddAsync", "AddRange", "AddRangeAsync",
  "Update", "UpdateRange",
  "Remove", "RemoveRange",
  "Attach", "AttachRange",
  "SaveChanges", "SaveChangesAsync",
  "ExecuteSqlRaw", "ExecuteSqlInterpolated", "ExecuteSqlRawAsync", "ExecuteSqlInterpolatedAsync",
  "ExecuteUpdate", "ExecuteUpdateAsync", "ExecuteDelete", "ExecuteDeleteAsync",
]);

/** The bulk writes that run on a query: they name no set of their own, the query before them does. */
/**
 * A bulk write on a query ANOTHER class's method returns (`_repo.Active().ExecuteUpdateAsync(…)`, through nothing
 * but query composition — `Where`, `AsNoTracking`, `Include`… — with the receiver a field, property or parameter
 * of a declared class) is a write row stating `DataSourceInfo.entityProducer`
 * (`{ type: "ClubRepository", method: "Active" }`, no entity); the entity extractor's project pass
 * (`producedQueryEntities`) types it by that method's declared `IQueryable<Club>` (or `DbSet`, or a task of one)
 * when every class of that name declaring the method agrees, so a same-named helper of another class, a method
 * returning no query and a type parameter bind nothing. A bulk write (`ExecuteUpdateAsync`/`ExecuteDeleteAsync`)
 * on a query whose producing method yields no entity is dropped rather than kept as a row with no table.
 */
const BULK_WRITE_METHODS = new Set(["ExecuteUpdate", "ExecuteUpdateAsync", "ExecuteDelete", "ExecuteDeleteAsync"]);
/** Query operators that only compose a query, so the helper behind them is still what is being written. */
const QUERY_COMPOSERS = new Set(["Where", "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "Include", "ThenInclude", "AsNoTracking", "AsTracking", "AsQueryable", "Take", "Skip", "IgnoreQueryFilters", "TagWith"]);

/** `{ access }` when the table classifies the leaf, `{}` when it does not. */
function access(leaf: string, table: Parameters<typeof dbAccessFor>[1]): { access?: "read" | "write" } {
  const a = dbAccessFor(leaf, table);
  return a ? { access: a } : {};
}

/**
 * The access of an EF set row: its method's own (`ToListAsync` reads, `Remove` writes), else — for
 * a query operator that only composes (`Where`, `OrderBy`, `Include`) — a read when the member it
 * sits in declares it returns the query unexecuted (`IQueryable<Club>`, `IOrderedQueryable<…>`,
 * `Task<IQueryable<…>>`): whoever runs it pages, lists or counts it. A query run as a bulk write
 * (`ExecuteDelete`) returns no query, so it is never one of these.
 */
function efAccess(method: string, node: Node): { access?: "read" | "write" } {
  const own = access(method, EF_ACCESS);
  return own.access || !returnsQuery(node) ? own : { access: "read" };
}

/** The member `node` sits in declares a query as its result: `IQueryable<T>` and its ordered / including forms, or a task of one. */
/**
 * Query helpers: a method declared to return `IQueryable<T>` (ordered / including forms, `DbSet<T>`, or a task of
 * one) is a read where it is built; a chain that STARTS at a call of one declared in the same class —
 * `ClubsQuery(id).ExecuteDeleteAsync()`, `this.Active().ExecuteUpdateAsync(…)`,
 * `var q = ClubsQuery(id); q.ExecuteDelete()` — is the read or write it names on the set the helper queries (read
 * off its returned expression, else its declared `T`), at the caller (`queryHelperEntity`). A same-named helper of
 * another class is not followed.
 */
function returnsQuery(node: Node): boolean {
  let member = enclosingMember(node);
  // A property's `get` accessor returns the property's type.
  if (member?.type === "accessor_declaration") member = member.parent?.parent ?? null;
  const type = member ? member.childForFieldName("returns") ?? member.childForFieldName("type") : null;
  return !!type && /^(?:(?:[\w.]+\.)?(?:Task|ValueTask)<)?(?:[\w.]+\.)?I(?:Ordered|Includable)?Queryable</.test(type.text.replace(/\s+/g, ""));
}

/**
 * Read/write classification, kept separate from the sets above because those
 * decide WHETHER a data source is emitted and this decides what it does.
 * Fluent composition (`Where`, `Select`, `Include`, `OrderBy`, `GroupBy`,
 * `Join`) is deliberately in neither: it builds a query, it does not execute
 * one, and calling it a read would attribute an access to the wrong line.
 * `Attach` counts as a write — on its own it only begins tracking, but it
 * exists to carry modified state into the next `SaveChanges`.
 */
const EF_ACCESS = dbVerbTable(
  [
    "Find", "FindAsync",
    "First", "FirstOrDefault", "FirstAsync", "FirstOrDefaultAsync",
    "Single", "SingleOrDefault", "SingleAsync", "SingleOrDefaultAsync",
    "ToList", "ToListAsync", "ToArray", "ToArrayAsync",
    "Count", "CountAsync", "Any", "AnyAsync",
    "FromSqlRaw", "FromSqlInterpolated", "FromSql",
  ],
  [
    "Add", "AddAsync", "AddRange", "AddRangeAsync",
    "Update", "UpdateRange", "Remove", "RemoveRange",
    "Attach", "AttachRange",
    "SaveChanges", "SaveChangesAsync",
    "ExecuteSqlRaw", "ExecuteSqlInterpolated", "ExecuteSqlRawAsync", "ExecuteSqlInterpolatedAsync",
    "ExecuteUpdate", "ExecuteUpdateAsync", "ExecuteDelete", "ExecuteDeleteAsync",
  ],
);

/** Dapper: `Execute` runs a non-query; every `Query*` and the scalar/reader pair read. */
const DAPPER_ACCESS = dbVerbTable(
  [
    "Query", "QueryAsync", "QueryFirst", "QueryFirstAsync",
    "QueryFirstOrDefault", "QueryFirstOrDefaultAsync",
    "QuerySingle", "QuerySingleAsync", "QuerySingleOrDefault",
    "QueryMultiple", "QueryMultipleAsync",
    "ExecuteScalar", "ExecuteScalarAsync", "ExecuteReader", "ExecuteReaderAsync",
  ],
  ["Execute", "ExecuteAsync"],
);

/** ADO.NET: `Open` is connection lifecycle, neither read nor write. */
const ADO_ACCESS = dbVerbTable(
  ["ExecuteReader", "ExecuteReaderAsync", "ExecuteScalar", "ExecuteScalarAsync", "Fill"],
  ["ExecuteNonQuery", "ExecuteNonQueryAsync"],
);

const NHIBERNATE_ACCESS = dbVerbTable(
  ["Query", "Get", "Load"],
  ["Save", "Update", "Delete", "SaveOrUpdate", "Merge"],
);

const DAPPER_METHODS = new Set([
  "Query", "QueryAsync", "QueryFirst", "QueryFirstAsync",
  "QueryFirstOrDefault", "QueryFirstOrDefaultAsync",
  "QuerySingle", "QuerySingleAsync", "QuerySingleOrDefault",
  "QueryMultiple", "QueryMultipleAsync",
  "Execute", "ExecuteAsync", "ExecuteScalar", "ExecuteScalarAsync",
  "ExecuteReader", "ExecuteReaderAsync",
]);

const ADO_METHODS = new Set([
  "ExecuteReader", "ExecuteReaderAsync",
  "ExecuteNonQuery", "ExecuteNonQueryAsync",
  "ExecuteScalar", "ExecuteScalarAsync",
  "Open", "OpenAsync", "Fill",
]);

/** Flurl's send methods → verb: `GetJsonAsync`, `PostUrlEncodedAsync`, `DeleteAsync`. */
const FLURL_SEND = /^(Get|Post|Put|Patch|Delete|Head|Options)(?:Json|String|Bytes|Stream|UrlEncoded|Multipart|JsonAsync)?(?:Async)?$/;
/** Flurl steps that configure the request and leave its URL alone. */
const FLURL_SETTINGS = /^(?:SetQueryParams?|AppendQueryParam|WithHeaders?|WithOAuth\w+|WithBasicAuth|WithTimeout|WithCookies?|WithAutoRedirect|WithClient|WithSettings|ConfigureRequest|AllowHttpStatus|AllowAnyHttpStatus|SetQueryParam)$/;

const HTTP_CLIENT_METHODS = new Set([
  "GetAsync", "PostAsync", "PutAsync", "PatchAsync", "DeleteAsync",
  "SendAsync", "GetStringAsync", "GetByteArrayAsync", "GetStreamAsync",
  "GetFromJsonAsync", "PostAsJsonAsync", "PutAsJsonAsync", "PatchAsJsonAsync", "DeleteFromJsonAsync",
]);

// ─── Message queues (RabbitMQ.Client + publisher-wrapper heuristic) ─────────
// The raw client calls anchor the infrastructure layer; the wrapper heuristic
// anchors the *business* publish sites (`_eventPublisher.PublishAsync(...)`,
// `producer.ProduceAsync(msg, GrantExpiringMessage.RoutingKey)`) — which is
// where a button→API→handler→event trace actually terminates.

/** Raw RabbitMQ.Client publish calls (v6 sync + v7 async API). */
const MQ_RAW_PUBLISH = new Set(["BasicPublish", "BasicPublishAsync"]);
/** Raw RabbitMQ.Client consume calls. */
const MQ_RAW_CONSUME = new Set(["BasicConsume", "BasicConsumeAsync"]);

/**
 * Wrapper publish verbs. Only trusted on a broker-shaped receiver (below) so
 * `_mediator.Publish(notification)` (in-process MediatR) and MVC's
 * `producerService.Send(sms)` don't false-positive.
 */
const MQ_WRAPPER_PUBLISH_RE = /^(?:Publish|Produce)(?:Event|Message)?(?:Async)?$/;

/** Receiver that reads like a broker publisher (`_eventPublisher`, `producer`, `_bus`, `eventBus`). */
const MQ_PUBLISHER_RECEIVER_RE = /publisher|producer|(?:^|_)bus$|broker/i;
const MQ_CAMEL_BUS_RE = /[a-z]Bus$/;
/**
 * A class handling the one message type a bus routes by its type name: an
 * integration-event bus, MassTransit, NServiceBus / Rebus. Kafka's two-argument
 * `IConsumer<TKey, TValue>` is a client, not a handler.
 */
const MQ_HANDLER_IFACE_RE = /^(?:IIntegrationEventHandler|IConsumer|IHandleMessages)\s*<\s*([\w.]+)\s*>$/;
const MQ_HANDLER_METHOD_RE = /^(?:Handle|Consume)(?:Async)?$/;
/** A service method handed an integration event to store or publish (`AddAndSaveEventAsync(evt)`, an outbox). */
const MQ_OUTBOX_METHOD_RE = /^(?:Add|Save|Publish|Enqueue|Store)\w*Event/;
const INTEGRATION_EVENT_RE = /^\w+IntegrationEvent$/;
/** A variable or message property that holds an AMQP routing key. */
const ROUTING_KEY_RE = /^_?routing_?key$/i;
/** Dapr's pub/sub client methods: `PublishEventAsync(pubsubName, topicName, data)`. */
const DAPR_PUBLISH_METHODS = new Set(["PublishEventAsync", "PublishByteEventAsync", "BulkPublishEventAsync"]);
/** Dapr's subscription attribute on an action (`[Topic("pubsub", "club-created")]`). */
const DAPR_TOPIC_ATTRIBUTE_RE = /^(?:Dapr\.)?Topic(?:Attribute)?$/;
/** NServiceBus's send verbs and the receivers that carry them (`IMessageSession session`, `IMessageHandlerContext context`, `IEndpointInstance endpoint`). */
const NSB_SEND_RE = /^(?:Send|Publish|SendLocal)(?:Async)?$/;
const NSB_RECEIVER_RE = /^_?(?:\w*[sS]ession|\w*[cC]ontext|\w*[eE]ndpoint\w*|[mM]essageSession)$/;
/** In-process dispatchers that must never count as broker publishes. */
const MQ_RECEIVER_DENY_RE = /mediator|dispatcher/i;

/**
 * HttpClient verb methods whose names also read like repository/service
 * operations (`_repo.DeleteAsync(id)`). Only treated as outbound HTTP when the
 * receiver looks like an HttpClient — the other HTTP_CLIENT_METHODS entries are
 * HttpClient-specific enough to trust on name alone.
 */
const HTTP_AMBIGUOUS_METHODS = new Set([
  "GetAsync", "PostAsync", "PutAsync", "PatchAsync", "DeleteAsync", "SendAsync",
]);

/** Receiver names that identify an HttpClient (`_http`, `httpClient`, `_accountClient`, …). */
const HTTP_RECEIVER_RE = /http|client/i;

/**
 * What an Identity manager's method does to the identity tables: the `Async` store calls only (`GetUserId` and
 * `GetUserName` read the principal's claims). Null for what touches no table (`GenerateUserTokenAsync`).
 */
function identityAccess(kind: "user" | "role" | "signin", method: string): "read" | "write" | null {
  if (!/Async$/.test(method)) return null;
  if (kind === "signin") return /^(?:PasswordSignIn|CheckPasswordSignIn|CanSignIn|TwoFactor\w*SignIn)Async$/.test(method) ? "read" : null;
  if (/^(?:Create|Update|Delete|AddTo|RemoveFrom|Add|Remove|Set|Change|Reset|Confirm|Replace)\w*Async$/.test(method)) return "write";
  if (/^(?:Find|Get|Is|Check|Has|Verify|Role)\w*Async$/.test(method) && !/^(?:GetUserId|GetUserName|GetRoleName|GetRoleId)Async$/.test(method)) return "read";
  return null;
}

/** Detect EF DbContext "owner" patterns — names ending with Context/DbContext. */
const DBCONTEXT_SUFFIX = /Context$/;
/** A receiver named like a database context (`_context`, `db`, `DataContext`). */
const CONTEXT_RECEIVER = /^(?:_?(?:db)?[Cc]ontext|\w+Context|_?db|_?dbContext|Db)$/;

// ─── Desktop/GUI I/O sinks (settings, clipboard, file storage) ──────────────
// A desktop/GUI app (e.g. a Blazor Hybrid / WinUI tool app) has no HTTP or DB
// tier — its "data" is the OS resources it reads/writes: user settings, the
// clipboard, and picked files. Surfacing these as `database` data sources (with
// a distinguishing `target` label) lets the existing screen→data-access→entity
// trace + Data Model show what each tool persists to — the desktop analogue of
// the screen→route→DB chain. The method names below are specific enough to a
// settings-provider / clipboard / file-storage abstraction that they don't
// collide with web/DB code (verified against the existing fixtures).

/** `ISettingsProvider.GetSetting(def)` / `SetSetting(def, v)` (and async variants). */
const SETTINGS_METHODS = new Set([
  "GetSetting", "SetSetting", "GetSettingAsync", "SetSettingAsync",
]);

/** `IClipboard.GetClipboardTextAsync()` / `SetClipboardImageAsync(...)` — every method is `(Get|Set)Clipboard*`. */
const CLIPBOARD_METHOD_RE = /^(?:Get|Set)Clipboard/;

/** `IFileStorage` methods distinctive enough to trust on name alone. */
const FILE_STORAGE_METHODS = new Set([
  "PickOpenFileAsync", "PickOpenFilesAsync", "PickSaveFileAsync", "PickFolderAsync",
  "CreateSelfDestroyingTempFile",
]);

/** `IFileStorage` methods that are generic enough to require a file-storage receiver. */
const FILE_STORAGE_RECEIVER_METHODS = new Set([
  "OpenReadFile", "OpenWriteFile", "FileExists", "ReadFileAsync", "WriteToFileAsync",
]);

/** A receiver that looks like an `IFileStorage` (`_fileStorage`, `fileStorage`). */
const FILE_STORAGE_RECEIVER_RE = /file.?storage/i;

export class CSharpDataSourceExtractor extends DataSourceExtractor {
  readonly languages: Language[] = ["csharp"];

  /**
   * File-local `const string Name = "value"` bindings. Broker destinations are
   * habitually hoisted into consts (`private const string Exchange =
   * "shop-events"`); resolving them at the call site lets a publisher and a
   * consumer that share the destination meet at the same queue node.
   */
  private constStrings = new Map<string, string>();

  /**
   * String locals in declaration order (`var uri = $"api/v1/..."`), with their
   * lines. HttpClient URIs are habitually built into a local and passed by
   * name (`GetAsync(uri, ct)`) — without recalling the assignment, the
   * outbound call has no target and can never join a backend route. The same
   * local name recurs in every method (`var uri` per endpoint), so lookup is
   * by nearest PRECEDING assignment, not by name alone.
   */
  private stringLocals: Array<{ name: string; line: number; value: string }> = [];

  /**
   * Same-file methods that only return a path built from strings
   * (`string GetTrainingPath(Guid id) => $"{GetBasePath(id)}/trainings";`,
   * `{ return $"{_basePath}/{_v3}/institution/{id}"; }`): name → the returned
   * expression (the last `return` of a block body) with the parameters it is
   * handed. A client composes its URLs from them, so the call site names the
   * helper, never the path.
   */
  private pathHelpers = new Map<string, PathHelper>();

  /**
   * Names declared as a `DbSet<T>` (field, property, parameter or local) →
   * the entity `T`, or null when `T` is a type parameter declared in the file
   * (`protected readonly DbSet<TClass> _dbSet;` in a generic base repository).
   * A repository habitually keeps its set in a field
   * (`private readonly DbSet<Note> _repository;`), and the name says nothing
   * about EF — the declared type does.
   */
  private dbSetNames = new Map<string, string | null>();
  /**
   * Names declared as an ASP.NET Core Identity manager (`UserManager<AppUser> _users`, `RoleManager<AppRole> roles`,
   * `SignInManager<AppUser> signIn`) → the entity type argument and which manager it is.
   */
  private identityManagers = new Map<string, { entity: string; kind: "user" | "role" | "signin" }>();
  /** The file talks to Redis through StackExchange.Redis (`IDatabase`). */
  private usesRedis = false;
  /** The file uses Refit: an interface's verb attributes declare requests. */
  private refitFile = false;
  /** The file uses RestSharp (`new RestRequest("clubs/{id}", Method.Get)`). */
  private restSharpFile = false;
  private mqttFile = false;
  /** Locals and fields the file builds with `new RestRequest(…)`: sending one is no second request. */
  private restRequestVars = new Set<string>();
  /** Names declared `DbSet<T>` over a type parameter of the file (`protected readonly DbSet<TClass> _dbSet;`) → that parameter. */
  private dbSetParams = new Map<string, string>();
  /** A RestRequest local's verb when the file sets it (`request.Method = Method.Delete`) or sends it through one verb helper. */
  private restRequestVerbs = new Map<string, string>();
  /** The file uses Flurl.Http (`"https://…".AppendPathSegment("clubs").GetJsonAsync()`). */
  private flurlFile = false;
  /** The file uses Confluent.Kafka. */
  private usesKafka = false;
  /** The file uses Dapr (`Dapr.Client`, `Dapr.AspNetCore`). */
  private usesDapr = false;
  private usesNServiceBus = false;
  /** Fields and parameters declared `IDistributedCache` (`_cache`, `cache`). */
  private cacheNames = new Set<string>();
  /**
   * Locals holding a query on a set, by `<member node id>:<name>`
   * (`var q = _context.Set<Club>().AsQueryable();` → Club): a later
   * `q.Where(..).ToListAsync()` reads that set.
   */
  private efLocals = new Map<string, string>();

  /** The file works with Entity Framework: an unknown method on `context.X` may be a project extension on a set. */
  private efFile = false;
  /** The file's members that declare a query as their result, by `<class node id>:<name>` (see `queryHelperEntity`). */
  private queryHelpers = new Map<string, Node[]>();
  /** The set each query helper is over (null: none, or its overloads disagree), memoized by member node id. */
  private queryHelperSets = new Map<number, string | null>();
  private queryHelpersOpen = new Set<number>();

  override beginFile(tree: Tree, sourceText: string): void {
    this.dbSetNames = new Map();
    this.dbSetParams = new Map();
    this.efLocals = new Map();
    this.queryHelpers = new Map();
    this.queryHelperSets = new Map();
    this.queryHelpersOpen = new Set();
    if (sourceText.includes("Queryable<") || sourceText.includes("DbSet<")) {
      for (const m of tree.rootNode.descendantsOfType("method_declaration")) {
        const type = m.childForFieldName("returns") ?? m.childForFieldName("type");
        const name = m.childForFieldName("name")?.text;
        const owner = enclosingType(m);
        if (!type || !name || !owner || !QUERY_HELPER_TYPE.test(type.text.replace(/\s+/g, ""))) continue;
        const key = `${owner.id}:${name}`;
        this.queryHelpers.set(key, [...(this.queryHelpers.get(key) ?? []), m]);
      }
    }
    this.efFile = /\bMicrosoft\.EntityFrameworkCore\b|\bSystem\.Data\.Entity\b|\bDbContext\b|\bDbSet</.test(sourceText);
    if (sourceText.includes("DbSet<")) {
      const typeParams = new Set<string>();
      for (const tp of tree.rootNode.descendantsOfType("type_parameter")) {
        const name = tp.childForFieldName("name") ?? tp.namedChildren.find((c) => c.type === "identifier");
        if (name) typeParams.add(name.text);
      }
      // A parameter declared as a set (`this DbSet<Club> query`) is that set in its own member only: another
      // member's `query` is whatever that member declares. A field or property holds it file-wide.
      const params: Array<[number, number]> = [];
      for (const p of tree.rootNode.descendantsOfType("parameter")) {
        const set = /^I?DbSet<\s*([\w.]+)\s*>\??$/.exec(p.childForFieldName("type")?.text.replace(/\s+/g, "") ?? "");
        const name = p.childForFieldName("name")?.text;
        const member = set && name ? enclosingMember(p) : null;
        const type = set ? set[1]!.slice(set[1]!.lastIndexOf(".") + 1) : "";
        if (!member || typeParams.has(type)) continue;
        params.push([p.startIndex, p.endIndex]);
        this.efLocals.set(`${member.id}:${name}`, type);
      }
      for (const m of sourceText.matchAll(/\bI?DbSet<\s*([\w.]+)\s*>\??\s+(\w+)\b/g)) {
        if (params.some(([from, to]) => m.index! >= from && m.index! < to)) continue;
        const type = m[1]!.slice(m[1]!.lastIndexOf(".") + 1);
        if (!this.dbSetNames.has(m[2]!)) this.dbSetNames.set(m[2]!, typeParams.has(type) ? null : type);
        if (typeParams.has(type) && !this.dbSetParams.has(m[2]!)) this.dbSetParams.set(m[2]!, type);
      }
    }
    this.identityManagers = new Map();
    if (sourceText.includes("Manager<")) {
      for (const m of sourceText.matchAll(/\b(UserManager|RoleManager|SignInManager)<\s*(?:[\w]+\.)*(\w+)\s*>\??\s+(\w+)\b/g)) {
        this.identityManagers.set(m[3]!, { entity: m[2]!, kind: m[1] === "UserManager" ? "user" : m[1] === "RoleManager" ? "role" : "signin" });
      }
    }
    this.usesRedis = /\bStackExchange\.Redis\b|\bIDatabase\b/.test(sourceText);
    this.refitFile = REFIT_GATE.test(sourceText);
    this.mqttFile = /\bMQTTnet\b|\bMqttApplicationMessageBuilder\b/.test(sourceText);
    this.restSharpFile = /\bRestSharp\b/.test(sourceText);
    this.restRequestVars = new Set(this.restSharpFile ? [...sourceText.matchAll(/\b(\w+)\s*=\s*new\s+(?:RestSharp\.)?RestRequest\b/g)].map((m) => m[1]!) : []);
    this.restRequestVerbs = new Map();
    if (this.restSharpFile) {
      for (const m of sourceText.matchAll(/\b(\w+)\.Method\s*=\s*(?:RestSharp\.)?Method\.(\w+)/g)) this.restRequestVerbs.set(m[1]!, m[2]!.toUpperCase());
      // `client.PostAsync(request)` overrides the request's own method, so a variable sent through one verb helper has that verb.
      const sent = new Map<string, Set<string>>();
      for (const m of sourceText.matchAll(/\.(?:Execute)?(Get|Post|Put|Delete|Patch|Head|Options)Async\s*(?:<[^<>()]*>)?\(\s*(\w+)\s*[,)]/g)) {
        if (!this.restRequestVars.has(m[2]!)) continue;
        (sent.get(m[2]!) ?? sent.set(m[2]!, new Set()).get(m[2]!)!).add(m[1]!.toUpperCase());
      }
      for (const [name, verbs] of sent) if (verbs.size === 1) this.restRequestVerbs.set(name, [...verbs][0]!);
    }
    this.flurlFile = /\bFlurl(?:\.Http)?\b/.test(sourceText);
    this.usesKafka = /\bConfluent\.Kafka\b|\bIConsumer\s*</.test(sourceText);
    this.usesDapr = /\bDapr\b|\bDaprClient\b/.test(sourceText);
    this.usesNServiceBus = /\bNServiceBus\b/.test(sourceText);
    this.cacheNames = new Set([...sourceText.matchAll(/\bIDistributedCache\s+(\w+)/g)].map((m) => m[1]!));
    this.constStrings = new Map();
    // A method's own `const string url = "…";` is a local of that method (read
    // below as a string local by its line), never a value of the whole file.
    const localConsts = new Set<number>();
    const lineAt = lineIndex(sourceText);
    if (/\bconst\s+string\b/.test(sourceText)) {
      for (const d of tree.rootNode.descendantsOfType("local_declaration_statement")) {
        if (d.text.startsWith("const")) localConsts.add(d.startPosition.row + 1);
      }
    }
    // `const string`, and a `readonly`/`static` string field initialized with a
    // literal (`protected readonly string _basePath = "internal/api";`).
    for (const m of sourceText.matchAll(/\b(?:const|readonly|static)\s+string\s+(\w+)\s*=\s*[@$]*"([^"]*)"\s*;/g)) {
      if (localConsts.size > 0 && localConsts.has(lineAt(m.index!))) continue;
      if (!this.constStrings.has(m[1]!)) this.constStrings.set(m[1]!, m[2]!);
    }
    // A field read from the environment with a default (`= Environment.GetEnvironmentVariable("TOPIC") ?? "orders"`) is its default.
    for (const m of sourceText.matchAll(/\b(?:readonly|static)\s+string\s+(\w+)\s*=\s*[^;]*?\?\?\s*"([^"]+)"\s*;/g)) {
      if (!this.constStrings.has(m[1]!)) this.constStrings.set(m[1]!, m[2]!);
    }
    this.pathHelpers = new Map();
    if (/\bstring\??\s+\w+\s*\(/.test(sourceText)) {
      for (const m of tree.rootNode.descendantsOfType(["method_declaration", "local_function_statement"])) {
        if (!m || !/^string\??$/.test((m.childForFieldName("returns") ?? m.childForFieldName("type"))?.text ?? "")) continue;
        const name = m.childForFieldName("name")?.text;
        const body = m.childForFieldName("body") ?? m.namedChildren.find((c) => c.type === "arrow_expression_clause");
        const returned = body?.type === "arrow_expression_clause"
          ? body.namedChildren[0]
          : body?.type === "block" ? body.namedChildren.filter((c) => c.type === "return_statement").at(-1)?.namedChildren[0] : undefined;
        if (!name || !returned?.text.includes('"') || this.pathHelpers.has(name)) continue;
        const params = (m.childForFieldName("parameters")?.namedChildren ?? [])
          .filter((p) => p.type === "parameter").map((p) => p.childForFieldName("name")?.text ?? "");
        this.pathHelpers.set(name, { params, expr: returned.text, line: returned.startPosition.row + 1 });
      }
    }
    this.stringLocals = [];
    // Each initializer as written (`$"api/v1/x"`, `GetPath(id) + "/x"`); `evalUri` reads it.
    for (const m of sourceText.matchAll(/\b(?:var|string)\s+(\w+)\s*=\s*([^;]+);/g)) {
      if (!m[2]!.includes('"') && !/^\s*(?:\w+|(?:string|String)\.Format|[\w.]*Combine(?:Uri|Url)\w*)\s*\(/.test(m[2]!)) continue;
      const line = lineAt(m.index!);
      this.stringLocals.push({ name: m[1]!, line, value: m[2]!.trim() });
    }
  }

  /** Swap a captured label for its file-local const value, when one exists. */
  private mqResolve(label: string | null): string | null {
    if (!label) return null;
    return this.constStrings.get(label) ?? label;
  }

  /**
   * Substitute file-level const-string interpolations into a URI template:
   * `{_basePath}/license` (+ `_basePath = "internal/api/v1"`) →
   * `internal/api/v1/license`. Runtime parts stay as `{param}` placeholders,
   * which is exactly the form the route linker normalizes for matching.
   */
  private substituteConsts(uri: string): string {
    return uri.replace(/\{(\w+)\}/g, (whole, name: string) => this.constStrings.get(name) ?? whole);
  }

  /**
   * Resolve an HttpClient call's URI argument: a string/interpolated literal
   * directly, or an identifier via the nearest preceding string local.
   */
  private resolveHttpUri(node: Node, index = 0): string | null {
    const callLine = node.startPosition.row + 1;
    const first = argumentNodes(node)[index]?.text.trim().replace(NAMED_ARG_RE, "").trim();
    const evaluated = first ? this.evalUri(first, callLine, 0) : null;
    const direct = evaluated ? null : extractFirstStringArg(node);
    const uri = evaluated ?? (direct ? this.substituteConsts(direct) : null);
    if (uri) return memberHoles(uri, node);
    // A helper handed its URL (`Task<T> Get<T>(string uri) => _httpClient.GetAsync(uri)`):
    // the parameter, as a hole each call site of the helper fills (`pathArgCalls`).
    if (first && /^[A-Za-z_]\w*$/.test(first) && this.nearestLocal(first, callLine) === null && enclosingParams(node).has(first)) {
      return `\${${first}}`;
    }
    return null;
  }

  /**
   * Calls handing a path to a method (`await Get<PersonViewModel>(uri, ct)`
   * with `var uri = $"{BasePath}/person/{id}"`): each argument as the URL it
   * evaluates to, null for one that states none. The core fills a helper's
   * `${uri}` with it (`expandRequestFactories`). Only calls with a path argument.
   */
  pathArgCallsOf(root: Node): PathArgCall[] {
    const out: PathArgCall[] = [];
    for (const inv of root.descendantsOfType("invocation_expression")) {
      const fn = inv.childForFieldName("function");
      // `_requestProvider.PostAsync(uri, …)` on a field or property of a declared type: that type's method.
      const object = fn?.type === "member_access_expression" ? fn.childForFieldName("expression") : null;
      const declared = object?.type === "identifier" ? (parameterType(inv, object.text)?.replace(/<[\s\S]*$/, "") ?? memberDeclaredType(inv, object.text)) : null;
      const receiverType = declared && declared !== "var" && /^[A-Z]/.test(declared.replace(/^.*\./, "")) ? declared : null;
      const name = fn?.type === "identifier" || fn?.type === "generic_name" ? fn
        : fn?.type === "member_access_expression" && (/^(?:this|base)$/.test(fn.firstChild?.type ?? "") || receiverType) ? fn.childForFieldName("name")
        : null;
      const callee = name?.text.replace(/<[\s\S]*$/, "");
      if (!callee) continue;
      const line = inv.startPosition.row + 1;
      const args = argumentNodes(inv).map((arg) => {
        const text = arg.text.trim().replace(NAMED_ARG_RE, "").trim();
        if (!/^[@$]*"|^[A-Za-z_]\w*$|^new\s+(?:System\.)?Uri\s*\(|^(?:string|String)\.Format\s*\(/.test(text)) return null;
        const v = this.evalUri(text, line, 0);
        return v && v.includes("/") ? memberHoles(v, inv) : null;
      });
      if (args.some((a) => a !== null)) out.push({ callee, args, line, ...(receiverType ? { receiverType } : {}) });
    }
    return out;
  }

  /**
   * The request a Flurl chain builds up to its send: a URL string or `new Url("…")`, or
   * `client.Request("clubs")` on a client, with each `AppendPathSegment(s)` added. Settings
   * (`SetQueryParam`, `WithHeader`, …) leave the path alone; any other step makes it unknown.
   */
  private flurlRequest(expr: Node | null, line: number): { target: string | null; client?: string } | null {
    const segments: string[] = [];
    const segment = (arg: Node): string => {
      const text = arg.text.trim().replace(NAMED_ARG_RE, "").trim();
      const lit = /^[@$]*"/.test(text) ? this.evalUri(text, line, 0) : null;
      return (lit ?? `{${text}}`).replace(/^\/+|(?<!\/)\/+$/g, "");
    };
    let cur = expr;
    while (cur?.type === "invocation_expression") {
      const f = cur.childForFieldName("function");
      const name = f?.type === "member_access_expression" ? f.childForFieldName("name")?.text.replace(/<.*$/, "") ?? "" : "";
      if (name === "AppendPathSegment" || name === "AppendPathSegments") segments.unshift(...argumentNodes(cur).map(segment));
      else if (name === "Request" && f?.type === "member_access_expression") {
        const owner = f.childForFieldName("expression");
        if (owner?.type !== "identifier" && owner?.type !== "member_access_expression") return null;
        segments.unshift(...argumentNodes(cur).map(segment));
        return { target: `/${segments.join("/")}`, client: owner.text.replace(/^this\./, "") };
      } else if (!FLURL_SETTINGS.test(name)) return null;
      cur = f?.type === "member_access_expression" ? f.childForFieldName("expression") : null;
    }
    if (!cur) return null;
    let root: string | null = null;
    if (/^string_literal$|^verbatim_string_literal$|^interpolated_string_expression$/.test(cur.type)) root = this.evalUri(cur.text, line, 0);
    else if (cur.type === "object_creation_expression" && /(?:^|\.)Url$/.test(cur.childForFieldName("type")?.text ?? "")) {
      const first = argumentNodes(cur)[0]?.text.trim();
      root = first ? this.evalUri(first, line, 0) : null;
    } else return null;
    if (root === null) return { target: null };
    return { target: [root.replace(/(?<!\/)\/+$/, ""), ...segments].join("/") };
  }

  /** The nearest string local named `name` assigned at or before `line`. */
  private nearestLocal(name: string, line: number): string | null {
    let best: { line: number; value: string } | null = null;
    for (const l of this.stringLocals) {
      if (l.name === name && l.line <= line && (!best || l.line > best.line)) best = l;
    }
    return best?.value ?? null;
  }

  /**
   * A URI expression as a template: string literals (holes resolved through
   * consts and path helpers), `+` concatenation, a path helper's call, a const
   * or string local. A piece it cannot state becomes a `{hole}`; an expression
   * that is nothing but such a piece states no URI (null).
   */
  private evalUri(expr: string, line: number, depth: number, bound?: Map<string, string>): string | null {
    if (depth > 4) return null;
    const pieces = splitConcat(expr);
    if (!pieces) return null;
    let out = "";
    let stated = false;
    for (const raw of pieces) {
      // `$"…?{qs}".TrimEnd('&', '?')`: a trim or case change leaves the path as written.
      const p = raw.trim().replace(/(?:\.(?:Trim(?:End|Start)?|ToLower(?:Invariant)?|ToUpper(?:Invariant)?)\([^()]*\))+$/, "");
      const lit = stringLiteralBody(p);
      const helper = /^(\w+)\s*\(([^()]*)\)$/.exec(p);
      if (lit !== null) {
        out += this.fillHoles(lit, line, depth, bound);
        stated = true;
      } else if (/^\w+$/.test(p) && bound?.has(p)) {
        out += bound.get(p)!;
        stated ||= !bound.get(p)!.startsWith("{");
      } else if (helper && this.pathHelpers.has(helper[1]!)) {
        const v = this.callHelper(helper[1]!, helper[2]!, line, depth, bound);
        if (v === null) return null;
        out += v;
        stated = true;
      } else if (/^new\s+(?:System\.)?Uri\s*\(/.test(p) && depth < 4) {
        // `new Uri("https://…")`, `new Uri(url)`: the URI it is built from.
        const inner = splitTopLevelArgs(p.slice(p.indexOf("(") + 1, p.lastIndexOf(")")))[0];
        const v = inner !== undefined ? this.evalUri(inner, line, depth + 1, bound) : null;
        if (v === null) return null;
        out += v;
        stated = true;
      } else if (/^(?:string|String)\.Format\s*\(/.test(p) && depth < 4) {
        // `string.Format(UrlTemplate, id)`: the template, each `{n}` the argument it names.
        const args = splitTopLevelArgs(p.slice(p.indexOf("(") + 1, p.lastIndexOf(")")));
        const fmt = args[0] !== undefined ? this.evalUri(args[0], line, depth + 1, bound) : null;
        if (fmt === null) return null;
        out += fmt.replace(/\{(\d+)(?::[^}]*)?\}/g, (_m, n: string) => {
          const arg = (args[Number(n) + 1] ?? "").replace(/\s+/g, "");
          return `{${/^[A-Za-z_][\w.]*$/.test(arg) ? arg : `arg${n}`}}`;
        });
        stated = true;
      } else if (COMBINE_CALL_RE.test(p) && this.combineCall(p, line, depth, bound) !== null) {
        out += this.combineCall(p, line, depth, bound)!;
        stated = true;
      } else if (/^\w+$/.test(p) && this.constStrings.has(p)) {
        out += this.fillHoles(this.constStrings.get(p)!, line, depth + 1);
        stated = true;
      } else if (/^\w+$/.test(p) && this.nearestLocal(p, line) !== null) {
        // A local whose initializer states no URI is a runtime part (`{name}`).
        const v = this.evalUri(this.nearestLocal(p, line)!, line, depth + 1);
        if (v !== null) stated = true;
        out += v ?? `{${p}}`;
      } else {
        out += `{${p}}`;
      }
    }
    return stated ? out : null;
  }

  /** Resolve the `{…}` holes of an interpolated template that name a const or a path helper. */
  private fillHoles(template: string, line: number, depth: number, bound?: Map<string, string>): string {
    return template.replace(/\{((?:[^{}"]|"[^"]*")+)\}/g, (whole, hole: string) => {
      const name = hole.split(":")[0]!.trim();
      if (bound?.has(name)) return bound.get(name)!;
      if (this.constStrings.has(name)) return this.fillHoles(this.constStrings.get(name)!, line, depth + 1);
      const helper = /^(\w+)\s*\(([^()]*)\)$/.exec(name);
      if (helper && this.pathHelpers.has(helper[1]!) && depth < 4) {
        return this.callHelper(helper[1]!, helper[2]!, line, depth, bound) ?? whole;
      }
      if (COMBINE_CALL_RE.test(hole.trim()) && depth < 4) return this.combineCall(hole.trim(), line, depth, bound) ?? whole;
      // `$"{uri}&api-version=2.0"`: a string local that states a URI is that URI.
      if (/^\w+$/.test(name) && !bound && depth < 4) {
        const local = this.nearestLocal(name, line);
        const v = local !== null ? this.evalUri(local, line, depth + 1) : null;
        if (v !== null) return v;
      }
      return whole;
    });
  }

  /**
   * A URI-combining helper (`UriHelper.CombineUri(base, $"{ApiUrlBase}/items")`, wherever it is
   * declared): its parts joined by one `/`, a part that states nothing a `{hole}`. Null when no
   * part states a path.
   */
  private combineCall(text: string, line: number, depth: number, bound?: Map<string, string>): string | null {
    const open = text.indexOf("(");
    const args = splitTopLevelArgs(text.slice(open + 1, text.lastIndexOf(")")));
    if (args.length < 2) return null;
    let stated = false;
    const parts = args.map((arg) => {
      const v = /^\w+$/.test(arg) && bound?.has(arg) ? bound.get(arg)! : this.evalUri(arg, line, depth + 1, bound);
      if (v !== null && !/^\{[^{}]*\}$/.test(v)) stated = true;
      return v ?? `{${arg.replace(/^this\./, "")}}`;
    });
    if (!stated) return null;
    return parts.map((part, i) => (i === 0 ? part.replace(/(?<!\/)\/+$/, "") : part.replace(/^\/+|(?<!\/)\/+$/g, ""))).join("/");
  }

  /**
   * A path helper's returned expression, each parameter bound to what the call
   * site hands it (`GetItemsUri(baseUrl, page)` → `baseUrl`'s value, `{page}`);
   * the helper's own locals are read where it returns.
   */
  private callHelper(name: string, argText: string, line: number, depth: number, bound?: Map<string, string>): string | null {
    const helper = this.pathHelpers.get(name)!;
    const args = argText.trim() ? argText.split(",").map((a) => a.trim()) : [];
    const binding = new Map<string, string>();
    helper.params.forEach((param, i) => {
      const arg = args[i];
      const v = arg === undefined ? null : /^\w+$/.test(arg) && bound?.has(arg) ? bound.get(arg)! : this.evalUri(arg, line, depth + 1, bound);
      binding.set(param, v ?? `{${arg !== undefined && /^\w+$/.test(arg) ? arg : param}}`);
    });
    return this.evalUri(helper.expr, helper.line, depth + 1, binding);
  }

  /**
   * A handler of one message type (`class StockHandler : IIntegrationEventHandler<OrderPaidEvent>`,
   * MassTransit `IConsumer<T>`, `IHandleMessages<T>`): its `Handle`/`Consume`
   * method consumes the type, the channel a bus routing by type name delivers on.
   */
  private messageHandlers(node: Node, sources: DataSourceInfo[]): void {
    const bases = node.namedChildren.find((c) => c.type === "base_list");
    if (!bases) return;
    const body = node.childForFieldName("body") ?? node.namedChildren.find((c) => c.type === "declaration_list");
    const methods = (body?.namedChildren ?? []).filter((m) => m.type === "method_declaration" && MQ_HANDLER_METHOD_RE.test(m.childForFieldName("name")?.text ?? ""));
    for (const base of bases.namedChildren) {
      const m = MQ_HANDLER_IFACE_RE.exec(base.text.replace(/^global::/, ""));
      if (!m) continue;
      const type = m[1]!.slice(m[1]!.lastIndexOf(".") + 1);
      // With several handled types, the method whose parameter names the type is its handler.
      const handler = methods.find((h) => (h.childForFieldName("parameters")?.text ?? "").includes(type)) ?? methods[0];
      sources.push(this.ds({
        kind: "queue-consume",
        name: `MQ: ${base.text.replace(/\s*<.*$/, "")}`,
        target: type,
        entity: type,
        line: (handler ?? node).startPosition.row + 1,
      }));
    }
  }

  /**
   * Dapr's `[Topic("pubsub", "club-created")]` on an action: the action consumes
   * the topic (the second argument — a literal, a file const or `Topics.ClubCreated`).
   */
  private daprSubscription(node: Node, sources: DataSourceInfo[]): void {
    const name = node.childForFieldName("name")?.text ?? node.namedChildren[0]?.text ?? "";
    if (!DAPR_TOPIC_ATTRIBUTE_RE.test(name)) return;
    const args = (node.namedChildren.find((c) => c.type === "attribute_argument_list")?.namedChildren ?? [])
      .filter((c) => c.type === "attribute_argument");
    // Positional only: the named properties (`DeadLetterTopic = "x"`) are not the topic.
    const positional = args.filter((a) => !/^\w+\s*[=:]/.test(a.text));
    const topic = this.routingKeyLabel(positional[1]?.namedChildren[positional[1].namedChildren.length - 1] ?? null);
    if (!topic) return;
    const member = enclosingMember(node);
    sources.push(this.ds({
      kind: "queue-consume",
      name: "Dapr: Topic",
      target: topic,
      entity: topic,
      line: (member ?? node).startPosition.row + 1,
    }));
  }

  /**
   * A consumer dispatching on the routing key of a delivered message
   * (`switch (message.RoutingKey) { case PlanRouting.TrainingCreated: … }`):
   * each constant case is a destination it consumes, named as the publisher
   * names it (`routingKeyAssignment`), so the two meet at one queue node.
   */
  private routingKeyCases(node: Node, sources: DataSourceInfo[]): void {
    const value = node.childForFieldName("value") ?? node.namedChildren[0];
    const subject = value?.type === "member_access_expression" ? value.childForFieldName("name")?.text : value?.text;
    if (!subject || !ROUTING_KEY_RE.test(subject)) return;
    const body = node.type === "switch_statement" ? node.childForFieldName("body") : node;
    for (const branch of body?.namedChildren ?? []) {
      if (branch.type !== "switch_section" && branch.type !== "switch_expression_arm") continue;
      for (const pattern of branch.namedChildren) {
        if (pattern.type !== "constant_pattern") continue;
        const label = this.routingKeyLabel(pattern.namedChildren[0] ?? null);
        if (!label) continue;
        sources.push(this.ds({
          kind: "queue-consume",
          name: "MQ: case RoutingKey",
          target: label,
          entity: label,
          line: pattern.startPosition.row + 1,
        }));
      }
    }
  }

  /**
   * A consumer that filters on the routing key (`if (routingKey != MatchPlayedMessage.RoutingKey) return;`,
   * `ea.RoutingKey == "league.match.played"`): it consumes that key.
   */
  private routingKeyComparison(node: Node, sources: DataSourceInfo[]): void {
    const op = node.childForFieldName("operator")?.text ?? node.children.find((c) => !c.isNamed)?.text;
    if (op !== "==" && op !== "!=") return;
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    // The subject is a variable (`routingKey`, `ea.RoutingKey`); `MatchPlayedMessage.RoutingKey` is a class's constant.
    const subjectOf = (n: Node | null): string | undefined => {
      if (n?.type === "identifier") return n.text;
      if (n?.type !== "member_access_expression" || /^[A-Z]/.test(n.childForFieldName("expression")?.text ?? "")) return undefined;
      return n.childForFieldName("name")?.text;
    };
    const keyed = (n: Node | null): boolean => ROUTING_KEY_RE.test(subjectOf(n) ?? "");
    const other = keyed(left) ? right : keyed(right) ? left : null;
    // `routingKey == otherKey` names no key; neither does a comparison of two subjects.
    if (!other || keyed(other)) return;
    const label = this.routingKeyLabel(other);
    if (!label) return;
    sources.push(this.ds({
      kind: "queue-consume",
      name: "MQ: routing key filter",
      target: label,
      entity: label,
      line: node.startPosition.row + 1,
    }));
  }

  /**
   * A routing key the code decides on (`routingKey = PlanRouting.TrainingCreated;`):
   * what it publishes, however it hands the message on — straight to the
   * channel or through an outbox table a relay drains.
   */
  private routingKeyAssignment(node: Node, sources: DataSourceInfo[]): void {
    const left = node.childForFieldName(node.type === "assignment_expression" ? "left" : "name");
    if (left?.type !== "identifier" || !ROUTING_KEY_RE.test(left.text)) return;
    const right = node.type === "assignment_expression"
      ? node.childForFieldName("right")
      : node.namedChildren.find((c) => c.id !== left.id) ?? null;
    const label = this.routingKeyLabel(right);
    if (!label) return;
    sources.push(this.ds({
      kind: "queue-publish",
      name: "MQ: routing key",
      target: label,
      entity: label,
      line: node.startPosition.row + 1,
    }));
  }

  /**
   * A routing key as a destination label: a string literal, a file const's
   * value, or a constant member written `Class.Member` (its value is usually
   * composed in another file, and both sides spell it the same way).
   */
  private routingKeyLabel(node: Node | null): string | null {
    if (!node) return null;
    if (node.type === "string_literal" || node.type === "verbatim_string_literal") {
      const m = /^@?"([^"{}]+)"$/.exec(node.text);
      return m ? m[1]! : null;
    }
    if (node.type === "identifier") return this.constStrings.get(node.text) ?? null;
    if (node.type === "member_access_expression" && /^(?:[\w.]+\.)?[A-Z]\w*\.[A-Z]\w*$/.test(node.text.replace(/^global::/, ""))) {
      return node.text.split(".").slice(-2).join(".");
    }
    return null;
  }

  /**
   * The EF access an invocation is, when it is one (see `visitNode`). A statement in a generic class whose set is
   * the class's type parameter (`DataContext.Set<T>().Where(…).ExecuteDelete()`, `_db.Add(t)` with `t` a `T`)
   * names no entity but the parameter (`entityTypeParameter`): the data-flow reach closes it over each caller's
   * type argument.
   */
  private efRow(node: Node): DataSourceInfo | null {
    const row = this.efRowOf(node);
    if (row?.routine || row?.entityProducer) return row;
    return this.efRowOpen(node, row) ?? this.entityTypedWrite(node, row);
  }

  /** A write of an entity-typed argument on a context (`_db.Add(club)`): the row states the type as written (`entityType`); the project pass joins it to the entity set. */
  private entityTypedWrite(node: Node, row: DataSourceInfo | null): DataSourceInfo | null {
    if (row?.entity) return row;
    const fn = node.childForFieldName("function");
    const fullName = fn ? this.fullCallName(fn) : null;
    if (!fn || !fullName) return row;
    const method = fullName.split(".").pop()!.replace(/<.*$/, "");
    const type = this.writtenType(node, fullName, method);
    if (!type || !/^[A-Z]\w*$/.test(type)) return row;
    if (row) return { ...row, entityType: type };
    return this.ds({ kind: "database", name: `EF: ${method}`, target: null, entityType: type, access: "write", line: node.startPosition.row + 1 });
  }

  /** The row of a statement on the class's own type parameter (`entityTypeParameter`), else null. */
  private efRowOpen(node: Node, row: DataSourceInfo | null): DataSourceInfo | null {
    const params = this.classTypeParameters(node);
    // A row naming the class's own type parameter as its entity (`Set<T>()` read as a table `T`) is the open form.
    const named = row?.entity || null;
    if (named && !params.has(named)) return null;
    const fn = node.childForFieldName("function");
    const fullName = fn ? this.fullCallName(fn) : null;
    if (!fn || !fullName) return null;
    const method = fullName.split(".").pop()!.replace(/<.*$/, "");
    const open = this.openSetParameter(node, fn, fullName, method, params) ?? named;
    if (!open) return null;
    if (row) {
      const { entity: _entity, ...rest } = row;
      return { ...rest, entityTypeParameter: open };
    }
    return this.ds({ kind: "database", name: `EF: ${method}`, target: null, entityTypeParameter: open, ...(method === "AddOrUpdate" ? { access: "write" as const } : efAccess(method, node)), line: node.startPosition.row + 1 });
  }

  /** The type parameters of the class around `node`, less any the enclosing method declares again. */
  private classTypeParameters(node: Node): Set<string> {
    const params = new Set((enclosingTypeDecl(node)?.namedChildren.find((c) => c.type === "type_parameter_list")?.namedChildren ?? []).map((t) => t.text));
    for (const t of enclosingMember(node)?.namedChildren.find((c) => c.type === "type_parameter_list")?.namedChildren ?? []) params.delete(t.text);
    return params;
  }

  /**
   * The class type parameter an EF statement's set is: the chain starts at `<context>.Set<T>()` through any
   * query operators, at a field declared `DbSet<T>`, or is a set write (`Add`, `Remove`, `AttachRange`…) on a
   * context-named receiver whose argument is declared `T`, or a collection of it. Null for any other statement,
   * for a method's own type parameter and outside an EF file.
   */
  private openSetParameter(node: Node, fn: Node, fullName: string, method: string, params: Set<string>): string | null {
    // EF 6's `Set<T>().AddOrUpdate(key, item)` extension: an upsert only when it runs on a set (a dictionary has one too).
    const upsert = method === "AddOrUpdate";
    if (!upsert && !EF_READ_METHODS.has(method) && !EF_WRITE_METHODS.has(method)) return null;
    if (params.size === 0) return null;
    // `<context>.Set<T>()` at the start of the chain, `.Where(…)`, `.AsNoTracking()`… between it and the statement.
    for (let cur: Node | null = fn.childForFieldName("expression"); cur;) {
      if (cur.type === "invocation_expression") {
        const f = cur.childForFieldName("function");
        const name = f?.type === "member_access_expression" ? f.childForFieldName("name") : null;
        const arg = name?.type === "generic_name" && /^Set$/.test(name.namedChildren[0]?.text ?? "") && argumentNodes(cur).length === 0
          ? name.namedChildren.find((c) => c.type === "type_argument_list")?.namedChildren : null;
        // A file with no sign of EF needs the context's name on the receiver (`cache.Set<T>()` is no entity set).
        const owner = f?.type === "member_access_expression" ? f.childForFieldName("expression") : null;
        if (arg?.length === 1 && params.has(arg[0]!.text) && (this.efFile || CONTEXT_RECEIVER.test(owner?.text.replace(/^this\./, "") ?? "") || DBCONTEXT_SUFFIX.test(parameterType(node, owner?.text ?? "") ?? ""))) return arg[0]!.text;
        cur = f?.type === "member_access_expression" ? f.childForFieldName("expression") : null;
      } else if (cur.type === "member_access_expression") cur = cur.childForFieldName("expression");
      else break;
    }
    const base = chainBase(fn);
    const held = base !== null ? this.dbSetParams.get(base) : undefined;
    if (held && params.has(held)) return held;
    if (upsert) return null;
    // `_context.Add(item)`: the argument's declared type names the set.
    const type = this.writtenType(node, fullName, method);
    return type !== null && params.has(type) ? type : null;
  }

  /**
   * The declared type of the first argument of a set write on a context-named receiver (`_db.Add(club)` with
   * `Club club`; a collection's element type: `List<Club>`, `Club[]`), as written; null for any other statement.
   * A list's or dictionary's `Add` is none: the receiver must be named like a context.
   */
  private writtenType(node: Node, fullName: string, method: string): string | null {
    const parts = fullName.replace(/^this\./, "").split(".");
    if (!EF_SET_WRITES.has(method) || parts.length !== 2 || !CONTEXT_RECEIVER.test(parts[0]!)) return null;
    const arg = argumentNodes(node)[0]?.namedChildren[0];
    let declared = arg?.type === "identifier" ? parameterType(node, arg.text) : null;
    // `var club = new Club(…)`: the constructed type is the local's.
    if (declared === "var" && arg) declared = this.constructedType(node, arg.text);
    if (!declared) return null;
    const bare = declared.replace(/\s+/g, "").replace(/\?$/, "");
    return /^(\w+)\[\]$/.exec(bare)?.[1] ??
      /^(?:[\w.]+\.)?(?:IEnumerable|IList|List|ICollection|IReadOnlyCollection|IReadOnlyList|HashSet)<(\w+)>$/.exec(bare)?.[1] ?? bare;
  }

  /** The type a local named `name` in the member around `node` is constructed as (`var club = new Club()`), else null. */
  private constructedType(node: Node, name: string): string | null {
    const member = enclosingMember(node);
    for (const d of member?.descendantsOfType("variable_declarator") ?? []) {
      if (!d || (d.childForFieldName("name") ?? d.namedChildren[0])?.text !== name) continue;
      const init = d.namedChildren.find((c) => c.type === "object_creation_expression" || c.type === "implicit_object_creation_expression");
      return init?.type === "object_creation_expression" ? init.childForFieldName("type")?.text ?? null : null;
    }
    return null;
  }

  private efRowOf(node: Node): DataSourceInfo | null {
    const fn = node.childForFieldName("function");
    const fullName = fn ? this.fullCallName(fn) : null;
    if (!fn || !fullName) return null;
    // `db.Query<PlayerRow>("SELECT …").ToList()` is Dapper over SQL, not an EF set.
    if (/\bQuery(?:First|Single)?(?:OrDefault)?\s*<[^>]*>\s*\(\s*[@$]*"/.test(node.text)) return null;
    const parts = fullName.split(".");
    const method = parts[parts.length - 1]!.replace(/<.*$/, "");
    if (!EF_READ_METHODS.has(method) && !EF_WRITE_METHODS.has(method)) return null;
    const receiver = parts.length > 1 ? parts[parts.length - 2]! : "";
    const root = parts[0]!;
    const base = chainBase(fn);
    // `ClubsQuery(id).ExecuteDeleteAsync()`: a call of a query helper of this class runs on the set the helper is over.
    const helperSet = NON_ENTITY_EF_METHODS.has(method) ? null : this.queryHelperEntity(fn, node);
    if (helperSet) {
      const own = efAccess(method, node);
      if (own.access) return this.ds({ kind: "database", name: `EF: ${method}`, target: helperSet, entity: helperSet, ...own, line: node.startPosition.row + 1 });
    }
    const local = base !== null ? this.efLocals.get(`${enclosingMember(node)?.id}:${base}`) : undefined;
    if (base !== null && (this.dbSetNames.has(base) || local)) {
      const entity = local ?? this.dbSetNames.get(base) ?? undefined;
      return this.ds({
        kind: "database",
        name: `EF: ${method}`,
        target: entity ?? base,
        ...(entity ? { entity } : {}),
        ...efAccess(method, node),
        line: node.startPosition.row + 1,
      });
    }
    const contextNamed = (seg: string) =>
      DBCONTEXT_SUFFIX.test(seg) ||
      seg === "_context" || seg === "context" || seg === "Context" || seg === "db" ||
      seg === "_db" || seg === "dbContext" || seg === "_dbContext" || seg === "DbContext";
    // The context may sit behind a member: `services.Context.CatalogItems…` (an
    // `[AsParameters] CatalogServices`), `this.uow.Db.Orders…`.
    // A `context` declared as one of the framework's own contexts (an MVC
    // `ValueProviderFactoryContext`, an `HttpContext`) holds no entity sets.
    if (FRAMEWORK_CONTEXT_TYPE.test(parameterType(node, root) ?? "")) return null;
    if (parts.slice(1, -1).some((seg) => FRAMEWORK_CONTEXT_MEMBERS.has(seg.replace(/\(.*$/, "")))) return null;
    const looksLikeEf = contextNamed(root) || parts.slice(1, -2).some((seg) => contextNamed(seg.replace(/\(.*$/, "")));
    // `_repo.Active().ExecuteUpdateAsync(…)`: a bulk write on the query another class's method returns — its entity is
    // the method's declared `IQueryable<Club>`, which the project pass reads (`DataSourceInfo.entityProducer`).
    if (!looksLikeEf && BULK_WRITE_METHODS.has(method)) {
      const producer = this.queryProducer(fn, node);
      if (producer) return this.ds({ kind: "database", name: `EF: ${method}`, target: null, entityProducer: producer, access: "write", line: node.startPosition.row + 1 });
    }
    if (looksLikeEf || method === "SaveChanges" || method === "SaveChangesAsync" ||
        method === "FromSqlRaw" || method === "FromSqlInterpolated" || method === "FromSql" ||
        method === "ExecuteSqlRaw" || method === "ExecuteSqlInterpolated") {
      // Walk the receiver chain back to the `<context>.<DbSet>` access so the
      // entity resolves even when the EF method sits at the END of a fluent
      // chain — `_db.Owners.Include(..).OrderBy(..).ToListAsync()` would
      // otherwise take `OrderBy(..)`'s text as the receiver ("Name)") and
      // never identify the Owners DbSet. The DbSet name is the touched
      // entity; `attributeDataAccessToSymbols` matches it (case-insensitive,
      // singular/plural) to the ER node, bridging the trace to the data model.
      // `Database.ExecuteSqlRaw("EXEC usp_SignPlayer @p0", id)`, `Players.FromSqlRaw("EXEC usp_Squad")`.
      const raw = /^(?:FromSql|ExecuteSql)/.test(method) ? extractFirstStringArg(node) : null;
      const routine = raw !== null ? routineCalled(raw) : null;
      if (routine) return this.ds({ kind: "database", name: `EF: ${method}`, target: routine, routine: true, line: node.startPosition.row + 1 });
      const dbSet = resolveEfDbSet(fn);
      const entity = dbSet && !NON_ENTITY_EF_METHODS.has(method) ? dbSet : undefined;
      return this.ds({
        kind: "database",
        name: `EF: ${method}`,
        target: dbSet ?? receiver ?? null,
        ...(entity ? { entity } : {}),
        ...efAccess(method, node),
        line: node.startPosition.row + 1,
      });
    }
    return null;
  }

  /**
   * The type and method a chain starts from when it starts at `<receiver>.<Method>(…)` on a field, property or
   * parameter of a declared type, through nothing but query composition (`Where`, `OrderBy`, `AsNoTracking`…) —
   * `_repo.Active().Where(…).ExecuteUpdateAsync` is `ClubRepository`'s `Active`. Null for any other start.
   */
  private queryProducer(fn: Node, at: Node): { type: string; method: string; receiver?: string } | null {
    let node: Node | null = fn.type === "member_access_expression" ? fn.childForFieldName("expression") : null;
    while (node?.type === "invocation_expression") {
      const f: Node | null = node.childForFieldName("function");
      if (f?.type !== "member_access_expression") return null;
      const expr = f.childForFieldName("expression");
      const nameNode = f.childForFieldName("name");
      const name = nameNode?.type === "generic_name" ? nameNode.namedChildren[0]?.text : nameNode?.text;
      if (!expr || !name) return null;
      const isThis = (n: Node | null | undefined) => n?.type === "this" || n?.type === "this_expression"; // an anonymous `this` token in current grammars
      if (expr.type === "identifier" || isThis(expr) || (expr.type === "member_access_expression" && isThis(expr.childForFieldName("expression")))) {
        const receiver = expr.type === "identifier" ? expr.text : expr.type === "member_access_expression" ? expr.childForFieldName("name")?.text : null;
        const declared = receiver ? parameterType(at, receiver) ?? memberDeclaredType(at, receiver) : null;
        const type = declared?.replace(/<[\s\S]*$/, "").trim().split(".").pop() ?? "";
        // A receiver this class does not declare may be a member of a base class (`BaseController.Clubs`): the project
        // pass finds its type there (`receiver`, no `type` yet).
        if (!declared && receiver && /^[A-Za-z_]\w*$/.test(receiver)) return { type: "", method: name, receiver };
        return /^[A-Z]\w*$/.test(type) && !DBCONTEXT_SUFFIX.test(type) ? { type, method: name } : null;
      }
      if (!QUERY_COMPOSERS.has(name)) return null;
      node = expr;
    }
    return null;
  }

  /**
   * The set a chain starts from when it starts at a call of a query helper — a method of the enclosing class
   * (`ClubsQuery(id)`, `this.ClubsQuery(id)`) declared to return `IQueryable<T>` — else null. A same-named helper of
   * another class is none of these.
   */
  private queryHelperEntity(fn: Node, at: Node): string | null {
    if (this.queryHelpers.size === 0) return null;
    const name = queryHelperCalled(fn);
    const owner = name ? enclosingType(at) : null;
    const members = name && owner ? this.queryHelpers.get(`${owner.id}:${name}`) : undefined;
    if (!members) return null;
    const sets = new Set<string | null>(members.map((m) => this.queryHelperSet(m)));
    return sets.size === 1 ? [...sets][0] ?? null : null;
  }

  /** The set one query helper is over: what its returned expressions query, else the entity its declared type names. */
  private queryHelperSet(member: Node): string | null {
    if (this.queryHelperSets.has(member.id)) return this.queryHelperSets.get(member.id)!;
    if (this.queryHelpersOpen.has(member.id)) return null; // a helper that returns a call of itself
    this.queryHelpersOpen.add(member.id);
    const body = member.childForFieldName("body");
    const returned: Node[] = [];
    if (body?.type === "arrow_expression_clause") {
      const e = body.namedChildren[0];
      if (e) returned.push(e);
    } else if (body) {
      for (const r of body.descendantsOfType("return_statement")) {
        if (enclosingMember(r)?.id !== member.id) continue;
        const e = r.namedChildren[0];
        if (e) returned.push(e);
      }
    }
    const sets = new Set<string | null>();
    for (const expr of returned) sets.add(this.returnedSet(expr, member));
    let set: string | null = sets.size === 1 ? [...sets][0] ?? null : null;
    if (!set && sets.size === 1) {
      // A body that states no set (a parameter handed through): the declared `IQueryable<Club>` names the entity.
      const type = (member.childForFieldName("returns") ?? member.childForFieldName("type"))?.text.replace(/\s+/g, "") ?? "";
      const m = /I(?:Ordered|Includable)?Queryable<([\w.]+?)(?:,[\w.<>]+)?>|DbSet<([\w.]+)>/.exec(type);
      const declared = m ? (m[1] ?? m[2])!.slice((m[1] ?? m[2])!.lastIndexOf(".") + 1) : null;
      set = declared && /^[A-Z]/.test(declared) && !/^T(?:[A-Z][a-z]\w*)?$/.test(declared) ? declared : null;
    }
    this.queryHelpersOpen.delete(member.id);
    this.queryHelperSets.set(member.id, set);
    return set;
  }

  /** The set a returned expression queries: a set or a call chain on one, or a local of the member initialized by one. */
  private returnedSet(expr: Node, member: Node): string | null {
    let value: Node | undefined = expr;
    while (value?.type === "cast_expression" || value?.type === "parenthesized_expression") {
      value = value.type === "cast_expression" ? value.childForFieldName("value") ?? undefined : value.namedChildren[0];
    }
    if (!value) return null;
    if (value.type !== "identifier") return this.efSetOf(value, value);
    const seen = new Set<string>();
    let name = value.text;
    for (let hop = 0; hop < 3 && !seen.has(name); hop++) {
      seen.add(name);
      const decl = member.descendantsOfType("variable_declarator").find((d) => (d.childForFieldName("name") ?? d.namedChildren[0])?.text === name);
      let init: Node | undefined = decl?.namedChildren[decl.namedChildren.length - 1];
      while (init?.type === "cast_expression" || init?.type === "parenthesized_expression") {
        init = init.type === "cast_expression" ? init.childForFieldName("value") ?? undefined : init.namedChildren[0];
      }
      if (!decl || !init || init.id === decl.id) return null;
      if (init.type !== "identifier") return this.efSetOf(init, decl);
      name = init.text;
    }
    return null;
  }

  /** `var q = <a query on a set>;`: remember which set the local holds. */
  private recordEfLocal(declarator: Node): void {
    const name = declarator.childForFieldName("name")?.text ?? declarator.namedChildren.find((c) => c.type === "identifier")?.text;
    let value: Node | undefined = declarator.namedChildren[declarator.namedChildren.length - 1];
    // `(IQueryable<Club>)services.Context.Clubs`: the cast names the interface, the value is the set.
    while (value?.type === "cast_expression" || value?.type === "parenthesized_expression") {
      value = value.type === "cast_expression" ? value.childForFieldName("value") ?? undefined : value.namedChildren[0];
    }
    if (!name || !value) return;
    const scope = enclosingMember(declarator)?.id;
    // `var brandScope = items;`: another name for a set local.
    const entity = value.type === "identifier" ? this.efLocals.get(`${scope}:${value.text}`) ?? null : this.efSetOf(value, declarator);
    if (entity) this.efLocals.set(`${scope}:${name}`, entity);
  }

  /**
   * The set an expression queries: `_context.Clubs`, `_context.Set<Club>()`,
   * either followed by query operators, a DbSet field, or a local holding one.
   * Null for anything else.
   */
  private efSetOf(expr: Node, at: Node): string | null {
    const fn = expr.type === "invocation_expression" ? expr.childForFieldName("function") : expr;
    if (!fn) return null;
    const viaHelper = this.queryHelperEntity(expr, at);
    if (viaHelper) return viaHelper;
    const base = chainBase(fn);
    if (base !== null && this.dbSetNames.has(base)) return this.dbSetNames.get(base) ?? null;
    const local = base !== null ? this.efLocals.get(`${enclosingMember(at)?.id}:${base}`) : undefined;
    if (local) return local;
    const segments = (this.fullCallName(fn) ?? "").split(".");
    const root = segments[0]!;
    if (segments.slice(1, -1).some((seg) => FRAMEWORK_CONTEXT_MEMBERS.has(seg.replace(/\(.*$/, "")))) return null;
    // `services.Context.Clubs`: a set read off a context a holder carries.
    if (expr.type === "member_access_expression" && segments.length > 2 && /^(?:[Cc]ontext|\w+Context|Db)$/.test(segments[segments.length - 2]!)) {
      return cleanEntityName(segments[segments.length - 1]!);
    }
    if (!/^(?:_?(?:db)?[Cc]ontext|\w+Context|_?db|_?dbContext)$/.test(root)) return null;
    // `_context.Set<Club>()` itself names its set; a query operator on one walks back to it.
    const own = fn.childForFieldName("name");
    if (expr.type === "invocation_expression" && own?.type === "generic_name" && /^Set</.test(own.text)) return cleanEntityName(own.text);
    if (expr.type === "invocation_expression") return resolveEfDbSet(fn);
    return cleanEntityName(fn.childForFieldName("name")?.text ?? null);
  }

  /** True when this invocation is the receiver of a later EF access in the same chain. */
  private efCallFollows(node: Node): boolean {
    let cur: Node = node;
    for (;;) {
      const member = cur.parent;
      if (member?.type !== "member_access_expression" || member.childForFieldName("expression")?.id !== cur.id) return false;
      const call = member.parent;
      if (call?.type !== "invocation_expression" || call.childForFieldName("function")?.id !== member.id) return false;
      if (this.efRow(call)) return true;
      cur = call;
    }
  }

  protected visitNode(node: Node, sources: DataSourceInfo[]): void {
    // A Refit interface: each `[Get("/x")]` method is a request through the client registered for it.
    if (node.type === "interface_declaration") {
      if (this.refitFile) {
        for (const c of refitInterfaceCalls(node)) {
          sources.push(this.ds({ kind: "api-call", name: c.verb, target: c.target, line: c.line, column: c.column, baseRef: { kind: "client", key: c.client } }));
        }
      }
      return;
    }
    if (node.type === "class_declaration" || node.type === "record_declaration") {
      this.messageHandlers(node, sources);
      return;
    }
    if (node.type === "attribute") {
      if (this.usesDapr) this.daprSubscription(node, sources);
      return;
    }
    if (node.type === "switch_statement" || node.type === "switch_expression") {
      this.routingKeyCases(node, sources);
      return;
    }
    if (node.type === "binary_expression") {
      this.routingKeyComparison(node, sources);
      return;
    }
    if (node.type === "assignment_expression" || node.type === "variable_declarator") {
      this.routingKeyAssignment(node, sources);
      if (node.type === "variable_declarator") this.recordEfLocal(node);
      return;
    }
    // LINQ query syntax: each `from x in <set>` / `join y in <set>` reads that set.
    if (node.type === "from_clause" || node.type === "join_clause") {
      const inAt = node.children.findIndex((c) => c.type === "in");
      const source = inAt >= 0 ? node.children.slice(inAt + 1).find((c) => c.isNamed) : undefined;
      const entity = source ? this.efSetOf(source, node) : null;
      if (entity) sources.push(this.ds({ kind: "database", name: `EF: ${node.type === "join_clause" ? "join" : "from"}`, target: entity, entity, access: "read", line: node.startPosition.row + 1 }));
      return;
    }
    // `CleanData(load, _context.Clubs.RemoveRange, ct)`: a set's write method handed
    // over as a delegate runs on that set.
    if (node.type === "argument") {
      const value = node.namedChildren[node.namedChildren.length - 1];
      const method = value?.type === "member_access_expression" ? value.childForFieldName("name")?.text ?? "" : "";
      const set = EF_SET_WRITES.has(method) ? value!.childForFieldName("expression") : null;
      const entity = set ? this.efSetOf(set, node) : null;
      if (entity) sources.push(this.ds({ kind: "database", name: `EF: ${method}`, target: entity, entity, ...access(method, EF_ACCESS), line: node.startPosition.row + 1 }));
      return;
    }
    // RestSharp: `new RestRequest("clubs/{id}", Method.Post)` is the request, whatever sends it.
    if (node.type === "object_creation_expression" && this.restSharpFile && /(?:^|\.)RestRequest$/.test(node.childForFieldName("type")?.text ?? "")) {
      const args = argumentNodes(node);
      const first = args[0]?.text.trim().replace(NAMED_ARG_RE, "").trim();
      const stated = /^(?:RestSharp\.)?Method\.(\w+)$/.exec(args[1]?.text.trim().replace(NAMED_ARG_RE, "").trim() ?? "")?.[1]?.toUpperCase();
      let holder: Node | null = node.parent;
      while (holder && !/^(?:variable_declarator|assignment_expression|argument|statement|expression_statement)$|_statement$/.test(holder.type)) holder = holder.parent;
      const local = holder && /^(?:variable_declarator|assignment_expression)$/.test(holder.type) ? /^[\w.]*?(\w+)\s*=/.exec(holder.text)?.[1] : undefined;
      const sender = holder?.type === "argument" ? holder.parent?.parent : null;
      const sentBy = sender?.type === "invocation_expression" ? /^(?:Execute)?(Get|Post|Put|Delete|Patch|Head|Options)Async$/.exec(sender.childForFieldName("function")?.text.replace(/<.*$/, "").replace(/^.*\./, "") ?? "")?.[1]?.toUpperCase() : undefined;
      const verb = sentBy ?? (local ? this.restRequestVerbs.get(local) : undefined) ?? stated ?? "GET";
      const target = first && /^[@$]*"/.test(first) ? this.evalUri(first, node.startPosition.row + 1, 0) : null;
      if (first) sources.push(this.ds({ kind: "api-call", name: verb, target, line: node.startPosition.row + 1, column: node.startPosition.column }));
      return;
    }
    if (node.type !== "invocation_expression") return;

    const fn = node.childForFieldName("function");
    if (!fn) return;
    // MQTTnet: `new MqttApplicationMessageBuilder().WithTopic("stadium/home/score")` publishes; `WithTopicFilter("stadium/+/score")`
    // or `WithTopicFilter(f => f.WithTopic("stadium/#"))` subscribes. The filter is kept as written.
    if (this.mqttFile && fn.type === "member_access_expression") {
      const mqttMethod = fn.childForFieldName("name")?.text;
      let inFilter = false;
      for (let up: Node | null = node.parent, hops = 0; up && hops < 6 && mqttMethod === "WithTopic"; up = up.parent, hops++) {
        if (up.type === "invocation_expression") { inFilter = /\.WithTopicFilter$/.test(up.childForFieldName("function")?.text ?? ""); break; }
      }
      if (mqttMethod === "WithTopicFilter" || mqttMethod === "WithTopic") {
        const argText = argumentNodes(node)[0]?.text.trim() ?? "";
        let topic: string | null = /^\$?@?"([^"{}]+)"$/.exec(argText)?.[1] ?? null;
        let ref: string | undefined;
        if (topic === null && /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(argText)) {
          // A constant: this file's (declared once), else a PascalCase or `Type.Name` one another class declares, for the project pass.
          const declared = [...node.tree.rootNode.text.matchAll(new RegExp(String.raw`\b(?:const|static\s+readonly|readonly\s+static)\s+string\s+${escapeRegex(argText)}\s*=\s*"([^"\\]*)"\s*;`, "g"))];
          const bare = argText.includes(".") ? [] : declared;
          if (bare.length === 1) topic = bare[0]![1]!;
          else if (bare.length === 0 && /^(?:[A-Z]\w*\.)*[A-Z]\w*$/.test(argText)) ref = argText;
        }
        const subscribes = mqttMethod === "WithTopicFilter" || inFilter || /TopicFilterBuilder|\bSubscribe/.test(fn.childForFieldName("expression")?.text ?? "");
        if ((topic !== null && /^[\w./+#-]+$/.test(topic)) || ref) {
          sources.push({ ...this.ds({ kind: subscribes ? "queue-consume" : "queue-publish", name: `MQTT: ${subscribes ? "subscribe" : "publish"}`, target: ref ? null : topic, line: node.startPosition.row + 1 }), ...(ref ? { targetRef: ref } : {}), topicSyntax: "mqtt" });
          return;
        }
      }
    }
    // Flurl: a URL string or `new Url(…)` extended with path segments, then sent.
    if (this.flurlFile && fn.type === "member_access_expression") {
      const verb = FLURL_SEND.exec(fn.childForFieldName("name")?.text.replace(/<.*$/, "") ?? "")?.[1];
      const flurl = verb ? this.flurlRequest(fn.childForFieldName("expression"), node.startPosition.row + 1) : null;
      if (verb && flurl) {
        sources.push(this.ds({ kind: "api-call", name: verb.toUpperCase(), target: flurl.target, line: node.startPosition.row + 1, column: node.startPosition.column, ...(flurl.client ? { client: flurl.client } : {}) }));
        return;
      }
    }
    const fullName = this.fullCallName(fn);
    if (!fullName) return;

    const parts = fullName.split(".");
    // Strip an explicit type argument off the method token so generic calls
    // (`GetFromJsonAsync<Owner>`, `Query<Account>`) match the method-name sets.
    const method = parts[parts.length - 1]!.replace(/<.*$/, "");
    const receiver = parts.length > 1 ? parts[parts.length - 2]! : "";
    const root = parts[0]!;

    // ASP.NET Core Identity: a manager's `FindByNameAsync` / `CreateAsync` / `GetRolesAsync` runs on the identity
    // tables of the project's `IdentityDbContext<TUser>`, which `TUser` / `TRole` name.
    if (this.identityManagers.size > 0) {
      const at = parts[0] === "this" ? 1 : 0;
      const manager = this.identityManagers.get(parts[at] ?? "");
      if (manager && parts.length === at + 2) {
        const hit = identityAccess(manager.kind, method);
        if (hit) {
          sources.push(this.ds({ kind: "database", name: `Identity: ${method}`, target: manager.entity, entity: manager.entity, access: hit, line: node.startPosition.row + 1 }));
          return;
        }
      } else if (manager && parts.length > at + 2 && (parts[at + 1] === "Users" || parts[at + 1] === "Roles")) {
        // One row per query: the outermost call of the chain.
        if (node.parent?.type === "member_access_expression") return;
        sources.push(this.ds({ kind: "database", name: `Identity: ${parts[at + 1]}`, target: manager.entity, entity: manager.entity, access: "read", line: node.startPosition.row + 1 }));
        return;
      }
    }

    // A set handed to a join reads that table too: `.Join(context.Chapters, …)`.
    if ((method === "Join" || method === "GroupJoin") && parts.length >= 2) {
      const set = contextSetOf(argumentNodes(node)[0]?.namedChildren[0] ?? null);
      if (set && !FRAMEWORK_CONTEXT_TYPE.test(parameterType(node, set.root) ?? "")) {
        sources.push(this.ds({ kind: "database", name: `EF: ${method}`, target: set.set, entity: set.set, joined: true, access: "read", line: node.startPosition.row + 1 }));
      }
    }

    // A project's own extension on a set (`context.AppUsers.Includes(flags)`,
    // `context.Fixtures.GetTopCounts(…)`) reads it: the receiver is the set itself.
    if (this.efFile && !EF_READ_METHODS.has(method) && !EF_WRITE_METHODS.has(method) && parts.length === 3 && /^[A-Z]/.test(method)) {
      const set = contextSetOf(fn.childForFieldName("expression") ?? null);
      // A lambda's `context` (`(src, dest, context) => context.Mapper.Map(…)`) is the framework's, not a DbContext.
      if (set && !FRAMEWORK_CONTEXT_TYPE.test(parameterType(node, set.root) ?? "") && !lambdaParameter(node, set.root) && !this.efCallFollows(node)) {
        sources.push(this.ds({ kind: "database", name: `EF: ${method}`, target: set.set, entity: set.set, access: "read", line: node.startPosition.row + 1 }));
        return;
      }
    }

    // EF Core / EF 6 — DbContext.Set<T>(), context.Entities.Where(), SaveChanges()
    if (EF_READ_METHODS.has(method) || EF_WRITE_METHODS.has(method) || method === "AddOrUpdate") {
      const row = this.efRow(node);
      if (row) {
        // `FromSqlRaw("SELECT * FROM clubs …")`, `Database.ExecuteSqlRaw("UPDATE players SET …")`: the statement's own
        // tables, beside the context row (which names no entity for raw SQL). Read wherever the call sits in a chain.
        const raw = /^(?:FromSql|ExecuteSql)/.test(method) ? extractFirstStringArg(node) : null;
        const rawHit = raw !== null && !routineCalled(raw) ? tableFrom(raw) : null;
        if (raw !== null && rawHit && /^(?:SELECT|INSERT|UPDATE|DELETE|MERGE)/.test(rawHit.verb)) {
          const name = `EF SQL: ${rawHit.verb.split(" ")[0]}`;
          const line = node.startPosition.row + 1;
          if (!this.efCallFollows(node)) sources.push(row);
          sources.push(this.ds({
            kind: "database",
            name,
            target: rawHit.table,
            entity: rawHit.table,
            access: rawHit.verb === "SELECT" ? "read" : "write",
            line,
          }));
          sources.push(...joinedTableRows(raw, rawHit.table, name, line));
          return;
        }
        // One row per query: `_db.Owners.Where(..).Include(..).ToListAsync()` is
        // one access, recorded on the outermost EF operator of the chain.
        if (!this.efCallFollows(node)) {
          const whereFields = csharpWhereFields(node);
          sources.push(whereFields ? { ...row, whereFields } : row);
        }
        return;
      }
    }

    // EF Core migration data fixes — `migrationBuilder.Sql(@"INSERT INTO ""Roles"" …")`, and
    // FluentMigrator's `Execute.Sql("DELETE FROM \"Config\" …")`: one row per DML statement whose
    // table resolves (DDL is the schema, not data).
    const fluent = root === "Execute";
    if (method === "Sql" && (/^_?migrationBuilder$/i.test(root) || fluent) && parts.length === 2) {
      const raw = argumentNodes(node)[0]?.namedChildren[0];
      const sql = raw?.type === "verbatim_string_literal" ? raw.text.slice(2, -1).replace(/""/g, '"')
        : raw?.type === "string_literal" ? raw.text.slice(1, -1).replace(/\\(.)/g, "$1")
        : null;
      for (const stmt of sql?.split(";") ?? []) {
        const hit = tableFrom(stmt);
        if (!hit || !/^(?:SELECT|INSERT|UPDATE|DELETE|MERGE)/.test(hit.verb)) continue;
        const name = `${fluent ? "Migration" : "EF migration"}: ${hit.verb.split(" ")[0]}`;
        sources.push(this.ds({
          kind: "database",
          name,
          target: hit.table,
          entity: hit.table,
          access: hit.verb === "SELECT" ? "read" : "write",
          line: node.startPosition.row + 1,
        }));
        sources.push(...joinedTableRows(stmt, hit.table, name, node.startPosition.row + 1));
      }
      return;
    }

    // Dapper — IDbConnection.Query / Execute, on a connection-named receiver, or any receiver
    // handed a statement (`using var mapper = _database.OpenConnection(); mapper.Execute("DELETE FROM …")`).
    const dapperSql = DAPPER_METHODS.has(method) ? extractFirstStringArg(node) : null;
    // `conn.Execute("usp_SignPlayer", args, commandType: CommandType.StoredProcedure)`, `Query("EXEC usp_X @a")`.
    const dapperRoutine = dapperSql !== null ? routineCalled(dapperSql, /CommandType\.StoredProcedure\b/.test(node.text)) : null;
    if (DAPPER_METHODS.has(method) &&
        (root === "connection" || root === "_connection" || root === "conn" ||
         /Connection$/.test(root) || (parts.length > 2 && /^_?conn(?:ection)?$|Connection$/.test(receiver)) ||
         (dapperSql !== null && (tableFrom(dapperSql) !== null || dapperRoutine !== null)))) {
      if (dapperRoutine) {
        sources.push(this.ds({ kind: "database", name: `Dapper: ${method}`, target: dapperRoutine, routine: true, line: node.startPosition.row + 1 }));
        return;
      }
      const sql = dapperSql;
      const hit = sql ? tableFrom(sql) : null;
      // A generic repository's own statement (`$"DELETE FROM \"{_table}\""`, `_insertSql`, `sql.RawSql` of a
      // `builder.AddDeleteTemplate(typeof(TModel))`): the table is whatever a caller closes the parameter over.
      const bound = hit ? null : boundModelParameter(node);
      if (bound) {
        sources.push(this.ds({
          kind: "database", name: `Dapper: ${method}`, target: null, entityTypeParameter: bound.parameter,
          ...(bound.access ? { access: bound.access } : access(method, DAPPER_ACCESS)), line: node.startPosition.row + 1,
        }));
        return;
      }
      // The store is the table the statement names, never the statement's text.
      sources.push(this.ds({
        kind: "database",
        name: `Dapper: ${method}`,
        target: hit?.table ?? null,
        ...(hit ? { entity: hit.table } : {}),
        ...access(method, DAPPER_ACCESS),
        line: node.startPosition.row + 1,
      }));
      if (sql && hit) sources.push(...joinedTableRows(sql, hit.table, `Dapper: ${method}`, node.startPosition.row + 1));
      return;
    }

    // Raw ADO.NET — SqlCommand / SqlConnection, or a local a data source made a command
    // (`var cmdRead = dataSource.CreateCommand(sql)`, `CreateSelectCommand(…)`).
    if (ADO_METHODS.has(method) &&
        (root === "cmd" || root === "command" || /Command$/.test(root) ||
         root === "connection" || /Connection$/.test(root) ||
         root === "adapter" || /Adapter$/.test(root) || isCommandLocal(node, root))) {
      const routine = adoCommandRoutine(node, receiver);
      if (routine) {
        sources.push(this.ds({ kind: "database", name: `ADO.NET: ${method}`, target: routine, routine: true, line: node.startPosition.row + 1 }));
        return;
      }
      const hit = adoCommandTable(node, receiver);
      sources.push(this.ds({
        kind: "database",
        name: `ADO.NET: ${method}`,
        target: hit?.table ?? null,
        ...(hit ? { entity: hit.table } : {}),
        ...access(method, ADO_ACCESS),
        line: node.startPosition.row + 1,
      }));
      if (hit?.sql) sources.push(...joinedTableRows(hit.sql, hit.table, `ADO.NET: ${method}`, node.startPosition.row + 1));
      return;
    }

    // NHibernate — session.Query<T>(), session.Get<T>(id)
    if ((method === "Query" || method === "Get" || method === "Load" ||
         method === "Save" || method === "Update" || method === "Delete" ||
         method === "SaveOrUpdate" || method === "Merge") &&
        (root === "session" || root === "_session" || /Session$/.test(root))) {
      sources.push(this.ds({
        kind: "database",
        name: `NHibernate: ${method}`,
        target: receiver || null,
        ...access(method, NHIBERNATE_ACCESS),
        line: node.startPosition.row + 1,
      }));
      return;
    }

    // RabbitMQ — raw client calls. `BasicPublish(Async)` / `BasicConsume(Async)`
    // exist only on RabbitMQ.Client channels, so the method name alone is
    // trusted. Exchange/queue names are frequently config-driven
    // (`_eventConsumerConfiguration.Queue`) — the argument's source text is
    // still captured as the destination label so publishers and consumers that
    // name the same config member meet at one queue node.
    if (MQ_RAW_PUBLISH.has(method)) {
      const args = argumentNodes(node);
      // Routing key: a literal is trusted as-is; a bare identifier only counts
      // when it resolves through a file-local const (a runtime variable does not
      // name the event).
      const rkLiteral = mqArgLabel(args, "routingKey", 1, /* literalOnly */ true);
      const rk = rkLiteral ?? this.constStrings.get(mqArgLabel(args, "routingKey", 1) ?? "") ?? null;
      sources.push(this.ds({
        kind: "queue-publish",
        name: `RabbitMQ: ${method}`,
        target: this.mqResolve(mqArgLabel(args, "exchange", 0)),
        ...(rk ? { entity: rk } : {}),
        line: node.startPosition.row + 1,
      }));
      return;
    }
    if (MQ_RAW_CONSUME.has(method)) {
      sources.push(this.ds({
        kind: "queue-consume",
        name: `RabbitMQ: ${method}`,
        target: this.mqResolve(mqArgLabel(argumentNodes(node), "queue", 0)),
        line: node.startPosition.row + 1,
      }));
      return;
    }

    // Dapr pub/sub: `daprClient.PublishEventAsync("pubsub", "club-created", club)` publishes on
    // the topic (the second argument); the component name only picks the broker, so a
    // subscriber's `[Topic("pubsub", "club-created")]` meets it at the topic.
    // `.WithTopic("pubsub", "club-created")` subscribes a minimal-API endpoint.
    if (this.usesDapr && (DAPR_PUBLISH_METHODS.has(method) || method === "WithTopic") && parts.length >= 2) {
      const args = argumentNodes(node);
      const named = args.find((a) => /^topicName\s*:/.test(a.text));
      const topicArg = named ?? (args[1] && !NAMED_ARG_RE.test(args[1].text) ? args[1] : undefined);
      const topic = this.routingKeyLabel(topicArg?.namedChildren[topicArg.namedChildren.length - 1] ?? null);
      if (topic) {
        const publish = method !== "WithTopic";
        // The message type, when the data is constructed in place (`new ClubCreated(…)`).
        const data = publish ? args.slice(2).map((a) => a.namedChildren[a.namedChildren.length - 1]).find((e) => e?.type === "object_creation_expression") : undefined;
        const entity = data?.childForFieldName("type")?.text.replace(/<.*$/, "").split(".").pop() ?? null;
        sources.push(this.ds({
          kind: publish ? "queue-publish" : "queue-consume",
          name: `Dapr: ${method}`,
          target: topic,
          entity: entity ?? topic,
          line: node.startPosition.row + 1,
        }));
        return;
      }
    }

    // NServiceBus: `session.Send(new FixturePlayed())`, `context.Publish(new X())`,
    // `endpoint.Publish<X>()` route by the message type, which the
    // `IHandleMessages<X>` handlers consume. Gated on the file using NServiceBus,
    // on a session/context/endpoint-shaped receiver.
    if (this.usesNServiceBus && NSB_SEND_RE.test(method) && NSB_RECEIVER_RE.test(receiver || root) && !MQ_RECEIVER_DENY_RE.test(root)) {
      const generic = /<\s*([\w.]+)\s*>$/.exec(parts[parts.length - 1]!)?.[1];
      const types = generic ? [generic.slice(generic.lastIndexOf(".") + 1)] : messageTypes(argumentNodes(node)[0] ?? null);
      if (types.length > 0) {
        for (const type of new Set(types)) {
          sources.push(this.ds({ kind: "queue-publish", name: `NServiceBus: ${method}`, target: type, entity: type, line: node.startPosition.row + 1 }));
        }
        return;
      }
    }

    // Broker-publisher wrappers — `_eventPublisher.PublishAsync(...)`,
    // `producer.ProduceAsync(msg, GrantExpiringMessage.RoutingKey, ct)`. Real
    // codebases publish through an injected wrapper, not the raw channel; this
    // is the business-level publish site a screen→…→event trace terminates at.
    // Gated on a broker-shaped receiver so MediatR's in-process
    // `_mediator.Publish(...)` never counts.
    const busReceiver = (r: string) => MQ_PUBLISHER_RECEIVER_RE.test(r) || MQ_CAMEL_BUS_RE.test(r);
    if (
      MQ_WRAPPER_PUBLISH_RE.test(method) &&
      (busReceiver(root) || busReceiver(receiver)) &&
      !MQ_RECEIVER_DENY_RE.test(root) && !MQ_RECEIVER_DENY_RE.test(receiver)
    ) {
      const args = argumentNodes(node);
      // The routing key handed over (`MatchPlayedMessage.RoutingKey`) is the destination a
      // consumer filtering on the same key names; the exchange is bound inside the wrapper.
      const keyArg = args.map((a) => a.namedChildren[a.namedChildren.length - 1] ?? null)
        .find((e) => e?.type === "member_access_expression" && /^[A-Z]/.test(e.childForFieldName("expression")?.text ?? "") && ROUTING_KEY_RE.test(e.childForFieldName("name")?.text ?? ""));
      const key = keyArg ? this.routingKeyLabel(keyArg) : null;
      // No key and no topic literal: a bus routing by message type delivers to the
      // handlers of the type constructed here (`var e = new MatchPlayedEvent(…); bus.PublishAsync(e)`).
      const types = key || args.some((a) => /^[@$]*"/.test(a.text.trim())) ? [] : messageTypes(args[0] ?? null);
      if (types.length > 0) {
        for (const type of types) {
          sources.push(this.ds({ kind: "queue-publish", name: `MQ: ${method}`, target: type, entity: type, line: node.startPosition.row + 1 }));
        }
        return;
      }
      const entity = mqMessageEntity(args);
      sources.push(this.ds({
        kind: "queue-publish",
        name: `MQ: ${method}`,
        target: key,
        ...(entity ? { entity } : {}),
        line: node.startPosition.row + 1,
      }));
      return;
    }

    // An integration event handed to a service that stores or publishes it
    // (`_integrationEventService.AddAndSaveEventAsync(orderStartedEvent)`, an
    // outbox a relay drains later): the business site of the publish.
    if (MQ_OUTBOX_METHOD_RE.test(method) && !MQ_RECEIVER_DENY_RE.test(root) && !MQ_RECEIVER_DENY_RE.test(receiver)) {
      const types = argumentNodes(node).flatMap((a) => messageTypes(a)).filter((t) => INTEGRATION_EVENT_RE.test(t));
      for (const type of new Set(types)) {
        sources.push(this.ds({ kind: "queue-publish", name: `MQ: ${method}`, target: type, entity: type, line: node.startPosition.row + 1 }));
      }
      if (types.length > 0) return;
    }

    // A project's typed query helpers: `_database.Query<Trophy>(builder)`, `_database.QueryJoined<Trophy, TrophyImage>(…)`
    // (the type arguments are the tables read), and a repository subclass's inherited
    // `Query(x => x.TrophyId == id)`, which reads the model its base is closed over (`: BasicRepository<Trophy>`).
    if (REPOSITORY_QUERY_RE.test(method)) {
      const own = enclosingTypeDecl(node);
      const typeParams = new Set((own?.namedChildren.find((c) => c.type === "type_parameter_list")?.namedChildren ?? []).map((t) => t.text));
      // …and the enclosing generic method's own (`static IEnumerable<T> Query<T>(…) => db.Query<T>(sql)`).
      for (const t of enclosingMember(node)?.namedChildren.find((c) => c.type === "type_parameter_list")?.namedChildren ?? []) typeParams.add(t.text);
      const generic = fn.type === "member_access_expression" ? fn.childForFieldName("name") : fn.type === "generic_name" ? fn : null;
      const typeArgs = generic?.type === "generic_name"
        ? (generic.namedChildren.find((c) => c.type === "type_argument_list")?.namedChildren ?? []).map((t) => t.text.replace(/<.*$/, "").split(".").pop()!)
        : [];
      // `db.Query<Trophy>("SELECT … FROM \"Trophies\"")` is Dapper: the SQL names the table, the type is the row's shape.
      const sqlFirst = /^\s*[@$]*"/.test(argumentNodes(node)[0]?.text ?? "");
      const onDatabase = !sqlFirst && (/^_?(?:database|db|dataContext)$/i.test(receiver) || /\bIDatabase$/.test(parameterType(node, receiver) ?? ""));
      const models = typeArgs.length > 0 && onDatabase
        ? typeArgs
        : (!receiver || receiver === "this" || receiver === "base") && own ? [repositoryModel(own)].filter((m): m is string => !!m) : [];
      const concrete = models.filter((m) => /^[A-Z]\w*$/.test(m) && !typeParams.has(m));
      concrete.forEach((entity, i) => sources.push(this.ds({
        kind: "database", name: `${receiver ? `${receiver}.` : ""}${method}`, target: entity, entity, access: "read",
        ...(i > 0 ? { joined: true } : {}), line: node.startPosition.row + 1,
      })));
      if (concrete.length > 0) return;
      // A generic repository's own read (`_database.Query<TModel>(…)` in `BasicRepository<TModel>`):
      // the table is whatever a caller's type closes `TModel` over, bound along the call chain.
      const open = typeArgs.length === 1 && onDatabase && typeParams.has(typeArgs[0]!) ? typeArgs[0]! : null;
      if (open) {
        sources.push(this.ds({
          kind: "database", name: `${receiver}.${method}`, target: null, entityTypeParameter: open, access: "read", line: node.startPosition.row + 1,
        }));
        return;
      }
    }

    // StackExchange.Redis: `db.HashGetAsync(key, field)`, `db.StringSetAsync(key, value)` on an
    // `IDatabase` — a read or a write of the Redis store, by the command's verb.
    if (this.usesRedis && REDIS_COMMAND_RE.test(method) && (/^_?(?:db|redis|database|cache|store)$/i.test(receiver) ||
      /\bIDatabase(?:Async)?$/.test(parameterType(node, receiver) ?? ""))) {
      sources.push(this.ds({
        kind: "database",
        name: `Redis: ${method}`,
        target: "redis",
        store: true,
        line: node.startPosition.row + 1,
        access: REDIS_READ_RE.test(method) ? "read" : "write",
      }));
      return;
    }

    // Confluent.Kafka: `_consumer.Subscribe(topic)` on an `IConsumer<,>` consumes that topic.
    if (method === "Subscribe" && this.usesKafka && /consumer/i.test(receiver)) {
      const arg = argumentNodes(node)[0]?.namedChildren.at(-1) ?? null;
      const label = arg?.type === "identifier" || arg?.type === "string_literal" || arg?.type === "member_access_expression" ? this.routingKeyLabel(arg) : null;
      sources.push(this.ds({ kind: "queue-consume", name: "MQ: Kafka Subscribe", target: label ?? arg?.text ?? null, line: node.startPosition.row + 1 }));
      return;
    }

    // ASP.NET's `IDistributedCache` (Redis, SQL Server or memory behind it): a key-value store.
    if (this.cacheNames.has(receiver) && /^(?:Get|Set|Remove|Refresh)(?:String)?(?:Async)?$/.test(method)) {
      sources.push(this.ds({
        kind: "database",
        name: `Cache: ${method}`,
        target: "distributed-cache",
        store: true,
        line: node.startPosition.row + 1,
        access: /^Get/.test(method) ? "read" : "write",
      }));
      return;
    }

    // Settings store — ISettingsProvider.GetSetting / SetSetting. Distinctive
    // names; treated as I/O on the synthetic "Settings" resource.
    if (SETTINGS_METHODS.has(method)) {
      sources.push(this.ds({
        kind: "database",
        name: `Settings: ${method}`,
        target: "settings",
        entity: "Settings",
        line: node.startPosition.row + 1,
      }));
      return;
    }

    // Clipboard — IClipboard.(Get|Set)Clipboard*Async.
    if (CLIPBOARD_METHOD_RE.test(method)) {
      sources.push(this.ds({
        kind: "database",
        name: `Clipboard: ${method}`,
        target: "clipboard",
        entity: "Clipboard",
        line: node.startPosition.row + 1,
      }));
      return;
    }

    // File storage — IFileStorage.PickOpenFileAsync / OpenWriteFile / … . The
    // generic verbs require a file-storage-shaped receiver; the Pick*/temp-file
    // methods are distinctive enough to trust on name alone.
    if (
      FILE_STORAGE_METHODS.has(method) ||
      (FILE_STORAGE_RECEIVER_METHODS.has(method) &&
        (FILE_STORAGE_RECEIVER_RE.test(root) || FILE_STORAGE_RECEIVER_RE.test(receiver)))
    ) {
      sources.push(this.ds({
        kind: "database",
        name: `FileStorage: ${method}`,
        target: "file-storage",
        entity: "FileStorage",
        line: node.startPosition.row + 1,
      }));
      return;
    }

    // HttpClient — GetAsync, PostAsync, etc. The generic verbs (`GetAsync`,
    // `DeleteAsync`, `SendAsync`, …) collide with repository/service method
    // names (`_repo.DeleteAsync(id)`, `_service.GetAsync(id)`), so gate them on
    // an HttpClient-shaped receiver. The JSON/string/byte/stream variants
    // (`GetFromJsonAsync`, `PostAsJsonAsync`, …) are HttpClient-specific and
    // trusted without a receiver check.
    if (HTTP_CLIENT_METHODS.has(method)) {
      const httpish = HTTP_RECEIVER_RE.test(root) || HTTP_RECEIVER_RE.test(receiver);
      // A bare `GetStreamAsync(…)` is a method of the class itself (an overload, an extension's own
      // helper), never HttpClient's, which is always called on an instance.
      const ownMethod = !receiver || receiver === "this" || receiver === "base";
      // A SignalR hub's `Clients.All.SendAsync("receiveMessage", …)` pushes to connected browsers.
      const hubPush = (root === "Clients" || /(?:^|\.)Clients$/.test(parts.slice(0, -2).join("."))) &&
        /^(?:All|Caller|Others|Group|Groups|Client|Clients|User|Users|AllExcept|OthersInGroup|GroupExcept)\b/.test(receiver);
      if (!ownMethod && !hubPush && (!HTTP_AMBIGUOUS_METHODS.has(method) || httpish)) {
        // Which registered client the call goes through — its base address
        // says which service the relative URI is relative to.
        // `client.GetAsync(request)` on a RestRequest hands over the request `new RestRequest(…)` already is.
        if (this.restSharpFile && this.sendsRestRequest(argumentNodes(node)[0] ?? null)) return;
        const client = csharpCallClient(node, root);
        const reads = /^(?:Get|Send)/.test(method) ? csharpResponseReads(node) : undefined;
        const body = /^(?:Post|Put|Patch)AsJsonAsync$/.test(method) ? csharpJsonBody(node) : null;
        // `SendAsync(request)` sends what the request message was built with.
        const request = method === "SendAsync" ? requestMessageOf(argumentNodes(node)[0] ?? null) : null;
        const verb = request ? requestVerb(request) : null;
        const target = request ? this.resolveHttpUri(request, 1) : this.resolveHttpUri(node);
        sources.push(this.ds({
          kind: "api-call",
          name: verb ? `${verb} ${target ?? method}` : method,
          target,
          line: node.startPosition.row + 1,
          column: node.startPosition.column,
          ...(client ? { baseRef: client } : {}),
          ...(reads ? { responseReads: reads } : {}),
          ...(body ? { requestBody: body } : {}),
        }));
      }
      return;
    }

    // Configuration / environment access — IConfiguration["KEY"] / Environment.GetEnvironmentVariable
    if (method === "GetEnvironmentVariable" && root === "Environment") {
      sources.push(this.ds({
        kind: "env",
        name: "GetEnvironmentVariable",
        target: extractFirstStringArg(node),
        line: node.startPosition.row + 1,
      }));
    }
  }

  private sendsRestRequest(arg: Node | null): boolean {
    const text = arg?.text.trim().replace(NAMED_ARG_RE, "").trim() ?? "";
    return /^new\s+(?:RestSharp\.)?RestRequest\b/.test(text) || this.restRequestVars.has(text);
  }

  /** Build a dot-qualified call name from `function` field of an invocation. */
  private fullCallName(node: Node): string | null {
    if (node.type === "identifier") return node.text;
    if (node.type === "member_access_expression" || node.type === "member_expression") {
      const expr = node.childForFieldName("expression");
      const name = node.childForFieldName("name");
      const left = expr ? this.fullCallName(expr) : null;
      const right = name?.text ?? "";
      if (!right) return left;
      return left ? `${left}.${right}` : right;
    }
    if (node.type === "generic_name") {
      return node.childForFieldName("name")?.text ?? node.text.split("<")[0]!;
    }
    return node.text;
  }
}

/**
 * EF methods that operate on the context/connection, not a specific entity set
 * (`SaveChanges`, raw SQL on `context.Database`) — no entity is attributed.
 */
const NON_ENTITY_EF_METHODS = new Set([
  "SaveChanges", "SaveChangesAsync",
  "FromSqlRaw", "FromSqlInterpolated", "FromSql",
  "ExecuteSqlRaw", "ExecuteSqlInterpolated", "ExecuteSqlRawAsync", "ExecuteSqlInterpolatedAsync",
]);

/** Context members that are not entity sets (raw-SQL / migration surfaces). */
/**
 * A framework context's own members (an endpoint filter's `context.Arguments`, an
 * OpenAPI transformer's `context.Description`, an MVC filter's `context.ActionArguments`):
 * a chain through one is no EF access.
 */
const FRAMEWORK_CONTEXT_MEMBERS = new Set([
  "Arguments", "Description", "HttpContext", "ActionArguments", "ActionDescriptor", "RouteData", "ModelState",
  "ApplicationServices", "RequestServices",
]);
const NON_DBSET_MEMBERS = new Set(["Database", "Model", "ChangeTracker", "Entry", ...FRAMEWORK_CONTEXT_MEMBERS]);

/**
 * Resolve the `DbSet` an EF call ultimately operates on by walking the receiver
 * chain of a member-access `function` node down to its `<root>.<DbSet>` base,
 * peeling intermediate fluent invocations (`.Where(..)`, `.Include(..)`, …).
 * Returns the (generic-unwrapped) DbSet/entity name, or null when the base isn't
 * a `<identifier>.<member>` access (e.g. `context.SaveChanges()`,
 * `context.Database.ExecuteSqlRaw(..)`, or a local `dbSet` variable we can't
 * attribute). `Set<T>()` is unwrapped to its type argument `T`.
 */
function resolveEfDbSet(fnNode: Node): string | null {
  let node: Node | null = fnNode.childForFieldName("expression") ?? null;
  // The member to the right of the one being looked at: the DbSet when the
  // base member is the context itself (`services.Context.CatalogItems`).
  let right: string | null = null;
  while (node) {
    if (node.type === "invocation_expression") {
      node = node.childForFieldName("function");
      right = null;
      continue;
    }
    if (node.type === "member_access_expression" || node.type === "member_expression") {
      const expr = node.childForFieldName("expression");
      const name = node.childForFieldName("name");
      if (!expr) return null;
      if (expr.type === "identifier" || expr.type === "identifier_name" || expr.type === "this_expression") {
        // Base of the chain: `<root>.<member>`. The member is the DbSet — unless
        // it is the context the root carries, and the DbSet is the next one.
        if (right && /^(?:_?(?:db)?[Cc]ontext|\w+Context|Db)$/.test(name?.text ?? "")) return cleanEntityName(right);
        return cleanEntityName(name?.text ?? null);
      }
      right = name?.text ?? null;
      node = expr; // descend further left
      continue;
    }
    return null; // generic_name / element_access / unexpected — give up.
  }
  return null;
}

/**
 * The name a member chain starts from: `_set` in `_set.Where(..).ToList`,
 * `this._set.Add`. Null when the chain starts anywhere else.
 */
function chainBase(fnNode: Node): string | null {
  let node: Node | null = fnNode;
  let member: string | null = null;
  while (node) {
    if (node.type === "invocation_expression") {
      node = node.childForFieldName("function");
      member = null;
      continue;
    }
    if (node.type === "member_access_expression") {
      member = node.childForFieldName("name")?.text ?? null;
      node = node.childForFieldName("expression") ?? node.firstChild;
      continue;
    }
    if (node.type === "identifier") return node.text;
    // `this.x` (an anonymous `this` token in current grammars).
    if (node.type === "this" || node.type === "this_expression") return member;
    return null;
  }
  return null;
}

/** StackExchange.Redis `IDatabase` commands: the data-type prefix, then the operation. */
const REDIS_COMMAND_RE = /^(?:String|Hash|List|Set|SortedSet|Key|Stream|Geo|HyperLogLog)[A-Z]\w*?(?:Async)?$/;
const REDIS_READ_RE = /^(?:String|Hash|List|Set|SortedSet|Key|Stream|Geo|HyperLogLog)(?:Get\w*|Exists|Length|Range\w*|Scan|Members|Contains|Keys|Values|Score|Rank|Read\w*|Ttl|TimeToLive|Type|Position|Distance|Search\w*|RandomMember\w*|Index)(?:Async)?$/;

/** Contexts ASP.NET and friends hand to a callback: never a `DbContext`. */
const FRAMEWORK_CONTEXT_TYPE = /(?:Http|Action|Filter|Factory|Binding|Executing|Executed|Exception|Result|View|Page|Controller|Validated|Validation|Token\w*|Message|Endpoint|Authorization|Hub|Execution|Logging|Rewrite|Redirect)Context$/;

/**
 * Per member: name → declared type of its parameters and locals, first declaration in document order winning.
 * Keyed by tree, then member id, so nothing survives into the next file's tree.
 */
const MEMBER_LOCAL_TYPES = new WeakMap<object, Map<number, Map<string, string | null>>>();

function localTypesOfMember(member: Node): Map<string, string | null> {
  let perTree = MEMBER_LOCAL_TYPES.get(member.tree);
  if (!perTree) MEMBER_LOCAL_TYPES.set(member.tree, (perTree = new Map()));
  let types = perTree.get(member.id);
  if (types) return types;
  types = new Map();
  for (const p of member.descendantsOfType(["parameter", "variable_declaration"])) {
    if (!p) continue;
    if (p.type === "parameter") {
      const name = p.childForFieldName("name")?.text;
      if (name !== undefined && !types.has(name)) types.set(name, p.childForFieldName("type")?.text ?? null);
    } else {
      const type = p.childForFieldName("type")?.text ?? null;
      for (const d of p.namedChildren) {
        if (d?.type !== "variable_declarator") continue;
        const name = (d.childForFieldName("name") ?? d.namedChildren[0])?.text;
        if (name !== undefined && !types.has(name)) types.set(name, type);
      }
    }
  }
  perTree.set(member.id, types);
  return types;
}

/** The declared type of a parameter or local named `name` in the member around `node`, as written. */
function parameterType(node: Node, name: string): string | null {
  const member = enclosingMember(node);
  if (!member) return null;
  return localTypesOfMember(member).get(name) ?? null;
}

/**
 * The declared type of a field or property named `name` of the class around
 * `node`, generics dropped (`private readonly IRequestProvider _requestProvider;`);
 * null for a local or parameter of that name, or none.
 */
function memberDeclaredType(node: Node, name: string): string | null {
  if (parameterType(node, name)) return null;
  let cls: Node | null = node.parent;
  while (cls && cls.type !== "class_declaration" && cls.type !== "record_declaration" && cls.type !== "struct_declaration") cls = cls.parent;
  if (!cls) return null;
  let perTree = CLASS_MEMBER_TYPES.get(cls.tree);
  if (!perTree) CLASS_MEMBER_TYPES.set(cls.tree, (perTree = new Map()));
  let types = perTree.get(cls.id);
  if (!types) perTree.set(cls.id, (types = new Map()));
  const held = types.get(name);
  if (held !== undefined) return held;
  const found = classMemberType(cls, name);
  types.set(name, found);
  return found;
}

/** Per class (by tree, then class id), name → the declared type `memberDeclaredType` found for it, null when none. */
const CLASS_MEMBER_TYPES = new WeakMap<object, Map<number, Map<string, string | null>>>();

function classMemberType(cls: Node, name: string): string | null {
  const body = cls.childForFieldName("body");
  for (const m of body?.namedChildren ?? []) {
    if (m?.type === "field_declaration") {
      const decl = m.namedChildren.find((c) => c?.type === "variable_declaration");
      if (decl?.namedChildren.some((d) => d?.type === "variable_declarator" && (d.childForFieldName("name") ?? d.namedChildren[0])?.text === name)) {
        return decl.childForFieldName("type")?.text.replace(/<[\s\S]*$/, "") ?? null;
      }
    } else if (m?.type === "property_declaration" && m.childForFieldName("name")?.text === name) {
      return m.childForFieldName("type")?.text.replace(/<[\s\S]*$/, "") ?? null;
    }
  }
  return null;
}

/** A call of a URI-combining helper: `UriHelper.CombineUri(…)`, `CombineUrl(…)`. */
const COMBINE_CALL_RE = /^(?:[\w.]+\.)?Combine(?:Uri|Url)\w*\s*\([\s\S]*\)$/;

/** Arguments of a call's text, split at top-level commas (parentheses and strings kept whole). */
function splitTopLevelArgs(text: string): string[] {
  return splitTopLevelWith(text, { quotes: "\"'", escapes: "\"'", trim: true });
}

/** The method, constructor or accessor a node sits in. */
function enclosingMember(node: Node): Node | null {
  let cur: Node | null = node.parent;
  while (cur && !MEMBER_SCOPES.has(cur.type)) cur = cur.parent;
  return cur;
}

/** A member declared to return a query: `IQueryable<T>` and its ordered / including forms, a `DbSet<T>`, or a task of one. */
const QUERY_HELPER_TYPE = /^(?:(?:[\w.]+\.)?(?:Task|ValueTask)<)?(?:[\w.]+\.)?(?:I(?:Ordered|Includable)?Queryable|I?DbSet)</;

/** The innermost class, record, struct or interface `node` sits in. */
function enclosingType(node: Node): Node | null {
  let cur: Node | null = node.parent;
  while (cur && !["class_declaration", "record_declaration", "struct_declaration", "record_struct_declaration", "interface_declaration"].includes(cur.type)) cur = cur.parent;
  return cur;
}

/**
 * The name of the method a chain starts at when it starts at a call of a bare or `this.` method
 * (`ClubsQuery(id).Where(..).ExecuteDeleteAsync`): `ClubsQuery`. Null when it starts at anything else — a receiver
 * (`_repo.Active()` is `_repo`'s), a set, a local.
 */
function queryHelperCalled(fn: Node): string | null {
  let node: Node | null = fn;
  while (node) {
    if (node.type === "invocation_expression") {
      const f: Node | null = node.childForFieldName("function");
      if (f?.type === "identifier") return f.text;
      if (f?.type === "generic_name") return f.namedChildren[0]?.text ?? null;
      if (f?.type === "member_access_expression" && ["this", "this_expression"].includes(f.childForFieldName("expression")?.type ?? "")) {
        const n = f.childForFieldName("name");
        return n?.type === "generic_name" ? n.namedChildren[0]?.text ?? null : n?.text ?? null;
      }
      node = f;
      continue;
    }
    if (node.type === "member_access_expression") {
      node = node.childForFieldName("expression");
      continue;
    }
    return null;
  }
  return null;
}

/** Unwrap `Set<Order>` → "Order"; strip generics/namespace; drop non-DbSet members. */
function cleanEntityName(raw: string | null): string | null {
  if (!raw) return null;
  let s = raw.trim();
  const gen = s.match(/<\s*([A-Za-z_][\w.]*)\s*>/);
  if (gen) s = gen[1]!; // Set<Order>() → Order
  s = s.replace(/<.*$/, "").trim();
  const dot = s.lastIndexOf(".");
  if (dot >= 0) s = s.slice(dot + 1);
  // `volumes.SelectMany(…).ToList()`: a LINQ operator on a local list is no entity set.
  if (!s || NON_DBSET_MEMBERS.has(s) || LINQ_OPERATORS.has(s) || EF_READ_METHODS.has(s) || EF_WRITE_METHODS.has(s)) return null;
  // `db.Query<T>(…)`, `Query<TChild>` in a generic mapper: a type parameter, no table.
  if (/^T(?:[A-Z][a-z]\w*)?$/.test(s)) return null;
  return s;
}

/** Members of a framework context (`HttpContext.Request`) and of a DbContext itself that are no entity set. */
const CONTEXT_MEMBERS = new Set([
  "Request", "Response", "User", "Items", "Session", "Connection", "Features", "RequestServices", "TraceIdentifier",
  "RequestAborted", "WebSockets", "Authentication", "Database", "Model", "ChangeTracker", "Configuration",
]);

/** `name` is a parameter of a lambda the node sits in. */
function lambdaParameter(node: Node, name: string): boolean {
  for (let p: Node | null = node.parent; p; p = p.parent) {
    if (p.type !== "lambda_expression") continue;
    const params = p.childForFieldName("parameters") ?? p.namedChildren[0];
    if (params && new RegExp(`(?:^|[\\s(,])${name}(?:[\\s),]|$)`).test(params.text)) return true;
  }
  return false;
}

/** `context.Chapters` / `_db.Clubs`: the context root and the set it names, or null. */
function contextSetOf(expr: Node | null): { root: string; set: string } | null {
  if (!expr || (expr.type !== "member_access_expression" && expr.type !== "member_expression")) return null;
  const obj = expr.childForFieldName("expression");
  const name = expr.childForFieldName("name")?.text ?? "";
  if (!obj || (obj.type !== "identifier" && obj.type !== "identifier_name")) return null;
  const root = obj.text;
  const contextNamed = /^(?:_?(?:db)?[Cc]ontext|_?db|_?dbContext|DbContext|\w+DbContext|\w+Context)$/.test(root) && !/^(?:Http|Action|Filter)\w*Context$/i.test(root);
  if (!contextNamed || !/^[A-Z]\w*$/.test(name) || CONTEXT_MEMBERS.has(name) || LINQ_OPERATORS.has(name)) return null;
  return { root, set: name };
}

const LINQ_OPERATORS = new Set([
  "Select", "SelectMany", "Where", "GroupBy", "GroupJoin", "Join", "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending",
  "Distinct", "DistinctBy", "Skip", "SkipWhile", "Take", "TakeWhile", "Concat", "Union", "UnionBy", "Intersect", "Except", "Zip",
  "Aggregate", "Cast", "OfType", "DefaultIfEmpty", "Reverse", "Append", "Prepend", "Chunk", "AsEnumerable", "AsQueryable",
]);

/** Members whose bodies declare their own names (parameters, locals). */
const MEMBER_SCOPES: ReadonlySet<string> = new Set([
  "method_declaration", "constructor_declaration", "local_function_statement", "accessor_declaration",
  "property_declaration", "operator_declaration",
]);
/** Nodes that declare a name in a member body, and the field holding it. */
const NAME_DECLARATIONS: ReadonlyMap<string, string> = new Map([
  ["parameter", "name"], ["variable_declarator", "name"], ["foreach_statement", "left"],
  ["catch_declaration", "name"], ["declaration_expression", "name"],
]);

/**
 * A URI hole the call's own member does not declare (`{BasePath}` read in a
 * method with no such parameter or local) is a member of the class — written
 * `${this.BasePath}`, the form the project pass fills from the class chain's
 * field values (an inherited `const`, a base field set from what a subclass
 * passes to `base(…)`). Holes naming a parameter or local stay runtime values.
 */
function memberHoles(uri: string, call: Node): string {
  // `{ApiRoutes.Clubs}`: a type's constant — a hole the project pass fills from the class declaring it.
  uri = uri.replace(/(?<!\$)\{([A-Z]\w*(?:\.[A-Za-z_]\w*)*\.[A-Za-z_]\w*)\}/g, (_whole, name: string) => `\${${name}}`);
  if (!/(?<!\$)\{(?:this\.)?[A-Za-z_]\w*\}/.test(uri)) return uri;
  let scope: Node | null = call.parent;
  while (scope && !MEMBER_SCOPES.has(scope.type)) scope = scope.parent;
  let inClass = scope?.parent ?? null;
  while (inClass && inClass.type !== "class_declaration" && inClass.type !== "record_declaration") inClass = inClass.parent;
  if (!scope || !inClass) return uri;
  const declared = new Set<string>();
  const stack: Node[] = [scope];
  while (stack.length > 0) {
    const n = stack.pop()!;
    const field = NAME_DECLARATIONS.get(n.type);
    const named = field ? n.childForFieldName(field) : null;
    if (named?.type === "identifier") declared.add(named.text);
    if (n.type === "implicit_parameter" || (n.type === "identifier" && n.parent?.type === "lambda_expression")) declared.add(n.text);
    for (const c of n.namedChildren) stack.push(c);
  }
  return uri.replace(/(?<!\$)\{(?:this\.)?([A-Za-z_]\w*)\}/g, (whole, name: string) =>
    declared.has(name) ? whole : `\${this.${name}}`);
}

/** The parameter names of the method (or local function, lambda) a node sits in. */
function enclosingParams(node: Node): Set<string> {
  const out = new Set<string>();
  for (let p: Node | null = node.parent; p; p = p.parent) {
    if (!MEMBER_SCOPES.has(p.type) && p.type !== "lambda_expression") continue;
    const list = p.childForFieldName("parameters") ?? p.namedChildren.find((c) => c.type === "parameter_list");
    for (const param of list?.namedChildren ?? []) {
      const n = param.childForFieldName("name");
      if (n) out.add(n.text);
    }
    if (MEMBER_SCOPES.has(p.type)) break;
  }
  return out;
}

/** Every call handing a path to a method (`FileAnalysis.pathArgCalls`, the plugin's `pathArgCalls` hook). */
export function extractCsharpPathArgCalls(tree: Tree, sourceText: string): PathArgCall[] {
  const x = new CSharpDataSourceExtractor();
  x.beginFile(tree, sourceText);
  return x.pathArgCallsOf(tree.rootNode);
}

/** The `argument` children of an invocation's argument_list. */
function argumentNodes(node: Node): Node[] {
  const args = node.childForFieldName("arguments");
  if (!args) return [];
  return args.children.filter((c) => c.type === "argument");
}

const NAMED_ARG_RE = /^[A-Za-z_]\w*\s*:/;

/**
 * Label for an argument addressed by C# named-argument form (`exchange: expr`)
 * or position. String literals are unquoted; any other expression contributes
 * its source text (`_exchange`, `binding.Queue`) as a join label — unless
 * `literalOnly`, in which case non-literals return null. Positional fallback is
 * skipped when that slot is itself a named argument for something else.
 */
function mqArgLabel(args: Node[], name: string, index: number, literalOnly = false): string | null {
  const namedRe = new RegExp(`^${name}\\s*:`);
  let text: string | null = null;
  for (const a of args) {
    if (namedRe.test(a.text)) {
      text = a.text.replace(namedRe, "").trim();
      break;
    }
  }
  if (text === null) {
    const a = args[index];
    if (!a || NAMED_ARG_RE.test(a.text)) return null;
    text = a.text.trim();
  }
  const isLiteral = /^[@$]*"/.test(text);
  if (literalOnly && !isLiteral) return null;
  const cleaned = (isLiteral ? text.replace(/^[@$]*"|"$/g, "") : text).replace(/\s+/g, " ");
  return cleaned && cleaned.length <= 64 ? cleaned : null;
}

/** A repository's read helpers, by the names data-access layers give them. */
const REPOSITORY_QUERY_RE = /^(?:Query|QueryDistinct|QueryJoined|PagedQuery|QueryFirst|QuerySingle)$/;

/** The class, struct or record a node sits in. */
function enclosingTypeDecl(node: Node): Node | null {
  for (let p: Node | null = node.parent; p; p = p.parent) {
    if (p.type === "class_declaration" || p.type === "record_declaration" || p.type === "struct_declaration") return p;
  }
  return null;
}

/** Members whose text is code a generic repository's statement may be built from. */
const MEMBER_TYPES = new Set(["method_declaration", "constructor_declaration", "local_function_statement", "property_declaration", "accessor_declaration"]);

/** What SQL text says it does: a write verb wins (`INSERT …; SELECT last_insert_rowid()`), a builder's verb counts. */
function statementAccess(text: string): "read" | "write" | undefined {
  if (/\b(?:INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\b|\bUPDATE\s+[\\"'`[{\w]|\.(?:Add)?(?:Insert|Update|Delete|Upsert)\w*\(/.test(text)) return "write";
  if (/\bSELECT\b|\.(?:Add)?(?:Select|PageCount|Count)\w*\(/.test(text)) return "read";
  return undefined;
}

/**
 * Inside a generic class (`BasicRepository<TModel>`), the type parameter a statement's table is: the SQL
 * argument interpolates or names a field, local or method whose value is derived from `typeof(TModel)` —
 * `_table = Mapper.TableNameMapping(typeof(TModel))` (through a local), `_insertSql = GetInsertSql()` whose body
 * interpolates `_table`, `var sql = builder.AddDeleteTemplate(typeof(TModel))`. With the access the statement's
 * text, or what it is built from, states.
 */
function boundModelParameter(call: Node): { parameter: string; access?: "read" | "write" } | null {
  const cls = enclosingTypeDecl(call);
  const params = (cls?.namedChildren.find((c) => c.type === "type_parameter_list")?.namedChildren ?? []).map((t) => t.text);
  if (!cls || params.length === 0) return null;
  const arg = argumentNodes(call)[0]?.namedChildren[0];
  if (!arg) return null;
  // name → the texts it is assigned from (fields across the class, locals within the member); methods → their bodies.
  const defs = new Map<string, string[]>();
  const add = (name: string, text: string) => { const l = defs.get(name); if (l) l.push(text); else defs.set(name, [text]); };
  let member: Node | null = call.parent;
  while (member && !MEMBER_TYPES.has(member.type)) member = member.parent;
  const fields = new Set<string>();
  const body = cls.childForFieldName("body");
  for (const d of body?.namedChildren ?? []) {
    if (d.type === "field_declaration") {
      for (const v of d.descendantsOfType("variable_declarator")) {
        const name = v.childForFieldName("name")?.text ?? v.namedChildren[0]?.text;
        if (!name) continue;
        fields.add(name);
        const init = v.namedChildren[v.namedChildren.length - 1];
        if (init && init.text !== name) add(name, init.text);
      }
    } else if (d.type === "method_declaration") {
      const name = d.childForFieldName("name")?.text;
      const b = d.childForFieldName("body") ?? d.namedChildren.find((c) => c.type === "arrow_expression_clause");
      if (name && b) add(`${name}(`, b.text);
    }
  }
  // A member's assignments; a field's value carries the texts of the member's locals it reads
  // (`var type = typeof(TModel); _table = Map(type);`).
  const scan = (scope: Node, keep: (name: string) => boolean) => {
    const locals = new Map<string, string>();
    const assigned: Array<[string, string]> = [];
    for (const a of scope.descendantsOfType(["assignment_expression", "variable_declarator"])) {
      let name: string | undefined, text: string | undefined;
      if (a.type === "assignment_expression") {
        name = a.childForFieldName("left")?.text.replace(/^this\./, "");
        text = a.childForFieldName("right")?.text;
      } else {
        name = a.childForFieldName("name")?.text ?? a.namedChildren[0]?.text;
        const init = a.namedChildren[a.namedChildren.length - 1];
        text = init && init.text !== name ? init.text : undefined;
      }
      if (!name || !text || !/^\w+$/.test(name)) continue;
      if (!fields.has(name)) locals.set(name, `${locals.get(name) ?? ""} ${text}`);
      assigned.push([name, text]);
    }
    const withLocals = (text: string) => text + [...locals].filter(([n]) => new RegExp(`\\b${n}\\b`).test(text)).map(([, t]) => ` ${t}`).join("");
    for (const [name, text] of assigned) if (keep(name)) add(name, fields.has(name) ? withLocals(text) : text);
  };
  if (body) for (const d of body.namedChildren) if (d.type === "constructor_declaration" || d.type === "method_declaration") scan(d, (n) => fields.has(n));
  if (member) scan(member, (n) => !fields.has(n));
  // Fixpoint: a name is bound to the parameter its texts name through typeof() or another bound name.
  const bound = new Map<string, string>();
  const mentions = (text: string, name: string) => name.endsWith("(")
    ? new RegExp(`(?<![\\w.])${name.slice(0, -1)}\\s*\\(`).test(text)
    : new RegExp(`\\b${name}\\b`).test(text);
  const paramOf = (text: string): string | undefined => {
    for (const p of params) if (new RegExp(`\\btypeof\\s*\\(\\s*${p}\\s*\\)`).test(text)) return p;
    for (const [n, p] of bound) if (mentions(text, n)) return p;
    return undefined;
  };
  for (let changed = true, rounds = 0; changed && rounds < 8; rounds++) {
    changed = false;
    for (const [name, texts] of defs) {
      if (bound.has(name)) continue;
      const p = texts.map(paramOf).find((x) => x);
      if (p) { bound.set(name, p); changed = true; }
    }
  }
  // The statement: an interpolated string's holes, or the names an expression reads.
  const read = arg.type === "interpolated_string_expression"
    ? arg.descendantsOfType("interpolation").map((h) => h.text).join(" ")
    : arg.text;
  const parameter = paramOf(read);
  if (!parameter) return null;
  const expand = (text: string, depth: number): string => depth > 3 ? text
    : text + " " + [...defs].filter(([n]) => bound.has(n) && mentions(text, n)).map(([, t]) => expand(t.join(" "), depth + 1)).join(" ");
  const accessOf = statementAccess(arg.type === "interpolated_string_expression" ? arg.text : "") ?? statementAccess(expand(read, 0));
  return { parameter, ...(accessOf ? { access: accessOf } : {}) };
}

/** The model a repository class is closed over: `class TrophyRepository : BasicRepository<Trophy>` → Trophy. */
function repositoryModel(cls: Node): string | null {
  const bases = cls.namedChildren.find((c) => c.type === "base_list");
  for (const b of bases?.namedChildren ?? []) {
    const m = /^(?:[\w.]+\.)?\w*Repository\s*<\s*([\w.]+)\s*>$/.exec(b.text);
    if (m) return m[1]!.split(".").pop()!;
  }
  return null;
}

/**
 * The message types a publish argument is built from: `new T(…)` itself, or a
 * local the enclosing member assigns `new T(…)` to (each branch of `c ? new A() : new B()`,
 * each assignment). A parameter or a value read from elsewhere names none.
 */
function messageTypes(arg: Node | null): string[] {
  const expr = arg?.namedChildren[arg.namedChildren.length - 1] ?? null;
  if (!expr) return [];
  const created = (n: Node | null): string[] => {
    if (n?.type === "object_creation_expression") {
      const t = n.childForFieldName("type")?.text.replace(/<.*$/, "") ?? "";
      return t ? [t.slice(t.lastIndexOf(".") + 1)] : [];
    }
    if (n?.type === "conditional_expression") return [...created(n.childForFieldName("consequence")), ...created(n.childForFieldName("alternative"))];
    if (n?.type === "parenthesized_expression") return created(n.namedChildren[0] ?? null);
    // `(IntegrationEvent)new MatchWonEvent(…)`: the cast names the base, the value is the type.
    if (n?.type === "cast_expression") return created(n.childForFieldName("value"));
    return [];
  };
  if (expr.type !== "identifier") return created(expr);
  return [...new Set(assignedValues(expr).flatMap(created))];
}

/** What the enclosing member initializes or assigns a local to, each declaration and assignment. */
function assignedValues(id: Node): Node[] {
  const member = enclosingMember(id);
  if (!member) return [];
  const out: Node[] = [];
  for (const d of member.descendantsOfType(["variable_declarator", "assignment_expression"])) {
    if (!d) continue;
    if (d.type === "variable_declarator") {
      if ((d.childForFieldName("name") ?? d.namedChildren[0])?.text !== id.text) continue;
      const init = d.namedChildren[d.namedChildren.length - 1] ?? null;
      const value = init?.type === "equals_value_clause" ? init.namedChildren[0] ?? null : init;
      if (value && value.id !== d.namedChildren[0]?.id) out.push(value);
    } else if (d.childForFieldName("left")?.text === id.text) {
      const right = d.childForFieldName("right");
      if (right) out.push(right);
    }
  }
  return out;
}

/**
 * The `new HttpRequestMessage(HttpMethod.Post, url)` a `SendAsync` argument is,
 * directly or through the one local it is built into.
 */
function requestMessageOf(arg: Node | null): Node | null {
  const expr = arg?.namedChildren[arg.namedChildren.length - 1] ?? null;
  const isRequest = (n: Node | null | undefined): boolean =>
    n?.type === "object_creation_expression" && /(?:^|\.)HttpRequestMessage$/.test(n.childForFieldName("type")?.text ?? "");
  if (!expr) return null;
  if (isRequest(expr)) return expr;
  if (expr.type !== "identifier") return null;
  const built = assignedValues(expr).filter(isRequest);
  return built.length === 1 ? built[0]! : null;
}

/** The verb a request message is built with: `HttpMethod.Post`, `new HttpMethod("PATCH")`. */
function requestVerb(request: Node): string | null {
  const first = argumentNodes(request)[0]?.text.trim() ?? "";
  const m = /^(?:System\.Net\.Http\.)?HttpMethod\.(\w+)$/.exec(first) ?? /^new\s+HttpMethod\(\s*"(\w+)"\s*\)$/.exec(first);
  return m ? m[1]!.toUpperCase() : null;
}

/**
 * Business-level event name for a wrapper publish, from its arguments:
 * `new OrderCreatedEvent(...)` → "OrderCreatedEvent";
 * `GrantExpiringMessage.RoutingKey` → "GrantExpiringMessage";
 * a plain `"license.expiring"` routing-key literal is used as-is.
 */
function mqMessageEntity(args: Node[]): string | null {
  for (const a of args) {
    const t = a.text.trim();
    const ctor = t.match(/^new\s+([A-Za-z_][\w.]*)/);
    if (ctor) return ctor[1]!.split(".").pop()!;
    const rk = t.match(/^([A-Za-z_][\w.]*)\.RoutingKey$/);
    if (rk) return rk[1]!.split(".").pop()!;
    if (/^[@$]*"[\w.\-:*#]+"$/.test(t)) return t.replace(/^[@$]*"|"$/g, "");
  }
  return null;
}

/** A same-file method returning a URL (`pathHelpers`). */
interface PathHelper {
  params: string[];
  expr: string;
  line: number;
}

/**
 * The body of a string literal as written — plain, verbatim, interpolated, its
 * holes free to hold quoted strings (`$"x?ids={string.Join("&ids=", ids)}"`);
 * null when the text is not exactly one literal.
 */
function stringLiteralBody(text: string): string | null {
  const open = /^[@$]*"/.exec(text);
  if (!open) return null;
  let holes = 0;
  for (let j = open[0].length; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\" && !open[0].includes("@")) j++;
    else if (ch === "{") holes++;
    else if (ch === "}") holes--;
    else if (ch === '"' && holes > 0) {
      const close = text.indexOf('"', j + 1);
      if (close < 0) return null;
      j = close;
    } else if (ch === '"') return j === text.length - 1 ? text.slice(open[0].length, j) : null;
  }
  return null;
}

/**
 * Split a string expression on its top-level `+` (outside strings, brackets
 * and interpolation holes); null when a quote is left open.
 */
function splitConcat(expr: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '"') {
      let j = i + 1;
      let holes = 0;
      for (; j < expr.length; j++) {
        if (expr[j] === "\\") j++;
        else if (expr[j] === "{") holes++;
        else if (expr[j] === "}") holes--;
        else if (expr[j] === '"' && holes <= 0) break;
      }
      if (j >= expr.length) return null;
      i = j;
    } else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "+" && depth === 0) {
      out.push(expr.slice(start, i));
      start = i + 1;
    }
  }
  out.push(expr.slice(start));
  return out;
}

/** Pull the first string-literal argument from an invocation_expression's arg list. */
/**
 * The table an ADO.NET command runs against, from the SQL the method gave it
 * before this call: the last `cmd.CommandText = "…"`, or the `new SqlCommand("…", conn)`
 * it was made with, and that text (`sql`) for the tables it reads beside it. Null when
 * the text is built at runtime or names no table.
 */
function adoCommandTable(call: Node, command: string): { verb: string; table: string; sql?: string } | null {
  if (!/^\w+$/.test(command)) return null;
  const before = textBefore(call);
  if (before === null) return null;
  // Spanner's mutation commands name their table: `connection.CreateInsertOrUpdateCommand(TableName, …)`.
  const mutation = [...before.matchAll(new RegExp(String.raw`\b${command}\s*=\s*[\w.]+\.Create(InsertOrUpdate|Insert|Update|Delete)Command\s*\(\s*(?:"(\w+)"|(\w+))\s*[,)]`, "g"))].pop();
  if (mutation) {
    const table = mutation[2] ?? fileStringConstants(call).get(mutation[3]!);
    return table ? { verb: mutation[1] === "Delete" ? "DELETE" : mutation[1] === "Update" ? "UPDATE" : "INSERT", table } : null;
  }
  const sql = adoCommandText(call, command, before);
  const hit = sql === null ? null : tableFrom(sql);
  return hit && { ...hit, sql: sql! };
}

/** The SQL an ADO.NET command was given before `call` — `cmd.CommandText = "…"`, `new SqlCommand("…", conn)` — folded; null when built at runtime. */
function adoCommandText(call: Node, command: string, before: string): string | null {
  const literal = String.raw`(\$?@?\$?"(?:[^"\\]|\\.|"")*")`;
  const set = [...before.matchAll(new RegExp(String.raw`\b${command}\.CommandText\s*=\s*(?:${literal}|(\w+)\s*;)`, "g"))].pop()
    ?? [...before.matchAll(new RegExp(String.raw`\b${command}\s*=\s*new\s+\w*Command\s*\(\s*(?:${literal}|(\w+)\s*[,)])`, "g"))].pop()
    ?? [...before.matchAll(new RegExp(String.raw`\b${command}\s*=\s*[\w.]+\.Create\w*Command\s*\(\s*(?:${literal}|(\w+)\s*[,)])`, "g"))].pop();
  if (!set) return null;
  const sql = set[1] ?? (set[2] ? sqlLocal(before, set[2]) : null);
  return sql === null ? null : foldConstants(sql, call);
}

/**
 * The stored procedure an ADO.NET command runs: its text names one and the
 * member sets `CommandType.StoredProcedure` (`cmd.CommandType = …`, or in the
 * command's initializer), or its text is an `EXEC x` / `{call x}`.
 */
function adoCommandRoutine(call: Node, command: string): string | null {
  if (!/^\w+$/.test(command)) return null;
  const before = textBefore(call);
  if (before === null) return null;
  const sql = adoCommandText(call, command, before);
  return sql === null ? null : routineCalled(sql, /CommandType\.StoredProcedure\b/.test(before));
}

/** The enclosing member's text up to the call (a lambda's command is usually made outside it); null outside one. */
function textBefore(call: Node): string | null {
  let body: Node | null = call.parent;
  while (body && !/^(?:method|constructor|local_function|accessor)_declaration$/.test(body.type)) body = body.parent;
  return body ? body.text.slice(0, call.startIndex - body.startIndex) : null;
}

/** A local the member made a command: `var cmd = dataSource.CreateCommand(sql)` / `= new NpgsqlCommand(…)`. */
function isCommandLocal(call: Node, name: string): boolean {
  if (!/^[a-z_]\w*$/.test(name)) return false;
  const before = textBefore(call);
  return before !== null && new RegExp(String.raw`\b${name}\s*=\s*(?:[\w.]+\.Create\w*Command\s*\(|new\s+\w+Command\s*\()`).test(before);
}

/** The SQL text a local holds: `var fetchCmd = $"SELECT … FROM {TableName} …";` (the last assignment before the use). */
function sqlLocal(before: string, name: string): string | null {
  const m = [...before.matchAll(new RegExp(String.raw`\b${name}\s*=\s*(\$?@?\$?"(?:[^"\\]|\\.|"")*")\s*;`, "g"))].pop();
  return m ? m[1]! : null;
}

const FILE_CONSTANTS = new WeakMap<object, Map<string, string>>();

/** The file's string constants: `const string TableName = "CartItems";`, `static readonly string TableName = "…";`. */
function fileStringConstants(node: Node): Map<string, string> {
  const cached = FILE_CONSTANTS.get(node.tree);
  if (cached) return cached;
  const out = new Map<string, string>();
  for (const m of node.tree.rootNode.text.matchAll(/\b(?:const|static\s+readonly|readonly\s+static)\s+string\s+(\w+)\s*=\s*"([^"\\]*)"\s*;/g)) out.set(m[1]!, m[2]!);
  FILE_CONSTANTS.set(node.tree, out);
  return out;
}

/** A C# string literal's SQL, an interpolation hole naming a file constant read as its value, any other hole blank. */
function foldConstants(literal: string, at: Node): string {
  const interpolated = /^\$|^@\$/.test(literal);
  let text = literal.replace(/^\$?@?\$?"|"$/g, "").replace(/""/g, '"');
  if (interpolated) {
    const consts = fileStringConstants(at);
    text = text.replace(/\{([^{}]*)\}/g, (_m, hole: string) => consts.get(hole.trim()) ?? " ");
  }
  return text;
}

function extractFirstStringArg(node: Node): string | null {
  const args = node.childForFieldName("arguments");
  if (!args) return null;
  for (const arg of args.children) {
    // arg is typically `argument` wrapping a string_literal
    const inner = arg.childCount > 0 ? arg.child(0) : null;
    const target = inner ?? arg;
    if (target.type === "string_literal" || target.type === "interpolated_string_expression" ||
        target.type === "verbatim_string_literal") {
      const body = target.text.replace(/^[@$]*["']|["']$/g, "");
      // A verbatim string doubles its quotes: `@"DELETE FROM ""Fixtures"" …"` names `"Fixtures"`.
      return /^\$?@|^@\$?/.test(target.text) ? body.replace(/""/g, '"') : body;
    }
  }
  return null;
}
