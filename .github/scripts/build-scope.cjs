'use strict';

const { execFileSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');

/** Core directories whose modules the client compiles into its own bundle. */
const sharedCore = ['crafting', 'flight', 'movement', 'power', 'ship', 'survival', 'world'];

function scope(paths) {
  const shared = paths.some(path => path === '.github/workflows/navigation-client.yml' || path.startsWith('.github/scripts/'));
  return {
    client: shared || paths.some(path => path.startsWith('client/') || sharedCore.some(directory => path.startsWith('core/src/' + directory + '/')) || path === 'core/src/gameplay-network/protocol.ts' || path.startsWith('automation/propr/') ||
      path === '.github/workflows/navigation-client-full.yml'),
    core: shared || paths.some(path => path.startsWith('core/') || path === '.github/workflows/core-full.yml'),
    // Its tests run against the routes of Core, and its image comes from the shared build context.
    backoffice: shared || paths.some(path => ['backoffice/', 'core/src/admin/', 'core/test/admin/'].some(directory => path.startsWith(directory)) ||
      ['docker/Dockerfile.backoffice', 'docker/nginx.backoffice.conf', '.dockerignore', 'core/Dockerfile'].includes(path)),
  };
}

/** `jobs` holds whether a job was selected and its result, in turn. */
function gate(scopeResult, ...jobs) {
  const matches = (selected, result) =>
    selected === 'true' && result === 'success' || selected === 'false' && result === 'skipped';
  return scopeResult === 'success' && jobs.length === 6 && [0, 2, 4].every(index => matches(jobs[index], jobs[index + 1]));
}

if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'scope') {
    const [before, after] = args;
    if (![before, after].every(sha => /^[0-9a-f]{40}$/.test(sha))) throw new Error('Invalid workflow comparison revision');
    // A first push without a before revision conservatively runs everything.
    const target = /^0+$/.test(before) ? { client: true, core: true, backoffice: true } : scope(
      execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', before, after, '--'], { encoding: 'utf8' }).split('\0'),
    );
    appendFileSync(process.env.GITHUB_OUTPUT, `client=${target.client}\ncore=${target.core}\nbackoffice=${target.backoffice}\n`);
    console.log(JSON.stringify(target));
  } else if (command === 'gate') {
    if (!gate(...args)) {
      console.error('A required scoped check failed, was cancelled, or did not run.');
      process.exitCode = 1;
    }
  } else {
    throw new Error('Unknown build scope command');
  }
}

module.exports = { scope, gate };
