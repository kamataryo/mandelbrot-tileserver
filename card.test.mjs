// 実行: node --test
import assert from 'node:assert/strict'
import test from 'node:test'
import { describe } from './card.mjs'

test('カードのタイトルと説明に、その場所のズームと c が入る', () => {
  assert.deepEqual(describe('/21.00/4294967296/4294967296'), { title: 'Mandelbrot Map z21', description: 'The Mandelbrot set around 0.000 + 0.000i.' })
  // c = (番号 - 2^42) / 2^21、虚部は符号を逆に
  assert.deepEqual(describe('/24.37/34359730020/34359737279/30/40/j31.52,4398044977015,4398046160085/c2'),
    { title: 'Julia Map z24', description: 'The Julia set for c = -0.731511 + 0.167379i.', image: '/ogp-julia.png', alt: 'A Julia set: chains of dark blue spirals ringed with orange on a blue background' })
  assert.equal(describe('/21.00/4294967296/4294967296/c=000000,FF0000.3,ffff00').title, 'Mandelbrot Map z21') // 自分で書いた色の並び
  assert.match(describe('/120.00/1/2').description, /^The Mandelbrot set around -2097152\.0{16} \+ 2097152\.0{16}i\.$/)
})

test('場所でないパスや、既定の場所に戻るパスは、カードを変えない', () => {
  for (const path of ['/', '/icon2.png', '/19.00/1/2', '/21.00/1/2/c']) assert.equal(describe(path), null)
})
