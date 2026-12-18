import { defineManifest } from '@crxjs/vite-plugin'

export default defineManifest({
  manifest_version: 3,
  name: 'FlowLens',
  version: '0.1.0',
  description: 'AI 评论回复 + 原创帖创作 + X 爆款监测：流速徽章、流速榜、热帖过滤与内容屏蔽',
  permissions: ['storage', 'activeTab', 'scripting', 'sidePanel', 'cookies', 'alarms', 'clipboardRead', 'clipboardWrite', 'debugger'],
  host_permissions: [
    'https://x.com/*', 'https://twitter.com/*',
    // 豆包：长文封面图生成（自动填入提示词并触发生成）
    'https://www.doubao.com/*', 'https://doubao.com/*',
    // 热点采集源：X榜单 + 全网公开热榜/新闻 RSS
    'https://xbangdan.com/*',
    'https://news.google.com/*',
    // Google / Bing / Yahoo 搜索：打开真实页面模拟人工输入
    'https://*.google.com/*',
    'https://*.bing.com/*',
    'https://*.yahoo.com/*',
    'https://api.zhihu.com/*', 'https://www.zhihu.com/*',
    'https://weibo.com/*', 'https://s.weibo.com/*',
    'https://top.baidu.com/*', 'https://www.baidu.com/*',
    'https://api.juejin.cn/*', 'https://juejin.cn/*',
    'https://gateway.36kr.com/*', 'https://36kr.com/*',
    // 海外 AI 服务
    'https://api.openai.com/*', 'https://api.anthropic.com/*', 'https://generativelanguage.googleapis.com/*',
    // 国内 AI 服务
    'https://api.deepseek.com/*',
    'https://api.moonshot.cn/*',
    'https://open.bigmodel.cn/*',
    'https://dashscope.aliyuncs.com/*',
    'https://ark.cn-beijing.volces.com/*',
    'https://api.siliconflow.cn/*',
    'https://qianfan.baidubce.com/*',
    'https://api.hunyuan.cloud.tencent.com/*',
    'https://api.lingyiwanwu.com/*',
    'https://api.stepfun.com/*',
    'https://spark-api-open.xf-yun.com/*',
  ],
  optional_host_permissions: ['https://*/*', 'http://*/*'],
  background: { service_worker: 'src/background/index.ts', type: 'module' },
  content_scripts: [
    {
      matches: ['https://x.com/*', 'https://twitter.com/*'],
      js: ['src/content/index.ts'],
      run_at: 'document_start',
    },
    {
      // 热点采集：只在页面渲染完成后读取已加载内容
      matches: ['https://xbangdan.com/*'],
      js: ['src/content/xbangdan.ts'],
      run_at: 'document_idle',
    },
    {
      // 搜索引擎模拟人工访问（Google / Bing / Yahoo）
      matches: [
        'https://www.google.com/', 'https://www.google.com/search*',
        'https://www.bing.com/', 'https://www.bing.com/search*',
        'https://cn.bing.com/', 'https://cn.bing.com/search*',
        'https://search.yahoo.com/', 'https://search.yahoo.com/search*',
      ],
      js: ['src/content/search.ts'],
      run_at: 'document_idle',
    },
    {
      // 豆包：封面图生成提示词自动填入
      matches: ['https://www.doubao.com/*', 'https://doubao.com/*'],
      js: ['src/content/doubao.ts'],
      run_at: 'document_idle',
    },
  ],
  web_accessible_resources: [{
    matches: ['https://x.com/*', 'https://twitter.com/*'],
    resources: ['xenv-net-hook.js', 'src/options/index.html'],
  }],
  side_panel: { default_path: 'src/sidepanel/index.html' },
  action: {},
  options_page: 'src/options/index.html',
})
