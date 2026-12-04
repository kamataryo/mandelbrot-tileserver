// 実行: node --test
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// index.html にある定数
globalThis.BITS = 1000n
globalThis.MAX_TILE_ZOOM = 880
const { easings, createPath, toPixels, fromPixels } = vm.runInThisContext(
  readFileSync(new URL('./docs/movie.js', import.meta.url), 'utf8') + ';({ easings, createPath, toPixels, fromPixels })')

const SCREEN = 800, CENTER = 1n << 999n
const stop = (zoom, px, py, at = zoom, angles) => ({ zoom, x: CENTER + fromPixels(px, at), y: CENTER + fromPixels(py, at), bearing: 0, pitch: 0, ...angles })
const follow = (path, ease = t => t, count = 2000) => Array.from({ length: count + 1 }, (_, k) => path.at(path.length * ease(k / count)))
const gap = (a, b) => Math.hypot( // 見た目の違い。ズーム 1 段が 1
  a.zoom - b.zoom, toPixels(a.x - b.x, b.zoom) / SCREEN * 2, toPixels(a.y - b.y, b.zoom) / SCREEN * 2, (a.bearing - b.bearing) / 60, (a.pitch - b.pitch) / 30)

const stops = [
  stop(10, 0, 0), stop(14, 300, -100, 12), stop(14.2, 900, 400, 14),
  stop(18, 900, 420, 14, { bearing: 170 }), stop(17, 800, 420, 14, { bearing: -170, pitch: 60 }),
]

test('緩急はどれも 0 から 1 へ、途切れずに進む', () => {
  for (const [name, ease] of Object.entries(easings)) {
    assert.ok(Math.abs(ease(0)) < 1e-3 && Math.abs(ease(1) - 1) < 1e-3, name)
    for (let k = 0; k < 10000; k++) assert.ok(Math.abs(ease((k + 1) / 10000) - ease(k / 10000)) < 0.02, `${name} ${k}`)
  }
})

test('画面の端を中心にズームしても、その点は画面の上で動かない', () => {
  const x = CENTER + fromPixels(300, 3), y = CENTER + fromPixels(200, 3)
  const around = zoom => ({ zoom, x: x - fromPixels(300, zoom), y: y - fromPixels(200, zoom), bearing: 0, pitch: 0 })
  for (const route of [[3, 60], [60, 3], [3, 22.5, 60], [3, 800]]) {
    for (const c of follow(createPath(route.map(around), SCREEN))) {
      assert.ok(Math.hypot(toPixels(x - c.x, c.zoom) - 300, toPixels(y - c.y, c.zoom) - 200) < 0.01, `${route} の z = ${c.zoom}`)
    }
  }
})

test('画面のあちこちをダブルタップして拡大しても、ズームの速さは一定', () => {
  let at = { ...stop(5, 0, 0) }
  const taps = [[300, 200], [-390, 100], [0, 0], [380, -240], [-20, 230], [250, -10]], route = [at]
  for (const [x, y] of taps) route.push(at = { ...at, zoom: at.zoom + 1, x: at.x + fromPixels(x, at.zoom + 1), y: at.y + fromPixels(y, at.zoom + 1) })
  const cameras = follow(createPath(route, SCREEN)), step = taps.length / 2000
  cameras.slice(1).forEach((c, k) => assert.ok(Math.abs(c.zoom - cameras[k].zoom - step) < step * 1e-6, `${k}`))
})

test('曲がり角でも飛ばずに、記録した場所のそばを通る', () => {
  const path = createPath(stops, SCREEN), cameras = follow(path)
  cameras.slice(1).forEach((c, k) => assert.ok(gap(c, cameras[k]) < path.length / 2000 * 2, `${k}`))
  assert.ok(gap(cameras[0], stops[0]) < 1e-9)
  assert.ok(gap(cameras.at(-1), { ...stops.at(-1), bearing: 190 }) < 1e-6)
  for (const [i, s] of stops.entries()) {
    const target = { ...s, bearing: i === 4 ? 190 : s.bearing } // 170 度から -170 度へは、20 度だけ回る
    assert.ok(Math.min(...cameras.map(c => gap(c, target))) < 0.6, `${i} 番目`)
  }
})

test('遠くへ跳ぶときは、両方が画面に入るまで引く', () => {
  const path = createPath([stop(100, 0, 0), stop(50, 1e9, 0)], SCREEN)
  const top = Math.min(...follow(path).map(c => c.zoom))
  assert.ok(Math.abs(top - (50 - Math.log2(1e9 / SCREEN))) < 1, `${top}`)
})

test('どの緩急でも、行き過ぎた先まで正しい値になる', () => {
  const path = createPath([stop(1, 0, 0), stop(879, 0, 0), stop(870, 900, 0), ...stops], SCREEN)
  for (const ease of Object.values(easings)) {
    for (const c of follow(path, ease, 50)) {
      assert.ok(c.zoom >= 0 && c.zoom <= 879 && c.pitch >= 0 && c.pitch <= 60 && Number.isFinite(c.bearing) && c.x >= 0n && c.x < 1n << 1000n)
    }
  }
})
