// 构建后给 dist/manifest.json 注入 MAIN world 网络钩子 content script。
// 原因：CRXJS 会把 content_scripts.js 当模块入口打包，MAIN world 下走 bundled loader 会因
// 页面没有 chrome.runtime 而失败；原版 1.18.17 的做法是把纯脚本直接声明在 MAIN world。
// 这里保留 public/xenv-net-hook.js 为纯脚本（构建时原样复制到 dist 根目录），再补进 manifest。
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const p = resolve(process.cwd(), 'dist/manifest.json')
if (!existsSync(p)) {
  console.error('[patch-manifest] dist/manifest.json 不存在，请先构建')
  process.exit(1)
}

const m = JSON.parse(readFileSync(p, 'utf8'))
m.content_scripts = Array.isArray(m.content_scripts) ? m.content_scripts : []

const already = m.content_scripts.some(
  (c) => Array.isArray(c?.js) && c.js.includes('xenv-net-hook.js'),
)
if (!already) {
  m.content_scripts.push({
    matches: ['https://x.com/*', 'https://twitter.com/*'],
    js: ['xenv-net-hook.js'],
    run_at: 'document_start',
    world: 'MAIN',
  })
}

writeFileSync(p, JSON.stringify(m, null, 2))
console.log('[patch-manifest] 已注入 MAIN world 网络钩子 content script')
