import { createHmac, randomInt, randomUUID } from 'node:crypto'
import type { ClientSession, Db, Document } from 'mongodb'
import { lockGameplaySession } from '../accounts/gameplay-session'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { nonnegative, verifyShipTick, type LiveTick } from '../ship/ship-custody'
import { POD_TICK_HZ } from './pod-power'
import { validateCarriedStock } from './provisioning'
import { assignedPod, gameplayCommand, gameplayRuns, openPresence, operationalPod, ownedRun,
  type GameplayContext, type Presence, type Records, type Run } from './presence'
import { requireLifecycleIds, RunPersistence, type LifecycleAuthority, type PodModule } from './run-persistence'

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const inviteMs = 60 * 60 * 1000
const approvalMs = 60 * 1000
const combatTicks = BigInt(60 * POD_TICK_HZ)

export interface TransferInvitationPorts extends LifecycleAuthority {
  /** Whether the live facts of a region are known at this tick. Without it they always are. */
  readonly covers?: (regionId: string) => boolean
  /** Fence the host's session, reach, physical occupancy and Assign player permission through commit. */
  readonly assignAccess: (host: Run, pod: PodModule, tick: LiveTick, session: ClientSession) => Promise<{
    readonly revision: number
    readonly hostName: string
    readonly shipName: string
    readonly physicalOccupantRunId: string | null
  } | null>
  /** Fence combat and damage facts from the same authoritative shared time used by the command. */
  readonly combat: (run: Run, tick: LiveTick, session: ClientSession) => Promise<{
    readonly active: boolean
    readonly lastDamageTick: string | null
  } | null>
}

const verifierOf = (secret: Uint8Array, code: string) => createHmac('sha256', secret).update(code).digest('hex')

/** The region of the character that a valid code belongs to. It only says which regions have to decide together. */
export async function inviteeRegion(db: Db, secret: Uint8Array, code: string, now: Date) {
  const invitation = await db.collection<Invitation>('transfer_invitations')
    .findOne({ verifier: verifierOf(secret, code), status: 'issued', expiresAt: { $gt: now } }, { projection: { _id: 1 } })
  return invitation && (await db.collection<Run>('characters').findOne({ _id: invitation._id, version: 1, status: 'alive' }, { projection: { 'frame.regionId': 1 } }))?.frame.regionId
}

interface Proposal {
  readonly id: string
  readonly hostRunId: string
  readonly hostSessionId: string
  readonly inviteeSessionId: string
  readonly podId: string
  readonly expiresAt: Date
  readonly fingerprint: string
  readonly inviteeApproved: boolean
  readonly hostApproved: boolean
}

interface Invitation {
  readonly _id: string
  readonly issuanceId: string
  readonly verifier: string
  readonly expiresAt: Date
  readonly status: 'issued' | 'revoked' | 'consumed'
  readonly proposal?: Proposal
}

interface GuessLimit {
  readonly _id: string
  readonly failed: number
  readonly windowEnd: Date
}

interface ProposalRequest {
  readonly runId: string
  readonly proposalId: string
}

const unknown = () => ({ kind: 'unavailable' as const })

function displayName(value: string) {
  if (typeof value !== 'string') throw Error('Invalid transfer display identity')
  const name = value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  if (!name || name.length > 80) throw Error('Invalid transfer display identity')
  return name
}

function requestOf(request: ProposalRequest) {
  const { runId, proposalId } = request
  requireLifecycleIds(runId, proposalId)
  return { runId, proposalId }
}

export function openTransferInvitations(db: Db, ports: TransferInvitationPorts, secret: Uint8Array,
  clock: Clock = utcClock, limits = { maxFailedGuesses: 5, windowMs: 60_000 }) {
  const { maxFailedGuesses, windowMs } = limits
  if (!(secret instanceof Uint8Array) || secret.byteLength < 32 || !nonnegative(maxFailedGuesses) ||
      maxFailedGuesses < 1 || maxFailedGuesses > 100 || !nonnegative(windowMs) || windowMs < 1_000 || windowMs > inviteMs) {
    throw Error('Invalid transfer invitation configuration')
  }
  const key = Buffer.from(secret)
  const codes = db.collection<Invitation>('transfer_invitations')
  const guesses = db.collection<GuessLimit>('transfer_guess_limits')
  const presence = openPresence(db)
  const systemRuns = new RunPersistence(db, ports, validateCarriedStock)
  const verifier = (code: string) => verifierOf(key, code)

  function execute<Result extends Document>(admitted: GameplayContext, intent: Document,
    work: (records: Records, context: GameplayContext, now: Date) => Promise<Result>) {
    const context = structuredClone(admitted)
    return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context, intent),
      records => work(records, context, clock.now()))
  }

  async function online(records: Records, run: Run, now: Date, row?: Presence) {
    if (run.status !== 'alive') return null
    const found = row ?? await presence.lock(run, records.session)
    if (found?.state !== 'online' || found.grace || found.regionId !== run.frame.regionId) return null
    if (!await lockGameplaySession(db, records.session, run.accountId, found.sessionId, now)) return null
    await records.verifyFrame(run.frame, true)
    const combat = await ports.combat(run, records.command.tick, records.session)
    if (!combat || combat.active !== false) return null
    if (combat.lastDamageTick !== null) {
      verifyShipTick({ fence: records.command.tick.fence, tick: combat.lastDamageTick })
      if (BigInt(records.command.tick.tick) - BigInt(combat.lastDamageTick) < combatTicks) return null
    }
    return found
  }

  async function inspect(records: Records, invitee: Run, host: Run, podId: string, now: Date, hostRow?: Presence) {
    if (host._id === invitee._id) return null
    const hostPresence = await online(records, host, now, hostRow)
    const inviteePresence = await online(records, invitee, now)
    if (!hostPresence || !inviteePresence) return null
    const pod = await records.pod(podId)
    if (!pod || !operationalPod(pod) || pod.frame.regionId !== hostPresence.regionId) return null
    await records.verifyFrame(pod.frame, true)
    const access = await ports.assignAccess(host, pod, records.command.tick, records.session)
    if (!access || !nonnegative(access.revision) || access.physicalOccupantRunId !== null) return null
    const destinationBinding = await records.bindingForPod(podId)
    const previous = await assignedPod(records, invitee)
    if (previous?.pod._id === podId) return null
    const occupant = destinationBinding && await records.run(destinationBinding.runId)
    if (destinationBinding && occupant?.status !== 'alive') return null
    const occupantPresence = occupant && await presence.lock(occupant, records.session)
    if (occupant && !occupantPresence) return null
    const offlineOccupant = occupantPresence?.state === 'offline' ? occupant : null
    const hostName = displayName(access.hostName)
    const shipName = displayName(access.shipName)
    const fingerprint = JSON.stringify([host._id, host.revision, hostPresence.revision, hostPresence.sessionId,
      invitee._id, invitee.revision, invitee.carried.revision, inviteePresence.revision, inviteePresence.sessionId,
      podId, pod.revision, pod.frame.regionId, access.revision, hostName, shipName, previous?.binding._id,
      previous?.binding.revision, previous?.pod.revision, destinationBinding?._id, destinationBinding?.revision,
      occupant?._id, occupant?.revision, occupantPresence?.state, occupantPresence?.revision])
    return { invitee, host, pod, previous, destinationBinding, occupant, offlineOccupant, inviteePresence, hostPresence,
      hostName, shipName, fingerprint }
  }

  async function findProposal(records: Records, request: ProposalRequest, now: Date) {
    const invitation = await codes.findOne({ _id: request.runId, status: 'issued', expiresAt: { $gt: now },
      'proposal.id': request.proposalId, 'proposal.expiresAt': { $gt: now } }, { session: records.session })
    if (!invitation?.proposal) return null
    return { invitation, proposal: invitation.proposal }
  }

  async function validate(records: Records, proposal: Proposal, invitee: Run, now: Date) {
    const host = await records.run(proposal.hostRunId)
    const target = host && await inspect(records, invitee, host, proposal.podId, now)
    return target?.fingerprint === proposal.fingerprint ? target : null
  }

  function proposalFilter(runId: string, proposalId: string) {
    return { _id: runId, status: 'issued' as const, 'proposal.id': proposalId }
  }

  return {
    async generate(context: GameplayContext, runId: string, presenceRevision: number) {
      requireLifecycleIds(runId)
      if (!nonnegative(presenceRevision)) throw Error('Invalid invitee presence revision')
      const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]!).join('')
      const issuanceId = randomUUID()
      const issued = await execute(context, { kind: 'issue-transfer-code', runId, presenceRevision },
        async (records, context, now) => {
        const run = await ownedRun(records, runId)
        if (run.status !== 'alive' || run.frame.regionId !== context.regionId) throw Error('Invitee unavailable')
        await presence.requireOnline(run, records.session, context.sessionId, presenceRevision)
        const expiresAt = new Date(now.getTime() + inviteMs)
        const invitation: Invitation = { _id: runId, issuanceId, verifier: verifier(code), status: 'issued', expiresAt }
        await codes.replaceOne({ _id: runId }, invitation, { upsert: true, session: records.session })
        return { issuanceId, expiresAt }
      })
      // A receipt can acknowledge issuance after a restart without restoring or storing plaintext.
      return { ...issued, code: issued.issuanceId === issuanceId ? code : null }
    },

    revoke(context: GameplayContext, runId: string) {
      requireLifecycleIds(runId)
      return execute(context, { kind: 'revoke-transfer-code', runId }, async (records, context) => {
        const run = await ownedRun(records, runId)
        const row = await presence.lock(run, records.session)
        if (run.status !== 'alive' || row?.state !== 'online' || row.sessionId !== context.sessionId ||
            row.grace || row.regionId !== context.regionId) throw Error('Invitee unavailable')
        const revoked = await codes.updateOne({ _id: runId, status: 'issued' },
          { $set: { status: 'revoked' }, $unset: { proposal: '' } }, { session: records.session })
        return { revoked: revoked.modifiedCount === 1 }
      })
    },

    submit(context: GameplayContext, hostRunId: string, podId: string, code: string, presenceRevision: number) {
      requireLifecycleIds(hostRunId, podId)
      if (!nonnegative(presenceRevision)) throw Error('Invalid host presence revision')
      const hash = typeof code === 'string' && /^[A-Za-z0-9]{8}$/.test(code) ? verifier(code) : null
      const id = randomUUID()
      return execute(context, { kind: 'submit-transfer-code', hostRunId, podId, hash, presenceRevision },
        async (records, context, now) => {
        const host = await ownedRun(records, hostRunId)
        if (host.status !== 'alive' || host.frame.regionId !== context.regionId) return unknown()
        const hostPresence = await presence.requireOnline(host, records.session, context.sessionId, presenceRevision)
        const saved = await guesses.findOne({ _id: host.accountId }, { session: records.session })
        const limit = saved && saved.windowEnd > now ? saved :
          { _id: host.accountId, failed: 0, windowEnd: new Date(now.getTime() + windowMs) }
        if (limit.failed >= maxFailedGuesses) return { kind: 'rate-limited' as const, retryAt: limit.windowEnd }
        const invitation = hash && await codes.findOne({ verifier: hash, status: 'issued', expiresAt: { $gt: now } },
          { session: records.session })
        const invitee = invitation && await records.run(invitation._id)
        const target = invitee && await inspect(records, invitee, host, podId, now, hostPresence)
        if (!invitation || !target) {
          await guesses.replaceOne({ _id: host.accountId }, { ...limit, failed: limit.failed + 1 },
            { upsert: true, session: records.session })
          return unknown()
        }
        const pending = codes.find({ status: 'issued', expiresAt: { $gt: now },
          'proposal.expiresAt': { $gt: now },
          $or: [{ _id: { $in: [host._id, target.invitee._id] } },
            { 'proposal.hostRunId': { $in: [host._id, target.invitee._id] } }] }, { session: records.session })
        for await (const active of pending) {
          if (!active.proposal) continue
          const recipient = await records.run(active._id), offering = await records.run(active.proposal.hostRunId)
          // Nobody can tell here whether an offer of another region still stands. It ends soon enough by itself.
          if ([recipient, offering].some(run => run && ports.covers?.(run.frame.regionId) === false)) return unknown()
          if (recipient && await validate(records, active.proposal, recipient, now)) return unknown()
          await codes.updateOne(proposalFilter(active._id, active.proposal.id),
            { $unset: { proposal: '' } }, { session: records.session })
        }
        const expiresAt = new Date(Math.min(now.getTime() + approvalMs, invitation.expiresAt.getTime()))
        const proposal: Proposal = { id, hostRunId, hostSessionId: context.sessionId,
          inviteeSessionId: target.inviteePresence.sessionId,
          podId, expiresAt, fingerprint: target.fingerprint, inviteeApproved: false, hostApproved: !target.offlineOccupant }
        await codes.updateOne({ _id: invitation._id, issuanceId: invitation.issuanceId },
          { $set: { proposal } }, { session: records.session })
        return { kind: 'pending' as const, request: { runId: invitation._id, proposalId: id },
          expiresAt, offlineDeath: target.offlineOccupant?._id ?? null }
      })
    },

    review(context: GameplayContext, input: ProposalRequest, decision: 'read' | 'approve' | 'reject') {
      const request = requestOf(input)
      if (!['read', 'approve', 'reject'].includes(decision)) throw Error('Invalid transfer decision')
      return execute(context, { kind: 'review-transfer', ...request, decision }, async (records, context, now) => {
        const invitee = await ownedRun(records, request.runId)
        const found = await findProposal(records, request, now)
        if (!found || found.proposal.inviteeSessionId !== context.sessionId ||
            invitee.frame.regionId !== context.regionId) return unknown()
        const filter = proposalFilter(invitee._id, found.proposal.id)
        if (decision === 'reject') {
          await codes.updateOne(filter, { $unset: { proposal: '' } }, { session: records.session })
          return { kind: 'rejected' as const }
        }
        const target = await validate(records, found.proposal, invitee, now)
        if (!target) {
          await codes.updateOne(filter, { $unset: { proposal: '' } }, { session: records.session })
          return unknown()
        }
        if (decision === 'approve') {
          if (found.proposal.inviteeApproved) return unknown()
          await codes.updateOne(filter, { $set: { 'proposal.inviteeApproved': true } }, { session: records.session })
          return { kind: 'approved' as const }
        }
        return { kind: 'prompt' as const, proposalId: found.proposal.id, expiresAt: found.proposal.expiresAt,
          hostName: target.hostName, shipName: target.shipName,
          warning: 'Transfer drops all carried inventory, equipped suit, tools and installed modules at departure.' }
      })
    },

    confirmOfflineDeath(context: GameplayContext, input: ProposalRequest, offlineRunId: string, confirmed: boolean) {
      const request = requestOf(input)
      requireLifecycleIds(offlineRunId)
      if (confirmed !== true) throw Error('Affirmative offline death confirmation required')
      return execute(context, { kind: 'confirm-transfer-death', ...request, offlineRunId }, async (records, context, now) => {
        const found = await findProposal(records, request, now)
        const host = found && await ownedRun(records, found.proposal.hostRunId)
        if (!host || found.proposal.hostSessionId !== context.sessionId || host.frame.regionId !== context.regionId ||
            found.proposal.hostApproved) return unknown()
        const invitee = await records.run(request.runId)
        const target = invitee && await validate(records, found.proposal, invitee, now)
        const filter = proposalFilter(request.runId, found.proposal.id)
        if (target?.offlineOccupant?._id !== offlineRunId) {
          await codes.updateOne(filter, { $unset: { proposal: '' } }, { session: records.session })
          return unknown()
        }
        await codes.updateOne(filter, { $set: { 'proposal.hostApproved': true } }, { session: records.session })
        return { kind: 'confirmed' as const }
      })
    },

    /** Server tick entry point: keep an offer only while it could still settle. Ending it never consumes the code. */
    recheck(context: GameplayContext, input: ProposalRequest, { expired, tick }: { readonly expired: boolean; readonly tick: string }) {
      const { runId, proposalId } = requestOf(input)
      return systemRuns.execute(gameplayCommand(structuredClone(context), { kind: 'check-transfer-offer', runId, proposalId, expired, tick }), async records => {
        const now = clock.now()
        const invitee = await records.run(runId)
        const found = invitee && await findProposal(records, { runId, proposalId }, now)
        const holds = !expired && found && await validate(records, found.proposal, invitee, now).catch(error => {
          // The rules refuse unusable facts with a plain error. Nobody asked for this check, so that ends the offer too.
          if (error instanceof Error && error.constructor === Error) return null
          throw error
        })
        if (holds) return { kind: 'pending' as const }
        await codes.updateOne(proposalFilter(runId, proposalId), { $unset: { proposal: '' } }, { session: records.session })
        return { kind: 'ended' as const }
      })
    },

    async withApproval<Result>(records: Records, context: GameplayContext, input: ProposalRequest,
      work: (target: NonNullable<Awaited<ReturnType<typeof inspect>>>) => Promise<Result>) {
      const request = requestOf(input)
      const now = clock.now()
      const invitee = await ownedRun(records, request.runId)
      const found = await findProposal(records, request, now)
      if (!found || !found.proposal.inviteeApproved || !found.proposal.hostApproved ||
          found.proposal.inviteeSessionId !== context.sessionId || invitee.frame.regionId !== context.regionId) {
        throw Error('Approved transfer unavailable')
      }
      const target = await validate(records, found.proposal, invitee, now)
      if (!target) throw Error('Transfer facts changed; refresh approval')
      const result = await work(target)
      const consumed = await codes.updateOne({ ...proposalFilter(invitee._id, found.proposal.id),
        expiresAt: { $gt: clock.now() }, 'proposal.expiresAt': { $gt: clock.now() } },
      { $set: { status: 'consumed' }, $unset: { proposal: '' } }, { session: records.session })
      if (!consumed.modifiedCount) throw Error('Approved transfer expired or changed')
      return result
    },
  }
}
