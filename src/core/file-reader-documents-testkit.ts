/**
 * Descriptions of an interface for the tests that compare the two readers of a file (`READER_CASES`): name → text. Each shape
 * that the plugin `openapi` tells apart is in one of them.
 */
const yaml = (text: TemplateStringsArray): string => text.raw[0]!.replace(/^\n/, "");

const requests = yaml`
# The league
openapi: 3.0.1
info: { title: League, version: "2.1" }
servers:
  - url: https://{host}.example:{port}/{stage}/league/?lap=1
    variables:
      host: { default: api }
      port: { default: "8443" }
      stage: { default: v2 }
  - url: /v2/league#top
security:
  - kitKey: []
  - coachAuth: [clubs.read, 'clubs.write', ""]
    badge: []
  - {}
  - "{}"
tags: [clubs]
paths:
  /clubs:
    summary: Clubs
    parameters:
      - $ref: '#/components/parameters/Season'
      - { name: limit, in: query, schema: { type: integer, format: int32 } }
      - { name: lap, in: path }
      - { name: noPlace }
      - { in: query }
      - $ref: 'common/limit.yaml'
      - $ref: 'common/headers.yaml#/coachId/'
      - $ref: 'common/#/'
      - $ref: '#/components/parameters/Gone'
      - { name: odd, in: body-part, type: string }
      - { name: constructor, in: constructor }
      - { name: hasOwnProperty, in: cookie, type: array, items: { type: string } }
    get:
      operationId: listClubs
      tags: [club players, second]
      deprecated: true
      parameters:
        - { name: limit, in: query, schema: { type: string } }
        - { name: limit, in: header, schema: { $ref: '#/components/schemas/Lap' } }
        - { name: form, in: formData, type: file }
      responses: { "200": { description: ok } }
    post:
      operationId: createClub
      tags: '["é-clubs", b]'
      security: []
      requestBody:
        content:
          application/json: { schema: { $ref: '#/components/schemas/Club' } }
          text/xml: { schema: { type: string } }
    put:
      tags: []
      operationId: ""
      security:
        - throttle:60,1: []
          SkipThrottle: [Coach]
      servers: [{ url: /own }]
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                state: { type: string, nullable: true }
                club: { $ref: 'club.yaml' }
    patch:
      tags: { a: b }
      requestBody:
        content:
          application/json:
            schema: { properties: { body: { type: string } } }
    delete:
      tags: clubs
      operationId: dropClub
      servers: []
      requestBody: { content: }
    head:
      requestBody: { content: { a/b: { schema: { $ref: '#/components/schemas/Clubs' } } } }
    options:
      requestBody: { $ref: '#/components/requestBodies/One' }
    trace:
      requestBody: { $ref: '#/components/requestBodies/Self' }
    copy: { operationId: noMethod }
  /clubs/{clubId}:
    servers:
      - url: //club.example/a//
      - url: HTTPS://other.example/a
    get: { operationId: getClub, tags: [ "" ], requestBody: { content: { a/b: { schema: { properties: {} } } } } }
    post: { operationId: 'same as', tags: [null, b], requestBody: { content: { a/b: {} } } }
  /differs:
    servers: [{ url: /a }, { url: /b }]
    get:
  /relative:
    servers: [{ url: league }]
    get: { security: {} }
  /unknown:
    servers: [{ url: '/{gone}/a' }]
    get: { security: { a: b } }
  /nothing:
    servers: [{ description: no url }]
    get: { security: [ { kitKey: read }, [ a ], text ] }
  no-slash:
    get: { operationId: no }
  /empty:
components:
  parameters:
    Season: { $ref: '#/components/parameters/SeasonOf' }
    SeasonOf: { name: season, in: query, schema: { type: array, items: { type: string, format: date }, nullable: true } }
  requestBodies:
    One: { $ref: '#/components/requestBodies/Two' }
    Two: { $ref: '#/components/requestBodies/Three' }
    Three: { $ref: '#/components/requestBodies/Four' }
    Four: { $ref: '#/components/requestBodies/Five' }
    Five: { content: { a/b: { schema: { type: string } } } }
    Self: { $ref: '#/components/requestBodies/Self', content: { a/b: { schema: { type: number } } } }
  schemas:
    Clubs: { type: array, items: { $ref: '#/components/schemas/Club' } }
    Lap: { type: number }
    Club:
      type: object
      required: [id, coach, hidden, ""]
      properties:
        id: { $ref: '../league.yaml#/components/schemas/Side/properties/id' }
        name: { type: string, readOnly: true }
        coach: { $ref: '#/components/schemas/Coach' }
        hidden: { $ref: '#/components/schemas/Coach' }
        captain: { allOf: [ { $ref: '#/components/schemas/Player' } ], nullable: true }
        either: { oneOf: [ { $ref: '#/components/schemas/Player' }, { type: string } ] }
        any: { anyOf: [ { type: string } ] }
        empty: { allOf: [], anyOf: [ { $ref: './player/Player.yml' } ] }
        players: { type: array, items: { $ref: '#/components/schemas/Player' } }
        grid: { type: array, items: { type: array, nullable: true, items: {} }, nullable: true }
        byShirt: { type: object, additionalProperties: { $ref: '#/components/schemas/Player' } }
        both: { $ref: '#/components/schemas/Coach', items: { $ref: '#/components/schemas/Player' } }
        file: { $ref: './kit/Kit.YAML' }
        files: { type: array, items: { $ref: 'kit/Shirt.json' } }
        gone: { $ref: '#/components/schemas/Gone' }
        rival: { $ref: '#/components/schemas/Club' }
        list: { type: array }
        plain: { properties: { a: { type: string } } }
        none: {}
        text: hello
        noType: { type: '', format: date }
        maybe: { type: string, format: '', nullable: true }
        number: { $ref: '#/components/schemas/9Lap' }
        deep: { $ref: '#/components/schemas/Club/items' }
    Player:
      allOf:
        - $ref: '#/components/schemas/Person'
        - $ref: '#/components/schemas/Player'
        - $ref: 'Side.yaml'
        - $ref: '#/components/schemas/Person'
        - $ref: '#/components/schemas/Coach'
        - required: [shirt]
          properties:
            shirt: { type: integer }
            coach: { $ref: '#/components/schemas/Coach' }
        - type: object
    Person: { type: object, properties: { name: { type: string } } }
    Coach: { type: object }
    9Lap: { type: object, properties: { club: { $ref: '#/components/schemas/Club' } } }
    _Kit: { type: string, enum: [home, away] }
`;

const swagger = yaml`
swagger: '2.0'
basePath: /v1/
servers: [{ url: /not-read }]
paths:
  /laps:
    parameters:
    - name: body
      in: body
      schema:
        $ref: "#/definitions/Lap"
    get:
      deprecated: true
      parameters:
      - $ref: "#/parameters/Limit"
      responses:
        200:
          description: |
            get:
              operationId: no
          schema: { $ref: '#/definitions/Lap' }
    post:
      deprecated: true
      security:
      - rate_limit: []
      operationId: >-
        addLap
parameters:
  Limit: { name: limit, in: query, type: integer, format: int64 }
definitions:
  Lap:
    type: object
    properties:
      club: { $ref: '#/definitions/Club' }
  Club: &club
    type: object
    properties: { name: { type: string } }
  Copy: *club
`;

const values = yaml`
openapi: "3.1.0"   # as text
info:
  version: 1.0 # not the title
  title: 'it''s # no comment'
"paths":
  '/a#b': { get: { operationId: "quoted \"id\"", tags: [ 'a,b', "c]" ] } }
  ? /asked
  : get: {}
  "/c: d":
    get: {operationId: c, tags: ["x"]}
	get: tabbed
  /open: { get: { operationId: open,
    tags: [a,
      b], parameters: [
        { name: a, in: query } ] } }
  /folded:
    post:
      operationId:
        below
      description: >
        a: b

        c: d
      tags:
      -   first
      - second:  third
        more: x
      -
        - inner
        - { a: b }
  /twice:
    get: { operationId: one }
  /twice:
    get: { operationId: two }
  /url: { get: { operationId: http://club.example/a, tags: [http://b.example] } }
---
paths: { /second: { get: {} } }
components: { schemas: { Club: { properties: { a: { type: [string, 'null'] }, b: ~, c: null, 2: { type: string }, 1: { type: string } } } } }
`;

const channels2 = yaml`
asyncapi: '2.6.0'
servers:
  main: { url: a, protocol: kafka-secure }
  spare: { url: b, protocol: ' MQTT ' }
  third: { $ref: '#/components/servers/third' }
  fourth: { protocol: Kafka }
  silent: { url: c }
  own: { protocol: constructor }
channels:
  clubs/{clubId}/signed:
    servers: [main, spare, gone]
    publish:
      message: { $ref: '#/components/messages/Signed' }
    subscribe:
      message:
        oneOf:
          - $ref: '#/components/messages/Signed'
          - name: Left
            payload: { type: object, properties: { club: { $ref: '#/components/schemas/Club' } } }
          - { messageId: moved, payload: { $ref: '#/components/schemas/Club' } }
          - { payload: { type: string } }
  laps:
    servers: [gone, { $ref: '#/servers/spare' }, { a: b }]
    subscribe: { $ref: '#/components/operations/lap' }
  lists: { publish: { message: [ { name: One }, { name: '' } ] } }
  empty: { servers: [], publish: {}, subscribe: }
  shared: { $ref: '#/components/channels/shared~1all' }
  hops: { subscribe: { message: { $ref: '#/components/messages/hop1' } } }
  gone: { publish: { message: { $ref: '#/components/gone/a' } } }
  none: {}
  odd{a{b}c}{d: { publish: { message: { payload: {} } } }
components:
  servers: { third: { protocol: amqps } }
  operations: { lap: { message: { name: 9Lap, payload: { properties: {} } } } }
  channels: { shared/all: { publish: { message: { $ref: '#/components/messages/a%20%C3%A9~1~0b' } } } }
  messages:
    Signed: { payload: { $ref: '#/components/messages/Shape' } }
    hop1: { $ref: '#/components/messages/hop2' }
    hop2: { $ref: '#/components/messages/hop3' }
    hop3: { $ref: '#/components/messages/hop4' }
    hop4: { $ref: '#/components/messages/hop5' }
    hop5: { name: TooFar }
    Shape: { payload: { allOf: [ { $ref: '#/components/schemas/Club' } ], properties: { hidden: { $ref: '#/components/schemas/Player' } } } }
    Club: { payload: { type: object, properties: { other: { type: string } } } }
    Named: { name: Transfer, payload: { $ref: '#/components/schemas/Transfer/properties/of' } }
    'a é/~b': { summary: signs }
    with space: { payload: { properties: { a: { type: string } } } }
  schemas:
    Club: { type: object, properties: { player: { $ref: '#/components/schemas/Player' }, coach: { type: string } } }
    Player: { type: object, properties: { hidden: { $ref: '#/components/schemas/Transfer' } } }
    Transfer: { type: object, properties: { of: { type: object, allOf: [ { $ref: '#/components/schemas/Player' } ] } } }
`;

const channels3 = yaml`
asyncapi: 3.0.0
servers:
  pitch: { host: a, protocol: redis }
  stand: { host: b, protocol: stomp }
channels:
  signed:
    address: 'clubs.{clubId}.signed'
    servers: [ { $ref: '#/servers/pitch' } ]
    messages:
      signed: { $ref: '#/components/messages/Signed' }
      left: { name: Left, payload: { properties: { at: { type: string, format: date-time } } } }
  by~name: { messages: { } }
  nothing: { address: null }
  noText: { address: }
operations:
  sendSigned: { action: send, channel: { $ref: '#/channels/signed' } }
  getSigned:
    action: receive
    channel: { $ref: '#/channels/signed' }
    messages: [ { $ref: '#/channels/signed/messages/signed' } ]
  noMessages: { action: send, channel: { $ref: '#/channels/signed' }, messages: [] }
  byKey: { action: send, channel: { $ref: '#/channels/by~0name' } }
  shared: { $ref: '#/components/operations/shared' }
  nothing: { action: send, channel: { $ref: '#/channels/nothing' } }
  noText: { action: send, channel: { $ref: '#/channels/noText' } }
  elsewhere: { action: send, channel: { $ref: 'other.yaml#/channels/a' } }
  inline: { action: receive, channel: { address: laps, servers: [ stand ] }, messages: { a: b } }
  noAction: { channel: { $ref: '#/channels/signed' } }
  otherAction: { action: reply, channel: { $ref: '#/channels/signed' } }
  noChannel: { action: send }
components:
  operations: { shared: { action: receive, channel: { $ref: '#/channels/signed' }, messages: { } } }
  messages:
    Signed: { payload: { type: object, properties: { club: { type: string } } } }
`;

const PROTOCOLS = ["kafka", "kafka-secure", "amqp", "amqps", "mqtt", "mqtts", "secure-mqtt", "sqs", "sns", "redis", "nats", "jms", "stomp", "ws", "SQS", "''", "' '"];

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export const DOCUMENT_CASES: Record<string, string> = {
  "garage/requests.yaml": requests,
  "garage/line-ends.yml": requests.replaceAll("\n", "\r\n"),
  "garage/mark.yaml": `\ufeff${swagger}`,
  "drills/requests.yaml": requests,
  "garage/swagger.yml": swagger,
  "garage/values.yaml": values,
  "garage/no-paths.yaml": "openapi: 3.0.0\n",
  "garage/broken.yaml": "openapi: 3.0.0\npaths:\n  /a: { get: { operationId: \"open\n  /b:\n   get:\n  - c\n\t/d: x\n]: }\ncomponents: [\n",
  "garage/requests.json": json({
    swagger: "2.0", info: { version: 2 }, basePath: "/", security: [{ kitKey: [] }, {}, null, "{}", [1]],
    paths: {
      "/b": { 9: { get: {} }, get: { operationId: 7, tags: ["9 a", 1], deprecated: true, security: null }, 1: 2 },
      "/a": { post: { tags: "[\"clubs\"]", parameters: [{ name: "é\n\"a\"", in: "query", type: "string" }, { $ref: "#/parameters/Lap" }], requestBody: { content: { "9": { schema: { type: "integer" } }, "1": { schema: { type: "array", items: null } } } } } },
      "/c\\d": { delete: { servers: [{ url: "/x\ny?a\nb" }], responses: {} } },
    },
    parameters: { Lap: { name: "lap", in: "header", type: "integer" } },
    definitions: { 2: { properties: {} }, Club: { properties: { b: { type: "string", nullable: true }, 1: { type: "number", readOnly: true }, a: { $ref: "#/definitions/Kit" }, c: { type: ["string", "null"] } }, required: ["a", 1, null] }, Kit: { type: "object", properties: { "x\ty": true } } },
  }),
  "garage/one-line.json": JSON.stringify({ info: {}, openapi: "3.0.0", servers: [{ url: "/v3" }], paths: { "/a": { get: { operationId: "a" } } }, components: { schemas: { Club: { allOf: [{ $ref: "#/components/schemas/Kit" }] }, Kit: {} } } }),
  "garage/one-long-line.json": JSON.stringify({ openapi: "3.0.0", paths: { [`/${"a".repeat(100_001)}`]: { get: {} }, "/clubs": { get: { description: "é{".repeat(60_000), operationId: "clubs" } } }, components: { schemas: { Club: { type: "object" } } } }),
  "garage/long-lines.yaml": `openapi: 3.0.0\npaths:\n  /clubs:\n    get:\n      description: ${"a".repeat(100_001)}\n      operationId: clubs\n`,
  "garage/odd-reference.yaml": "asyncapi: 2.6.0\nchannels:\n  lost: { publish: { message: { $ref: '#/components/messages/Lost%2' } } }\n  odd: { publish: { message: { $ref: '#/components/messages/%zz' } } }\n  goals: { publish: { message: { $ref: '#/components/messages/Goal' } } }\ncomponents:\n  messages:\n    Goal: { name: Goal }\n    '%zz': { name: Odd }\n",
  "garage/broken.json": '{ "openapi": "3.0.0", "paths": { "/a": { "get": {} } }, }\n',
  "garage/channels.yaml": channels2,
  "garage/channels3.yaml": channels3,
  "drills/channels.yaml": channels2,
  "garage/channels.json": json({
    asyncapi: "2.0.0", servers: { a: { protocol: "nats" }, 1: { protocol: "jms" } },
    channels: { "goal.scored": { subscribe: { message: { name: "Goal", payload: { properties: { club: { $ref: "#/definitions/Club" } } } } } }, 7: { publish: { message: { $ref: "#/components/messages/Goal" } } } },
    components: { messages: { Goal: { name: null, messageId: 3 } } }, definitions: { Club: { type: "object" } },
  }),
  "garage/channels3.json": json({ asyncapi: "3.0.0", channels: { a: { address: "a.{b}", messages: { m: {} } } }, operations: { x: { action: "send", channel: { $ref: "#/channels/a" } } } }),
  "garage/no-channels.yaml": "asyncapi: 2.0.0\n",
  "garage/broken-channels.json": '{ "asyncapi": "2.0.0", "channels": { \n',
  ...Object.fromEntries(PROTOCOLS.map((protocol, n) => [`garage/protocol-${n}.yaml`, `asyncapi: 2.0.0\nservers: { a: { protocol: ${protocol} } }\nchannels: { "a/{b}": { publish: {} } }\n`])),
  "garage/schema/Club.yaml": "type: object\nrequired: [kit]\nproperties:\n  kit: { $ref: './Kit.yaml' }\n  coach: { $ref: '#/definitions/Coach' }\n  self: { $ref: 'Club.yaml' }\nallOf:\n  - $ref: Side.yml\n  - $ref: Fan.yml\ndefinitions:\n  Coach: { type: object, properties: { hidden: { $ref: '#/definitions/Coach' }, club: { $ref: './Club.yaml' } } }\n",
  "garage/schema/Coach.YML": "type: 'object'\nanyOf: []\ndefinitions:\n  Kit: { properties: { hidden: { $ref: Fan.yaml } } }\n",
  "garage/schema/kind.of.yml": 'type: "string"\nenum: [home, away]\npaths:\n  /a: { get: {} }\n',
  "garage/long.yaml": `openapi: 3.0.0\npaths:\n${Array.from({ length: 400 }, (_, i) => `  /clubs/${i}:\n    get: { operationId: get${i}, tags: [clubs] }\n`).join("")}components:\n  schemas:\n${Array.from({ length: 400 }, (_, i) => `    Club${i}: { type: object, properties: { next: { $ref: '#/components/schemas/Club${i + 1}' } } }\n`).join("")}`,
  "garage/no-operations.yaml": "asyncapi: 3.0.0\nchannels: { a: { address: b } }\n",
  "garage/sorted.yaml": `components: {}\n# ${"a".repeat(9000)}\nswagger: "2.0"\npaths: { /a: { get: {} } }\n`,
  "garage/sorted-channels.yaml": `channels: { a: { publish: {} } }\n# ${"a".repeat(9000)}\nasyncapi: 2.0.0\n`,
  "garage/both-parts.yaml": "openapi: 3.0.0\ncomponents:\n  schemas:\n    Club: { type: object }\n    Kit: { type: object }\n    Coach:\n      properties:\n        side: { oneOf: [{ $ref: '#/components/schemas/Club' }], allOf: [{ $ref: '#/components/schemas/Kit' }] }\n",
  "garage/escaped-twice.yaml": "asyncapi: 2.6.0\nchannels:\n  goals: { $ref: '#/pitch/a~01b' }\npitch:\n  a~1b: { publish: { message: { name: Goal } } }\n",
  "garage/four-parameters.yaml": "openapi: 3.0.0\npaths:\n  /clubs:\n    get:\n      parameters: [{ $ref: '#/components/parameters/P1' }]\ncomponents:\n  parameters:\n    P0: { $ref: '#/components/parameters/P1' }\n    P1: { $ref: '#/components/parameters/P2' }\n    P2: { $ref: '#/components/parameters/P3' }\n    P3: { $ref: '#/components/parameters/P4' }\n    P4: { name: lap, in: query }\n",
  "garage/four-messages.yaml": "asyncapi: 2.6.0\nchannels:\n  goals: { publish: { message: { $ref: '#/components/messages/P1' } } }\ncomponents:\n  messages:\n    P0: { $ref: '#/components/messages/P1' }\n    P1: { $ref: '#/components/messages/P2' }\n    P2: { $ref: '#/components/messages/P3' }\n    P3: { $ref: '#/components/messages/P4' }\n    P4: { name: Goal, payload: { $ref: '#/components/schemas/Kit' } }\n",
  "garage/two-places.yaml": "openapi: 3.0.0\npaths:\n  /clubs:\n    get:\n      parameters: [{ $ref: '#/components/parameters/Lap' }]\nparameters:\n  Lap: { name: old, in: query }\ncomponents:\n  parameters:\n    Lap: { name: lap, in: query }\n",
  "garage/own-server.yaml": "openapi: 3.0.0\npaths:\n  /clubs:\n    servers: [{ url: /home }]\n    get: { servers: [{ url: /away }] }\n",
  "garage/items-and-more.yaml": "openapi: 3.0.0\ncomponents:\n  schemas:\n    Club: { type: object }\n    Kit: { type: object }\n    Coach:\n      properties:\n        squad: { items: { $ref: '#/components/schemas/Club' }, additionalProperties: { $ref: '#/components/schemas/Kit' } }\n",
  "garage/nameless-field.yaml": "openapi: 3.0.0\ncomponents:\n  schemas:\n    Club:\n      required: ['', kit]\n      properties: { '': { type: string }, kit: { type: string } }\n",
  "garage/payload-of-parts.yaml": "asyncapi: 2.6.0\nchannels:\n  goals: { publish: { message: { name: Goal, payload: { allOf: [{ type: object }] } } } }\n",
  "garage/version-three.yaml": "asyncapi: 3\noperations:\n  score: { action: send, channel: { $ref: '#/channels/goals' } }\nchannels:\n  goals: { address: goals }\n",
  "garage/schema/.yaml": "type: object\nproperties:\n  kit: { $ref: './Kit.yaml' }\nallOf:\n  - $ref: Side.yml\n",
  "garage/halves.json": '{ "swagger": "2.0", "paths": { "/a\\ud800": { "get": { "operationId": "\\udc00\\ud83d\\udc5f" } } } }',
  "garage/sorted-escapes.json": `{ "a\\"b": "${"a".repeat(9000)}", "c": [{ "openapi": "3.0.0" }], "swagger": "2.0", "paths": { "/a": { "get": {} } } }`,
  "garage/sorted.json": JSON.stringify({ components: { schemas: { Club: { description: "a".repeat(9000) } } }, openapi: "3.0.0", paths: { "/a": { get: {} } } }),
};

/** Files with the endings of a description that are none, and one that another reader takes over. */
export const REFUSED_DOCUMENTS: Record<string, string> = {
  "garage/kit.json": '{ "name": "kit", "version": "1.0.0" }\n',
  "garage/late.json": `{ "a": "${"a".repeat(9000)}", "b": { "openapi": "3.0.0" } }`,
  "garage/late-text.json": `{ "a": "${"a".repeat(9000)}", "b": "\\"openapi\\": \\"3\\"", "openapi": 3 }`,
  "garage/list.json": '[{ "openapi": "3.0.0" }]\n',
  "garage/league.yaml": "league:\n  - openapi: 3.0.0\n",
  "garage/empty.yaml": "",
  "garage/schema/string.yaml": "type: string\nproperties:\n  a: b\n",
  "garage/schema/object.yaml": "type: object\nenum: [a]\n",
  "garage/schema/none.yaml": "type: object\n",
  "garage/subscription.yaml": "apiVersion: dapr.io/v2alpha1\nkind: Subscription\nmetadata: { name: goals }\nspec: { topic: goals, pubsubname: league, routes: { default: /goals } }\n",
};
