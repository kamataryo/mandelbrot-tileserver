// 場所の URL のパスから、共有したリンクのカードに出すタイトルと説明を作る。パスの書き方は docs/index.html の toPath と同じ
const OFFSET = 20 // これより引いた場所は、既定の場所として開く。集合の全体が画面に収まるズーム
export const MAX_ZOOM = 899, JULIA_MAX_ZOOM = 56 // ページで潜れる深さ。index.html の MAX_TILE_ZOOM - 1 と JULIA_MAX_ZOOM

// 集合の全体が画面に収まるズームからの倍率。1000 倍からは 1.4×10¹⁷ のように書く。index.html の magnification と同じ
function magnification(zoom) {
    const times = 2 ** (zoom - OFFSET)
    if (Math.round(times) < 1000) return String(Math.round(times))
    const [a, e] = times.toExponential(1).split('e+')
    return `${a}×10${[...e].map(d => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]).join('')}`
}

// そのズームより 12 段細かいタイルの番号を、c の実部か虚部にする。桁数は、そのズームで見分けられるくらい。
// 人がだいたいの場所をつかめれば足りるので（正確な場所は URL にある）、小数 6 桁まで
function part(zoom, tile, sign) {
    const level = Math.floor(zoom) + 12, digits = Math.min(6, Math.max(3, Math.ceil((zoom - OFFSET) * Math.log10(2)) + 2))
    return (sign * Number(tile - (1n << BigInt(level - 1))) * 2 ** (22 - level)).toFixed(digits)
}
function complex({ zoom, x, y }) {
    const im = part(zoom, y, -1) // 虚部は上が正
    return `${part(zoom, x, 1)} ${im[0] === '-' ? '-' : '+'} ${im.replace('-', '')}i`
}

/** 場所のズームとタイル番号。julia はジュリア集合の c を選んだ場所。palette は /c のあとの番号か、= と並びそのもの。場所でなければ null */
export function parse(path) {
    const P = String.raw`(\d{1,3}(?:\.\d+)?)\/(\d{1,300})\/(\d{1,300})`
    const match = path.match(new RegExp(String.raw`^\/${P}(?:\/-?\d{1,3}(?:\.\d+)?\/\d{1,2}(?:\.\d+)?)?(?:\/j${P.replaceAll('\\/', ',')})?(?:\/c(\d|=[0-9a-fA-F.,]{1,200}))?$`))
    if (!match || match[1] < OFFSET) return null
    const place = (zoom, x, y) => ({ zoom: Number(zoom), x: BigInt(x), y: BigInt(y) })
    return { ...place(...match.slice(1, 4)), julia: match[4] >= OFFSET ? place(...match.slice(4, 7)) : null, palette: match[7] }
}

export function describe(path) {
    const place = parse(path)
    if (!place) return null
    const times = magnification(Math.min(place.zoom, place.julia ? JULIA_MAX_ZOOM : MAX_ZOOM))
    // fallback は、その場所の絵が間に合わなかったときの決まった絵。ジュリア集合のほうは、どこでも同じ c = -0.8 + 0.156i のもの
    return place.julia
        ? { title: `Julia Map ×${times}`, description: `The Julia set for c = ${complex(place.julia)}, magnified ${times} times.`, fallback: '/ogp-julia.png' }
        : { title: `Mandelbrot Map ×${times}`, description: `The Mandelbrot set around ${complex(place)}, magnified ${times} times.`, fallback: '/ogp.png' }
}
