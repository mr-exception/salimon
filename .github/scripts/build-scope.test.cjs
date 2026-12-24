'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scope, gate } = require('./build-scope.cjs');

test('Core, Client, shared, mixed and documentation scope stay independent', () => {
  for (const [files, client, core] of [
    [['core/src/main.ts'], false, true],
    [['core/src/crafting/scoutFabricator.ts'], true, true],
    [['core/src/power/powerLedger.ts'], true, true],
    [['core/src/world/vesper-motion-source.ts'], true, true],
    [['core/src/movement/step.ts'], true, true],
    [['core/src/survival/survival.ts'], true, true],
    [['core/src/gameplay-network/protocol.ts'], true, true],
    [['core/src/gameplay-network/gateway.ts'], false, true],
    [['.github/workflows/core-full.yml'], false, true],
    [['client/src/index.ts'], true, false],
    [['automation/propr/check.cjs'], true, false],
    [['.github/workflows/navigation-client-full.yml'], true, false],
    [['.github/workflows/navigation-client.yml'], true, true],
    [['.github/scripts/build-scope.cjs'], true, true],
    [['core/package-lock.json', 'client/package-lock.json'], true, true],
    [['docs/backend-authentication.md'], false, false],
  ]) assert.deepEqual(scope(files), { client, core });
});

test('Required build accepts only successful selected jobs and explicitly skipped unselected jobs', () => {
  assert.equal(gate('success', 'false', 'true', 'skipped', 'success'), true);
  assert.equal(gate('success', 'true', 'false', 'success', 'skipped'), true);
  assert.equal(gate('success', 'true', 'true', 'success', 'success'), true);
  assert.equal(gate('success', 'false', 'false', 'skipped', 'skipped'), true);
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    assert.equal(gate('success', 'false', 'true', 'skipped', result), false);
    assert.equal(gate('success', 'true', 'false', result, 'skipped'), false);
  }
  assert.equal(gate('failure', 'false', 'false', 'skipped', 'skipped'), false);
  assert.equal(gate('success', '', 'false', 'skipped', 'skipped'), false);
});
