// 爆款监测页面样式（注入到 x.com，仅使用 xenv- 前缀，避免与站内样式冲突）
export const VIRAL_CSS = `
/* ---------- 流速徽章 ---------- */
.xenv-badge {
  display: inline-flex; align-items: center; gap: 2px;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  font-size: 11px; font-weight: 700; line-height: 1;
  padding: 2px 7px 2px 5px; margin: 0 5px 0 2px;
  border-radius: 999px; border: 1px solid transparent;
  white-space: nowrap; user-select: none; cursor: default;
  letter-spacing: .01em; font-variant-numeric: tabular-nums;
  transition: transform .12s cubic-bezier(.2,.8,.2,1);
}
.xenv-badge:hover { transform: translateY(-1px) }
.xenv-badge--green { color: #2e9e6b; background: #e9f0ea; border-color: #cfe9da }
.xenv-badge--orange { color: #9a6a10; background: #f8efd9; border-color: #f0ddb8 }
.xenv-badge--red { color: #e5484d; background: #f8e3df; border-color: #f0cbc7 }
.xenv-badge--inline {
  background: none; border: none; padding: 0 2px; font-weight: 600;
}
.xenv-badge__num { font-variant-numeric: tabular-nums }
.xenv-badge__unit { font-weight: 500; opacity: .72; font-size: 10px }

/* ---------- 悬停数据卡 ---------- */
.xenv-tip {
  position: fixed; z-index: 2147483600; display: none;
  min-width: 176px; max-width: 260px;
  padding: 10px 12px; border-radius: 10px;
  background: #0f172a; color: #f4f8fe;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  font-size: 11.5px; line-height: 1.35; white-space: pre;
  box-shadow: 0 6px 18px rgba(15, 23, 42,.28), 0 2px 6px rgba(15, 23, 42,.18);
  pointer-events: none;
}
.xenv-tip b { color: #93c5fd; font-weight: 600 }
.xenv-tip .xenv-tip__head {
  display: block; margin-bottom: 6px; padding-bottom: 6px;
  border-bottom: 1px solid rgba(248, 250, 252,.16);
  color: #f4f8fe; font-weight: 700; font-size: 12px;
}

/* ---------- 流速榜 ---------- */
.xenv-lb {
  position: fixed; z-index: 2147483400;
  width: 322px; max-height: 60vh;
  display: flex; flex-direction: column; overflow: hidden;
  background: #ffffff; border: 1px solid #e3ecf8; border-radius: 16px;
  box-shadow: 0 12px 32px rgba(15, 23, 42,.14), 0 2px 6px rgba(15, 23, 42,.06);
  font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  color: #0f172a; text-align: left;
  transition: box-shadow .18s ease;
  animation: xenv-lb-in .22s cubic-bezier(.2,.8,.2,1) both;
}
@keyframes xenv-lb-in { from { transform: translateY(8px) scale(.98) } to { transform: none } }
.xenv-lb.is-dragging { box-shadow: 0 22px 48px rgba(15, 23, 42,.24), 0 4px 10px rgba(15, 23, 42,.10) }
.xenv-lb[hidden] { display: none !important }
.xenv-lb-head {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 10px 10px 12px;
  background: linear-gradient(180deg, #ffffff, #f7fbff);
  border-bottom: 1px solid #eef4fc;
  cursor: grab; user-select: none; touch-action: none; flex: none;
}
.xenv-lb-head:active { cursor: grabbing }
.xenv-lb.is-dragging .xenv-lb-head { cursor: grabbing }
.xenv-lb-grip { color: #b6c4d6; font-size: 14px; line-height: 1; letter-spacing: -1px }
.xenv-lb-headtext { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px }
.xenv-lb-title { font-size: 13px; font-weight: 800; letter-spacing: -.1px; color: #0f172a; white-space: nowrap }
.xenv-lb-sub {
  font-size: 10px; line-height: 1.2; color: #94a3b8;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.xenv-lb-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 7px 12px; border-top: 1px solid #eef4fc; background: #fbfdff;
  font-size: 10px; color: #94a3b8;
}
.xenv-lb-count { font-weight: 700; color: #64748b }
.xenv-lb-foot-hint { opacity: .8; white-space: nowrap }
.xenv-lb-open-btn {
  width: 100%; margin-top: 10px; height: 28px; border-radius: 8px; cursor: pointer;
  border: 1px solid #4a9bf5; background: transparent; color: #1f6fd0;
  font-size: 12px; font-weight: 600; font-family: inherit;
}
.xenv-lb-open-btn:hover { background: #e8f3ff }
.xenv-lb-head-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; border-radius: 8px; border: none;
  background: transparent; color: #94a3b8; cursor: pointer;
  font-size: 12px; padding: 0; font-family: inherit;
  transition: background .12s ease, color .12s ease;
}
.xenv-lb-head-btn:hover { background: #eef5fe; color: #1f6fd0 }
.xenv-lb-hot-btn {
  display: inline-flex; align-items: center; gap: 3px; height: 24px;
  padding: 0 9px; border-radius: 999px; border: 1px solid #dce8f7;
  background: #ffffff; color: #475569; cursor: pointer;
  font-size: 10.5px; font-weight: 700; font-family: inherit; white-space: nowrap;
  transition: background .12s ease, color .12s ease, border-color .12s ease;
}
.xenv-lb-hot-btn:hover { background: #eef5fe; color: #1f6fd0 }
.xenv-lb-hot-btn.is-on { background: #4a9bf5; border-color: #4a9bf5; color: #fff }
.xenv-lb-list { list-style: none; margin: 0; padding: 6px; overflow-y: auto; flex: 1; min-height: 0 }
.xenv-lb-list::-webkit-scrollbar { width: 6px }
.xenv-lb-list::-webkit-scrollbar-thumb { background: #dce8f7; border-radius: 3px }
.xenv-lb-empty { padding: 26px 16px 22px; text-align: center }
.xenv-lb-empty__icon { font-size: 26px; line-height: 1; margin-bottom: 8px }
.xenv-lb-empty__title { font-size: 12.5px; font-weight: 700; color: #334155 }
.xenv-lb-empty__hint { font-size: 11px; color: #94a3b8; margin-top: 3px }
.xenv-lb-refresh {
  margin-top: 12px; height: 28px; padding: 0 14px; border-radius: 999px;
  border: 1px solid #4a9bf5; background: #fff; color: #1f6fd0;
  font-size: 12px; font-weight: 700; font-family: inherit; cursor: pointer;
}
.xenv-lb-refresh:hover { background: #e8f3ff }
.xenv-lb-item {
  display: flex; align-items: flex-start; gap: 9px;
  padding: 9px 10px; cursor: pointer; border-radius: 10px;
  transition: background .12s ease;
}
.xenv-lb-item:hover { background: #f6faff }
.xenv-lb-item.is-top { background: linear-gradient(90deg, #fff7ea, #ffffff) }
.xenv-lb-item.is-top:hover { background: #fff3dd }
.xenv-lb-item.is-selected { background: #e8f3ff }
.xenv-lb-rank {
  width: 20px; height: 20px; flex: none; margin-top: 1px;
  border-radius: 50%; background: #f1f5fb; color: #64748b;
  font: 700 11px/20px -apple-system, "PingFang SC", system-ui, sans-serif;
  text-align: center; font-variant-numeric: tabular-nums;
}
.xenv-lb-item.is-top .xenv-lb-rank { background: #fde7c4; color: #b0640f }
.xenv-lb-icon { flex: none; font-size: 12px; line-height: 1.5 }
.xenv-lb-main { flex: 1; min-width: 0 }
.xenv-lb-preview-row { display: flex; align-items: flex-start; gap: 5px }
.xenv-lb-preview {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden; font-size: 12.5px; line-height: 1.45; color: #0f172a;
  word-break: break-word;
}
.xenv-lb-meta {
  display: flex; align-items: center; gap: 8px; margin-top: 4px;
  font-size: 10.5px; color: #94a3b8; font-variant-numeric: tabular-nums;
}
.xenv-lb-vel { font-weight: 800; color: #4a9bf5 }
.xenv-lb-item.tier-red .xenv-lb-vel { color: #e5484d }
.xenv-lb-item.tier-orange .xenv-lb-vel { color: #d98324 }
.xenv-lb-item.tier-green .xenv-lb-vel { color: #2e9e6b }
.xenv-lb-chip { color: #94a3b8 }
.xenv-lb-tier-tag {
  margin-left: auto; font-size: 9.5px; font-weight: 700;
  color: #64748b; background: #f1f5fb; border-radius: 999px; padding: 1px 6px;
}
.xenv-lb-item.tier-red .xenv-lb-tier-tag { color: #c0363a; background: #fbeaea }
.xenv-lb-item.tier-orange .xenv-lb-tier-tag { color: #a8690e; background: #fdf3df }
.xenv-lb-item.tier-green .xenv-lb-tier-tag { color: #2e7d57; background: #e9f0ea }
.xenv-lb-handle { font-size: 10.5px; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px }

/* 榜单设置浮层 */
.xenv-lb-settings {
  position: absolute; right: 8px; top: 46px; z-index: 5;
  width: 224px; background: #ffffff; border: 1px solid #e3ecf8;
  border-radius: 12px; padding: 10px 12px 12px;
  box-shadow: 0 12px 28px rgba(15, 23, 42,.16);
}
.xenv-lb-settings[hidden] { display: none !important }
.xenv-lb-set-title { font-size: 10px; font-weight: 700; letter-spacing: .14em; color: #94a3b8; margin: 10px 0 6px }
.xenv-lb-set-title:first-child { margin-top: 0 }
.xenv-lb-set-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: #0f172a }
.xenv-lb-set-row select { width: 74px; height: 26px; border: 1px solid #dce8f7; border-radius: 6px; background: #fff; color: #0f172a; font-family: inherit; font-size: 12px }
.xenv-lb-set-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 10px }
.xenv-lb-set-col { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #0f172a; cursor: pointer }
.xenv-lb-set-col input { accent-color: #4a9bf5 }
.xenv-lb-set-hint { margin-top: 10px; font-size: 10.5px; color: #94a3b8; line-height: 1.5 }

/* ---------- 原生菜单注入项 ---------- */
.xenv-menu-item {
  display: flex; align-items: center; gap: 12px;
  padding: 13px 16px; cursor: pointer;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  font-size: 15px; line-height: 20px; color: #0f1419; background: transparent;
}
.xenv-menu-item:hover { background: rgba(0,0,0,.03) }
.xenv-menu-item svg { flex: none }

/* ---------- 书签数 ---------- */
.xenv-bm {
  font-size: 11px; font-weight: 600; color: #536471;
  margin-left: 1px; font-variant-numeric: tabular-nums;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", system-ui, sans-serif;
}

/* ---------- 通用隐藏 ---------- */
.xenv-hidden,
.xenv-hot-hidden,
.xenv-ad-hidden,
.xenv-cf-hidden { display: none !important }

/* ---------- 高度拖拽 ---------- */
.xenv-lb-resize {
  position: absolute; right: 4px; bottom: 4px; width: 22px; height: 22px;
  cursor: ns-resize; z-index: 12; opacity: .85; touch-action: none;
  background:
    linear-gradient(135deg, transparent 0 45%, #b9d2ef 45% 55%, transparent 55% 100%),
    linear-gradient(135deg, transparent 0 65%, #b9d2ef 65% 75%, transparent 75% 100%),
    linear-gradient(135deg, transparent 0 82%, #b9d2ef 82% 90%, transparent 90% 100%);
}
.xenv-lb-resize:hover { opacity: 1 }

/* ---------- 语区筛选 ---------- */
.xenv-lb-lang {
  display: flex; gap: 4px; padding: 6px 10px; border-bottom: 1px solid #eaf2fd;
  background: #f8fbff; overflow-x: auto; flex: none;
}
.xenv-lb-lang-btn {
  flex: none; display: inline-flex; align-items: center; gap: 4px;
  border: 1px solid #dce8f7; background: #fff; color: #475569;
  font-size: 11px; font-weight: 600; border-radius: 999px;
  padding: 2px 8px; cursor: pointer; font-family: inherit; white-space: nowrap;
  transition: background .12s ease, border-color .12s ease, color .12s ease;
}
.xenv-lb-lang-btn i { font-style: normal; font-size: 10px; color: #94a3b8 }
.xenv-lb-lang-btn:hover { border-color: #4a9bf5 }
.xenv-lb-lang-btn.is-on { background: #4a9bf5; border-color: #4a9bf5; color: #fff }
.xenv-lb-lang-btn.is-on i { color: rgba(255,255,255,.8) }
.xenv-lb-lang-empty { display: block; padding: 18px 14px !important }

/* ---------- 流速榜入口按钮 ---------- */
.xenv-launcher {
  position: fixed; right: 20px; bottom: 24px; z-index: 2147483300;
  display: inline-flex; align-items: center; gap: 6px; height: 36px;
  padding: 0 14px; border-radius: 999px; border: 1px solid #dce8f7;
  background: #ffffff; color: #1f6fd0; font-size: 12.5px; font-weight: 600;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  cursor: pointer; box-shadow: 0 6px 18px rgba(15, 23, 42, .14);
  transition: transform .12s ease, box-shadow .12s ease, background .12s ease;
}
.xenv-launcher:hover {
  transform: translateY(-1px); background: #e8f3ff;
  box-shadow: 0 10px 24px rgba(15, 23, 42, .18);
}

/* ---------- 提示条 ---------- */
.xenv-toast {
  position: fixed; left: 50%; bottom: 36px; transform: translateX(-50%) translateY(8px);
  z-index: 2147483600; padding: 9px 16px; border-radius: 999px;
  background: #0f172a; color: #f4f8fe; font-size: 12.5px; font-weight: 600;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", system-ui, sans-serif;
  box-shadow: 0 8px 24px rgba(15, 23, 42,.28);
  opacity: 0; pointer-events: none; transition: opacity .18s ease, transform .18s ease;
}
.xenv-toast.is-show { opacity: 1; transform: translateX(-50%) translateY(0) }

/* ---------- 长图阅读 ---------- */
.xenv-liv {
  position: fixed; inset: 0; z-index: 2147483601;
  background: rgba(15, 23, 42,.94); overflow-y: auto;
  display: flex; flex-direction: column; align-items: center;
  padding: 46px 16px 60px; box-sizing: border-box;
}
.xenv-liv img { max-width: min(94vw, 960px); height: auto; display: block; border-radius: 4px }
.xenv-liv-close {
  position: fixed; top: 14px; right: 18px; z-index: 2;
  width: 36px; height: 36px; border-radius: 50%; border: none;
  background: rgba(255,255,255,.14); color: #fff; font-size: 18px; cursor: pointer;
}
.xenv-liv-close:hover { background: rgba(255,255,255,.24) }
.xenv-liv-hint {
  position: fixed; top: 20px; left: 50%; transform: translateX(-50%);
  color: rgba(255,255,255,.62); font-size: 12px; font-family: -apple-system, "PingFang SC", system-ui, sans-serif;
}
`
