import { BadRequestException, Controller, Get, Inject, Query, Res } from '@nestjs/common'
import { Admin, adminFailure, available } from './access'
import { listQuery, readOne, readPage, readRelated, time, type AdminDatabase } from './read'

type Response = Parameters<typeof available>[0]
const outcomes = ['succeeded', 'denied', 'failed']

/** What staff did, newest first. The events hold no secret, so only the ID of an operation, which means nothing to a reader, stays here. */
export function auditReader(db: AdminDatabase) {
  return {
    async list(query: unknown) {
      const page = listQuery(query, 'audit', { filters: ['outcome', 'action', 'staff', 'target'], sorts: { '-at': { field: 'at', direction: -1 }, at: { field: 'at', direction: 1 } } })
      const { outcome, action, staff, target } = page.filters
      if (outcome !== undefined && !outcomes.includes(outcome) || action !== undefined && !/^[a-z][a-z.-]{1,63}$/.test(action) ||
          staff !== undefined && !/^[\w.-]{3,32}$/.test(staff) || target !== undefined && !/^[\w:.-]{1,256}$/.test(target)) throw new BadRequestException(adminFailure)
      const member = staff && await readOne(db, 'admin_staff', { name: staff.toLowerCase() }, [])
      if (staff && !member) return { items: [], nextCursor: null }
      const { items, nextCursor } = await readPage(db, 'admin_audit', page, { ...(outcome && { outcome }), ...(action && { action }), ...(member && { staffId: member._id }), ...(target && { targetId: target }) },
        ['action', 'outcome', 'staffId', 'targetKind', 'targetId', 'reason', 'requestId'])
      const people = [...new Set(items.flatMap(({ staffId, targetKind, targetId }) => [staffId, targetKind === 'staff' && targetId]).filter(id => typeof id === 'string'))]
      const names = new Map((await readRelated(db, 'admin_staff', '_id', people, ['name'])).map(({ _id, name }) => [_id, name as string]))
      return { items: items.map(({ _id, at, action, outcome, staffId, targetKind, targetId, reason, requestId }) => ({
        id: _id, at: time(at), action, outcome, staff: typeof staffId === 'string' ? { id: staffId, name: names.get(staffId) ?? null } : null,
        target: typeof targetId === 'string' ? { kind: targetKind, id: targetId, name: targetKind === 'staff' ? names.get(targetId) ?? null : null } : null, reason: reason ?? null, requestId: requestId ?? null })), nextCursor }
    },
  }
}
export type AuditReader = ReturnType<typeof auditReader>
export const AUDIT_READER = Symbol('Admin audit reader')

@Controller('admin/audit-logs')
export class AdminAuditController {
  constructor(@Inject(AUDIT_READER) private readonly audit: AuditReader) {}

  @Get() @Admin('audit.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.audit.list(query))
  }
}
