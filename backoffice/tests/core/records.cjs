// Made-up game records for the browser tests, in the shape that Core stores.
const id = (kind, number) => `0000000${kind}-0000-4000-8000-` + String(number).padStart(12, '0')
const day = 86_400_000

exports.seed = async db => {
  const start = Date.now() - 40 * day
  const account = (number, username, values = {}) => {
    const createdAt = new Date(start + number * 3_600_000)
    return { _id: id(1, number), username, usernameKey: username.toLowerCase(), emailKey: username.toLowerCase() + '@example.test', createdAt, verificationDeadline: new Date(+createdAt + 7 * day),
      emailVerifiedAt: createdAt, passwordHash: 'must-never-show', termsVersion: '1', privacyVersion: '1', status: 'active', ...values }
  }
  const soon = new Date(Date.now() + 3 * day)
  await db.collection('accounts').insertMany([
    ...Array.from({ length: 40 }, (_, number) => account(number, 'Pilot_' + String(number).padStart(2, '0'))),
    account(100, 'Morgan'), account(101, 'Fresh', { emailVerifiedAt: undefined, verificationDeadline: soon }), account(102, 'Blocked', { status: 'suspended' }),
    account(103, 'Leaving', { status: 'deleted', deletionDeadline: soon }),
  ])
  await db.collection('auth_identities').insertOne({ _id: id(2, 1), accountId: id(1, 100), issuer: 'https://accounts.google.com', subject: 'must-never-show', createdAt: new Date() })
  const session = (number, values) => ({ _id: id(3, number), accountId: id(1, 100), familyId: 'must-never-show', refreshHash: 'must-never-show' + number, createdAt: new Date(start + number * 1000), expiresAt: soon, ...values })
  await db.collection('sessions').insertMany([session(1, { revokedAt: new Date(start + 5000) }), session(2, { lastRefreshedAt: new Date() })])
  const run = (name, status) => ({ _id: name, version: 1, accountId: id(1, 100), actorId: 'actor:' + name, status, ownedShipId: 'ship:' + name })
  await db.collection('characters').insertMany([run('run:first', 'dead'), run('run:second', 'alive')])
  await db.collection('character_terminal_outcomes').insertOne({ _id: 'run:first', version: 1, cause: 'starvation', tick: { tick: '1' }, revision: 1 })
}
