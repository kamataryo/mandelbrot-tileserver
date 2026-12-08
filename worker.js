// docs にファイルがない要求はここに来る。場所は URL のパスに入れるので、どのパスにも index.html を返す。
// 共有したリンクのカードを作るクローラーにも返すため、ブラウザの移動に限らない。カードのタイトルと説明は、その場所のものにする
import { describe } from './card.mjs'

export default {
    async fetch(request, env) {
        const page = await env.ASSETS.fetch(new URL('/', request.url)), card = describe(new URL(request.url).pathname)
        if (!card) return page
        const content = value => ({ element: e => e.setAttribute('content', value) })
        return new HTMLRewriter()
            .on('title', { element: e => e.setInnerContent(card.title) })
            .on('meta[property="og:title"]', content(card.title))
            .on('meta[name="description"]', content(card.description))
            .on('meta[property="og:description"]', content(card.description))
            .on('meta[property="og:url"]', content(request.url)) // Facebook は og:url のページのカードを出す
            .transform(page)
    },
}
