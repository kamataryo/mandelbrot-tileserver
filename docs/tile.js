// タイル 1 枚を計算して PNG にする。Service Worker と、ページが起こす Web Worker の両方で使う
importScripts('./kernel.js')

const { reference, linearize, renderTile, isSolid } = mandelbrotKernel()

const SIZE = 512 // 256px のタイルを 2 倍の解像度で描く
const PART = 64 // kernel が一度に計算できる大きさ
const WORLD = 4 // z = 0 のタイルの一辺。[-2, 2] × [-2, 2] を覆う
const MIN_ITER = 1024, MAX_ITER = 2 ** 20

/**
 * 画素ごとの発散までの反復数。発散しなければ負の値
 * @param {number} z
 * @param {bigint} x z が大きいと double では表せない
 * @param {bigint} y
 */
function iterations(z, x, y) {
  const bits = Math.ceil((z + 9 + 64) / 32) * 32
  const length = BigInt(WORLD) << BigInt(bits - z), origin = BigInt(WORLD / 2) << BigInt(bits)
  const cx = x * length - origin + length / 2n, cy = y * length - origin + length / 2n
  const spacing = WORLD * 2 ** -z / SIZE, radius = SIZE * Math.SQRT1_2 * spacing

  const parts = []
  for (let j = 0; j < SIZE; j += PART) {
    for (let i = 0; i < SIZE; i += PART) {
      parts.push({
        left: i, top: j, values: new Float32Array(PART * PART).fill(NaN), width: PART, height: PART, spacing,
        x: (i + 0.5 - SIZE / 2) * spacing, y: (j + 0.5 - SIZE / 2) * spacing,
      })
    }
  }

  // 8 画素おきに計算して、反復の上限が足りているかを先に確かめる。浅いうちは上限をむやみに上げても絵は変わらない
  const limit = Math.min(MAX_ITER, MIN_ITER * 2 ** (z / 3))
  const outline = { x: parts[0].x, y: parts[0].y, size: SIZE, spacing }
  let max = MIN_ITER, ref, table
  for (;; max *= 4) {
    if (!ref || ref.capped) {
      ref = reference(cx, cy, bits, radius, max)
      table = linearize(ref, radius)
    }
    if (isSolid(ref, table, { ...outline, step: 16, max })) {
      if (max < limit) continue
      if (isSolid(ref, table, { ...outline, step: 1, max })) return new Float32Array(SIZE * SIZE).fill(-max)
    }
    let count = 0, inside = 0, late = 0
    for (const part of parts) {
      renderTile(ref, table, { ...part, step: 8, max })
      for (let j = 0; j < PART; j += 8) {
        for (let i = 0; i < PART; i += 8) {
          const v = part.values[j * PART + i]
          count++
          if (v < 0) inside++
          else if (v > max / 2) late++
        }
      }
    }
    if (max >= limit || inside === 0 || (inside < count && late <= count / 200)) break
  }

  const result = new Float32Array(SIZE * SIZE)
  for (const part of parts) {
    renderTile(ref, table, { ...part, step: 1, max })
    for (let j = 0; j < PART; j++) result.set(part.values.subarray(j * PART, (j + 1) * PART), (part.top + j) * SIZE + part.left)
  }
  return result
}

const PALETTE = (() => {
  const stops = [[0, 0, 7, 100], [0.16, 32, 107, 203], [0.42, 237, 255, 255], [0.6425, 255, 170, 0], [0.8575, 0, 2, 0], [1, 0, 7, 100]]
  return Uint32Array.from({ length: 4096 }, (_, i) => {
    const t = i / 4096, k = stops.findIndex(s => s[0] > t), a = stops[k - 1], b = stops[k]
    const [r, g, bl] = [1, 2, 3].map(c => Math.round(a[c] + (b[c] - a[c]) * (t - a[0]) / (b[0] - a[0])))
    return (255 << 24 | bl << 16 | g << 8 | r) >>> 0
  })
})()

// 隣のタイルや前後のズームと色がつながるよう、反復数だけで色を決める。
// 平方根にすると、浅い場所の数回の差も、深い場所の数千回の差も見分けられる
const color = v => v < 0 ? 0xff000000 : PALETTE[Math.sqrt(v) * 0.2 * 4096 & 4095]

async function tile(z, x, y) {
  const image = new ImageData(SIZE, SIZE)
  new Uint32Array(image.data.buffer).set(Uint32Array.from(iterations(z, x, y), color))
  const canvas = new OffscreenCanvas(SIZE, SIZE)
  canvas.getContext('2d').putImageData(image, 0, 0)
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
}

// Web Worker として起こされたときは、Service Worker から届いたポートへ直接返す
if (typeof DedicatedWorkerGlobalScope !== 'undefined') {
  onmessage = async ({ data: { z, x, y }, ports: [port] }) => {
    const png = await tile(z, x, y)
    port.postMessage(png, [png])
  }
}
