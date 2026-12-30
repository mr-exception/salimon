import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common'
import { normalizeEmail } from '../accounts/lifecycle'
import { Admin, adminFailure, available, requestIdOf, Staff } from './access'
import type { AdminAudit } from './audit'
import { listQuery, missing, readOne, readPage, readRelated, recordId, time, type AdminDatabase } from './read'
import type { StaffSession } from './sessions'

type Response = Parameters<typeof available>[0]
type Stored = Record<string, unknown> & { _id: string }

const statuses = ['active', 'suspended', 'deleted', 'unverified']
const accountFields = ['username', 'status', 'createdAt', 'emailKey', 'emailVerifiedAt', 'verificationDeadline', 'deletionDeadline']

/** Enough to recognize an address that somebody names, and too little to write to it. */
export function maskedAddress(address: string) {
  return `${[...address][0]}***${address.slice(address.lastIndexOf('@'))}`
}
/** The kind of a linked sign-in. Its subject identifies a person elsewhere and never leaves Core. */
const providerOf = (issuer: unknown) => issuer === 'https://accounts.google.com' ? 'google' : 'other'

function account(record: Stored, identities: readonly Stored[]) {
  return {
    id: record._id, username: record.username, status: record.status, createdAt: time(record.createdAt), address: maskedAddress(String(record.emailKey)),
    emailVerifiedAt: time(record.emailVerifiedAt),
    // It means nothing once the address is verified.
    verificationDeadline: record.emailVerifiedAt ? null : time(record.verificationDeadline), deletionDeadline: time(record.deletionDeadline),
    providers: [...new Set(identities.filter(({ accountId }) => accountId === record._id).map(({ issuer }) => providerOf(issuer)))].sort(),
  }
}

export function accountReader(db: AdminDatabase) {
  const identitiesOf = (ids: readonly string[]) => readRelated(db, 'auth_identities', 'accountId', ids, ['issuer'])
  const exists = async (id: string) => { if (!await readOne(db, 'accounts', { _id: id }, [])) throw missing() }
  return {
    async list(query: unknown) {
      const searching = !!query && typeof query === 'object' && 'search' in query
      // A search goes along the names, so it can only be sorted by them.
      const page = listQuery(query, 'accounts', { filters: ['status', 'search'], sorts: searching ? { username: { field: 'usernameKey', direction: 1, unique: true } }
        : { '-createdAt': { field: 'createdAt', direction: -1 }, createdAt: { field: 'createdAt', direction: 1 } } })
      const { status, search } = page.filters
      if (status !== undefined && !statuses.includes(status) || search !== undefined && !/^\w{3,24}$/.test(search)) throw new BadRequestException(adminFailure)
      const { items, nextCursor } = await readPage(db, 'accounts', page, {
        ...(status === 'unverified' ? { emailVerifiedAt: null } : status && { status }),
        ...(search && { usernameKey: { $gte: search.toLowerCase(), $lt: search.toLowerCase() + '\uffff' } }),
      }, accountFields)
      const identities = await identitiesOf(items.map(({ _id }) => _id))
      return { items: items.map(item => account(item, identities)), nextCursor }
    },
    async one(id: string) {
      const [record, identities] = await Promise.all([readOne(db, 'accounts', { _id: id }, accountFields), identitiesOf([id])])
      return record && account(record, identities)
    },
    address: async (id: string) => (await readOne(db, 'accounts', { _id: id }, ['emailKey']))?.emailKey as string | undefined,
    byAddress: async (address: string) => (await readOne(db, 'accounts', { emailKey: address }, []))?._id,
    exists,
    /** The living character first. The order after it is stable and says nothing about time, because a run has no such field. */
    async characters(id: string, query: unknown) {
      const page = listQuery(query, 'characters of ' + id, { filters: [], sorts: { status: { field: 'status', direction: 1 } } })
      await exists(id)
      const { items, nextCursor } = await readPage(db, 'characters', page, { accountId: id }, ['status', 'ownedShipId'])
      const outcomes = await readRelated(db, 'character_terminal_outcomes', '_id', items.map(({ _id }) => _id), ['cause'])
      return { items: items.map(({ _id, status, ownedShipId }) => ({ id: _id, status, shipId: ownedShipId, deathCause: outcomes.find(outcome => outcome._id === _id)?.cause ?? null })), nextCursor }
    },
    async sessions(id: string, query: unknown) {
      const page = listQuery(query, 'sessions of ' + id, { filters: [], sorts: { '-createdAt': { field: 'createdAt', direction: -1 } } })
      await exists(id)
      const { items, nextCursor } = await readPage(db, 'sessions', page, { accountId: id }, ['createdAt', 'lastRefreshedAt', 'expiresAt', 'revokedAt'])
      return { items: items.map(({ _id, createdAt, lastRefreshedAt, expiresAt, revokedAt }) =>
        ({ id: _id, createdAt: time(createdAt), lastRefreshedAt: time(lastRefreshedAt), expiresAt: time(expiresAt), revokedAt: time(revokedAt) })), nextCursor }
    },
  }
}
export type AccountReader = ReturnType<typeof accountReader>

export const ACCOUNT_READER = Symbol('Admin account reader')
export const ADMIN_AUDIT = Symbol('Admin audit')

@Controller('admin/accounts')
export class AdminAccountsController {
  constructor(@Inject(ACCOUNT_READER) private readonly accounts: AccountReader, @Inject(ADMIN_AUDIT) private readonly audit: AdminAudit) {}

  /** A sensitive read. Its record comes before its answer, so without the record there is no answer. */
  private sensitive<T>(response: Response, staff: StaffSession, action: string, read: () => Promise<T | null | undefined>, target: (found: T | undefined) => string | undefined) {
    return available(response, async () => {
      const found = await read() ?? undefined, id = target(found)
      await this.audit.record({ action, outcome: found === undefined ? 'failed' : 'succeeded', staffId: staff.staffId, requestId: requestIdOf(response),
        target: id === undefined ? undefined : { kind: 'account', id } })
      return found
    })
  }

  @Get() @Admin('accounts.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.accounts.list(query))
  }

  /** Not a `GET`, so that no address of a person gets into an address of a page or a log. */
  @Post('find-by-address') @HttpCode(200) @Admin('accounts.read-address')
  async find(@Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    const given = body as { address?: unknown } | undefined
    if (!given || typeof given !== 'object' || Object.keys(given).join() !== 'address' || typeof given.address !== 'string') throw new BadRequestException(adminFailure)
    let address: string
    try { address = normalizeEmail(given.address) } catch { throw new BadRequestException(adminFailure) }
    return { id: await this.sensitive(response, staff, 'accounts.find-by-address', () => this.accounts.byAddress(address), id => id) ?? null }
  }

  @Get(':id') @Admin('accounts.read')
  async one(@Param('id') id: string, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    recordId(id)
    const found = await this.sensitive(response, staff, 'accounts.read', () => this.accounts.one(id), () => id)
    if (!found) throw missing()
    return found
  }

  @Get(':id/address') @Admin('accounts.read-address')
  async address(@Param('id') id: string, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    recordId(id)
    const address = await this.sensitive(response, staff, 'accounts.read-address', () => this.accounts.address(id), () => id)
    if (address === undefined) throw missing()
    return { address }
  }

  @Get(':id/characters') @Admin('characters.read')
  characters(@Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.accounts.characters(recordId(id), query))
  }

  @Get(':id/sessions') @Admin('sessions.read')
  sessions(@Param('id') id: string, @Query() query: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    recordId(id)
    return this.sensitive(response, staff, 'sessions.read', () => this.accounts.sessions(id, query), () => id)
  }
}
