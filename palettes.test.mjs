// 実行: node --test
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const { PALETTES, parsePalette, toPaletteText, keyColor } = vm.runInThisContext(
  readFileSync(new URL('./docs/palettes.js', import.meta.url), 'utf8') + ';({ PALETTES, parsePalette, toPaletteText, keyColor })')

test('名前付きの並びは、書き方を変える前と同じ色になる（共有済みの /c1 などの URL の色が変わらない）', () => {
  assert.deepEqual(PALETTES.map(({ text }) => parsePalette(text)), [
    [[0, 0, 7, 100], [0.16, 32, 107, 203], [0.42, 237, 255, 255], [0.6425, 255, 170, 0], [0.8575, 0, 2, 0], [1, 0, 7, 100]],
    [[0, 10, 0, 0], [0.3, 200, 30, 0], [0.55, 255, 200, 40], [0.7, 255, 255, 230], [0.85, 90, 20, 60], [1, 10, 0, 0]],
    [[0, 68, 1, 84], [0.25, 59, 82, 139], [0.5, 33, 145, 140], [0.75, 94, 201, 98], [0.9, 253, 231, 37], [1, 68, 1, 84]],
    [[0, 0, 0, 0], [0.5, 255, 255, 255], [1, 0, 0, 0]],
  ])
  assert.deepEqual(PALETTES.map(({ text }) => keyColor(text)), ['#4aa3ff', '#ff5b4a', '#b57bff', '#aaa'])
})

test('並びを書き直すと元に戻る。名前付きの並びは同じ文字になる（/c1 などで呼べる）', () => {
  for (const { text } of PALETTES) assert.equal(toPaletteText(parsePalette(text)), text)
  assert.equal(toPaletteText([[0, 255, 0, 0], [0.05, 0, 255, 0], [1 / 3, 0, 0, 255]]), 'ff0000,00ff00.05,0000ff.3333')
})

test('位置を省いた色は等間隔に置き、書き方が違えば null', () => {
  assert.deepEqual(parsePalette('FF0000,00ff00,0000ff.9'), [[0, 255, 0, 0], [1 / 3, 0, 255, 0], [0.9, 0, 0, 255], [1, 255, 0, 0]])
  for (const text of ['ff0000', 'ff0000.1,00ff00', '00ff00,ff0000.5,0000ff.4', '000000,ffffff.0', 'ff000,00ff00', '']) assert.equal(parsePalette(text), null, text)
})

test('名前付きでない並びの目立たせる色は、いちばん鮮やかな色を、#333 の文字が読めるまで明るくしたもの', () => {
  assert.equal(keyColor('000000,cc0000,ffffff'), 'rgb(230,127,127)')
  assert.equal(keyColor('000000,ffffff'), 'rgb(153,153,153)') // 鮮やかな色がなければ灰色
})
