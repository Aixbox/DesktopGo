import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createArtworkCache,
  createArtworkImage,
  iconPreviewSize,
  isLocalArtwork,
} from './iconPreview.ts'

const url = `http://dgoicon.localhost/128/${'a'.repeat(64)}`

test('thumbnail variants reuse a versioned key and canvas opts into CORS only on the local origin', t => {
  const previous = globalThis.Image
  globalThis.Image = class {}
  t.after(() => {
    if (previous) globalThis.Image = previous
    else delete globalThis.Image
  })
  const large = iconPreviewSize(url, 256)
  assert.equal(large, url.replace('/128/', '/256/'))
  assert.equal(iconPreviewSize(large, 128), url)
  assert.equal(createArtworkImage(url).crossOrigin, 'anonymous')
  assert.equal(createArtworkImage('data:image/png;base64,abc').crossOrigin, undefined)
  assert.equal(isLocalArtwork(url.replace('localhost', 'localhost.example.org')), false)
  assert.equal(isLocalArtwork('http://dgoicon.localhost/128/../test'), false)
  assert.equal(iconPreviewSize('data:image/png;base64,xyz', 64), 'data:image/png;base64,xyz')
})

test('large results respect the string budget and late decodes do not refill a trimmed cache', async () => {
  const delayed = Promise.withResolvers()
  const cache = createArtworkCache(async source => (source === url ? delayed.promise : source), 512)
  const pending = cache.load(url)
  assert.equal(cache.load(url), pending)
  cache.clear()
  delayed.resolve('value')
  await pending
  assert.equal(cache.read(url), null)
  const small = url.replace('128', '64')
  await cache.load(small)
  assert.equal(cache.read(small), small)
  const large = 'data:image/png;base64,' + 'a'.repeat(300)
  assert.equal(await cache.load(large), large)
  assert.equal(cache.read(large), null)
  assert.equal(cache.read(small), null)
})
