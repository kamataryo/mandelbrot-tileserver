// docs にファイルがない要求はここに来る。場所は URL のパスに入れるので、どのパスにも index.html を返す。
// 共有したリンクのカードを作るクローラーにも返すため、ブラウザの移動に限らない
export default {
    fetch: (request, env) => env.ASSETS.fetch(new URL('/', request.url)),
}
