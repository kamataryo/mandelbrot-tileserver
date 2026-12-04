// 録画した URL をつないで動画にする。map や load、jump など、index.html のものを使う

// ---- 緩急 ----
// 経過時間（0 〜 1）から進み具合を決める。行き過ぎて戻るものもある
const easings = (() => {
  const smooth = t => t * t * (3 - 2 * t)
  const result = {
    'Linear': t => t,
    'Smoothstep': smooth,
    'Smootherstep': t => t ** 3 * (t * (6 * t - 15) + 10),
    'Stairs': t => (Math.floor(t * 4) + smooth(t * 4 % 1)) / 4,
  }
  const bounce = t => {
    const [offset, height] = t < 4 / 11 ? [0, 0] : t < 8 / 11 ? [6 / 11, 0.75] : t < 10 / 11 ? [9 / 11, 0.9375] : [10.5 / 11, 0.984375]
    return 7.5625 * (t - offset) ** 2 + height
  }
  const families = {
    Sine: t => 1 - Math.cos(t * Math.PI / 2),
    Quad: t => t ** 2,
    Cubic: t => t ** 3,
    Quart: t => t ** 4,
    Quint: t => t ** 5,
    Expo: t => t && 2 ** (10 * t - 10),
    Circ: t => 1 - Math.sqrt(1 - t * t),
    Back: t => t * t * (2.70158 * t - 1.70158),
    Spring: t => t ** 3 * Math.cos((1 - t) * 4.5 * Math.PI),
    Elastic: t => t % 1 && -(2 ** (10 * t - 10)) * Math.sin((10 * t - 10.75) * 2 * Math.PI / 3) || t,
    Bounce: t => 1 - bounce(1 - t),
  }
  for (const [name, f] of Object.entries(families)) {
    result[`${name} In`] = f
    result[`${name} Out`] = t => 1 - f(1 - t)
    result[`${name} InOut`] = t => t < 0.5 ? f(2 * t) / 2 : 1 - f(2 - 2 * t) / 2
    result[`${name} OutIn`] = t => t < 0.5 ? (1 - f(1 - 2 * t)) / 2 : (1 + f(2 * t - 1)) / 2
  }
  return result
})()

// ---- 経路 ----
const ROUND = 0.75 // 曲がり角を丸める範囲
const clamp = (v, min, max) => v < min ? min : v > max ? max : v
const toPixels = (distance, zoom) => Number(distance) * 2 ** (zoom - Number(BITS)) * 512
const fromPixels = (pixels, zoom) => BigInt(Math.round(pixels / 512 * 2 ** (Number(BITS) - zoom)))

/**
 * 記録した場所を順にたどる経路。道のりは見た目の変化の大きさで測り、ズーム 1 段、画面の半分の移動、60 度の回転、
 * 30 度の傾きをどれも 1 とする。同じ速さでたどれば、深さによらず同じ速さに見える
 * @param {{ zoom: number, x: bigint, y: bigint, bearing: number, pitch: number }[]} stops
 * @param {number} screen 画面の短いほうの辺
 */
function createPath(stops, screen) {
  const points = []
  for (const stop of stops) {
    const last = points.at(-1), next = { ...stop }
    if (last) {
      next.bearing = last.bearing + ((stop.bearing - last.bearing) % 360 + 540) % 360 - 180 // 近いほうへ回る
      const zoom = Math.min(last.zoom, next.zoom)
      const distance = Math.hypot(toPixels(next.x - last.x, zoom), toPixels(next.y - last.y, zoom)) / screen
      if (distance > 3) { // 遠くへ跳んだときは、両方が画面に入るまで引いてから寄る
        points.push({
          zoom: Math.max(0, zoom - Math.log2(distance)), x: (last.x + next.x) / 2n, y: (last.y + next.y) / 2n,
          bearing: (last.bearing + next.bearing) / 2, pitch: (last.pitch + next.pitch) / 2,
        })
      }
    }
    points.push(next)
  }

  const legs = []
  let total = 0
  points.slice(1).forEach((b, i) => {
    const a = points[i], depth = b.zoom - a.zoom, D = Math.abs(depth), zoom = Math.min(a.zoom, b.zoom)
    const stretch = D < 1e-6 ? 1 : D * Math.LN2 / (1 - 2 ** -D) // ズームしながら動くとき、画面の上での動きは一定になる
    const move = {
      zoom: depth, x: toPixels(b.x - a.x, zoom) * stretch, y: toPixels(b.y - a.y, zoom) * stretch,
      bearing: b.bearing - a.bearing, pitch: b.pitch - a.pitch,
    }
    const length = Math.hypot(depth, move.x / screen * 2, move.y / screen * 2, move.bearing / 60, move.pitch / 30)
    if (!length) return
    legs.push({ a, b, move, length, start: total })
    total += length
  })
  const legAt = u => Math.max(0, legs.findLastIndex(leg => leg.start <= u))

  return {
    length: total,
    marks: [...legs.map(leg => leg.start), total],

    /** 経過時間（0 〜 1）での道のり。緩急は、全体に 1 回（whole）か、記録した場所の間ごとにかける */
    travel(time, ease, whole) {
      const u = (whole ? ease(time) : time) * total, i = legAt(u), { start, length } = legs[i]
      return { i, u: whole ? u : start + length * ease(Math.min(1, (u - start) / length)) }
    },

    /** 道のり u での居場所。u が区間からはみ出せば、その先へ延ばす。round なら曲がり角を丸める */
    at({ i, u }, round) {
      const { a, b, move, length, start } = legs[i]
      // 行き過ぎても、ズームの限界で止まる
      const [low, high] = move.zoom ? [-a.zoom / move.zoom, (MAX_TILE_ZOOM - 1 - a.zoom) / move.zoom].sort((p, q) => p - q) : [-Infinity, Infinity]
      const s = clamp((u - start) / length, low, high)
      // ズームの中心が画面の上で動かないように進む。桁落ちしないよう、深いほうの端から測る
      const D = Math.abs(move.zoom), [deep, far, t] = move.zoom > 0 ? [b, a, 1 - s] : [a, b, s]
      const g = D < 1e-6 ? t : D < 30 ? Math.expm1(D * t * Math.LN2) / Math.expm1(D * Math.LN2) : 2 ** (D * (t - 1)) - 2 ** -D
      const shift = { zoom: 0, x: 0, y: 0, bearing: 0, pitch: 0 }
      for (let k = 1; round && k < legs.length; k++) {
        const corner = legs[k].start, radius = Math.min(ROUND, corner, total - corner), near = radius - Math.abs(u - corner)
        if (near <= 0) continue
        for (const key in shift) {
          shift[key] += (legs[k].move[key] / legs[k].length - legs[k - 1].move[key] / legs[k - 1].length) * near ** 2 / radius / 4
        }
      }
      const zoom = a.zoom + move.zoom * s
      const center = axis => clamp(
        deep[axis] + BigInt(Math.round(Number(far[axis] - deep[axis]) * g)) + fromPixels(shift[axis], zoom), 0n, (1n << BITS) - 1n)
      return {
        zoom: clamp(zoom + shift.zoom, 0, MAX_TILE_ZOOM - 1), x: center('x'), y: center('y'),
        bearing: a.bearing + move.bearing * s + shift.bearing, pitch: clamp(a.pitch + move.pitch * s + shift.pitch, 0, 60),
      }
    },
  }
}

// ---- 録画 ----
let recording // 通った URL のハッシュ。時刻は記録しない
function track() {
  if (recording && recording.at(-1) !== location.hash) recording.push(location.hash)
}
function toggleRecording({ currentTarget: button }) {
  map.stop()
  const hashes = recording
  recording = hashes ? undefined : []
  track()
  button.title = button.ariaLabel = recording ? 'Stop recording' : 'Record'
  button.firstChild.classList.toggle('recording', !!recording)
  if (hashes?.length > 1) openMovie(hashes.map(hash => load(hash)))
}

// ---- 書き出し ----
const FPS = 60
const FADE = 0.15 // タイルの段の変わり目の前後で、両方の段を重ねて入れ替えるズームの幅
const fineLevels = new Set()

async function settle(signal) { // タイルが揃うまで待つ
  do {
    map.redraw()
    do {
      await new Promise(resolve => setTimeout(resolve, 4))
      signal.throwIfAborted()
    } while (!map.areTilesLoaded())
  } while (!map.loaded())
}

function showFine(wanted) {
  for (const z of fineLevels) {
    if (wanted.includes(z)) continue
    removeSource(`fine${z}`)
    fineLevels.delete(z)
  }
  for (const z of wanted) {
    if (!fineLevels.has(z)) addSource(`fine${z}`, { ...full(z), tileSize: 224 }) // 256 より小さくして、境目より FADE だけ早くこの段を使わせる
    fineLevels.add(z)
    map.moveLayer(`fine${z}`) // 細かい段を上に
  }
}

async function drawFrame(position, context, signal) {
  const camera = project(position)
  if (needsSwitch(camera.zoom, { lng: camera.center[0], lat: camera.center[1] })) {
    showFine([])
    jump(position)
  }
  else map.jumpTo(camera)

  const zoom = map.getZoom(), low = level(zoom - FADE), high = level(zoom + FADE)
  showFine([...new Set([low, high])])
  if (low !== high) map.setPaintProperty(`fine${high}`, 'raster-opacity', clamp((zoom + 0.5 + FADE - low) / (2 * FADE), 0, 1))
  else map.setPaintProperty(`fine${high}`, 'raster-opacity', 1)
  await settle(signal)
  if (map.terrain) {
    adjustRelief()
    await settle(signal)
  }

  const { width, height } = context.canvas
  const paint = opacity => {
    map.redraw()
    context.globalAlpha = opacity
    context.drawImage(map.getCanvas(), 0, 0, width, height)
  }
  context.globalAlpha = 1
  context.fillRect(0, 0, width, height)
  // 標高タイルの段が変わった直後は、前の段で描いた絵から少しずつ入れ替える
  const mix = zoom % 1 / 0.4
  if (map.terrain && mix < 1 && demLevel > levels()[0]) {
    demLevel--
    paint(1)
    demLevel++
    paint(mix)
  }
  else paint(1)
}

/** cameraAt(0 〜 1) の景色を MP4 にする */
async function renderMovie(cameraAt, seconds, onProgress, signal) {
  const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, Quality, getFirstEncodableVideoCodec } =
    await import('./vendor/mediabunny-1.65.2/mediabunny.min.mjs')
  const { clientWidth, clientHeight } = map.getContainer()
  // 2 だと、縮小したタイルの画像が切り替わるズームと、タイルの段が替わるズームが重なり、絵が急に細かくなる
  const ratio = Math.max(2.5, devicePixelRatio)
  const scale = Math.min(ratio, 1920 / Math.max(clientWidth, clientHeight))
  const [width, height] = [clientWidth, clientHeight].map(v => 2 * Math.round(v * scale / 2))
  const quality = new Quality({ bitrate: width * height * FPS * 0.25 })
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height, quality, frameRate: FPS })
  if (!codec) throw new Error('This browser cannot encode video.')
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() })
  const source = new CanvasSource(cover, { codec, quality, keyFrameInterval: 5 })
  output.addVideoTrack(source, { frameRate: FPS })

  const awake = await navigator.wakeLock?.request('screen').catch(() => null) // スマホの画面が消えると止まってしまう
  rendering = true
  try {
    await output.start()
    cover.width = width
    cover.height = height
    cover.hidden = false // 出来上がったコマを見せておく
    const context = cover.getContext('2d')
    context.imageSmoothingQuality = 'high'
    hideFull()
    map.isMoving = () => true // 止まっていると、MapLibre が絵を画素の格子に吸い付かせるので、ゆっくりした動きがガタつく
    map.setPixelRatio(ratio)
    rise = 0
    const frames = Math.max(1, Math.round(seconds * FPS))
    for (let k = 0; k <= frames; k++) {
      await drawFrame(cameraAt(k / frames), context, signal)
      await source.add(k / FPS, 1 / FPS)
      onProgress((k + 1) / (frames + 1))
    }
    await output.finalize()
    return new Blob([output.target.buffer], { type: 'video/mp4' })
  }
  catch (error) {
    await output.cancel()
    throw error
  }
  finally {
    awake?.release()
    delete map.isMoving
    showFine([])
    map.setPixelRatio(undefined) // moveend が起きるので、rendering を戻す前に。先に戻すと、途中のコマの位置が URL に入る
    rendering = false
    rise = 0
    jump(load())
    cover.hidden = true
  }
}

// ---- ダイアログ ----
function openMovie(stops) {
  const dialog = document.querySelector('dialog'), form = dialog.querySelector('form')
  const { clientWidth, clientHeight } = map.getContainer(), path = createPath(stops, Math.min(clientWidth, clientHeight))
  const [ball, progress, video, link, message] = ['.ball', 'progress', 'video', 'a', '.message'].map(s => dialog.querySelector(s))
  const abort = new AbortController()

  const curve = f => Array.from({ length: 49 }, (_, k) => `${4 + k / 3},${(17 - 10 * f(k / 48)).toFixed(2)}`).join(' ')
  const option = (name, value, f) =>
    `<label title="${value}"><input type="radio" name="${name}" value="${value}" aria-label="${value}"><svg viewBox="0 0 24 24"><polyline points="${curve(f)}"/></svg></label>`
  const at = u => 20 + 60 * u / path.length // プレビューの左端からの位置（%）。行き過ぎる分を空けておく
  form.querySelector('.easings').innerHTML = Object.entries(easings).map(([name, f]) => option('easing', name, f)).join('')
  form.querySelector('.scope').innerHTML = option('scope', 'Whole', easings.Linear) + option('scope', 'Each', easings.Linear)
  form.querySelector('.marks').innerHTML = path.marks.map(u => `<i style="left:${at(u)}%"></i>`).join('')
  form.easing.value = 'Sine InOut'
  form.scope.value = 'Whole'

  let ease, whole, seconds, started
  form.oninput = () => {
    ease = easings[form.easing.value]
    whole = form.scope.value === 'Whole'
    seconds = path.length / 2 ** form.speed.value
    form.duration.value = `${seconds.toFixed(1)} s`
    const [one, each] = form.querySelectorAll('.scope polyline')
    one.setAttribute('points', curve(ease))
    each.setAttribute('points', curve(t => t === 1 ? 1 : (Math.floor(t * 3) + ease(t * 3 % 1)) / 3))
    started = performance.now()
  }
  form.oninput()

  const animate = now => {
    if (!dialog.open || dialog.dataset.stage !== 'settings') return
    const time = Math.max(0, now - started) / 1000 % (seconds + 0.6) / seconds // 着いたら少し止まる
    ball.style.left = `${at(path.travel(Math.min(1, time), ease, whole).u)}%`
    requestAnimationFrame(animate)
  }

  form.onsubmit = async event => {
    if (event.submitter.value !== 'render') return
    event.preventDefault()
    dialog.dataset.stage = 'rendering'
    progress.removeAttribute('value')
    try {
      const movie = await renderMovie(time => path.at(path.travel(time, ease, whole), whole), seconds, value => progress.value = value, abort.signal)
      link.href = video.src = URL.createObjectURL(movie)
      link.download = `mandelbrot-z${stops[0].zoom.toFixed(2)}-z${stops.at(-1).zoom.toFixed(2)}.mp4`
      dialog.dataset.stage = 'result'
    }
    catch (error) {
      if (abort.signal.aborted) return
      message.textContent = error.message
      dialog.dataset.stage = 'error'
    }
  }
  dialog.onclose = () => {
    abort.abort()
    URL.revokeObjectURL(video.src)
    video.removeAttribute('src')
  }
  dialog.dataset.stage = 'settings'
  dialog.showModal()
  requestAnimationFrame(animate)
}
