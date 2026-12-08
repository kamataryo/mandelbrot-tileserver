// 場所の URL のパスから、共有したリンクのカードに出すタイトルと説明を作る。パスの書き方は docs/index.html の toPath と同じ
const OFFSET = 20 // これより引いた場所は、既定の場所として開く

// そのズームより 12 段細かいタイルの番号を、c の実部か虚部にする。桁数は、そのズームで見分けられるくらい（16 桁まで）
function part(zoom, tile, sign) {
    const level = Math.floor(zoom) + 12, digits = Math.min(16, Math.max(3, Math.ceil((zoom - OFFSET) * Math.log10(2)) + 2))
    return (sign * Number(BigInt(tile) - (1n << BigInt(level - 1))) * 2 ** (22 - level)).toFixed(digits)
}
function complex(zoom, x, y) {
    const im = part(zoom, y, -1) // 虚部は上が正
    return `${part(zoom, x, 1)} ${im[0] === '-' ? '-' : '+'} ${im.replace('-', '')}i`
}

// ジュリア集合の場所では、カードの絵もジュリア集合にする。絵はどこでも同じ c = -0.8 + 0.156i のもの
const JULIA_IMAGE = { image: '/ogp-julia.png', alt: 'A Julia set: chains of dark blue spirals ringed with orange on a blue background' }

export function describe(path) {
    const P = String.raw`(\d{1,3}(?:\.\d+)?)\/(\d{1,300})\/(\d{1,300})`
    const match = path.match(new RegExp(String.raw`^\/${P}(?:\/-?\d{1,3}(?:\.\d+)?\/\d{1,2}(?:\.\d+)?)?(?:\/j${P.replaceAll('\\/', ',')})?(?:\/c(?:\d|=[0-9a-fA-F.,]{1,200}))?$`))
    if (!match || match[1] < OFFSET) return null
    const zoom = Math.round(match[1])
    return match[4] >= OFFSET
        ? { title: `Julia Map z${zoom}`, description: `The Julia set for c = ${complex(...match.slice(4, 7))}.`, ...JULIA_IMAGE }
        : { title: `Mandelbrot Map z${zoom}`, description: `The Mandelbrot set around ${complex(...match.slice(1, 4))}.` }
}
