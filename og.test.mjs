// 実行: node --test
import assert from 'node:assert/strict'
import test from 'node:test'
import zlib from 'node:zlib'
import { draw, view } from './aws/og.mjs'

// PNG の画素の RGB。og.mjs が書くとおり、IDAT は 1 つで、各行の filter は 0
async function pixels(path) {
  const png = await draw(view(path)), width = png.readUInt32BE(16), height = png.readUInt32BE(20), idat = png.indexOf('IDAT')
  const rows = zlib.inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)))
  return { width, height, at: (i, j) => [...rows.subarray(j * (width * 3 + 1) + 1 + i * 3).subarray(0, 3)] }
}
const BLACK = [0, 0, 0] // 集合の内側

test('カードの絵は 1200×630 で、その場所を真ん中に、ページと同じ縮尺で描く', async () => {
  const { width, height, at } = await pixels('/21.00/4294967296/4294967296') // c = 0。1 画素は 1/256
  assert.deepEqual([width, height], [1200, 630])
  assert.deepEqual(at(600, 315), BLACK)
  assert.deepEqual(at(600 - 256, 315), BLACK) // c = -1
  assert.notDeepEqual(at(600 + 256, 315), BLACK) // c = 1
  assert.notDeepEqual(at(0, 0), BLACK) // 正方形の継ぎ目より外も描けている
  assert.notDeepEqual(at(1199, 629), BLACK)
})

test('ジュリア集合と、URL の色の並びで描く', async () => {
  const { at } = await pixels('/21.00/4294967296/4294967296/j21.00,4294965248,4294967296/c3') // c = -1 のジュリア集合
  assert.deepEqual(at(600, 315), BLACK) // z = 0 は内側
  const outside = at(600 + 512, 315) // z = 2 は外側。c3 は白黒の並び
  assert.ok(outside[0] === outside[1] && outside[1] === outside[2] && outside[0] > 0, `${outside}`)
})
