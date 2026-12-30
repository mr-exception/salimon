import { parseArgs } from 'node:util'
import { openAccountRepository } from '../accounts/repository'
import { loadConfig } from '../config'
import { logCommandFailure } from '../log'
import { staffMembers } from './members'
import { staffRoles, type StaffRole } from './permissions'
import { adminRepository } from './repository'

const usage = `Usage: node dist/admin/staff.js <command>
  add <name> <role>    Add a member and print a one-time enrollment code
  reset <name>         Take password and second factor away and print a new enrollment code
  role <name> <role>   Change the role
  disable <name>       End the access of a member
  enable <name>        Give it back
  list                 Show all members
Roles: ${staffRoles.join(', ')}
Every change ends the sessions of the member. A code is valid for 30 minutes.
`

function parseRole(value: string | undefined): StaffRole | undefined { return staffRoles.find(role => role === value) }

/** Returns what to print, or undefined for a wrong command line. */
export async function runStaffCommand([command, name, role, ...rest]: readonly string[], open: () => Promise<{ members: ReturnType<typeof staffMembers>; close: () => Promise<void> }>) {
  const wanted = parseRole(role)
  const valid = !rest.length && (command === 'list' ? name === undefined
    : name !== undefined && (command === 'add' || command === 'role' ? wanted !== undefined
      : role === undefined && ['reset', 'disable', 'enable'].includes(command ?? '')))
  if (!valid) return undefined
  const { members, close } = await open()
  try {
    switch (command) {
      case 'add': return `Enrollment code, shown only now: ${await members.add(name!, wanted!)}\n`
      case 'reset': return `Enrollment code, shown only now: ${await members.reset(name!)}\n`
      case 'role': await members.setRole(name!, wanted!); return 'Done\n'
      case 'disable': await members.disable(name!); return 'Done\n'
      case 'enable': await members.enable(name!); return 'Done\n'
      default: return (await members.list()).map(({ name, role, status, enrolled }) => `${name}\t${role}\t${status}\t${enrolled ? 'enrolled' : 'not enrolled'}\n`).join('') || 'No staff\n'
    }
  } finally { await close() }
}

if (require.main === module) void (async () => {
  const { positionals } = parseArgs({ allowPositionals: true })
  const output = await runStaffCommand(positionals, async () => {
    const accounts = await openAccountRepository(loadConfig(process.env))
    const repository = adminRepository(accounts)
    try { await repository.verifyRuntimeSchema() } catch (error) {
      await accounts.close()
      throw error
    }
    return { members: staffMembers(repository), close: () => accounts.close() }
  })
  if (output === undefined) {
    process.stderr.write(usage)
    process.exitCode = 2
  } else process.stdout.write(output)
})().catch((error: unknown) => {
  logCommandFailure('core.staff_command_failed', error, { component: 'core', command: 'staff' })
  process.exitCode = 1
})
