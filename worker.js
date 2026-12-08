// docs にファイルがない要求はここに来る。場所は URL のパスに入れるので、どのパスにも index.html を返す。
// 共有したリンクのカードを作るクローラーにも返すため、ブラウザの移動に限らない。カードのタイトルと説明は、その場所のものにする。
// カードの絵は /og/<場所>.png として、AWS の Lambda（aws/og.mjs）にその場所を描かせる
import { describe } from './card.mjs'

const BUDGET = 4000 // クローラーは画像を数秒しか待たない。間に合わなくても Lambda は描き終えて S3 に置くので、次からは出る

// Lambda に場所の絵を頼む。関数 URL と鍵は wrangler secret の OG_URL と OG_KEY（aws/main.tf）
const draw = (path, env, signal) => fetch(new URL(path.slice(1), env.OG_URL), { headers: { 'x-og-key': env.OG_KEY }, signal })

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url), og = url.pathname.match(/^\/og(\/.*)\.png$/)
        if (og) return cardImage(og[1], url, env)
        const page = await env.ASSETS.fetch(new URL('/', url)), card = describe(url.pathname)
        if (!card) return page
        let image = card.fallback
        if (env.OG_URL) {
            image = `/og${url.pathname}.png`
            ctx.waitUntil(draw(url.pathname, env).then(response => response.body?.cancel(), () => {})) // クローラーはページを取ってから画像を取りに来るので、先に描かせておく
        }
        const content = value => ({ element: e => e.setAttribute('content', value) })
        return new HTMLRewriter()
            .on('title', { element: e => e.setInnerContent(card.title) })
            .on('meta[property="og:title"]', content(card.title))
            .on('meta[name="description"]', content(card.description))
            .on('meta[property="og:description"]', content(card.description))
            .on('meta[property="og:url"]', content(request.url)) // Facebook は og:url のページのカードを出す
            .on('meta[property="og:image"]', content(new URL(image, url).href))
            .on('meta[property="og:image:alt"]', content(card.description))
            .transform(page)
    },
}

// 場所の形をしたパスだけを Lambda に取り次ぐ。予算を超えたか描けなかったら、決まった絵へ送る（次は描き上がっているかもしれないので、覚えさせない）
async function cardImage(path, url, env) {
    const card = describe(path)
    if (!card) return new Response('Not Found', { status: 404 })
    try {
        const response = await draw(path, env, AbortSignal.timeout(BUDGET))
        if (response.ok) return new Response(response.body, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } })
    } catch {}
    return new Response(null, { status: 302, headers: { location: new URL(card.fallback, url).href, 'cache-control': 'no-store' } })
}
