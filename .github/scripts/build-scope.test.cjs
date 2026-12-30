'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scope, gate } = require('./build-scope.cjs');

test('Core, Client, shared, mixed and documentation scope stay independent', () => {
  for (const [files, client, core, backoffice = false] of [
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
    [['.github/workflows/navigation-client.yml'], true, true, true],
    [['.github/scripts/build-scope.cjs'], true, true, true],
    [['core/package-lock.json', 'client/package-lock.json'], true, true],
    [['backoffice/src/main.tsx'], false, false, true],
    [['core/src/admin/read.ts'], false, true, true],
    [['core/test/admin/fixture.cjs'], false, true, true],
    [['docker/Dockerfile.backoffice'], false, false, true],
    [['.dockerignore'], false, false, true],
    [['docker/Dockerfile.client'], false, false],
    [['docs/backend-authentication.md'], false, false],
  ]) assert.deepEqual(scope(files), { client, core, backoffice });
});

test('Required build accepts only successful selected jobs and explicitly skipped unselected jobs', () => {
  const passed = selected => [String(selected), selected ? 'success' : 'skipped'];
  for (const client of [true, false]) for (const core of [true, false]) for (const backoffice of [true, false]) {
    const jobs = [client, core, backoffice].map(passed);
    assert.equal(gate('success', ...jobs.flat()), true);
    assert.equal(gate('failure', ...jobs.flat()), false);
    [client, core, backoffice].forEach((selected, index) => {
      for (const result of ['failure', 'cancelled', selected ? 'skipped' : 'success', '']) {
        assert.equal(gate('success', ...jobs.with(index, [String(selected), result]).flat()), false);
      }
      assert.equal(gate('success', ...jobs.with(index, ['', 'skipped']).flat()), false);
    });
  }
  // A job that the workflow forgets to name must not pass.
  assert.equal(gate('success', 'false', 'skipped', 'false', 'skipped'), false);
});
