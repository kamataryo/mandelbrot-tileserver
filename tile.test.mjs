// 実行: node --test
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// Web Worker の importScripts の代わり
globalThis.importScripts = file => vm.runInThisContext(readFileSync(new URL(file, new URL('./docs/', import.meta.url)), 'utf8'))
importScripts('./tile.js')
const finish = steps => {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
  }
}
// テストでは、集合を囲む正方形を 0/0/0 として数える。tile.js の世界はそれより 2^OFFSET 倍広い
const widen = (z, v) => v + 2n ** BigInt(z + OFFSET - 1) - 2n ** BigInt(z - 1)
const iterations = (z, x, y, size = 512) => finish(globalThis.iterations(z + OFFSET, widen(z, x), widen(z, y), size))
const heights = (z, x, y) => finish(globalThis.heights(z + OFFSET, widen(z, x), widen(z, y), 256))

// 定義どおりに BigInt で反復する。px, py はタイルの左上からの画素数
function exact(z, x, y, px, py) {
  const bits = z + 160, B = BigInt(bits), unit = 2 ** -80
  const pixel = 4n << BigInt(bits - z - 9 - 10) // 1/1024 画素
  const at = (t, p) => (t * 512n * 1024n + BigInt(Math.round(p * 1024))) * pixel - (2n << B)
  const cx = at(x, px), cy = at(y, py)
  let a = 0n, b = 0n
  for (let n = 0; n <= 50000; n++) {
    const r = (Number(a >> B - 80n) * unit) ** 2 + (Number(b >> B - 80n) * unit) ** 2
    if (r > 2 ** 16) return Math.max(0, n + 1 - Math.log2(Math.log2(r) / 2))
    const t = (a * a - b * b >> B) + cx
    b = (a * b >> B - 1n) + cy
    a = t
  }
  return -1
}

// c = i は集合の縁にあり、どこまで拡大しても枝が続く。そこを含むタイルの番号
const around = z => [2n ** BigInt(z) / 2n, 2n ** BigInt(z) * 3n / 4n]

for (const z of [2, 10, 25, 60, 200, 880]) {
  test(`z = ${z} のタイルが BigInt の直接計算と一致する`, () => {
    const [x, y] = around(z), values = iterations(z, x, y)
    let compared = 0
    for (let j = 3; j < 512; j += 72) {
      for (let i = 3; i < 512; i += 72) {
        const want = exact(z, x, y, i + 0.5, j + 0.5)
        if (Math.abs(want - exact(z, x, y, i + 0.501, j + 0.5)) > 0.1) continue // ごくわずかなずれで値が変わる画素
        compared++
        const got = values[j * 512 + i]
        assert.ok(want < 0 ? got < 0 : Math.abs(got - want) < 0.2, `(${i}, ${j}): ${got} ≠ ${want}`)
      }
    }
    assert.ok(compared > 40, `比較できた画素が少ない: ${compared}`)
  })
}

test('上下のズームのタイルがつながる', () => {
  for (const z of [3, 70]) {
    const [x, y] = around(z), parent = iterations(z, x, y), child = iterations(z + 1, x * 2n, y * 2n)
    const median = v => v.sort((a, b) => a - b)[v.length >> 1]
    const gaps = []
    // 親の 1 画素は子の 2×2 画素に重なる
    for (let j = 0; j < 256; j += 5) for (let i = 0; i < 256; i += 5) {
      const p = parent[j * 512 + i], c = [0, 1, 512, 513].map(k => child[j * 2 * 512 + i * 2 + k])
      if (p >= 0 && c.every(v => v >= 0)) gaps.push(Math.abs(p - c.reduce((a, b) => a + b) / 4))
    }
    assert.ok(median(gaps) < 0.2, `z = ${z}: 差の中央値 ${median(gaps)}`)
  }
})

test('下書きは、細かいタイルを間引いた絵になる', () => {
  const [x, y] = around(70), small = iterations(70, x, y, 128), large = iterations(70, x, y, 512), gaps = []
  small.forEach((v, k) => {
    const i = k % 128 * 4, j = (k >> 7) * 4, w = [large[(j + 1) * 512 + i + 1], large[(j + 2) * 512 + i + 2]]
    if (v >= 0 && w.every(a => a >= 0)) gaps.push(Math.abs(v - (w[0] + w[1]) / 2))
  })
  assert.ok(gaps.sort((a, b) => a - b)[gaps.length >> 1] < 0.2)
})

test('発散する画素を、集合の内側と取り違えない', () => {
  const z = 167, x = 58757351068642924095005207613771822989892533753779n, y = 99701460492310789478885011082656890447159027149313n
  const values = iterations(z, x, y), inside = []
  values.forEach((v, k) => { if (v < 0) inside.push(k) })
  for (const k of inside.slice(0, 4)) {
    assert.equal(exact(z, x, y, k % 512 + 0.5, (k >> 9) + 0.5), -1, `(${k % 512}, ${k >> 9}) は発散する`)
  }
})

test('隣り合う標高タイルの境目に段差がない', () => {
  for (const z of [5, 70]) {
    const [x, y] = around(z), left = heights(z, x - 1n, y), right = heights(z, x, y)
    const gap = (a, i, b, j) => Math.max(...Array.from({ length: 256 }, (_, row) => Math.abs(a[row * 256 + i] - b[row * 256 + j])))
    const inside = gap(left, 254, left, 255)
    assert.ok(gap(left, 255, right, 0) < inside * 1.5, `z = ${z}: 境目 ${gap(left, 255, right, 0)}、タイルの中 ${inside}`)
  }
})

test('集合の内側だけの標高タイルにも、岸に近い高さが入る', () => {
  const h = heights(8, 128n, 128n) // c = 0 のあたり
  assert.ok(h.every(v => v > 1 && v < 21), `${Math.min(...h)} 〜 ${Math.max(...h)}`)
})

test('反復の上限をわずかに超えて発散するタイルを、真っ黒にしない', () => {
  for (const [z, x, y] of [
    [103, 5785777170719318889744684686751n, 6258579885932998419277653833855n],
    [56, 4200084408418621n, 35908881215008580n],
    [43, 4683170025200n, 3103426521618n],
  ]) {
    const black = iterations(z, x, y, 256).filter(v => v < 0).length / 256 ** 2
    assert.ok(black < 0.1, `z = ${z}: ${(black * 100).toFixed(1)}% が黒い`)
  }
})

test('集合から遠く離れたタイルも、集合ごと収める粗いタイルも描ける', () => {
  assert.ok(finish(globalThis.iterations(OFFSET, 0n, 0n, 128)).every(v => v === 0)) // 世界の隅
  const coarse = finish(globalThis.iterations(OFFSET - 2, 2n ** BigInt(OFFSET - 3), 2n ** BigInt(OFFSET - 3), 512)) // 左上の隅が原点。1 画素は 1/32
  const at = (re, im) => coarse[Math.round(im * 32) * 512 + Math.round(re * 32)]
  assert.ok(at(0.1, 0.1) < 0 && at(1, 1) > at(8, 8) && at(8, 8) >= 0)
})

test('ジュリア集合の上下が正しい: ウサギの c では、z = c は内側で、その共役は外側', () => {
  const c = [-0.1225611668766536, 0.7448617666197442], world = 2 ** 21 // z = 22 のタイルの一辺は 1
  const at = (a, b) => {
    const i = Math.floor(a + world), j = Math.floor(world - b), v = finish(globalThis.iterations(22, BigInt(i), BigInt(j), 256, 0, c))
    return v[Math.floor((world - b - j) * 256) * 256 + Math.floor((a + world - i) * 256)]
  }
  assert.ok(at(c[0], c[1]) < 0, 'z = c')
  assert.ok(at(c[0], -c[1]) >= 0, 'z = c の共役')
})
