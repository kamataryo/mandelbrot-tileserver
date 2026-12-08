// 色の並び。「rrggbb.位置」をカンマでつなぎ、その間をなめらかにつなぐ。端まで行ったら頭の色に戻る。
// 位置は 0 〜 1 の小数部で、頭の色は 0。省くと等間隔に置く（n 色の k 番めなら k / n）。例: 000000,ffffff
// URL では、名前付きの並びは /c1 のように番号で、それ以外は /c=000000,ffffff のようにそのまま書く。
// タイルの計算と、ページのボタンの絵の両方で使う
const PALETTES = [ // key は、ページのボタンなどの目立たせる色。上に #333 の文字が載る
  { text: '000764,206bcb.16,edffff.42,ffaa00.6425,000200.8575', key: '#4aa3ff' },
  { text: '0a0000,c81e00.3,ffc828.55,ffffe6.7,5a143c.85', key: '#ff5b4a' },
  { text: '440154,3b528b.25,21918c.5,5ec962.75,fde725.9', key: '#b57bff' },
  { text: '000000,ffffff.5', key: '#aaa' },
]

/** [位置, R, G, B] の並び。最後に、位置 1 の頭の色が付く。書き方が違えば null */
function parsePalette(text) {
  if (!/^[0-9a-f]{6}(,[0-9a-f]{6}(\.\d{1,4})?){1,15}$/i.test(text)) return null
  const entries = text.split(',')
  const stops = entries.map((entry, k) => {
    const [hex, position] = entry.split('.')
    return [position ? Number(`0.${position}`) : k / entries.length, ...[0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))]
  })
  if (stops.some((stop, k) => k && stop[0] <= stops[k - 1][0])) return null // 位置は増えていく
  return [...stops, [1, ...stops[0].slice(1)]]
}

/** parsePalette の逆。最後の頭の色の分は、なくてもよい */
function toPaletteText(stops) {
  const hex = rgb => rgb.map(v => v.toString(16).padStart(2, '0')).join('')
  return stops.filter(([t]) => t < 1).map(([t, ...rgb], k) => hex(rgb) + (k ? `.${t.toFixed(4).slice(2).replace(/0+$/, '')}` : '')).join(',')
}

/** 目立たせる色。名前付きの並びは決めた色。それ以外は、いちばん鮮やかな色に、#333 の文字が読めるまで白を混ぜる */
function keyColor(text) {
  const named = PALETTES.find(palette => palette.text === text)
  if (named) return named.key
  const chroma = ([, ...rgb]) => Math.max(...rgb) - Math.min(...rgb)
  const [, ...rgb] = parsePalette(text).reduce((a, b) => chroma(b) > chroma(a) ? b : a)
  const linear = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  for (let white = 0; ; white += 0.05) {
    const mixed = rgb.map(v => Math.round(v + (255 - v) * white))
    if (white >= 1 || 0.2126 * linear(mixed[0]) + 0.7152 * linear(mixed[1]) + 0.0722 * linear(mixed[2]) >= 0.3) return `rgb(${mixed})`
  }
}
