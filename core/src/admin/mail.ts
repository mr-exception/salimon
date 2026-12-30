import { BadRequestException, Controller, Get, Inject, Query, Res } from '@nestjs/common'
import { Admin, adminFailure, available } from './access'
import { listQuery, readLimit, readPage, time, type AdminDatabase } from './read'

type Response = Parameters<typeof available>[0]
const statuses = ['pending', 'sent', 'failed'] as const
/** Counting stops here, so that a long history costs no more than a short one. */
const countLimit = 10_000
/** The words that Core's outbox itself writes. */
const outcomes = ['accepted', 'retry', 'suppressed', 'stale', 'unreadable', 'rejected', 'exhausted', 'expired', 'expired_or_exhausted']

/** Never who gets a mail, what it says, or what the provider called it. */
export function mailReader(db: AdminDatabase) {
  const outbox = db.collection('mail_outbox')
  return {
    async list(query: unknown) {
      const page = listQuery(query, 'mail', { filters: ['status'], sorts: { '-createdAt': { field: 'createdAt', direction: -1 }, createdAt: { field: 'createdAt', direction: 1 } } }), { status } = page.filters
      if (status !== undefined && !statuses.some(known => known === status)) throw new BadRequestException(adminFailure)
      const { items, nextCursor } = await readPage(db, 'mail_outbox', page, status ? { status } : {}, ['kind', 'status', 'attempts', 'nextAttemptAt', 'outcome'])
      return { items: items.map(({ _id, kind, status, attempts, createdAt, nextAttemptAt, outcome }) => ({ id: _id, kind, status, attempts, createdAt: time(createdAt),
        nextAttemptAt: status === 'pending' ? time(nextAttemptAt) : null, outcome: outcome === undefined ? null : outcomes.includes(outcome as string) ? outcome : 'other' })), nextCursor }
    },
    async summary() {
      const now = new Date()
      const [counts, oldest] = await Promise.all([
        Promise.all(statuses.map(status => outbox.countDocuments({ status }, { ...readLimit, limit: countLimit + 1, hint: 'v1_admin_status_created' }))),
        outbox.find({ status: 'pending' }, readLimit).sort({ createdAt: 1 }).limit(1).project({ createdAt: 1 }).next(),
      ])
      return { observedAt: now.toISOString(), countLimit, counts: Object.fromEntries(statuses.map((status, at) => [status, Math.min(counts[at]!, countLimit)])),
        /** With `more`, the count is only a lower bound. */
        more: statuses.filter((_, at) => counts[at]! > countLimit), oldestPendingAt: time(oldest?.createdAt) }
    },
  }
}
export type MailReader = ReturnType<typeof mailReader>
export const MAIL_READER = Symbol('Admin mail reader')

@Controller('admin/mail')
export class AdminMailController {
  constructor(@Inject(MAIL_READER) private readonly mail: MailReader) {}

  @Get() @Admin('mail.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.mail.list(query))
  }

  @Get('summary') @Admin('mail.read')
  summary(@Res({ passthrough: true }) response: Response) {
    return available(response, this.mail.summary)
  }
}
