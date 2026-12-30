import type { ClientSession } from 'mongoose'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { hashToken, randomToken } from '../auth/tokens'
import { adminAudit } from './audit'
import type { StaffRole } from './permissions'
import type { AdminRepository } from './repository'

export const enrollmentLifetime = 30 * 60_000

export function staffName(value: string) {
  const name = value.toLowerCase()
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(name)) throw Error('A staff name has 3 to 32 letters, digits, dots, dashes or underscores')
  return name
}

type StaffUpdate = { readonly $set?: object; readonly $unset?: object }
/** Every change of a member ends all of its sessions. */
export async function changeStaff({ models: { staff, sessions } }: Pick<AdminRepository, 'models'>, filter: Record<string, unknown>, update: StaffUpdate, session: ClientSession) {
  const member = await staff.findOneAndUpdate(filter, { ...update, $inc: { revision: 1 } }, { session, runValidators: true }).select('_id').lean()
  if (member) await sessions.deleteMany({ staffId: member._id }, { session })
  return member
}

/** Changes who is staff. Every change ends the member's sessions and leaves an audit event in the same transaction. */
export function staffMembers(repository: AdminRepository, clock: Clock = utcClock) {
  const { staff } = repository.models
  const audit = adminAudit(repository, clock)
  function enrollment() {
    const code = randomToken()
    return { code, fields: { enrollmentHash: hashToken(code), enrollmentExpiresAt: new Date(+clock.now() + enrollmentLifetime) } }
  }

  async function change(name: string, action: string, update: StaffUpdate) {
    return repository.transaction(async session => {
      const member = await changeStaff(repository, { name: staffName(name) }, update, session)
      if (!member) throw Error('There is no staff member with this name')
      await audit.record({ action, outcome: 'succeeded', target: { kind: 'staff', id: member._id } }, session)
    })
  }

  return {
    /** Returns the enrollment code. Nothing stores it, so nobody can see it again. */
    async add(name: string, role: StaffRole) {
      const { code, fields } = enrollment()
      await repository.transaction(async session => {
        if (await staff.exists({ name: staffName(name) }).session(session)) throw Error('There is already a staff member with this name')
        const [member] = await staff.create([{ name: staffName(name), role, status: 'active', createdAt: clock.now(), ...fields }], { session })
        await audit.record({ action: 'staff.add', outcome: 'succeeded', target: { kind: 'staff', id: member!._id } }, session)
      })
      return code
    },
    /** Takes password and second factor away and returns a new enrollment code. */
    async reset(name: string) {
      const { code, fields } = enrollment()
      await change(name, 'staff.reset', { $set: fields, $unset: { passwordHash: 1, mfaSecret: 1, mfaStep: 1, recoveryHashes: 1 } })
      return code
    },
    setRole: (name: string, role: StaffRole) => change(name, 'staff.role.' + role, { $set: { role } }),
    disable: (name: string) => change(name, 'staff.disable', { $set: { status: 'disabled' } }),
    enable: (name: string) => change(name, 'staff.enable', { $set: { status: 'active' } }),
    async list() {
      const members = await staff.find().select('name role status createdAt +enrollmentExpiresAt +passwordHash').sort({ name: 1 }).limit(200).lean()
      return members.map(({ name, role, status, createdAt, passwordHash }) => ({ name, role, status, createdAt, enrolled: !!passwordHash }))
    },
  }
}
