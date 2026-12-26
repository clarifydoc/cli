import { describe, expect, it } from "vitest";
import { scanLinks } from "../../../core/scan-testkit.js";

/**
 * The component resolvers over real source, through the whole pipeline. `dispatch.test.ts` hands them analyses written
 * by hand; here the extraction states the facts and the linker calls the resolver.
 */

/** `file:function call -> file:function` of each link a resolver of `dispatch.ts` draws over these files, sorted. */
async function drawn(resolver: "component-emit" | "prop-callback" | "provide-inject", files: Record<string, string>): Promise<string[]> {
  const short = (path: string) => path.replace(/^.*\//, "");
  return (await scanLinks(files, `dispatch:${resolver}`))
    .map((l) => `${short(l.sourceFile)}:${l.sourceSymbol} ${l.callName} -> ${short(l.targetFile)}:${l.targetSymbol}`)
    .sort();
}

/** A Vue component: its markup and its `<script setup>`. */
const vue = (template: string, script: string) => `<template>\n${template}\n</template>\n<script setup>\n${script}\n</script>\n`;

describe("a child's emit, read from source", () => {
  it("reaches the parent through a passed-on event, a dynamic tag and an emit by data", async () => {
    expect(
      await drawn("component-emit", {
        "src/pages/GaragePage.vue": vue(
          `  <CarEditor @retire="retireCar" />
  <component :is="FIELDS[kind]" @clear="wipeField" />
  <ButtonGroup :buttons="buttons" @sell="sellCar" @loan="loanCar" />`,
          `import CarEditor from '../components/CarEditor.vue'
import TextField from '../components/TextField.vue'
import DateField from '../components/DateField.vue'
import ButtonGroup from '../components/ButtonGroup.vue'
const FIELDS = { text: TextField, date: DateField }
const buttons = [{ text: 'Sell', event: 'sell' }]
function retireCar() { load() }
function wipeField() { load() }
function sellCar() { load() }
function loanCar() { load() }`,
        ),
        // Closes itself, then passes the event on.
        "src/components/CarEditor.vue": vue(
          `  <CarDialog @retire="open = false; $emit('retire')" />`,
          `import CarDialog from './CarDialog.vue'
const open = ref(true)`,
        ),
        "src/components/CarDialog.vue": vue(`  <button @click="submit">Retire</button>`, `const emit = defineEmits(['retire'])\nfunction submit() { emit('retire') }`),
        "src/components/TextField.vue": vue(`  <input />`, `const emit = defineEmits(['clear'])\nfunction wipeText() { emit('clear') }`),
        "src/components/DateField.vue": vue(`  <input />`, `const emit = defineEmits(['clear'])\nfunction wipeDate() { emit('clear') }`),
        "src/components/ButtonGroup.vue": `<template>
  <button v-for="btn in buttons" @click="press(btn)">{{ btn.text }}</button>
</template>
<script>
export default {
  props: ['buttons'],
  methods: {
    press(btn) { this.$emit(btn.event) },
  },
}
</script>
`,
      }),
    ).toEqual([
      "ButtonGroup.vue:press emit:sell -> GaragePage.vue:sellCar",
      "CarDialog.vue:submit emit:retire -> GaragePage.vue:retireCar",
      "CarEditor.vue:<template> emit:retire -> GaragePage.vue:retireCar",
      "DateField.vue:wipeDate emit:clear -> GaragePage.vue:wipeField",
      "TextField.vue:wipeText emit:clear -> GaragePage.vue:wipeField",
    ]);
  });

  it("joins a dialog's output and its close to the opener, in the base it extends", async () => {
    expect(
      await drawn("component-emit", {
        "src/app/confirm-dialog.component.ts": `import { Component, EventEmitter, Output } from '@angular/core';
@Component({ selector: 'app-confirm-dialog', template: '' })
export class ConfirmDialogComponent {
  @Output() confirmed = new EventEmitter<void>();
  confirm() { this.confirmed.emit(); }
}`,
        "src/app/release-dialog.component.ts": `import { Component } from '@angular/core';
import { ConfirmDialogComponent } from './confirm-dialog.component';
@Component({ selector: 'app-release-dialog', template: '' })
export class ReleaseDialogComponent extends ConfirmDialogComponent {}`,
        "src/app/edit-club-modal.component.ts": `import { Component } from '@angular/core';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
@Component({ selector: 'app-edit-club-modal', template: '' })
export class EditClubModalComponent {
  constructor(private modal: NgbActiveModal) {}
  save() { this.modal.close('saved'); }
  cancel() { this.modal.close(); }
}`,
        "src/app/squad.component.ts": `import { Component } from '@angular/core';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { ReleaseDialogComponent } from './release-dialog.component';
import { EditClubModalComponent } from './edit-club-modal.component';
@Component({ selector: 'app-squad', template: '' })
export class SquadComponent {
  constructor(private dialogs: NgbModal) {}
  release() {
    const ref = this.dialogs.open(ReleaseDialogComponent);
    ref.componentInstance.confirmed.subscribe(() => this.reload());
  }
  edit() {
    const ref = this.dialogs.open(EditClubModalComponent);
    ref.closed.subscribe((club) => this.reload(club));
  }
  reload(club?: string) { console.log(club); }
}`,
      }),
    ).toEqual([
      "confirm-dialog.component.ts:ConfirmDialogComponent.confirm emit:confirmed -> squad.component.ts:SquadComponent.release.<ReleaseDialogComponent@confirmed@10>",
      "edit-club-modal.component.ts:EditClubModalComponent.save this.modal.close -> squad.component.ts:SquadComponent.edit.<EditClubModalComponent@closed@14>",
    ]);
  });

  it("joins an output bound to a method of a typed field to that method, and none for a field of unknown type", async () => {
    expect(
      await drawn("component-emit", {
        "src/app/transfer-row.component.ts": `import { Component, EventEmitter, Output } from '@angular/core';
@Component({ selector: 'app-transfer-row', template: '<button (click)="dismissed.emit()">x</button>' })
export class TransferRowComponent {
  @Output() dismissed = new EventEmitter<void>();
}`,
        "src/app/transfer-store.service.ts": `export class TransferStoreService {
  dismiss() { return 1; }
}
export class PanelService {
  dismiss() { return 2; }
}`,
        "src/app/transfer-list.component.ts": `import { Component, inject } from '@angular/core';
import { PanelService, TransferStoreService } from './transfer-store.service';
@Component({
  selector: 'app-transfer-list',
  template: \`<app-transfer-row (dismissed)="transfers.dismiss()"></app-transfer-row>
    <app-transfer-row (dismissed)="panel.dismiss()"></app-transfer-row>
    <app-transfer-row (dismissed)="drawer.dismiss()"></app-transfer-row>\`,
})
export class TransferListComponent {
  transfers: TransferStoreService = inject(TransferStoreService);
  drawer = openDrawer();
  constructor(private panel: PanelService) {}
}`,
      }),
    ).toEqual([
      "transfer-row.component.ts:<template> emit:dismissed -> transfer-store.service.ts:PanelService.dismiss",
      "transfer-row.component.ts:<template> emit:dismissed -> transfer-store.service.ts:TransferStoreService.dismiss",
    ]);
  });

  it("finds a component a Nuxt project imports by its folders' names", async () => {
    expect(
      await drawn("component-emit", {
        "package.json": `{ "name": "garage", "dependencies": { "nuxt": "3.0.0", "vue": "3.4.0" } }`,
        "nuxt.config.ts": `export default defineNuxtConfig({})`,
        "pages/cars.vue": vue(`  <GarageCarCard @remove="removeCar" />`, `function removeCar() { load() }`),
        "components/garage/CarCard.vue": vue(`  <button @click="drop">x</button>`, `const emit = defineEmits(['remove'])\nfunction drop() { emit('remove') }`),
      }),
    ).toEqual([
      "CarCard.vue:drop emit:remove -> cars.vue:removeCar",
    ]);
  });
});

describe("a callback prop, read from source", () => {
  it("reaches the creator connect() bound to the parent's prop, handed down under another name", async () => {
    expect(
      await drawn("prop-callback", {
        "src/Profile.js": `import React from 'react';
import { connect } from 'react-redux';
import FollowButton from './FollowButton';
const mapDispatchToProps = (dispatch) => ({
  onFollow: (club) => dispatch({ type: 'FOLLOW', club }),
});
class Profile extends React.Component {
  render() {
    return <FollowButton follow={this.props.onFollow} />;
  }
}
export default connect(null, mapDispatchToProps)(Profile);`,
        "src/FollowButton.js": `import React from 'react';
export default function FollowButton(props) {
  const handleClick = () => { props.follow('club'); };
  return <button onClick={handleClick}>Follow</button>;
}`,
      }),
    ).toEqual([
      "FollowButton.js:FollowButton.handleClick props.follow -> Profile.js:mapDispatchToProps.onFollow",
    ]);
  });
});

describe("provide and inject, read from source", () => {
  it("joins the injected call to the nearest provider above it, to a factory's returned function, and from the markup", async () => {
    expect(
      await drawn("provide-inject", {
        "src/pages/ClubPage.vue": vue(
          `  <SquadList />`,
          `import { provide } from 'vue'
import SquadList from '../components/SquadList.vue'
import { useSquadActions } from '../composables/useSquadActions'
const { promote: promotePlayer } = useSquadActions()
function transfer(player) { load(player) }
provide('transferPlayer', transfer)
provide('promotePlayer', promotePlayer)`,
        ),
        "src/components/SquadList.vue": vue(
          `  <PlayerRow />`,
          `import { provide } from 'vue'
import PlayerRow from './PlayerRow.vue'
function onTransferPlayer(player) { load(player) }
provide('transferPlayer', onTransferPlayer)`,
        ),
        "src/components/PlayerRow.vue": vue(
          `  <button @click="promotePlayer(player)">Up</button>`,
          `import { inject } from 'vue'
const transferPlayer = inject('transferPlayer')
const promotePlayer = inject('promotePlayer')
function onTransfer() { transferPlayer(1) }`,
        ),
        "src/composables/useSquadActions.js": `export function useSquadActions() {
  function doPromote(player) { return player; }
  return { promote: doPromote };
}`,
      }),
    ).toEqual([
      "PlayerRow.vue:<setup> promotePlayer -> useSquadActions.js:useSquadActions.doPromote",
      "PlayerRow.vue:onTransfer transferPlayer -> SquadList.vue:onTransferPlayer",
    ]);
  });
});
