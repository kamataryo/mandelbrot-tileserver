// 実行: node --test
import assert from 'node:assert/strict'
import test from 'node:test'
import worker from './worker.js'

const env = { OG_URL: 'https://lambda.example/', OG_KEY: 'key' }
const get = path => worker.fetch(new Request(`https://map.example${path}`), env, {})

test('カードの絵は、鍵を付けて Lambda に場所のパスで頼み、その PNG を返す', async () => {
  globalThis.fetch = async (url, { headers }) => {
    assert.equal(url.href, 'https://lambda.example/21.00/1/2/c=000000,ffffff.5')
    assert.equal(headers['x-og-key'], 'key')
    return new Response('png')
  }
  const response = await get('/og/21.00/1/2/c=000000,ffffff.5.png')
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.equal(await response.text(), 'png')
})

test('Lambda が描けなかったら決まった絵へ送り、場所でないパスは取り次がない', async () => {
  globalThis.fetch = async () => new Response(null, { status: 500 })
  assert.equal((await get('/og/21.00/1/2.png')).headers.get('location'), 'https://map.example/ogp.png')
  assert.equal((await get('/og/21.00/1/2/j21.00,1,2.png')).headers.get('location'), 'https://map.example/ogp-julia.png')
  globalThis.fetch = () => assert.fail('取り次いだ')
  assert.equal((await get('/og/icon.png')).status, 404)
})
