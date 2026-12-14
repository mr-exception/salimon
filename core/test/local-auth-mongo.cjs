// This fixture accepts only a disposable, unauthenticated loopback replica set.
// Rebuild the URI from validated components so extra driver options are excluded.
function localAuthMongoUri(value = process.env.CORE_TEST_MONGODB_URI ??
  'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true') {
  let url
  try { url = new URL(value) } catch { throw new Error('Invalid local auth fixture MongoDB URI') }
  const replica = url.searchParams.get('replicaSet')
  const options = [...url.searchParams.keys()]
  if (url.protocol !== 'mongodb:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.hash ||
    !replica || !/^[a-zA-Z0-9_-]+$/.test(replica) || options.length !== 2 ||
    url.searchParams.get('directConnection') !== 'true') {
    throw new Error('Invalid local auth fixture MongoDB URI')
  }
  return `mongodb://${url.host}/?replicaSet=${replica}&directConnection=true`
}

async function requireLocalReplicaPrimary(client) {
  const hello = await client.db('admin').command({ hello: 1 })
  if (!hello.setName || hello.isWritablePrimary !== true) throw new Error('Auth fixture requires a writable replica-set primary')
}

module.exports = { localAuthMongoUri, requireLocalReplicaPrimary }
