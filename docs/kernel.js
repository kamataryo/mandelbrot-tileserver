// マンデルブロ集合の計算本体。
//
// - 基準点 1 つの軌道 Z だけを BigInt の固定小数で計算し、各画素は基準との差 δ を double で追う（摂動法）
// - δ が小さい間は δ' = Aδ + B·dc と線形近似して、まとめて反復を飛ばす（BLA）
// - δ が育ったら隣の画素との差は double で十分表せるので、素の z² + c に切り替える
function mandelbrotKernel() {
  const EPS = 2 ** -24 // 線形近似で捨てる δ² の相対的な大きさ
  const TO_DOUBLE = 2 ** -22 // |δ| がこれを超えたら素の double へ
  const TO_DELTA = 2 ** -22 // |z|² がこれを下回ったら摂動法へ戻す（δ = z として基準の先頭から追い直す）
  const BAILOUT = 2 ** 16 // |z|² の発散判定。滑らかな色付けのため 4 より大きくとる
  const BLOCK = 8 // 線形近似の最小単位（反復数）

  /**
   * 基準点の軌道。半径 radius の円に周期 p の核が含まれると分かれば、p 回で打ち切る。
   * （Z_p ≈ 0 なので、そこから先は先頭に戻って追い直せる）
   * @param {bigint} cx 小数部 bits ビットの固定小数
   * @param {bigint} cy
   */
  function reference(cx, cy, bits, radius, max) {
    const B = BigInt(bits), unit = 2 ** -bits
    const X = new Float64Array(max + 1), Y = new Float64Array(max + 1)
    let x = 0n, y = 0n, dx = 0, dy = 0, n = 0, capped = true
    while (n < max) {
      const a = X[n], b = Y[n], t = 2 * (a * dx - b * dy) + 1
      dy = 2 * (a * dy + b * dx)
      dx = t
      const s = ((x + y) * (x - y) >> B) + cx
      y = (x * y >> B - 1n) + cy
      x = s
      n++
      X[n] = Number(x) * unit
      Y[n] = Number(y) * unit
      const r = Math.hypot(X[n], Y[n])
      if (r > 2 || r < radius * Math.hypot(dx, dy)) {
        capped = false
        break
      }
    }
    return { X: X.slice(0, n + 1), Y: Y.slice(0, n + 1), length: n, capped }
  }

  /** 線形近似の表。[Ax, Ay, Bx, By, 有効半径] を並べ、段が上がるごとに 2 つずつ合成する */
  function linearize({ X, Y, length }, dcMax) {
    const count = Math.floor((length - 1) / BLOCK)
    const levels = []
    let total = 0
    for (let n = count; n > 0; n >>= 1) {
      levels.push({ start: total, count: n })
      total += n
    }
    const T = new Float64Array(total * 5)
    // (A, B, R) の後ろに (a, b, r) をつなぐ。半径は小さめに見積もる
    const join = (o, Ax, Ay, Bx, By, R, ax, ay, bx, by, r) => {
      T[o] = ax * Ax - ay * Ay
      T[o + 1] = ax * Ay + ay * Ax
      T[o + 2] = ax * Bx - ay * By + bx
      T[o + 3] = ax * By + ay * Bx + by
      T[o + 4] = Math.min(R, Math.max(0, (r - (Math.abs(Bx) + Math.abs(By)) * dcMax) / (Math.abs(Ax) + Math.abs(Ay))))
    }
    for (let i = 0; i < count; i++) {
      const o = i * 5
      T[o] = 1
      T[o + 4] = Infinity
      for (let m = 1 + i * BLOCK; m <= (i + 1) * BLOCK; m++) {
        const ax = 2 * X[m], ay = 2 * Y[m]
        join(o, T[o], T[o + 1], T[o + 2], T[o + 3], T[o + 4], ax, ay, 1, 0, EPS * Math.max(Math.abs(ax), Math.abs(ay)))
      }
    }
    for (let k = 1; k < levels.length; k++) {
      for (let i = 0; i < levels[k].count; i++) {
        const p = (levels[k - 1].start + 2 * i) * 5, q = p + 5
        join((levels[k].start + i) * 5, T[p], T[p + 1], T[p + 2], T[p + 3], T[p + 4], T[q], T[q + 1], T[q + 2], T[q + 3], T[q + 4])
      }
    }
    return { T, starts: Int32Array.from(levels, l => l.start), counts: Int32Array.from(levels, l => l.count) }
  }

  const SIZE = 4096 // 一度に計算できる画素数
  const dcx = new Float64Array(SIZE), dcy = new Float64Array(SIZE) // 入力: 基準点からの差
  const out = new Float64Array(SIZE) // 出力: 発散までの反復数（小数部つき）。発散しなければ -max
  const zx = new Float64Array(SIZE), zy = new Float64Array(SIZE), iter = new Int32Array(SIZE)
  const deltaQueue = new Int32Array(SIZE), doubleQueue = new Int32Array(SIZE)
  const home = new Float64Array(SIZE * 2), returns = new Int32Array(SIZE) // 周期の検出用（基準の先頭に戻ったときの δ）
  let deltas = 0, doubles = 0

  // 基準の先頭に戻ったときの δ が以前と全く同じなら、永遠に発散しない
  function repeats(i, dx, dy) {
    if (dx === home[i * 2] && dy === home[i * 2 + 1]) return true
    const c = ++returns[i]
    if ((c & c - 1) === 0) {
      home[i * 2] = dx
      home[i * 2 + 1] = dy
    }
    return false
  }

  // 軌道の微分 ∏2z が 0 に近づくのは、周期的な軌道に引き込まれている（発散しない）とき。
  // 集合の外でも縁のそばでは一時的に小さくなるが、縁までの距離より小さくはならないので、画素の大きさを基準に判定する
  function runDelta({ X, Y, length }, { T, starts, counts }, max, spacing) {
    const attracted = (spacing / 1024) ** 2
    while (deltas > 0) {
      const i = deltaQueue[--deltas], cx = dcx[i], cy = dcy[i]
      let dx = zx[i], dy = zy[i], n = iter[i], m = 0, slope = 1, r = 0.25 // slope は ∏|2z|²。先頭の z ≈ 0 は含めない
      for (;;) {
        if (n >= max) {
          out[i] = -max
          break
        }
        let q = m - 1, o = -1, k = 0
        if (m > 0 && q % BLOCK === 0) {
          const d = Math.abs(dx) + Math.abs(dy)
          q /= BLOCK
          // 半径は段が上がるほど小さくなるので、下から順に使える最大の段を探す
          while (k < starts.length && q < counts[k]) {
            const p = (starts[k] + q) * 5
            if (!(d < T[p + 4])) break
            o = p
            k++
            if (q & 1) break
            q >>= 1
          }
        }
        if (o >= 0) {
          slope *= T[o] * T[o] + T[o + 1] * T[o + 1]
          const t = T[o] * dx - T[o + 1] * dy + T[o + 2] * cx - T[o + 3] * cy
          dy = T[o] * dy + T[o + 1] * dx + T[o + 2] * cy + T[o + 3] * cx
          dx = t
          const skip = BLOCK << k - 1
          m += skip
          n += skip
        } else {
          slope *= 4 * r
          const a = 2 * X[m] + dx, b = 2 * Y[m] + dy
          const t = a * dx - b * dy + cx
          dy = a * dy + b * dx + cy
          dx = t
          m++
          n++
        }
        const x = X[m] + dx, y = Y[m] + dy
        r = x * x + y * y
        if (slope <= attracted) {
          out[i] = -max
          break
        }
        if (Math.abs(dx) + Math.abs(dy) > TO_DOUBLE || r > 4) {
          zx[i] = x
          zy[i] = y
          iter[i] = n
          doubleQueue[doubles++] = i
          break
        }
        if (m >= length || r < dx * dx + dy * dy) {
          dx = x
          dy = y
          m = 0
          if (repeats(i, dx, dy)) n = max
        }
      }
    }
  }

  // 4 画素を同時に回す。1 画素ずつだと前の反復の結果待ちで CPU の演算器が余る
  const LANES = 4
  const lane = new Float64Array(LANES * 4) // x, y, cx, cy
  const laneIndex = new Int32Array(LANES)
  const mark = new Float64Array(LANES * 2), checks = new Int32Array(LANES) // 周期の検出用

  function burst(low) {
    let ax = lane[0], ay = lane[1], bx = lane[4], by = lane[5], cx = lane[8], cy = lane[9], dx = lane[12], dy = lane[13]
    const apx = lane[2], apy = lane[3], bpx = lane[6], bpy = lane[7], cpx = lane[10], cpy = lane[11], dpx = lane[14], dpy = lane[15]
    let n = 0
    for (; n < 64; n++) {
      const ax2 = ax * ax, ay2 = ay * ay, bx2 = bx * bx, by2 = by * by
      const cx2 = cx * cx, cy2 = cy * cy, dx2 = dx * dx, dy2 = dy * dy
      const a = ax2 + ay2, b = bx2 + by2, c = cx2 + cy2, d = dx2 + dy2
      if (a > BAILOUT || b > BAILOUT || c > BAILOUT || d > BAILOUT || a < low || b < low || c < low || d < low) break
      ay = 2 * ax * ay + apy
      ax = ax2 - ay2 + apx
      by = 2 * bx * by + bpy
      bx = bx2 - by2 + bpx
      cy = 2 * cx * cy + cpy
      cx = cx2 - cy2 + cpx
      dy = 2 * dx * dy + dpy
      dx = dx2 - dy2 + dpx
    }
    lane[0] = ax; lane[1] = ay; lane[4] = bx; lane[5] = by; lane[8] = cx; lane[9] = cy; lane[12] = dx; lane[13] = dy
    return n
  }

  function runDouble(refX, refY, low, max) {
    let active = 0
    const load = l => {
      const o = l * 4
      if (doubles > 0) {
        const i = laneIndex[l] = doubleQueue[--doubles]
        lane[o] = zx[i]
        lane[o + 1] = zy[i]
        lane[o + 2] = refX + dcx[i]
        lane[o + 3] = refY + dcy[i]
        mark[l * 2] = NaN
        checks[l] = 0
        active++
      } else { // 空きレーンは動かない点（0.5² + 0.25 = 0.5）を回しておく
        laneIndex[l] = -1
        lane[o] = 0.5
        lane[o + 1] = 0
        lane[o + 2] = 0.25
        lane[o + 3] = 0
      }
    }
    for (let l = 0; l < LANES; l++) load(l)
    while (active > 0) {
      const n = burst(low)
      for (let l = 0; l < LANES; l++) {
        const i = laneIndex[l]
        if (i < 0) continue
        iter[i] += n
        const x = lane[l * 4], y = lane[l * 4 + 1], r = x * x + y * y
        if (r > BAILOUT) {
          out[i] = Math.max(0, iter[i] + 1 - Math.log2(Math.log2(r) / 2))
        } else if (r < low) {
          zx[i] = x
          zy[i] = y
          if (repeats(i, x, y)) iter[i] = max
          deltaQueue[deltas++] = i
        } else if (iter[i] >= max || (n > 0 && x === mark[l * 2] && y === mark[l * 2 + 1])) {
          // 反復の上限か、全く同じ値に戻ってきた（永遠に発散しない）。
          // 隣のレーンの都合で 1 回も進まなかったとき（n = 0）は、同じ値でも戻ってきたわけではない
          out[i] = -max
        } else {
          const c = ++checks[l]
          if ((c & c - 1) === 0) {
            mark[l * 2] = x
            mark[l * 2 + 1] = y
          }
          continue
        }
        active--
        load(l)
      }
    }
  }

  // 最も大きい 2 つの塊（カージオイドと、その左の円）の内側かどうかは式で分かる
  function inBulbs(x, y) {
    const a = x - 0.25, q = a * a + y * y
    return q * (q + a) < y * y / 4 || (x + 1) * (x + 1) + y * y < 1 / 16
  }

  /** dcx, dcy の先頭 count 個を計算して out に入れる */
  function compute(ref, table, count, max, spacing) {
    deltas = 0
    for (let i = 0; i < count; i++) {
      if (spacing > 1e-14 && inBulbs(ref.X[1] + dcx[i], ref.Y[1] + dcy[i])) { // これより深いと double では縁を判定できない
        out[i] = -max
        continue
      }
      zx[i] = zy[i] = iter[i] = returns[i] = 0
      home[i * 2] = NaN
      deltaQueue[deltas++] = i
    }
    const low = spacing > 1e-9 ? 0 : TO_DELTA // 浅いうちは double だけで足りる
    while (deltas > 0) {
      runDelta(ref, table, max, spacing)
      runDouble(ref.X[1], ref.Y[1], low, max)
    }
  }

  /**
   * タイルのうち、step 画素おきの格子点で未計算のもの（NaN か、今より小さい上限で打ち切ったもの）を埋める。
   * (x, y) はタイル左上の、基準点からの差
   */
  function renderTile(ref, table, { x, y, width, height, step, spacing, max, values }) {
    const index = new Int32Array(SIZE)
    const fill = wanted => {
      let count = 0
      for (let j = 0; j < height; j += step) {
        for (let i = 0; i < width; i += step) {
          const v = values[j * width + i]
          if (v >= 0 || -v >= max || !wanted(i, j)) continue
          dcx[count] = x + i * spacing
          dcy[count] = y + j * spacing
          index[count++] = j * width + i
        }
      }
      compute(ref, table, count, max, spacing)
      for (let k = 0; k < count; k++) values[index[k]] = out[k]
    }
    const right = Math.floor((width - 1) / step) * step, bottom = Math.floor((height - 1) / step) * step
    const onEdge = (i, j) => i === 0 || j === 0 || i === right || j === bottom
    fill(onEdge)
    // 集合には穴がないので、縁がすべて集合の中なら内側も集合の中
    let solid = true
    for (let j = 0; j < height; j += step) {
      for (let i = 0; i < width; i += step) if (onEdge(i, j) && !(values[j * width + i] < 0)) solid = false
    }
    if (!solid) return fill(() => true)
    for (let j = 0; j < height; j += step) {
      for (let i = 0; i < width; i += step) values[j * width + i] = -max
    }
  }

  /** 一辺 size 画素の正方形の外周を step 画素おきに調べ、すべて集合の中なら true。(x, y) は左上の、基準点からの差 */
  function isSolid(ref, table, { x, y, size, step, spacing, max }) {
    let count = 0
    const last = size - 1
    const add = (i, j) => {
      dcx[count] = x + i * spacing
      dcy[count++] = y + j * spacing
    }
    for (let i = 0; i < last; i += step) {
      add(i, 0)
      add(last, i)
      add(last - i, last)
      add(0, last - i)
    }
    compute(ref, table, count, max, spacing)
    return out.subarray(0, count).every(v => v < 0)
  }

  return { reference, linearize, renderTile, isSolid }
}
