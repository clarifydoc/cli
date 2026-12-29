import { describe, it, expect } from "vitest";
import "../../registry.js";
import { VuexDispatchResolver } from "./vuex.js";
import type { FileAnalysis, SymbolLink } from "../../../types/analysis.js";
import { analyzeEach, scanLinks } from "../../../core/scan-testkit.js";

/** Every file through the real per-file pipeline, so each hook's facts are there. */
async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language: "javascript" });
}

const FILES = {
  "store/index.js": `import { createStore } from 'vuex';
import contacts from './modules/contacts';
import articles from './modules/helpCenterArticles';
export default createStore({ modules: { contacts, articles } });`,
  "store/modules/contacts/index.js": `import { actions } from './actions';
export default { namespaced: true, state: {}, actions };`,
  "store/modules/contacts/actions.js": `import ContactAPI from '../../../api/contacts';
export const actions = {
  get: async ({ commit }) => { const r = await ContactAPI.get(); commit('SET', r); },
  update: async ({ commit }, c) => { await ContactAPI.update(c.id, c); },
};`,
  "store/modules/helpCenterArticles.js": `const actions = { index: async () => ArticlesAPI.list() };
export default { namespaced: true, state: {}, actions };`,
  "pages/Contacts.vue.ts": `import { useStore } from 'vuex';
const store = useStore();
store.dispatch('contacts/get');
const onSave = (c) => { store.dispatch('contacts/update', c); store.dispatch('articles/index'); store.dispatch('missing/none'); };`,
};

describe("vuex-action dispatch", () => {
  it("reads module registrations from createStore and module definitions", async () => {
    const [store] = await analyzeAll({ "store/index.js": FILES["store/index.js"] });
    expect(store!.storeModules?.map((m) => `${m.name}=${m.ref}`)).toEqual(["contacts=contacts", "articles=articles"]);
  });

  it("joins each keyed dispatch to its module's action, one link per key", async () => {
    const links = await vuexLinks(FILES);
    expect(links.map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`)).toEqual([
      "<setup> -dispatch:contacts/get-> store/modules/contacts/actions.js#actions.get",
      "onSave -dispatch:contacts/update-> store/modules/contacts/actions.js#actions.update",
      "onSave -dispatch:articles/index-> store/modules/helpCenterArticles.js#actions.index",
    ]);
  });

  it("joins a method mapActions binds, called as this.x(), like the dispatch it stands for", async () => {
    const files = {
      ...FILES,
      "components/MatchFooter.vue.ts": `import { mapActions } from 'vuex';
export default {
  methods: {
    ...mapActions('contacts', ['get', 'missing']),
    ...mapActions('articles', { listArticles: 'index' }),
    ...mapActions(['contacts/update']),
    async save() { await this.get(); this.listArticles(); this.missing(); this.other(); },
  },
};`,
    };
    const links = await vuexLinks(files);
    expect(links.filter((l) => l.sourceFile.startsWith("components/")).map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetSymbol}`)).toEqual([
      "save -dispatch:contacts/get-> actions.get",
      "save -dispatch:articles/index-> actions.index",
    ]);
  });
});

/** The dispatch links the analyzer draws over these files (text by path). */
const vuexLinks = (files: Record<string, string>): Promise<SymbolLink[]> => scanLinks(files, "dispatch:vuex-action");

const show = (links: SymbolLink[], from: string) =>
  links.filter((l) => l.sourceFile === from).map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`);

const FACTORY = {
  "src/api/ApiClient.js": `class ApiClient {
  constructor(resource) { this.resource = resource; }
  get url() { return '/api/v2/' + this.resource; }
  get() { return axios.get(this.url); }
  update(id, data) { return axios.patch(this.url + '/' + id, data); }
}
export default ApiClient;`,
  "src/api/clubs.js": `import ApiClient from './ApiClient';
class Clubs extends ApiClient {
  constructor() { super('clubs'); }
  transfer(id) { return axios.post(this.url + '/' + id + '/transfer'); }
}
export default new Clubs();`,
  "src/store/factoryHelpers.js": `export const getRecords = (types, API) => async ({ commit }) => {
  const response = await API.get();
  commit(types.SET, response.data);
};
export const updateRecord = (types, API) => async ({ commit }, { id, ...data }) => {
  const response = await API.update(id, data);
  commit(types.EDIT, response.data);
};`,
  "src/store/factory.js": `import { defineStore } from 'pinia';
import { getRecords, updateRecord } from './factoryHelpers';
const makeTypes = name => ({ SET: 'SET_' + name, EDIT: 'EDIT_' + name });
export const crudActions = (API, types) => ({
  get: getRecords(types, API),
  update: updateRecord(types, API),
});
export const createVuexModule = options => {
  const { name, API, actions } = options;
  const types = makeTypes(name);
  const extra = actions ? actions(types) : {};
  return {
    namespaced: true,
    state: {},
    actions: { ...crudActions(API, types), ...extra },
  };
};
export const createPiniaModule = options => defineStore(options.name, { actions: {} });
export const createStore = options => {
  const { type = 'vuex' } = options;
  if (type === 'pinia') return createPiniaModule(options);
  return createVuexModule(options);
};`,
  "src/store/modules/clubs.js": `import ClubsAPI from '../../api/clubs';
import { createStore } from '../factory';
export default createStore({ name: 'Club', API: ClubsAPI });`,
  "src/store/modules/players.js": `import ClubsAPI from '../../api/clubs';
import { createStore } from '../factory';
export default createStore({
  name: 'Player',
  API: ClubsAPI,
  actions: types => ({
    get: async ({ commit }) => { commit(types.SET, []); },
    transfer: async ({ commit }, id) => {
      await ClubsAPI.transfer(id);
    },
  }),
});`,
  "src/store/index.js": `import { createStore } from 'vuex';
import clubs from './modules/clubs';
import players from './modules/players';
export default createStore({ modules: { clubs, players } });`,
  "src/pages/ClubPage.js": `import { useStore } from 'vuex';
const store = useStore();
export const save = club => store.dispatch('clubs/update', club);
export const load = () => store.dispatch('clubs/get');
export const loadPlayers = () => store.dispatch('players/get');
export const editPlayer = p => store.dispatch('players/update', p);
export const transferPlayer = id => store.dispatch('players/transfer', id);`,
};

describe("vuex-action dispatch into a module a project factory builds", () => {
  it("reads the module's factory call and the factory functions' returns", async () => {
    const analyses = await analyzeAll(FACTORY);
    const at = (p: string) => analyses.find((a) => a.filePath === p)!;
    expect(at("src/store/modules/clubs.js").storeShapes?.values?.default).toBeDefined();
    expect(Object.keys(at("src/store/factory.js").storeShapes?.functions ?? {}).sort()).toEqual(["createPiniaModule", "createStore", "createVuexModule", "crudActions", "makeTypes"]);
  });

  it("runs the helper the factory's action calls, on the API class the module passes", async () => {
    const links = await vuexLinks(FACTORY);
    expect(show(links, "src/pages/ClubPage.js")).toEqual([
      "save -dispatch:clubs/update-> src/store/factoryHelpers.js#updateRecord",
      "save -dispatch:clubs/update-> src/api/ApiClient.js#ApiClient.update",
      "load -dispatch:clubs/get-> src/store/factoryHelpers.js#getRecords",
      "load -dispatch:clubs/get-> src/api/ApiClient.js#ApiClient.get",
      // `players` overrides `get` with its own action: never the factory's (its function, an action of its own).
      "loadPlayers -dispatch:players/get-> src/store/modules/players.js#actions.get",
      "editPlayer -dispatch:players/update-> src/store/factoryHelpers.js#updateRecord",
      "editPlayer -dispatch:players/update-> src/api/ApiClient.js#ApiClient.update",
      // An action written in place in the factory call is a function of its own: the dispatch lands on it,
      // and the API method it calls is its own link.
      "transferPlayer -dispatch:players/transfer-> src/store/modules/players.js#actions.transfer",
    ]);
    // The class the call ran on, a fact of the resolver that later passes use up.
    const inherited = new VuexDispatchResolver().resolve(await analyzeAll(FACTORY)).filter((l) => l.targetFile === "src/api/ApiClient.js");
    expect(inherited.map((l) => l.viaType)).toEqual(["Clubs", "Clubs", "Clubs"]);
  });
});

describe("vuex-action dispatch without a namespace", () => {
  it("skips a module declaring namespaced: true, whose actions are never global", async () => {
    const links = await vuexLinks({
      "src/store/index.js": `import { createStore } from 'vuex';
import auth from './modules/auth';
import players from './modules/players';
export default createStore({ modules: { auth, players } });`,
      "src/store/modules/auth.js": `const actions = { deleteAvatar: async ({ commit }) => { commit('CLEAR'); } };
export default { state: {}, actions };`,
      "src/store/modules/players.js": `const actions = { deleteAvatar: async ({ commit }, id) => { commit('CLEAR', id); } };
export default { namespaced: true, state: {}, actions };`,
      "src/pages/Profile.js": `import { useStore } from 'vuex';
const store = useStore();
export const remove = () => store.dispatch('deleteAvatar');`,
    });
    expect(show(links, "src/pages/Profile.js")).toEqual(["remove -dispatch:deleteAvatar-> src/store/modules/auth.js#actions.deleteAvatar"]);
  });
});

/** Two apps, each mounting its own root store, both registering `contacts`. */
const TWO_APPS = {
  "src/entrypoints/dashboard.js": `import { createApp } from 'vue';
import store from '../dashboard/store';
import App from '../dashboard/App';
createApp(App).use(store).mount('#app');`,
  "src/entrypoints/widget.js": `import { createApp } from 'vue';
import store from '../widget/store';
import App from '../widget/App';
createApp(App).use(store).mount('#widget');`,
  "src/dashboard/App.js": `import ContactsPage from './pages/ContactsPage';
export default { components: { ContactsPage } };`,
  "src/widget/App.js": `import { useStore } from 'vuex';
const store = useStore();
export const refresh = () => store.dispatch('contacts/update');`,
  "src/dashboard/store/index.js": `import { createStore } from 'vuex';
import contacts from './modules/contacts';
import conversations from './modules/conversations';
export default createStore({ modules: { contacts, conversations } });`,
  "src/dashboard/store/modules/contacts.js": `const actions = { update: async ({ commit }, c) => { commit('EDIT', c); } };
export default { namespaced: true, state: {}, actions };`,
  "src/dashboard/store/modules/conversations/index.js": `import actions from './actions';
export default { namespaced: true, state: {}, actions };`,
  "src/dashboard/store/modules/conversations/actions.js": `const actions = {
  send: async ({ dispatch }, m) => { await dispatch('sendWithData', m); },
  sendWithData: async ({ commit }, m) => { commit('ADD', m); },
  refreshContact: async ({ dispatch }, c) => { await dispatch('contacts/update', c, { root: true }); },
};
export default actions;`,
  "src/widget/store/index.js": `import { createStore } from 'vuex';
import contacts from './modules/contacts';
import conversation from './modules/conversation';
export default createStore({ modules: { contacts, conversation } });`,
  "src/widget/store/modules/contacts.js": `const actions = { update: async ({ commit }, c) => { commit('SET', c); } };
export default { namespaced: true, state: {}, actions };`,
  "src/widget/store/modules/conversation.js": `const actions = { sendWithData: async ({ commit }, m) => { commit('PUSH', m); } };
export default { namespaced: true, state: {}, actions };`,
  "src/dashboard/pages/ContactsPage.js": `import { useStore } from 'vuex';
const store = useStore();
export const save = c => store.dispatch('contacts/update', c);`,
  // Reached by no app's imports: the store of the app directory it sits in.
  "src/dashboard/components/ContactCard.js": `import { useStore } from 'vuex';
const store = useStore();
export const save = c => store.dispatch('contacts/update', c);`,
};

describe("vuex-action dispatch with several root stores", () => {
  it("joins the root store the caller's app mounts, else the one of its app directory", async () => {
    const links = await vuexLinks(TWO_APPS);
    expect([...show(links, "src/dashboard/pages/ContactsPage.js"), ...show(links, "src/dashboard/components/ContactCard.js"), ...show(links, "src/widget/App.js")]).toEqual([
      "save -dispatch:contacts/update-> src/dashboard/store/modules/contacts.js#actions.update",
      "save -dispatch:contacts/update-> src/dashboard/store/modules/contacts.js#actions.update",
      "refresh -dispatch:contacts/update-> src/widget/store/modules/contacts.js#actions.update",
    ]);
  });

  it("joins an action context's dispatch inside a module to the module's own action first", async () => {
    const links = await vuexLinks(TWO_APPS);
    expect(show(links, "src/dashboard/store/modules/conversations/actions.js")).toEqual([
      "actions.send -dispatch:sendWithData-> src/dashboard/store/modules/conversations/actions.js#actions.sendWithData",
      // `{ root: true }`: the global name, in the store of the module's app.
      "actions.refreshContact -dispatch:contacts/update-> src/dashboard/store/modules/contacts.js#actions.update",
    ]);
  });
});

describe("vuex-action dispatch of a computed action name", () => {
  it("joins every name a template, a concatenation, a ternary, a fallback, a default or a map of literals can take", async () => {
    const links = await vuexLinks({
      "src/store/index.js": `import { createStore } from 'vuex';
import clubs from './modules/clubs';
export default createStore({ modules: { clubs } });`,
      "src/store/modules/clubs.js": `const actions = {
  create: async ({ commit }, c) => { commit('ADD', c); },
  update: async ({ commit }, c) => { commit('EDIT', c); },
  publish: async ({ commit }, c) => { commit('PUBLISH', c); },
};
export default { namespaced: true, state: {}, actions };`,
      "src/pages/ClubForm.js": `import { useStore } from 'vuex';
const store = useStore();
const KINDS = { draft: 'clubs/create', live: 'clubs/publish' };
export const save = (club, editing) => {
  const action = editing ? 'update' : 'create';
  return store.dispatch(\`clubs/\${action}\`, club);
};
export const finish = (club, draftAction) => store.dispatch(\`clubs/\${draftAction ?? 'update'}\`, club);
export const keep = (club, action = 'update') => store.dispatch('clubs/' + action, club);
export const byKind = (club, kind) => store.dispatch(KINDS[kind], club);
export const unknown = (club, name) => store.dispatch(\`clubs/\${name}\`, club);`,
    });
    expect(show(links, "src/pages/ClubForm.js")).toEqual([
      "save -dispatch:clubs/update-> src/store/modules/clubs.js#actions.update",
      "save -dispatch:clubs/create-> src/store/modules/clubs.js#actions.create",
      "finish -dispatch:clubs/update-> src/store/modules/clubs.js#actions.update",
      "keep -dispatch:clubs/update-> src/store/modules/clubs.js#actions.update",
      "byKind -dispatch:clubs/create-> src/store/modules/clubs.js#actions.create",
      "byKind -dispatch:clubs/publish-> src/store/modules/clubs.js#actions.publish",
    ]);
  });
});

describe("vuex-action dispatch from the root store's own imports", () => {
  it("reads a module's actions in the module, never in the root store that imports it", async () => {
    const links = await vuexLinks({
      "src/store/index.js": `import { createStore } from 'vuex';
import auth from './modules/auth';
import bots from './modules/bots';
export default createStore({ modules: { auth, bots } });`,
      "src/store/modules/auth.js": `export const actions = { resetToken: async ({ commit }) => { commit('RESET'); } };
export default { state: {}, actions };`,
      "src/store/modules/bots.js": `export const actions = { resetToken: async ({ commit }, id) => { commit('RESET_BOT', id); } };
export default { namespaced: true, state: {}, actions };`,
      "src/pages/Profile.js": `import { useStore } from 'vuex';
const store = useStore();
export const reset = () => store.dispatch('resetToken');`,
    });
    expect(show(links, "src/pages/Profile.js")).toEqual(["reset -dispatch:resetToken-> src/store/modules/auth.js#actions.resetToken"]);
  });
});

describe("vuex-action dispatch of an action spread in from another file", () => {
  it("follows `...readActions` / `...transferActions` in a module's actions to the object each import names", async () => {
    const links = await vuexLinks({
      "src/store/index.js": `import { createStore } from 'vuex';
import squads from './modules/squads';
import clubs from './modules/clubs';
export default createStore({ modules: { squads, clubs } });`,
      "src/store/modules/squads/index.js": `import actions from './actions';
export default { state: {}, actions };`,
      "src/store/modules/squads/actions.js": `import readActions from './actions/readActions';
const actions = {
  load: async ({ commit }) => { commit('SET', []); },
  ...readActions,
};
export default actions;`,
      "src/store/modules/squads/actions/readActions.js": `import SquadApi from '../../../../api/squads';
export default {
  markSquadRead: async ({ commit }, id) => { await SquadApi.markRead(id); commit('READ', id); },
};`,
      "src/store/modules/clubs.js": `import { transferActions } from './clubs/transferActions';
export const actions = {
  ...transferActions,
};
export default { namespaced: true, state: {}, actions };`,
      "src/store/modules/clubs/transferActions.js": `import ClubApi from '../../../api/clubs';
export const transferActions = {
  signPlayer: async ({ commit }, p) => { await ClubApi.sign(p); commit('SIGNED', p); },
};`,
      "src/pages/SquadPage.js": `import { useStore } from 'vuex';
const store = useStore();
export const markRead = (id) => store.dispatch('markSquadRead', id);
export const sign = (p) => store.dispatch('clubs/signPlayer', p);
export const missing = () => store.dispatch('clubs/markSquadRead');`,
    });
    expect(show(links, "src/pages/SquadPage.js")).toEqual([
      "markRead -dispatch:markSquadRead-> src/store/modules/squads/actions/readActions.js#markSquadRead",
      "sign -dispatch:clubs/signPlayer-> src/store/modules/clubs/transferActions.js#transferActions.signPlayer",
    ]);
  });
});

describe("vuex-action dispatch into a module whose value is not what its name says", () => {
  /** The store with one module more, and a page that dispatches `open` and `close` to it. */
  const withModule = (path: string, source: string, bound: string, more: Record<string, string> = {}): Record<string, string> => ({
    ...FACTORY,
    [path]: source,
    "src/store/index.js": `import { createStore } from 'vuex';
import clubs from './modules/clubs';
import ${bound} from './${path.slice("src/store/".length, -".js".length)}';
export default createStore({ modules: { clubs, ground: ${bound.replace(/[{} ]/g, "")} } });`,
    "src/pages/GroundPage.js": `import { useStore } from 'vuex';
const store = useStore();
export const open = () => store.dispatch('ground/open');
export const close = () => store.dispatch('ground/close');`,
    ...more,
  });

  it.each(["ground", "toString", "constructor"])("a module exported as `%s` has the actions it is written with and no others", async (name) => {
    const source = `import { createStore } from '../factory';
export const extra = createStore({ name: 'Extra' });
export const ${name} = { namespaced: true, actions: { open() {} } };`;
    const links = await vuexLinks(withModule("src/store/modules/ground.js", source, `{ ${name} }`));
    expect(show(links, "src/pages/GroundPage.js").map((l) => l.replace(/#.*\./, "#"))).toEqual(["open -dispatch:ground/open-> src/store/modules/ground.js#open"]);
    expect(show(links, "src/pages/ClubPage.js").length).toBeGreaterThan(0);
  });

  it("a factory's local made of itself is nothing, and its other members stay", async () => {
    const factory = (home: string) => ({
      "src/store/ringFactory.js": `import { getRecords, updateRecord } from './factoryHelpers';
export const ringStore = options => {
  const { API } = options;
  const kit = { open: getRecords({}, API), home: ${home} };
  const { away, close } = { away: close, close: away };
  return { namespaced: true, actions: { open: kit.open, close: kit.home ?? away } };
};`,
    });
    const source = "import ClubsAPI from '../../api/clubs';\nimport { ringStore } from '../ringFactory';\nexport default ringStore({ name: 'Ring', API: ClubsAPI });";
    const linksWith = async (home: string) => show(await vuexLinks(withModule("src/store/modules/ground.js", source, "ground", factory(home))), "src/pages/GroundPage.js").filter((l) => l.includes("Helpers"));
    const opened = "open -dispatch:ground/open-> src/store/factoryHelpers.js#getRecords";
    expect(await linksWith("kit.home")).toEqual([opened]);
    expect(await linksWith("kit.home ?? kit.home")).toEqual([opened]);
    expect(await linksWith("kit.home ?? updateRecord({}, API)")).toEqual([opened, "close -dispatch:ground/close-> src/store/factoryHelpers.js#updateRecord"]);
    expect(await linksWith("updateRecord({}, API)")).toEqual([opened, "close -dispatch:ground/close-> src/store/factoryHelpers.js#updateRecord"]);
  });
});

describe("vuex-action dispatch of an action written as a method in a factory call", () => {
  it("records `actions: types => ({ async sync() {…} })` as the module's action, with its calls", async () => {
    const files = {
      ...FACTORY,
      "src/store/modules/fixtures.js": `import ClubsAPI from '../../api/clubs';
import { createStore } from '../factory';
export default createStore({
  name: 'Fixture',
  API: ClubsAPI,
  actions: types => ({
    setFetching({ commit }, flag) {
      commit(types.SET, flag);
    },
    async reschedule({ dispatch }, id) {
      await ClubsAPI.transfer(id);
      dispatch('setFetching', false);
    },
  }),
});`,
      "src/store/index.js": `import { createStore } from 'vuex';
import clubs from './modules/clubs';
import players from './modules/players';
import fixtures from './modules/fixtures';
export default createStore({ modules: { clubs, players, fixtures } });`,
      "src/stores/league.js": `import { defineStore } from 'pinia';
export const useLeagueStore = defineStore('league', {
  actions: {
    async load() { await ClubsAPI.get(); },
  },
});`,
      "src/pages/FixturePage.js": `import { useStore } from 'vuex';
const store = useStore();
export const reschedule = id => store.dispatch('fixtures/reschedule', id);`,
    };
    const analyses = await analyzeAll(files);
    const fixtures = analyses.find((a) => a.filePath === "src/store/modules/fixtures.js")!;
    expect(fixtures.functions.filter((f) => f.name.startsWith("actions.")).map((f) => `${f.name}: ${f.calls.map((c) => c.name).join(",")}`)).toEqual([
      "actions.setFetching: commit",
      "actions.reschedule: ClubsAPI.transfer,dispatch",
    ]);
    // A Pinia store's actions are its class's methods, never functions of their own as well.
    expect(analyses.find((a) => a.filePath === "src/stores/league.js")!.functions.some((f) => f.name.startsWith("actions."))).toBe(false);
    expect(show(await vuexLinks(files), "src/pages/FixturePage.js")).toEqual([
      "reschedule -dispatch:fixtures/reschedule-> src/store/modules/fixtures.js#actions.reschedule",
    ]);
  });
});

describe("vuex-action dispatch of actions spread inline or passed through a helper", () => {
  it("follows `actions: { ...clubActions }` in the module object and `const actions = defineActions({ load() {} })`", async () => {
    const links = await vuexLinks({
      "src/store/index.js": `import { createStore } from 'vuex';
import clubs from './modules/clubs';
import cars from './modules/cars';
export default createStore({ modules: { clubs, cars } });`,
      "src/store/modules/clubs.js": `import clubActions from './clubActions';
export default { namespaced: true, state: {}, actions: { ...clubActions } };`,
      "src/store/modules/clubActions.js": `export default { async load({ commit }) { commit('SET', []); } };`,
      "src/store/modules/cars.js": `const actions = defineActions({ async load({ commit }) { commit('SET', []); } });
export default { namespaced: true, state: {}, actions };`,
      // A namesake no store registers.
      "src/lib/garage.js": `export default { async load({ commit }) { commit('SET', []); } };`,
      "src/pages/Page.js": `import { useStore } from 'vuex';
const store = useStore();
export const a = () => store.dispatch('clubs/load');
export const b = () => store.dispatch('cars/load');
export const c = () => store.dispatch('garages/load');`,
    });
    expect(show(links, "src/pages/Page.js")).toEqual([
      "a -dispatch:clubs/load-> src/store/modules/clubActions.js#load",
      "b -dispatch:cars/load-> src/store/modules/cars.js#actions.load",
    ]);
  });
});

describe("vuex-action dispatch of actions merged by Object.assign", () => {
  it("follows `actions: Object.assign({}, baseActions, { save() {} })` and `const actions = Object.assign(…)`", async () => {
    const links = await vuexLinks({
      "src/store/index.js": `import { createStore } from 'vuex';
import clubs from './modules/clubs';
import cars from './modules/cars';
export default createStore({ modules: { clubs, cars } });`,
      "src/store/modules/base.js": `export const baseActions = { async list({ commit }) { commit('SET', []); } };`,
      "src/store/modules/clubs.js": `import { baseActions } from './base';
export default {
  namespaced: true,
  state: {},
  actions: Object.assign({}, baseActions, {
    async save({ commit }, c) { commit('SET', c); },
    drop: async ({ commit }, id) => { commit('DROP', id); },
  }),
};`,
      "src/store/modules/cars.js": `const carActions = { rev: async () => {} };
const actions = Object.assign({}, carActions, { park() {} });
export default { namespaced: true, state: {}, actions };`,
      "src/pages/Page.js": `import { useStore } from 'vuex';
const store = useStore();
export const a = () => store.dispatch('clubs/list');
export const b = () => store.dispatch('clubs/save');
export const c = () => store.dispatch('clubs/drop');
export const d = () => store.dispatch('cars/rev');
export const e = () => store.dispatch('cars/park');
export const f = () => store.dispatch('cars/save');`,
    });
    expect(show(links, "src/pages/Page.js")).toEqual([
      "a -dispatch:clubs/list-> src/store/modules/base.js#baseActions.list",
      "b -dispatch:clubs/save-> src/store/modules/clubs.js#actions.save",
      "c -dispatch:clubs/drop-> src/store/modules/clubs.js#actions.drop",
      "d -dispatch:cars/rev-> src/store/modules/cars.js#carActions.rev",
      "e -dispatch:cars/park-> src/store/modules/cars.js#actions.park",
    ]);
  });
});
