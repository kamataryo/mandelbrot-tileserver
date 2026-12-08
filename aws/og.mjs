// 共有したリンクのカードの絵を描く AWS Lambda（main.tf）。Cloudflare の Worker から関数 URL で呼ぶ。
// 関数 URL のパスは、場所の URL のパスそのもの（card.mjs）。x-og-key ヘッダーに鍵が要る。
// その場所を、ページで幅 1200 の画面に出したときと同じ縮尺で、1200×630 の PNG にする。真上から見た平らな絵で、回転と傾きは描かない。
// 描いた絵は S3 に置き、同じ絵は描き直さない
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import zlib from 'node:zlib'
import { parse } from '../card.mjs'

// ページの Web Worker と同じく、docs のスクリプトを読み込む
globalThis.importScripts = file => vm.runInThisContext(readFileSync(new URL(file, new URL('../docs/', import.meta.url)), 'utf8'))
importScripts('./tile.js')
const { colors, color, PALETTES, parsePalette } = vm.runInThisContext('({ colors, color, PALETTES, parsePalette })')

const WIDTH = 1200, HEIGHT = 630
// 絵を一辺 SIDE の正方形に分け、別々のスレッドで描く。正方形は、4 画素四方のタイルのまわりに、iterations の margin を広げたもの
const SIDE = 320, COLS = Math.ceil(WIDTH / SIDE), ROWS = Math.ceil(HEIGHT / SIDE)
const MAX_ZOOM = 899, JULIA_MAX_ZOOM = 56 // index.html の MAX_TILE_ZOOM - 1 と JULIA_MAX_ZOOM

/** 描く絵を決めるもの。z は 4 画素四方のタイルの段、x と y は真ん中のタイル。場所でなければ null */
export function view(path) {
    const place = parse(path)
    if (!place) return null
    // ponytail: ズームは整数に丸める（絵の大きさが最大 √2 倍ずれる）。真ん中は 4 画素のタイルの真ん中にするので、2 画素までずれる
    const z = Math.round(Math.min(place.zoom, place.julia ? JULIA_MAX_ZOOM : MAX_ZOOM)) + 7
    const shift = BigInt(Math.floor(place.zoom) + 12 - z), m = place.palette
    return {
        z, x: place.x >> shift, y: place.y >> shift, julia: place.julia && complex(place.julia),
        palette: PALETTES[m]?.text ?? (parsePalette(m?.slice(1)) ? m.slice(1).toLowerCase() : PALETTES[0].text), // index.html の load と同じ
    }
}
// ジュリア集合の c。index.html の juliaSuffix と同じ値
function complex({ zoom, x, y }) {
    const level = Math.floor(zoom) + 12, half = 1n << BigInt(level - 1)
    return [Number(x - half) * 2 ** (22 - level), -Number(y - half) * 2 ** (22 - level)]
}

/** PNG の Buffer */
export async function draw({ z, x, y, julia, palette }) {
    const squares = await Promise.all(Array.from({ length: COLS * ROWS }, (_, k) => new Promise((resolve, reject) => {
        const offset = (n, count) => BigInt((2 * n + 1 - count) * SIDE / 8) // 正方形の真ん中の、絵の真ん中からのずれ（タイルの数）
        const worker = new Worker(new URL(import.meta.url), { workerData: { z, x: x + offset(k % COLS, COLS), y: y + offset(k / COLS | 0, ROWS), julia } })
        worker.once('message', values => {
            resolve(values)
            worker.terminate()
        }).once('error', reject)
    })))
    const table = colors(palette), left = (COLS * SIDE - WIDTH) / 2, top = (ROWS * SIDE - HEIGHT) / 2
    const rows = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT) // 各行の頭は filter の種類（0 のまま）
    for (let j = 0; j < HEIGHT; j++) for (let i = 0; i < WIDTH; i++) {
        const X = i + left, Y = j + top, v = color(squares[(Y / SIDE | 0) * COLS + (X / SIDE | 0)][Y % SIDE * SIDE + X % SIDE], table)
        rows.set([v & 255, v >> 8 & 255, v >> 16 & 255], j * (WIDTH * 3 + 1) + 1 + i * 3)
    }
    const header = Buffer.alloc(13)
    header.writeUInt32BE(WIDTH)
    header.writeUInt32BE(HEIGHT, 4)
    header.set([8, 2], 8) // 8 ビットの RGB
    return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]), length = Buffer.alloc(4), crc = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([length, body, crc])
}

let s3
export async function handler({ rawPath, headers }) {
    if (!process.env.KEY || headers['x-og-key'] !== process.env.KEY) return { statusCode: 403 }
    const v = view(rawPath)
    if (!v) return { statusCode: 404 }
    const { S3Client, GetObjectCommand, PutObjectCommand } = await import('@aws-sdk/client-s3') // Lambda の Node に入っている
    s3 ??= new S3Client()
    const Bucket = process.env.BUCKET, Key = `${v.z}/${v.x}/${v.y}${v.julia ? `/j${v.julia}` : ''}/${v.palette}.png`
    let png
    try {
        png = Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket, Key }))).Body.transformToByteArray())
    } catch (error) {
        if (error.name !== 'NoSuchKey') throw error
        // ponytail: 描いている間に同じ場所を頼まれると、もう一度描く。同時実行数の上限（main.tf）がそのぶんの費用を抑える
        png = await draw(v)
        await s3.send(new PutObjectCommand({ Bucket, Key, Body: png, ContentType: 'image/png' }))
    }
    return { statusCode: 200, headers: { 'content-type': 'image/png' }, body: png.toString('base64'), isBase64Encoded: true }
}

// draw が起こしたスレッドでは、正方形を 1 つ描いて返す
if (!isMainThread) {
    const steps = iterations(workerData.z, workerData.x, workerData.y, 4, (SIDE - 4) / 2, workerData.julia)
    let step
    while (!(step = steps.next()).done);
    parentPort.postMessage(step.value, [step.value.buffer])
}
