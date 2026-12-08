// 実行: node --test
import assert from 'node:assert/strict'
import test from 'node:test'
import { describe } from './card.mjs'

test('カードのタイトルと説明に、その場所のズームと c が入る', () => {
  assert.deepEqual(describe('/21.00/4294967296/4294967296'), { title: 'Mandelbrot Map ×2', description: 'The Mandelbrot set around 0.000 + 0.000i, magnified 2 times.', fallback: '/ogp.png' })
  // c = (番号 - 2^42) / 2^21、虚部は符号を逆に
  assert.deepEqual(describe('/24.37/34359730020/34359737279/30/40/j31.52,4398044977015,4398046160085/c2'),
    { title: 'Julia Map ×21', description: 'The Julia set for c = -0.731511 + 0.167379i, magnified 21 times.', fallback: '/ogp-julia.png' })
  assert.equal(describe('/21.00/4294967296/4294967296/c=000000,FF0000.3,ffff00').title, 'Mandelbrot Map ×2') // 自分で書いた色の並び
  assert.match(describe('/120.00/1/2').description, /^The Mandelbrot set around -2097152\.0{16} \+ 2097152\.0{16}i, magnified 1\.3×10³⁰ times\.$/)
})

test('タイトルの倍率は、1000 倍から 10 の累乗で書き、ページで潜れる深さで止める', () => {
  assert.equal(describe('/29.96/1/2').title, 'Mandelbrot Map ×996')
  assert.equal(describe('/29.97/1/2').title, 'Mandelbrot Map ×1.0×10³') // 1003 倍
  assert.equal(describe('/999.00/1/2').title, describe('/899.00/1/2').title)
  assert.equal(describe('/60.00/1/2/j21.00,1,2').title, 'Julia Map ×6.9×10¹⁰') // ジュリア集合は 56 で止まる
})

test('場所でないパスや、既定の場所に戻るパスは、カードを変えない', () => {
  for (const path of ['/', '/icon2.png', '/19.00/1/2', '/21.00/1/2/c']) assert.equal(describe(path), null)
})
