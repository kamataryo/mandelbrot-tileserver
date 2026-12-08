// タイル 1 枚を計算して PNG にする。ページが起こす Web Worker で使う
importScripts('./kernel.js')
importScripts('./palettes.js')

const { reference, linearize, renderTile, isSolid } = mandelbrotKernel()

const PART = 64 // kernel が一度に計算できる大きさ
const OFFSET = 20 // 集合の外側を広く空けるため、世界を 2^OFFSET 倍に広げてある。集合（[-2, 2] × [-2, 2]）は z = OFFSET のタイル 1 枚ぶん
const WORLD = 4 * 2 ** OFFSET // z = 0 のタイルの一辺。真ん中が原点
const MIN_ITER = 1024, MAX_ITER = 2 ** 20

/**
 * 画素ごとの発散までの反復数。発散しなければ負の値。
 * 途中でやめられるように、一区切りごとに yield する
 * @param {number} z
 * @param {bigint} x z が大きいと double では表せない
 * @param {bigint} y
 * @param {number} size 一辺の画素数
 * @param {number} margin タイルの外側にも、この画素数だけ広げて計算する。広げたあとの一辺は PART の倍数
 */
function* iterations(z, x, y, size, margin = 0, julia) {
  if (julia) return yield* juliaIterations(z, x, y, size, margin, julia)
  const bits = Math.ceil((z + 9 + 64) / 32) * 32
  const length = BigInt(WORLD) << BigInt(bits - z), origin = BigInt(WORLD / 2) << BigInt(bits)
  const cx = x * length - origin + length / 2n, cy = y * length - origin + length / 2n
  const spacing = WORLD * 2 ** -z / size, side = size + margin * 2, radius = side * Math.SQRT1_2 * spacing

  const parts = []
  for (let j = 0; j < side; j += PART) {
    for (let i = 0; i < side; i += PART) {
      parts.push({
        left: i, top: j, values: new Float32Array(PART * PART).fill(NaN), width: PART, height: PART, spacing,
        x: (i + 0.5 - side / 2) * spacing, y: (j + 0.5 - side / 2) * spacing,
      })
    }
  }

  // 8 画素おきに計算して、反復の上限が足りているかを先に確かめる。浅いうちは上限をむやみに上げても絵は変わらない。
  // 上限ぎりぎりで発散した点（late）が、発散した点の中でごく少なければ足りている
  const limit = Math.min(MAX_ITER, MIN_ITER * 2 ** ((z - OFFSET) / 3))
  const outline = { x: parts[0].x, y: parts[0].y, size: side, spacing }
  let max = MIN_ITER, ref, table
  for (;; max *= 4) {
    yield
    if (!ref || ref.capped) {
      ref = reference(cx, cy, bits, radius, max)
      table = linearize(ref, radius)
    }
    if (isSolid(ref, table, { ...outline, step: 16, max })) {
      if (max < limit) continue
      if (isSolid(ref, table, { ...outline, step: 1, max })) return new Float32Array(side * side).fill(-max)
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
    if (max >= limit || inside === 0 || (inside < count && late <= (count - inside) / 100)) break
  }

  const result = new Float32Array(side * side)
  for (const part of parts) {
    yield
    renderTile(ref, table, { ...part, step: 1, max })
    for (let j = 0; j < PART; j++) result.set(part.values.subarray(j * PART, (j + 1) * PART), (part.top + j) * side + part.left)
  }
  return result
}

// ---- ジュリア集合 ----
// c を固めて、出発点 z のほうをタイルの画素にする。倍精度だけで計算するので、深くは潜れない（index.html の JULIA_MAX_ZOOM）
const JULIA_BAILOUT = 2 ** 16 // kernel.js と同じ。色がつながるように

/** iterations と同じ形の結果。julia は c の [実部, 虚部]（虚部は上が正） */
function* juliaIterations(z, x, y, size, margin, [cr, ci]) {
  const bits = Math.ceil((z + 9 + 64) / 32) * 32
  const length = BigInt(WORLD) << BigInt(bits - z), origin = BigInt(WORLD / 2) << BigInt(bits)
  const spacing = WORLD * 2 ** -z / size, side = size + margin * 2
  const left = Number(x * length - origin) * 2 ** -bits - margin * spacing
  const top = -Number(y * length - origin) * 2 ** -bits + margin * spacing // タイルの番号は下へ増え、虚部は上が正
  const attracted = (spacing / 1024) ** 2 // 画素がここまで縮んだら、引き込まれる周期軌道がある（発散しない）
  let max = MIN_ITER
  const at = (i, j) => {
    let a = left + (i + 0.5) * spacing, b = top - (j + 0.5) * spacing, slope = 1, ma = NaN, mb = NaN
    for (let n = 0; n < max; n++) {
      const a2 = a * a, b2 = b * b, r = a2 + b2
      if (r > JULIA_BAILOUT) return Math.max(0, n + 1 - Math.log2(Math.log2(r) / 2))
      slope *= 4 * r
      if (slope < attracted || (a === ma && b === mb)) return -max // 縮んだか、全く同じ値に戻った
      if ((n & n - 1) === 0) { ma = a; mb = b }
      b = 2 * a * b + ci
      a = a2 - b2 + cr
    }
    return -max
  }
  // 反復の上限は、iterations と同じように 8 画素おきに試して決める
  const limit = Math.min(MAX_ITER, MIN_ITER * 2 ** ((z - OFFSET) / 3))
  for (;; max *= 4) {
    yield
    let count = 0, inside = 0, late = 0
    for (let j = 0; j < side; j += 8) for (let i = 0; i < side; i += 8) {
      const v = at(i, j)
      count++
      if (v < 0) inside++
      else if (v > max / 2) late++
    }
    if (max >= limit || inside === 0 || (inside < count && late <= (count - inside) / 100)) break
  }
  // PART 画素四方ずつ、縁を先に計算する。縁がすべて内側なら、中も内側（詰まったジュリア集合にも穴がない）
  const result = new Float32Array(side * side)
  for (let top0 = 0; top0 < side; top0 += PART) for (let left0 = 0; left0 < side; left0 += PART) {
    yield
    const right = Math.min(side, left0 + PART) - 1, bottom = Math.min(side, top0 + PART) - 1
    let solid = true
    for (let j = top0; j <= bottom; j++) for (let i = left0; i <= right; i++) {
      if (i !== left0 && i !== right && j !== top0 && j !== bottom) continue
      if ((result[j * side + i] = at(i, j)) >= 0) solid = false
    }
    for (let j = top0 + 1; j < bottom; j++) for (let i = left0 + 1; i < right; i++) result[j * side + i] = solid ? -max : at(i, j)
  }
  return result
}

// 色の並び（palettes.js の書き方）ごとに、4096 段の色の表を作っておく
const tables = new Map()
function colors(palette) {
  if (!tables.has(palette)) {
    const stops = parsePalette(palette)
    tables.set(palette, Uint32Array.from({ length: 4096 }, (_, i) => {
      const t = i / 4096, k = stops.findIndex(s => s[0] > t), a = stops[k - 1], b = stops[k]
      const [r, g, bl] = [1, 2, 3].map(c => Math.round(a[c] + (b[c] - a[c]) * (t - a[0]) / (b[0] - a[0])))
      return (255 << 24 | bl << 16 | g << 8 | r) >>> 0
    }))
  }
  return tables.get(palette)
}

// 隣のタイルや前後のズームと色がつながるよう、反復数だけで色を決める。
// 平方根にすると、浅い場所の数回の差も、深い場所の数千回の差も見分けられる
const color = (v, table) => v < 0 ? 0xff000000 : table[Math.sqrt(v) * 0.2 * 4096 & 4095]

// ---- 地形にするときの高さ ----
// 反復数が 2 倍になるごとに 1 上がる。集合の縁では反復数が画素ごとに激しく変わって針の山になるので、
// ぼかして大まかな起伏だけにする。隣のタイルと段差ができないよう、MARGIN だけ外側まで計算しておく
const MARGIN = 32, BLUR = 3

function* heights(z, x, y, size, julia) {
  const side = size + MARGIN * 2, values = yield* iterations(z, x, y, size, MARGIN, julia)
  if (values.every(v => v < 0)) { // 内側だけのタイルは、上の段のタイルの 4 分の 1 を引き伸ばす
    if (z === 0) return new Float32Array(size * size)
    const parent = yield* heights(z - 1, x >> 1n, y >> 1n, size, julia), left = Number(x & 1n) * size, top = Number(y & 1n) * size
    return parent.map((_, k) => parent[(top + (k / size | 0) >> 1) * size + (left + k % size >> 1)])
  }
  let h = values.map(v => v < 0 ? NaN : Math.log2(v + 2))
  fill(h, side)
  for (let i = 0; i < 6; i++) h = blur(h, side) // 縦と横を 3 回ずつ
  return Float32Array.from({ length: size * size }, (_, k) => h[((k / size | 0) + MARGIN) * side + k % size + MARGIN])
}

// 集合の内側には反復数がないので、いちばん近い岸の高さで埋める
function fill(h, side) {
  const far = new Float32Array(h.length).map((_, k) => h[k] >= 0 ? 0 : Infinity)
  const pull = (k, from, distance) => {
    if (far[from] + distance < far[k]) {
      far[k] = far[from] + distance
      h[k] = h[from]
    }
  }
  for (const d of [1, -1]) { // 左上から右下へ、そのあと右下から左上へ
    for (let n = 0; n < h.length; n++) {
      const k = d > 0 ? n : h.length - 1 - n, i = k % side, start = d > 0 ? 0 : side - 1
      if (i !== start) pull(k, k - d, 1)
      if (n < side) continue
      pull(k, k - d * side, 1)
      if (i !== start) pull(k, k - d * side - d, Math.SQRT2)
      if (i !== side - 1 - start) pull(k, k - d * side + d, Math.SQRT2)
    }
  }
}

// 横に平均して、縦横を入れ替える
function blur(h, side) {
  const result = new Float32Array(h.length)
  for (let j = 0; j < side; j++) {
    const at = i => h[j * side + Math.min(side - 1, Math.max(0, i))]
    let sum = 0
    for (let i = -BLUR; i <= BLUR; i++) sum += at(i)
    for (let i = 0; i < side; i++) {
      result[i * side + j] = sum / (2 * BLUR + 1)
      sum += at(i + BLUR + 1) - at(i - BLUR)
    }
  }
  return result
}

// 高さ = R + G / 256 + B / 65536
const elevation = h => (255 << 24 | (h * 65536 & 255) << 16 | (h * 256 & 255) << 8 | h) >>> 0

// 溜まっているメッセージを受け取る隙を作る（setTimeout は最短でも 4ms かかる）
const { port1: tick, port2: tock } = new MessageChannel()
const breathe = () => new Promise(resolve => {
  tick.onmessage = resolve
  tock.postMessage(null)
})

/** PNG の ArrayBuffer。途中で isCancelled() が true になったら null */
async function tile({ z, x, y, size, dem, palette = PALETTES[0].text, julia }, isCancelled = () => false) {
  const steps = dem ? heights(z, x, y, size, julia) : iterations(z, x, y, size, 0, julia)
  let step
  while (!(step = steps.next()).done) {
    await breathe()
    if (isCancelled()) return null
  }
  const image = new ImageData(size, size)
  new Uint32Array(image.data.buffer).set(Uint32Array.from(step.value, dem ? elevation : v => color(v, colors(palette))))
  const canvas = new OffscreenCanvas(size, size)
  canvas.getContext('2d').putImageData(image, 0, 0)
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
}

// Web Worker として起こされたときは、頼まれたタイルを、一緒に届いたポートへ返す
if (typeof DedicatedWorkerGlobalScope !== 'undefined') {
  let cancelled
  onmessage = async ({ data, ports: [port] }) => {
    if (data === 'cancel') {
      cancelled = true
      return
    }
    cancelled = false
    const png = await tile(data, () => cancelled)
    port.postMessage(png, png ? [png] : [])
    postMessage('done')
  }
}
