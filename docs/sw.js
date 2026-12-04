// tiles/{z}/{x}/{y}.png に応えるタイルサーバー。x と y は z が大きいと何百桁にもなる
importScripts('./tile.js')

const MAX_ZOOM = 880 // これより深いと、画素の間隔が double の指数の範囲に収まらない
const CACHE_SIZE = 200

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
// 強制再読み込みされたページは管理下から外れるので、頼まれたら引き取る
self.addEventListener('message', event => event.waitUntil(self.clients.claim()))

// Service Worker の中では Web Worker を起こせないので、開いているページのワーカーに計算を頼む
async function render(clientId, z, x, y) {
  const client = clientId && await self.clients.get(clientId)
  if (!client) return tile(z, x, y) // タイルの URL を直接開いたとき
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => resolve(data)
    client.postMessage({ z, x, y }, [port2])
  })
}

const cache = new Map()
async function cached(clientId, z, x, y) {
  const key = `${z}/${x}/${y}`
  // 計算の途中でページが閉じられると返事は来ないので、できあがったものだけを残す
  const png = cache.get(key) ?? await render(clientId, z, x, y)
  cache.delete(key) // 入れ直して、最近使った順に並べる
  cache.set(key, png)
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value)
  return png
}

self.addEventListener('fetch', event => {
  const match = new URL(event.request.url).pathname.match(/\/tiles\/(\d{1,3})\/(\d{1,300})\/(\d{1,300})\.png$/)
  if (!match) return
  const z = Number(match[1]), x = BigInt(match[2]), y = BigInt(match[3]), size = 1n << BigInt(z)
  if (z > MAX_ZOOM || x >= size || y >= size) return event.respondWith(new Response(null, { status: 404 }))
  event.respondWith(cached(event.clientId, z, x, y).then(png => new Response(png, { headers: { 'Content-Type': 'image/png' } })))
})
