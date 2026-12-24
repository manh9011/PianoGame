import test from 'node:test'
import assert from 'node:assert/strict'
import { toProxiedScoreImageUrl } from '../src/modules/scoreLibrary/scoreLibraryApi.ts'

test('toProxiedScoreImageUrl rewrites musescore.com URLs and preserves path and query string', () => {
  assert.equal(
    toProxiedScoreImageUrl('https://musescore.com/static/musescore/scoredata/g/59ade9a68409891ac0bbb0ba77f6f92a681dfef0/score_0.svg?no-cache=1798018453'),
    'https://proxy.manh9011.workers.dev/musescore.com/static/musescore/scoredata/g/59ade9a68409891ac0bbb0ba77f6f92a681dfef0/score_0.svg?no-cache=1798018453',
  )
  assert.equal(
    toProxiedScoreImageUrl('https://static.musescore.com/foo/bar.png?v=1'),
    'https://proxy.manh9011.workers.dev/static.musescore.com/foo/bar.png?v=1',
  )
})

test('toProxiedScoreImageUrl ignores already-proxied, non-musescore, data, and invalid URLs', () => {
  assert.equal(toProxiedScoreImageUrl('https://proxy.manh9011.workers.dev/musescore.com/a.svg'), null)
  assert.equal(toProxiedScoreImageUrl('https://example.com/score_0.svg'), null)
  assert.equal(toProxiedScoreImageUrl('data:image/svg+xml,<svg/>'), null)
  assert.equal(toProxiedScoreImageUrl(''), null)
  assert.equal(toProxiedScoreImageUrl('not-a-url'), null)
})
