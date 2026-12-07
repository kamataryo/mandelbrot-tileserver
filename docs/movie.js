// 録画した URL をつないで動画にする。map や load、jump など、index.html のものを使う

// ---- 緩急 ----
// 経過時間（0 〜 1）から進み具合（0 〜 1）を決める
const easings = {
  'Linear': t => t,
  'Ease in': t => t * t,
  'Ease out': t => t * (2 - t),
  'Ease in out': t => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2,
  'Ease out in': t => t < 0.5 ? 2 * t * (1 - t) : 1 - 2 * t * (1 - t),
}

// ---- 経路 ----
const ROUND = 1 // 曲がり角を丸める範囲
const clamp = (v, min, max) => v < min ? min : v > max ? max : v
const toPixels = (distance, zoom) => Number(distance) * 2 ** (zoom - Number(BITS)) * 512
const fromPixels = (pixels, zoom) => BigInt(Math.round(pixels / 512 * 2 ** (Number(BITS) - zoom)))

/**
 * 記録した場所を順にたどる経路。道のりは、ズーム 1 段、画面の半分の移動、60 度の回転、30 度の傾きをどれも 1 とし、
 * 同時に起きるときは大きいほうで測る。画面のどこを中心にズームしても 1 段は 1 なので、ズームの速さが一定になる
 * @param {{ zoom: number, x: bigint, y: bigint, bearing: number, pitch: number }[]} stops
 * @param {number} screen 画面の長いほうの辺
 */
function createPath(stops, screen) {
  const points = []
  for (const stop of stops) {
    const last = points.at(-1), next = { ...stop, stop }
    if (last) {
      next.bearing = last.bearing + ((stop.bearing - last.bearing) % 360 + 540) % 360 - 180 // 近いほうへ回る
      const zoom = Math.min(last.zoom, next.zoom)
      const distance = Math.hypot(toPixels(next.x - last.x, zoom), toPixels(next.y - last.y, zoom)) / screen
      if (distance > 2) { // 遠くへ跳んだときは、両方が画面に入るまで引いてから寄る
        points.push({
          zoom: Math.max(0, zoom - Math.log2(distance)), x: (last.x + next.x) / 2n, y: (last.y + next.y) / 2n,
          bearing: (last.bearing + next.bearing) / 2, pitch: (last.pitch + next.pitch) / 2,
        })
      }
    }
    points.push(next)
  }

  const legs = [], passes = [0] // passes は、points のそれぞれを通る道のり
  let total = 0
  points.slice(1).forEach((b, i) => {
    passes[i + 1] = total
    const a = points[i], depth = b.zoom - a.zoom, D = Math.abs(depth), zoom = Math.min(a.zoom, b.zoom)
    const stretch = D < 1e-6 ? 1 : D * Math.LN2 / (1 - 2 ** -D) // ズームしながら動くとき、画面の上での動きは一定になる
    const move = {
      zoom: depth, x: toPixels(b.x - a.x, zoom) * stretch, y: toPixels(b.y - a.y, zoom) * stretch,
      bearing: b.bearing - a.bearing, pitch: b.pitch - a.pitch,
    }
    const length = Math.max(D, Math.hypot(move.x, move.y) / screen * 2, Math.abs(move.bearing) / 60, Math.abs(move.pitch) / 30)
    if (!length) return
    legs.push({ a, b, move, length, start: total })
    passes[i + 1] = total += length
  })

  return {
    length: total,
    marks: [...legs.map(leg => leg.start), total],
    stops: stops.map(stop => passes[points.findIndex(point => point.stop === stop)]), // 記録した場所のそれぞれを通る道のり

    /** 道のり u での居場所 */
    at(u) {
      const { a, b, move, length, start } = legs.findLast(leg => leg.start <= u), s = (u - start) / length
      // ズームの中心が画面の上で動かないように進む。桁落ちしないよう、深いほうの端から測る
      const D = Math.abs(move.zoom), [deep, far, t] = move.zoom > 0 ? [b, a, 1 - s] : [a, b, s]
      const g = D < 1e-6 ? t : D < 30 ? Math.expm1(D * t * Math.LN2) / Math.expm1(D * Math.LN2) : 2 ** (D * (t - 1)) - 2 ** -D
      const shift = { zoom: 0, x: 0, y: 0, bearing: 0, pitch: 0 } // 曲がり角を丸める
      for (let k = 1; k < legs.length; k++) {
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

/**
 * 動画の各コマがどこを映しているかを書いた JSON。frames が 1 コマずつで、行も 1 コマずつに分ける。
 * stop は、stops（録画した場所）のうち最後に通り過ぎたものの番号
 */
function describeMovie(stops, path, ease, easing, seconds, fps) {
  const frames = Math.max(1, Math.round(seconds * fps)), url = position => location.origin + location.pathname + toHash(position)
  const lines = []
  for (let k = 0; k <= frames; k++) {
    const u = path.length * ease(k / frames), camera = path.at(u)
    lines.push({
      frame: k, time: Number((k / fps).toFixed(6)), stop: path.stops.findLastIndex(passed => passed <= u),
      zoom: Number(camera.zoom.toFixed(4)), ...toComplex(camera),
      bearing: Number(camera.bearing.toFixed(2)), pitch: Number(camera.pitch.toFixed(2)), url: url(camera),
    })
  }
  return `${JSON.stringify({ fps, easing, stops: stops.map(url), frames: [] }).slice(0, -2)}\n${lines.map(line => JSON.stringify(line)).join(',\n')}\n]}\n`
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
  document.querySelector('.palette button').disabled = !!recording // 動画の途中で色が変わらないように
  juliaButton.disabled = !!recording // マンデルブロ集合とジュリア集合も行き来しない
  useJulia(julia) // 十字を出していたら消す
  if (hashes?.length > 1) openMovie(hashes.map(hash => load(hash)))
}

// ---- 書き出し ----
const FADE = 0.5 // タイルの段の変わり目の前後で、両方の段を重ねて入れ替えるズームの幅。0.5 なら、いつも前後の段を混ぜる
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
    if (!fineLevels.has(z)) addSource(`fine${z}`, { ...full(z), tileSize: 176 }) // 256 より小さくして、境目より FADE だけ早くこの段を使わせる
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
  // 傾いていなければ、下書きは細かいタイルの下に隠れて見えないので、計算させない。傾いていると、遠くは下書きで描く
  map.setLayoutProperty('draft', 'visibility', camera.pitch ? 'visible' : 'none')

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
async function renderMovie(cameraAt, seconds, fps, onProgress, signal) {
  const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, Quality, getFirstEncodableVideoCodec } =
    await import('./vendor/mediabunny-1.65.2/mediabunny.min.mjs')
  const container = map.getContainer(), { clientWidth, clientHeight } = container
  // 2 だと、縮小したタイルの画像が切り替わるズームと、タイルの段が替わるズームが重なり、絵が急に細かくなる
  const ratio = Math.max(2.5, devicePixelRatio)
  const scale = Math.min(ratio, 1920 / Math.max(clientWidth, clientHeight))
  const [width, height] = [clientWidth, clientHeight].map(v => 2 * Math.round(v * scale / 2))
  const quality = new Quality({ bitrate: width * height * fps * 0.25 })
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height, quality, frameRate: fps })
  if (!codec) throw new Error('This browser cannot encode video.')
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() })
  const source = new CanvasSource(cover, { codec, quality, keyFrameInterval: 5 })
  output.addVideoTrack(source, { frameRate: fps })

  const awake = await navigator.wakeLock?.request('screen').catch(() => null) // スマホの画面が消えると止まってしまう
  rendering = true
  showAxes() // 座標軸は動画に入れない
  try {
    await output.start()
    // 途中でウィンドウの大きさが変わっても、地図は今の大きさのままにする。変わると、絵が動画の縦横比に合わなくなる
    container.style.width = `${clientWidth}px`
    container.style.height = `${clientHeight}px`
    cover.width = width
    cover.height = height
    cover.hidden = false // 出来上がったコマを見せておく
    const context = cover.getContext('2d')
    context.imageSmoothingQuality = 'high'
    hideFull()
    map.isMoving = () => true // 止まっていると、MapLibre が絵を画素の格子に吸い付かせるので、ゆっくりした動きがガタつく
    map.setPixelRatio(ratio)
    rise = 0
    const frames = Math.max(1, Math.round(seconds * fps))
    for (let k = 0; k <= frames; k++) {
      await drawFrame(cameraAt(k / frames), context, signal)
      await source.add(k / fps, 1 / fps)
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
    container.style.width = container.style.height = ''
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
  const { clientWidth, clientHeight } = map.getContainer(), path = createPath(stops, Math.max(clientWidth, clientHeight))
  const [ball, progress, left, screen, video, canvas, link, frames, message] =
    ['.ball', 'progress', '.rendering output', '.screen', 'video', '.screen canvas', 'a', '.frames', '.message'].map(s => dialog.querySelector(s))
  let abort // 書き出しを途中でやめるためのもの。書き出すたびに作る

  const curve = f => Array.from({ length: 49 }, (_, k) => `${4 + k / 3},${(19 - 14 * f(k / 48)).toFixed(2)}`).join(' ')
  const at = u => 6 + 88 * u / path.length // プレビューの左端からの位置（%）
  form.querySelector('.easings').innerHTML = Object.entries(easings).map(([name, f]) =>
    `<label title="${name}"><input type="radio" name="easing" value="${name}" aria-label="${name}"><svg viewBox="0 0 24 24"><polyline points="${curve(f)}"/></svg></label>`).join('')
  form.querySelector('.marks').innerHTML = path.marks.map(u => `<i style="left:${at(u)}%"></i>`).join('')
  form.easing.value = 'Linear'
  // 速さは 2 倍刻みで選ぶ。値 s のとき、1 秒に道のりを 2 ** s だけ進む。選択肢には、出来上がる動画の長さを書く
  form.querySelector('.speeds').innerHTML = [-0.4, 0.6, 1.6, 2.6].map(s =>
    `<label><input type="radio" name="speed" value="${s}">${(path.length / 2 ** s).toFixed(1)} s</label>`).join('')
  form.speed.value = 0.6
  const render = form.querySelector('[value=render]')
  render.textContent = 'Render'
  render.disabled = false

  let ease, seconds, fps, started
  form.oninput = () => {
    ease = easings[form.easing.value]
    seconds = path.length / 2 ** form.speed.value
    fps = Number(form.fps.value)
    started = performance.now()
  }
  form.oninput()

  // 書き出したあとで設定を変えたら、出来上がっている動画を、その設定ならこう見えるという速さとコマ数で流す。
  // 道のりの同じ場所が映るように動画の時刻を選ぶので、コマは元の動画のものしかなく、粗い
  let made, shown // 書き出したときの設定と、最後に映したコマの番号
  const inverse = (f, value) => { // f(t) = value になる t。緩急はどれも増えていくので、挟み込んで探す
    let low = 0, high = 1
    for (let k = 0; k < 24; k++) f((low + high) / 2) < value ? low = (low + high) / 2 : high = (low + high) / 2
    return (low + high) / 2
  }
  const preview = time => {
    const changed = ease !== made.ease || seconds !== made.seconds || fps !== made.fps
    if (screen.classList.contains('previewing') && !changed) {
      video.playbackRate = 1
      video.play().catch(() => {})
    }
    screen.classList.toggle('previewing', changed)
    render.disabled = !changed // 同じ設定で書き出し直しても、同じ動画になる
    video.loop = !changed
    if (!changed) return
    const clock = t => made.seconds * inverse(made.ease, ease(Math.min(1, t))) // 動画のどの時刻を映すか
    if (clock(time) < video.currentTime - 0.3) video.currentTime = clock(time) // 頭に戻ったとき
    const rate = (clock(time + 0.25 / seconds) - video.currentTime) / 0.25 // 0.25 秒先で追いつく速さ
    if (rate < 0.0625) video.pause() // これより遅くは再生できない
    else {
      video.playbackRate = Math.min(16, rate)
      if (video.paused) video.play().catch(() => {})
    }
    const frame = Math.floor(time * seconds * fps)
    if (frame === shown) return
    shown = frame
    canvas.width = video.videoWidth / 2
    canvas.height = video.videoHeight / 2
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
  }

  form.querySelector('.revert').onclick = () => { // 書き出したときの設定に戻す
    form.easing.value = made.easing
    form.speed.value = made.speed
    form.fps.value = made.fps
    form.oninput()
  }

  const animate = now => {
    if (!dialog.open || !['settings', 'result'].includes(dialog.dataset.stage)) return
    const time = Math.min(1, Math.max(0, now - started) / 1000 % (seconds + 0.6) / seconds) // 着いたら少し止まる
    let along = ease(time)
    if (dialog.dataset.stage === 'result') { // 動画があるときは、いま映っている場所に玉を置く。別々に動かすと、少しずつずれる
      preview(time)
      along = made.ease(Math.min(1, video.currentTime / made.seconds))
    }
    ball.style.left = `${at(path.length * along)}%`
    requestAnimationFrame(animate)
  }

  form.onsubmit = async event => {
    if (event.submitter.value !== 'render') return
    event.preventDefault()
    dialog.dataset.stage = 'rendering'
    abort = new AbortController()
    progress.removeAttribute('value')
    left.value = 'Rendering…'
    const began = performance.now()
    let least = Infinity // 数字が戻らないよう、これまでの最小を下回ったときだけ書き換える
    const onProgress = value => {
      progress.value = value
      // ここまでの速さで残りも進むとみなす。重い場所が後ろにあると、そこを抜けるまで数字が止まる
      const s = Math.ceil((performance.now() - began) * (1 - value) / value / 1000)
      if (s >= least) return
      least = s
      const parts = [[Math.floor(s / 3600), 'h'], [Math.floor(s / 60) % 60, 'm'], [s % 60, 's']]
      left.value = `${parts.slice(parts.findIndex(([n], i) => n || i === 2)).map(part => part.join('')).join(' ')} remaining`
    }
    try {
      const movie = await renderMovie(time => path.at(path.length * ease(time)), seconds, fps, onProgress, abort.signal)
      discard()
      made = { ease, seconds, fps, easing: form.easing.value, speed: form.speed.value }
      link.href = video.src = URL.createObjectURL(movie)
      const name = `mandelbrot-z${stops[0].zoom.toFixed(2)}-z${stops.at(-1).zoom.toFixed(2)}`
      link.download = `${name}.mp4`
      frames.href = URL.createObjectURL(new Blob([describeMovie(stops, path, ease, made.easing, seconds, fps)], { type: 'application/json' }))
      frames.download = `${name}.json`
      dialog.dataset.stage = 'result'
      render.textContent = 'Rerender'
      started = performance.now()
      requestAnimationFrame(animate)
    }
    catch (error) {
      if (!dialog.open) return
      if (abort.signal.aborted) { // Cancel したら、書き出す前の画面に戻る。前の動画があれば、それも残っている
        dialog.dataset.stage = made ? 'result' : 'settings'
        started = performance.now()
        requestAnimationFrame(animate)
        return
      }
      message.textContent = error.message
      dialog.dataset.stage = 'error'
    }
  }
  const discard = () => {
    URL.revokeObjectURL(video.src)
    URL.revokeObjectURL(frames.href)
    video.removeAttribute('src')
    video.loop = true
    screen.classList.remove('previewing')
  }
  dialog.querySelector('.rendering').onsubmit = event => {
    event.preventDefault()
    abort.abort()
  }
  dialog.onclose = () => {
    abort?.abort()
    discard()
  }
  dialog.dataset.stage = 'settings'
  dialog.showModal()
  requestAnimationFrame(animate)
}
