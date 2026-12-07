// tiles/{z}/{x}/{y}.png に応えるタイルサーバー。x と y は z が大きいと何百桁にもなる。
// 画像の一辺は 512px で、?size=128 のように小さくもできる。&palette=1 で色の並びを選ぶ。&dem=1 を付けると、色の代わりに高さを返す
importScripts('./tile.js')

const MAX_ZOOM = 880 // これより深いと、画素の間隔が double の指数の範囲に収まらない
const CACHE_BYTES = 128 * 2 ** 20

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
// 強制再読み込みされたページは管理下から外れるので、頼まれたら引き取る
self.addEventListener('message', event => event.waitUntil(self.clients.claim()))

// Service Worker の中では Web Worker を起こせないので、開いているページのワーカーに計算を頼む
async function render(clientId, job) {
  const client = clientId && await self.clients.get(clientId)
  if (!client) return tile(job) // タイルの URL を直接開いたとき
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    // 計算の途中でページが閉じられると返事は来ない。待ち続けると、新しい版の Service Worker に入れ替われなくなる
    const timer = setInterval(async () => {
      if (!await self.clients.get(clientId)) finish(null)
    }, 1000)
    const finish = png => {
      clearInterval(timer)
      resolve(png)
    }
    port1.onmessage = ({ data }) => finish(data) // 要らなくなったタイルには null が返る
    client.postMessage(job, [port2])
  })
}

const cache = new Map()
let bytes = 0
function forget(key) {
  bytes -= cache.get(key)?.byteLength ?? 0
  cache.delete(key)
}
async function respond(clientId, job) {
  const key = Object.values(job).join('/')
  const png = cache.get(key) ?? await render(clientId, job)
  if (!png) return Response.error()
  forget(key) // 入れ直して、最近使った順に並べる
  cache.set(key, png)
  bytes += png.byteLength
  while (bytes > CACHE_BYTES) forget(cache.keys().next().value)
  return new Response(png, { headers: { 'Content-Type': 'image/png' } })
}

self.addEventListener('fetch', event => {
  const { pathname, searchParams } = new URL(event.request.url)
  const match = pathname.match(/\/tiles\/(\d{1,3})\/(\d{1,300})\/(\d{1,300})\.png$/)
  if (!match) {
    // ページのワーカーが読む tile.js などは、毎回サーバーに確かめる。古いものが残ると、色の指定が効かないなど、ページと食い違う
    if (['worker', 'script'].includes(event.request.destination)) {
      event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(() => fetch(event.request)))
    }
    return
  }
  const z = Number(match[1]), x = BigInt(match[2]), y = BigInt(match[3]), count = 1n << BigInt(z)
  const size = Number(searchParams.get('size') ?? 512)
  const palette = Number(searchParams.get('palette') ?? 0)
  if (z > MAX_ZOOM || x >= count || y >= count || ![64, 128, 256, 512].includes(size) || !PALETTES[palette]) return event.respondWith(new Response(null, { status: 404 }))
  event.respondWith(respond(event.clientId, { z, x, y, size, dem: searchParams.has('dem'), palette }))
})
