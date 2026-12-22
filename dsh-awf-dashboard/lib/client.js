// dsh-awf-dashboard — 客户端（ModuleLoader chunk）
//
// 挂载：右侧边栏「Agent Workflow」页签。数据来自服务端路由
//   GET  /awf/projects（项目索引）与 /awf/ledger?path=...（账本看板）
//   POST /awf/init（未初始化引导）、POST /awf/task/start（开始任务）
//   GET  /awf/archive?path=...&id=...（归档只读查看）
//   POST /awf/action/agent / POST /awf/backfill/agent（DEV-039 服务端子代理通道：
//     回填/返回待办/删除优先由宿主 agents 服务创建子代理执行，不经主会话；
//     agents 服务不可用由服务端自动降级注入主对话）
//   POST /awf/agent/act（保留：注入主对话降级路由 / 旧客户端兼容，动作白名单不删）
// 纯手写 chunk（无构建步骤）：factory(require) 只 require 宿主提供的外部模块。
//
// 默认锚定（DEV-019）：
//   宿主 sidebar.right.pane.tab 槽位（session 作用域）会向注册组件注入标准 props
//   —— useWorkspaces / useSession / useSessions / sessionId（宿主 slot 目录的
//   standardProps 契约）。组件据此解析「当前会话所属工作区根目录」：
//     1) useWorkspaces 快照 items[].sessionIds 命中 sessionId → item.path（工作区根）
//     2) useSessions.byId[sessionId].cwd（会话工作目录）
//     3) 会话快照 cwd / better-sidebar 通道注入的 scope.cwd
//   再把根目录与 /awf/projects 索引的 path 匹配（精确或最长前缀）自动选中并加载
//   账本。localStorage 中的用户手动选择（dsh-awf-dashboard.project）优先于自动检测。
//   锚定结果（workspaceRoot）随写接口上报：未初始化项目不在全局索引里，靠它放行。
//
// 写接口（安全）：全部走服务端认证围栏 + 路径白名单（绝对路径 ∧（全局索引 ∨
//   workspaceRoot）），服务端零外部命令。删除任务必须弹框二次确认后才调 execute。
//
// UI 约束：纯 h() 手写、无外部依赖、颜色全部使用 DSH 主题变量（--dsw-alias-* 与
//   --dsl-*，白天/暗色自动跟随），不引入构建步骤。
window.__ModuleLoader__.load({
  id: 'dsh-awf-dashboard',
  factory: (require) => {
    'use strict'
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const { createElement: h, useEffect, useState, useCallback, useRef } = React

    // DEV-246：优先用 DSH 官方图标组件（@deepseek-ai/dsh-client-ui-primitives 的
    //   IconChecklistOutlineRegular），让图标跟随宿主主题/替换规则；宿主旧版或未注入
    //   该模块时回退到内联 SVG（AwfIcon 内）。DSH 0.3 的 symbol id 仍是
    //   dsw-icon-checklist-outline-regular（id = dsw-icon-<glyph>-<weight>），并没有删。
    let DSHChecklistIcon = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
      if (primitives && typeof primitives.IconChecklistOutlineRegular === 'function') {
        DSHChecklistIcon = primitives.IconChecklistOutlineRegular
      }
    } catch { /* 旧宿主 / 未注入 primitives → 内联回退 */ }

    // ---- 常量与 DSH 主题令牌 ----------------------------------------------

    // DEV-243：轮询周期与注释对齐（SSE 是主通道，轮询只做断线/兼容兜底）。
    //   原 5000ms 与注释「15s 兜底」不一致，且每个挂载面板都按 5s 打 /awf/ledger。
    const POLL_MS = 15000

    // DEV-244：账本事件 SSE 全局单例（模块级共享）。
    //   旧实现每个面板各开一条 /awf/events；better-sidebar 会 keepMounted 保留每个
    //   会话的面板 → 长时间运行后 SSE 越攒越多，把浏览器单域 6 条 HTTP/1.1 连接占满，
    //   会话打开等请求永久排队（实测：6 条 SSE 时普通 fetch 8s 不返回）。共享后无论
    //   多少面板只有 1 条连接；最后一个订阅者退订时关闭，不常驻。
    let ledgerEventSource = null
    let ledgerEventRefs = 0
    const ledgerEventHandlers = new Set()

    function openLedgerEvents() {
      if (ledgerEventSource) return
      if (typeof EventSource === 'undefined') return
      try {
        const es = new EventSource('/awf/events')
        es.onmessage = (ev) => {
          let msg = null
          try { msg = JSON.parse(ev.data || '{}') } catch { return }
          for (const fn of Array.from(ledgerEventHandlers)) {
            try { fn(msg) } catch { /* 单个订阅者异常不影响其他面板 */ }
          }
        }
        ledgerEventSource = es
      } catch {
        ledgerEventSource = null
      }
    }

    function closeLedgerEvents() {
      if (!ledgerEventSource) return
      try { ledgerEventSource.close() } catch { /* 忽略 */ }
      ledgerEventSource = null
    }

    /** 订阅账本变更事件（共享同一条 SSE）；返回退订函数（可重复调用）。 */
    function subscribeLedgerEvents(handler) {
      if (typeof handler !== 'function') return () => {}
      ledgerEventHandlers.add(handler)
      ledgerEventRefs += 1
      openLedgerEvents()
      let active = true
      return () => {
        if (!active) return
        active = false
        ledgerEventHandlers.delete(handler)
        ledgerEventRefs = Math.max(0, ledgerEventRefs - 1)
        if (ledgerEventRefs === 0) closeLedgerEvents()
      }
    }
    const LS_KEY = 'dsh-awf-dashboard.project'
    // DEV-108：跟随宿主对话框字体大小——读取宿主根元素 font-size 计算缩放系数。
    //   用户在 DSH 设置里调大/调小字体 → 宿主 root font-size 变化 → 本面板字号等比缩放。
    //   基准按宿主默认 14px；F(n) 返回缩放后字号（保留整数）。
    let HOST_FONT_SCALE = 1
    try {
      const rootFont = typeof window !== 'undefined' && window.getComputedStyle
        ? parseFloat(window.getComputedStyle(document.documentElement).fontSize)
        : NaN
      if (Number.isFinite(rootFont) && rootFont > 0) HOST_FONT_SCALE = rootFont / 14
    } catch { /* 宿主未就绪时保持 1 */ }
    // DEV-108：宿主字体变化时同步（MutationObserver 监听 <html> 属性/子树变化，
    //   宿主调对话框字体大小通常改 root font-size 或 class；变化后重读 scale 并触发重渲染）
    const refreshHostFontScale = () => {
      try {
        const rootFont = window.getComputedStyle
          ? parseFloat(window.getComputedStyle(document.documentElement).fontSize)
          : NaN
        if (Number.isFinite(rootFont) && rootFont > 0) HOST_FONT_SCALE = rootFont / 14
      } catch { /* ignore */ }
    }
    const F = (n) => Math.round(n * HOST_FONT_SCALE)
    // DEV-042：自动回填已停用——面板不再在账本刷新后自动派发回填子代理写开发进度
    //      （用户：开发中的任务无需反复填写进度，完成后归档即可）。保留节流变量仅为
    //      兼容旧客户端代码引用，不再有自动调用。
    let autoBackfillThrottle = { project: null, last: 0 }
    const AUTO_BACKFILL_ENABLED = false

    // DSH 主题令牌：宿主 Web 均定义。带回退值（缺令牌时仍可用），白天/暗色自动跟随。
    // DEV-024 扩展：idle=流转中状态（handoff）、bgMask=模态遮罩、radiusSm=小控件圆角、
    // *T=主题自带语义色淡底变体令牌（替代手调 color-mix 配方）、hoverAccent=强调悬停底。
    const C = {
      text: 'var(--dsw-alias-label-primary, #2c3138)',
      sub: 'var(--dsw-alias-label-secondary, #8a919c)',
      faint: 'var(--dsw-alias-label-tertiary, #b3bac4)',
      dim: 'var(--dsw-alias-label-dimmed, #9aa0a6)',
      surface: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.05))',
      raised: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.10))',
      border: 'var(--dsw-alias-border-l1, rgba(127,127,127,0.16))',
      hairline: 'var(--dsw-alias-hairline, rgba(127,127,127,0.10))',
      accent: 'var(--dsw-alias-brand-primary, #4f8ef7)',
      success: 'var(--dsw-alias-state-success-primary, #3ecf8e)',
      warn: 'var(--dsw-alias-state-warn-primary, #e8a33d)',
      error: 'var(--dsw-alias-state-error-primary, #e5484d)',
      business: 'var(--dsw-alias-state-business-primary, #4f8ef7)',
      idle: 'var(--dsw-alias-state-idle-primary, #9aa0a6)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.08))',
      hoverAccent: 'var(--dsw-alias-interactive-bg-hover-accent, color-mix(in srgb, #4f8ef7 16%, transparent))',
      bgMask: 'var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.45))',
      radius: 'var(--dsl-web-radius, 10px)',
      radiusSm: 6,
      businessT: 'var(--dsw-alias-state-business-tertiary, color-mix(in srgb, #4f8ef7 13%, transparent))',
      successT: 'var(--dsw-alias-state-success-tertiary, color-mix(in srgb, #3ecf8e 13%, transparent))',
      warnT: 'var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, #e8a33d 13%, transparent))',
      errorT: 'var(--dsw-alias-state-error-tertiary, color-mix(in srgb, #e5484d 13%, transparent))',
      // 复核（review）类型专属色：DSH 无紫色业务令牌，集中在此、浅底由 tintOf 派生
      typeReview: '#a78bfa',
      mono: 'var(--dsl-terminal-font, ui-monospace, SFMono-Regular, Menlo, monospace)',
    }

    // 类型徽章：dev/debug/docs 中性化（不再占用语义色，状态/优先级独占色系；
    // color 仍保留给步骤条头部类型标签的强调色）。
    const TYPE_STYLE = {
      dev: { label: '开发', color: 'var(--dsw-alias-state-business-primary, #4f8ef7)' },
      debug: { label: '调试', color: 'var(--dsw-alias-state-warn-primary, #e8a33d)' },
      docs: { label: '文档', color: 'var(--dsw-alias-state-success-primary, #3ecf8e)' },
      review: { label: '复核', color: C.typeReview },
    }
    // 状态徽章语义（DEV-024）：active=蓝 / verify=绿 / review=琥珀 / blocked=红 /
    // handoff=中性流转（idle + ring 环形样式，与 review 彻底区分，不再同色）。
    const STATUS_STYLE = {
      active: { label: '进行中', color: 'var(--dsw-alias-state-business-primary, #4f8ef7)' },
      review: { label: '复核中', color: 'var(--dsw-alias-state-warn-primary, #e8a33d)' },
      verify: { label: '验证', color: 'var(--dsw-alias-state-success-primary, #3ecf8e)' },
      blocked: { label: '已暂停', color: 'var(--dsw-alias-state-error-primary, #e5484d)' },
      handoff: { label: '交接', color: C.idle, ring: true },
      archived: { label: '已归档', color: 'var(--dsw-alias-label-tertiary, #b3bac4)' },
    }
    // 优先级（DEV-024）：P0/P1/P2 全部走统一 soft 浅底（仅颜色区分等级，不再实底——
    // 用户反馈实底白字视觉偏大；同尺寸、同内边距、仅色相不同），P3 中性浅底。
    const PRIO_STYLE = {
      P0: { color: 'var(--dsw-alias-state-error-primary, #e5484d)' },
      P1: { color: 'var(--dsw-alias-state-warn-primary, #e8a33d)' },
      P2: { color: 'var(--dsw-alias-state-business-primary, #4f8ef7)' },
      P3: { color: 'var(--dsw-alias-label-tertiary, #b3bac4)' },
    }

    // ---- 工作流步骤条（前端静态定义，纯展示；后端不动） ----------------------
    // 各类型的真实流程步骤（与 agent-workflow/workflows/{dev,debug,docs}.md 对应）
    const WORKFLOW_STEPS = {
      dev: [
        { key: 'claimed', label: '认领' },
        { key: 'plan', label: '方案' },
        { key: 'impl', label: '实现' },
        { key: 'verify', label: '验证' },
        { key: 'review', label: 'Review' },
        { key: 'archived', label: '归档' },
      ],
      debug: [
        { key: 'claimed', label: '认领' },
        { key: 'diagnose', label: '选择诊断方式' },
        { key: 'collect', label: '收集证据' },
        { key: 'hypothesis', label: '验证假设' },
        { key: 'fix', label: '修复与回归' },
        { key: 'archived', label: '归档' },
      ],
      docs: [
        { key: 'claimed', label: '认领' },
        { key: 'outline', label: '大纲与核实' },
        { key: 'write', label: '撰写' },
        { key: 'review', label: '审阅' },
        { key: 'archived', label: '归档' },
      ],
    }

    // 状态 → 阶段 key（按类型；active=认领/主工作阶段、review=Review/审阅、verify=验证等）
    // DEV-033 修正：active 映射到「认领」而非「实现」——开始任务只登记账本，还没认领/
    // 方案/实现；具体执行进度由 agent 在任务块「下一步」推进，阶段条只反映账本状态语义。
    const STATUS_STAGE = {
      active: { dev: 'claimed', debug: 'claimed', docs: 'claimed' },
      verify: { dev: 'verify', debug: 'hypothesis', docs: 'review' },
      review: { dev: 'review', debug: 'fix', docs: 'review' },
      handoff: { dev: 'review', debug: 'fix', docs: 'review' },
      // blocked：无独立阶段，停在 active 对应阶段并标注「暂停」
    }

    /**
     * 由任务字段推断当前所在工作流阶段（纯函数，可单测）。
     * @returns {null | {steps, index, paused}} steps=该类型步骤数组、
     *   index=当前阶段下标（0..len-1）、paused=是否处于暂停（blocked）
     */
    function inferWorkflowStage(t) {
      const type = t && t.type
      const steps = WORKFLOW_STEPS[type]
      if (!steps || !steps.length) return null
      const status = (t && t.status) || 'active'
      const map = STATUS_STAGE[status] || STATUS_STAGE.active
      const key = (map && map[type]) || STATUS_STAGE.active[type]
      const index = steps.findIndex((s) => s.key === key)
      return {
        steps,
        index: index < 0 ? 0 : index,
        paused: status === 'blocked',
        status,
      }
    }

    /**
     * DEV-179：阶段摘要（纯函数，可单测）——供当前任务行内联展示。
     * @returns {null | {steps, index, total, paused, status, current, text}}
     *   text = 「流程 · <当前阶段> · <当前位置>/<总步数>」（blocked 由调用方附加「暂停」标注）
     */
    function stageSummary(t) {
      const info = inferWorkflowStage(t)
      if (!info || !info.steps || !info.steps.length) return null
      const { steps, paused, status } = info
      const total = steps.length
      const index = Math.max(0, Math.min(info.index, total - 1))
      const current = steps[index]
      return {
        steps, index, total, paused, status, current,
        text: '流程 · ' + current.label + ' · ' + (index + 1) + '/' + total,
      }
    }

    /**
     * DEV-216：停滞/逾期徽章派生（纯函数，可单测）——当前任务行的内联小徽章。
     * 数据来自服务端派生只读字段 t.stale / t.overdue（ledger.js deriveTaskAging）；
     * 逾期（≥7 天）优先于停滞（≥3 天）展示；无信号（null/false/缺字段）→ null（不渲染）。
     * @param {object|null} t 当前任务对象
     * @returns {null | {kind: 'stale'|'overdue', label: '停滞'|'逾期'}}
     */
    function agingBadge(t) {
      if (!t || typeof t !== 'object') return null
      if (t.overdue === true) return { kind: 'overdue', label: '逾期' }
      if (t.stale === true) return { kind: 'stale', label: '停滞' }
      return null
    }

    // 交互反馈（DEV-024）：:focus-visible 键盘焦点、:active 按压回弹。
    // 2026-11-02（DEV-026 观察项）：去掉全部 hover 位移/阴影/背景效果——
    // 鼠标移上去卡片上浮/行高亮会让列表布局跳动。保留焦点环（无障碍必需）
    // 与按压反馈（不移动布局）。
    const AWF_HOVER_CSS =
      '.awf-card{transition:border-color .15s ease}' +
      // DEV-043：任务行可点击查看源文件 → hover 背景反馈
      '.awf-row-clickable:hover{background:color-mix(in srgb,var(--dsw-alias-interactive-bg-hover,#00000014) 60%,transparent)!important}' +
      '.awf-row-clickable .awf-source-hint{transition:opacity .15s ease}' +
      '.awf-row-clickable:hover .awf-source-hint{opacity:1!important}' +
      '.awf-card button:disabled,.awf-row button:disabled{opacity:.4!important;cursor:not-allowed!important}' +
      '.awf-card button,.awf-row button{transition:background .15s ease,border-color .15s ease,color .15s ease,transform .08s ease}' +
      '.awf-card button:active:not(:disabled),.awf-row button:active:not(:disabled){transform:translateY(1px)}' +
      '.awf-card :is(button,select,input):focus-visible,.awf-row :is(button,select,input):focus-visible,' +
      '.awf-toggle-btn:focus-visible,.awf-toolbar :is(button,select):focus-visible,' +
      '.awf-empty button:focus-visible{outline:2px solid var(--dsw-alias-interactive-bg-hover-accent,#5b8cff);outline-offset:1px}'

    // 统一基础样式类（DEV-024 收敛零散 inline style 的根源）：
    // 所有组件只挂类名 + 少量主题变量，尺寸/圆角/间距走同一体系，杜绝「裁切/大小不一致」。
    const AWF_UI_CSS =
      // 隐藏列表滚动条外观但保留滚动能力（鼠标滚轮/触控板仍可滚动）
      '.awf-scroll-hidden{scrollbar-width:none;-ms-overflow-style:none}' +
      '.awf-scroll-hidden::-webkit-scrollbar{display:none;width:0;height:0}' +
      // 徽章统一尺寸：所有优先级/状态 Pill 同高同字号，仅用颜色/边框区分等级
      '.awf-pill{display:inline-flex;align-items:center;gap:4px;border-radius:999px;' +
      'font-size:11px;font-weight:600;line-height:16px;padding:1px 8px;white-space:nowrap;box-sizing:border-box}' +
      '.awf-pill .awf-dot{width:5px;height:5px;border-radius:50%;display:inline-block;flex-shrink:0}' +
      // 优先级徽章用等宽数字：P0/P1/P2/P3 物理宽度完全一致（消除「0 比 1 大」的字体宽度差异）
      '.awf-pill[data-prio]{font-variant-numeric:tabular-nums;font-family:var(--dsl-terminal-font,ui-monospace,SFMono-Regular,Menlo,monospace);min-width:26px;text-align:center;justify-content:center}' +
      // DEV-216 停滞/逾期徽章：与 Pill 同档尺寸/行高（16px 固定），纯静态（无动画、
      // 无 hover 位移，不改变任务行行高）；语义色走调用方 inline 主题变量。
      '.awf-aging{display:inline-flex;align-items:center;border-radius:999px;font-size:11px;font-weight:600;' +
      'line-height:16px;padding:1px 7px;white-space:nowrap;box-sizing:border-box;flex-shrink:0}' +
      // 按钮统一 22px 档位
      '.awf-btn{font-size:11px;line-height:16px;padding:3px 12px;border-radius:999px;cursor:pointer;' +
      'font-weight:600;white-space:nowrap;box-sizing:border-box}' +
      '.awf-btn-sm{font-size:11px;line-height:16px;padding:2px 10px;border-radius:999px;cursor:pointer;' +
      'font-weight:600;white-space:nowrap;box-sizing:border-box}' +
      // 进度条统一 4px 轨道（position:relative 供 DEV-037 流光 ::after 定位）
      '.awf-progress{height:4px;border-radius:99px;overflow:hidden;margin-top:3px;position:relative}' +
      '.awf-progress-fill{height:100%;border-radius:99px;transition:width .3s ease}' +
      // DEV-044：轻量行风格——最后一个行去掉底部边框（避免列表末行多余横线）；
      // 紧凑 icon 按钮（项目卡路径复制用，替代带 minWidth 的 tinyBtn）。
      '.awf-row:last-child{border-bottom:none!important}' +
      '.awf-icon-btn{display:inline-flex;align-items:center;justify-content:center;' +
      'width:24px;height:24px;padding:0;font-size:13px;line-height:1;flex-shrink:0;' +
      'border:1.5px solid '+C.border+';border-radius:7px;background:'+C.surface+';color:'+C.sub+';' +
      'cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}' +
      '.awf-icon-btn:hover{background:'+C.hover+';color:'+C.text+';border-color:'+C.sub+'}' +
      '.awf-icon-btn-ok{color:'+C.success+'!important;border-color:color-mix(in srgb,'+C.success+' 70%,transparent)!important}'

    // DEV-037 进行中动画 + 流程质感：纯装饰 CSS，不影响布局，不改变既有类名契约。
    // 动画目标——① 进行中徽章圆点呼吸；② 未完成进度条流光扫过（轨道内 ::after
    // 滑动高光，利用已有 overflow:hidden 裁剪）；③ 弹层遮罩淡入 + 卡片上浮入场。
    // 全部尊重 prefers-reduced-motion。
    // 颜色只用 DSH 主题令牌（白天/暗色自动跟随），依赖现代 Chromium 的 var()+color-mix 支持。
    // DEV-179：阶段渲染不再使用呼吸圆点/流动连线动画（用户反馈观感差），
    // 迷你分段进度为纯静态强调（box-shadow 光圈，不影响布局、无动画）。
    const AWF_MOTION_CSS =
      // 徽章圆点 / 头部当前指示点：呼吸透明度（transform 会破坏居中，只动 opacity）
      '@keyframes awf-blip{0%,100%{opacity:1}50%{opacity:.32}}' +
      '.awf-pill-live .awf-dot{animation:awf-blip 1.6s ease-in-out infinite}' +
      // DEV-041 升级中按钮旋转：引用同文件内其他动画命名风格（awf-* 前缀，跟随主题）
      '@keyframes awf-rot{from{transform:rotate(0)}to{transform:rotate(360deg)}}' +
      '.awf-spin{animation:awf-rot .9s linear infinite!important}' +
      // 未完成进度条流光：白色高光条在轨道内从左滑到右（overflow:hidden 裁剪，不溢出）
      '@keyframes awf-shimmer{0%{transform:translateX(-120%)}100%{transform:translateX(320%)}}' +
      '.awf-progress-live::after{content:"";position:absolute;top:0;bottom:0;left:0;width:38%;' +
      'background:linear-gradient(90deg,transparent,rgba(255,255,255,.5),transparent);' +
      'animation:awf-shimmer 2.6s ease-in-out infinite}' +
      // 弹层入场：遮罩淡入 + 卡片上浮（一次挂载触发，不随状态更新重放）
      '@keyframes awf-fade{from{opacity:0}to{opacity:1}}' +
      '@keyframes awf-pop{from{opacity:0;transform:translateY(10px) scale(.96)}to{opacity:1;transform:translateY(0) scale(1)}}' +
      '.awf-modal-mask{animation:awf-fade .18s ease-out}' +
      '.awf-modal-card{animation:awf-pop .22s cubic-bezier(.18,.8,.28,1)}' +
      // 系统减弱动效：全部装饰动画关闭（静态光圈由 inline boxShadow 兜底，不依赖动画）
      '@media (prefers-reduced-motion:reduce){' +
      '.awf-pill-live .awf-dot,.awf-progress-live::after,' +
      '.awf-modal-mask,.awf-modal-card{animation:none}}'

    // 回退文件改动状态徽标（dry-run 返回 {path, status}）
    const FILE_STATUS_STYLE = {
      modified: { label: '已修改', color: 'var(--dsw-alias-state-warn-primary, #e8a33d)' },
      untracked: { label: '未跟踪', color: 'var(--dsw-alias-brand-primary, #4f8ef7)' },
      added: { label: '新增', color: 'var(--dsw-alias-state-success-primary, #3ecf8e)' },
      deleted: { label: '已删除', color: 'var(--dsw-alias-state-error-primary, #e5484d)' },
      staged: { label: '已暂存', color: 'var(--dsw-alias-state-success-primary, #3ecf8e)' },
      unmodified: { label: '未修改', color: 'var(--dsw-alias-label-tertiary, #b3bac4)' },
    }

    // 无法回退的说明文案（dry-run reason → 用户可读）
    const DELETE_REASON_TEXT = {
      'not-git': '该项目不是 git 仓库，无法回退未提交修改。',
      'no-scope': '任务块未记录修改范围，无法确定需要回退的文件。',
      'clean': '修改范围内没有未提交的修改，无需回退。',
    }

    const D = (v, fb) => (v === undefined || v === null ? fb : v)

    // ---- 工具 -------------------------------------------------------------

    const row = (extra) => Object.assign({ display: 'flex', alignItems: 'center', gap: 6 }, extra || {})
    const muted = (extra) => Object.assign({ color: C.dim, fontSize: F(12), lineHeight: 1.5 }, extra || {})

    const cardStyle = {
      border: '1px solid ' + C.border,
      borderRadius: C.radius,
      padding: '12px 14px 11px',
      background: C.surface,
      marginBottom: 8,
    }

    const buttonStyle = (primary) => ({
      fontSize: F(11), padding: '3px 12px', borderRadius: 999, cursor: 'pointer',
      border: '1px solid ' + (primary ? 'color-mix(in srgb, ' + C.accent + ' 55%, transparent)' : C.border),
      background: primary ? 'color-mix(in srgb, ' + C.accent + ' 14%, transparent)' : C.surface,
      color: primary ? C.accent : C.sub,
      fontWeight: 600, lineHeight: '16px', whiteSpace: 'nowrap',
      transition: 'background .15s ease, border-color .15s ease',
    })

    /** 危险实心按钮：删除并回退修改（destroy 语义）。 */
    const dangerSolid = {
      fontSize: F(12), padding: '5px 14px', borderRadius: C.radiusSm, cursor: 'pointer',
      border: '1px solid ' + C.error, background: C.error, color: '#fff',
      fontWeight: 700, lineHeight: '18px', whiteSpace: 'nowrap',
      transition: 'opacity .15s ease',
    }

    /** 危险文字按钮：当前任务卡上的「删除」。 */
    const dangerTextStyle = {
      fontSize: F(11), padding: '2px 10px', borderRadius: 999, cursor: 'pointer',
      border: '1px solid color-mix(in srgb, ' + C.error + ' 45%, transparent)',
      background: 'color-mix(in srgb, ' + C.error + ' 8%, transparent)',
      color: C.error, fontWeight: 600, lineHeight: '16px', whiteSpace: 'nowrap',
    }

    /** 表单输入（含 select）：主题令牌 + 紧凑尺寸。 */
    const inputStyle = {
      fontSize: F(12), padding: '3px 8px', borderRadius: C.radiusSm,
      background: C.surface, color: C.text,
      border: '1px solid ' + C.border, outline: 'none',
    }

    /** 卡片内小型文字操作按钮（编辑 / 暂停 / 继续）。DEV-024：统一 11px/22px 档位。
     * 暂停/开始按钮固定最小宽度 + busy 文字用同宽占位，避免「暂停」→「暂停中…」
     * 文字变长导致按钮变宽、卡片底部行 layout 跳动（用户反馈「背景文字跳动」）。 */
    const tinyBtn = (busy) => Object.assign(buttonStyle(), {
      fontSize: F(11), padding: '2px 10px', minWidth: 68,
      opacity: busy ? 0.4 : 1, cursor: busy ? 'default' : 'pointer',
    })

    const overlayStyle = {
      position: 'fixed', inset: 0, zIndex: 9999,
      background: C.bgMask,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 20, boxSizing: 'border-box',
    }

    /** 语义色对应的主题淡底变体令牌（替代手调 color-mix 13% 配方；未知色回退 color-mix）。 */
    function tintOf(color) {
      const k = String(color || '')
      const map = {
        'var(--dsw-alias-state-error-primary': C.errorT,
        'var(--dsw-alias-state-warn-primary': C.warnT,
        'var(--dsw-alias-state-success-primary': C.successT,
        'var(--dsw-alias-state-business-primary': C.businessT,
      }
      for (const prefix of Object.keys(map)) {
        if (k.indexOf(prefix) === 0) return map[prefix]
      }
      return 'color-mix(in srgb, ' + color + ' 13%, transparent)'
    }

    /**
     * 语义色胶囊（DEV-024）：variant 四态——
     *   soft=浅底+描边+可选圆点（默认）；solid=实底白字（P0 优先级）；
     *   ring=透明底+描边+圆点（handoff，与 review 区分）；chip=中性类型牌（无彩底）。
     * 尺寸统一走集中类 .awf-pill（同高/同字号/同内边距），仅颜色与边框差异表达等级，
     * 不再出现 P0 实底撑大的尺寸不一致（用户反馈）。
     * live=true（DEV-037）：附加 awf-pill-live 类，进行中状态圆点呼吸闪烁。
     * 类名 awf-pill awf-pill-<variant>（+awf-pill-live）供单测断言。
     */
    function Pill({ color, children, dot, variant, dataPrio, live }) {
      const v = variant === 'solid' || variant === 'ring' || variant === 'chip' ? variant : 'soft'
      const style = {}
      if (v === 'chip') {
        style.color = C.sub
        style.background = 'transparent'
        style.border = '1px solid ' + C.border
      } else if (v === 'solid') {
        style.color = '#fff'
        style.background = color
        style.border = '1px solid ' + color
      } else {
        style.color = color
        style.background = v === 'ring' ? 'transparent' : tintOf(color)
        style.border = v === 'ring'
          ? '1px solid ' + color
          : '1px solid color-mix(in srgb, ' + color + ' 34%, transparent)'
      }
      return h('span', Object.assign(
        { className: 'awf-pill awf-pill-' + v + (live ? ' awf-pill-live' : '') , style },
        dataPrio ? { 'data-prio': dataPrio } : {}),
        dot && v !== 'chip'
          ? h('span', { className: 'awf-dot', style: { background: color } })
          : null,
        children)
    }

    // DEV-037：视为「进行中」的状态——徽章圆点呼吸（blocked/archived 静止，保持暂停/结束语义）
    const LIVE_STATUS = { active: 1, verify: 1, review: 1, handoff: 1 }

    function StatusBadge({ status }) {
      const st = STATUS_STYLE[status] || { label: status || '未设', color: C.faint }
      // DEV-041：纯看板——去掉「进行中」呼吸动画，状态徽章一律静态（dot 保留语义色）
      return h(Pill, { color: st.color, variant: st.ring ? 'ring' : 'soft', dot: true }, st.label)
    }

    /** 分区图标：三块看板各自语义的 14px 线性图标（内联 SVG，不依赖宿主符号）。 */
    function SectionIcon({ name }) {
      const base = {
        width: F(14), height: F(14), viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': 'true',
        'data-section-icon': name,
      }
      if (name === 'current') {
        // 当前任务：圆形播放键（进行中）
        return h('svg', base,
          h('circle', { cx: 8, cy: 8, r: 6.25 }),
          h('path', { d: 'M6.6 5.4v5.2l4.2-2.6z', fill: 'currentColor', stroke: 'none' }))
      }
      if (name === 'todo') {
        // 待办：空白勾选框 + 清单行
        return h('svg', base,
          h('rect', { x: 2.1, y: 3.2, width: 3.4, height: 3.4, rx: 1 }),
          h('path', { d: 'M8.1 4.9h5.8' }),
          h('rect', { x: 2.1, y: 9.4, width: 3.4, height: 3.4, rx: 1 }),
          h('path', { d: 'M8.1 11.1h5.8' }))
      }
      // 最近完成：对勾圆环（已完成）
      return h('svg', base,
        h('circle', { cx: 8, cy: 8, r: 6.25 }),
        h('path', { d: 'M5.3 8.2l1.9 1.9 3.6-3.8' }))
    }

    // 分区语义色：当前任务=品牌蓝（进行中）/ 待办=琥珀（待处理）/ 最近完成=成功绿（已结束）
    const SECTION_TONE = {
      current: { color: C.accent, tint: C.businessT },
      todo: { color: C.warn, tint: C.warnT },
      done: { color: C.success, tint: C.successT },
    }

    /** 分区标题：语义色图标牌 + 标签 + 可选计数（色调/字形按分区区分；间距与字号沿用 12px 档）。 */
    function SectionTitle({ label, count, section }) {
      const tone = SECTION_TONE[section] || SECTION_TONE.current
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, margin: '16px 0 10px' } },
        h('span', {
          style: {
            width: 22, height: 22, borderRadius: 6, flexShrink: 0, boxSizing: 'border-box',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            color: tone.color, background: tone.tint,
            border: '1px solid color-mix(in srgb, ' + tone.color + ' 22%, transparent)',
          },
        }, h(SectionIcon, { name: section })),
        h('span', { style: { fontSize: F(12), fontWeight: 700, letterSpacing: '.02em', color: C.text } }, label),
        count != null
          ? h('span', { style: { fontSize: F(11), color: tone.color, background: tone.tint, padding: '0 6px', borderRadius: 999, lineHeight: '16px', fontWeight: 600 } }, String(count))
          : null)
    }

    /** 模态弹层外壳：遮罩 + 居中卡片 + 标题栏 + 关闭按钮。DEV-037：awf-modal-mask/card 入场动画。 */
    function ModalShell({ title, onClose, children, width, height }) {
      // DEV-108：弹框右下角拖拽调整大小（JS 实现；纯 CSS resize 对 auto 高度无效）
      const [customSize, setCustomSize] = useState(null) // {w, h} | null
      // DEV-111：弹框位置（默认居中；拖标题栏移动）
      const [pos, setPos] = useState(null) // {x, y}（card 左上角）| null=居中
      const cardRef = useRef(null)
      // DEV-110：拖拽结束后 300ms 内的 click 视为拖拽残留，不关闭弹框
      const lastResizeRef = useRef(0)
      // DEV-111：按当前视口把任意目标坐标居中（读 card 尺寸）
      const centerBySize = (w, h) => ({
        x: Math.max(8, Math.round((window.innerWidth - w) / 2)),
        y: Math.max(8, Math.round((window.innerHeight - h) / 2)),
      })
      // DEV-111：标题栏拖动移动弹框
      const onMoveStart = (e) => {
        if (e.button !== 0 || (e.target && e.target.tagName === 'BUTTON')) return
        e.preventDefault()
        e.stopPropagation()
        const card = cardRef.current
        if (!card) return
        const w = card.offsetWidth, h = card.offsetHeight
        const base = pos || centerBySize(w, h)
        const startX = e.clientX, startY = e.clientY
        const move = (ev) => {
          setPos({
            x: Math.max(-w + 80, Math.min(window.innerWidth - 40, base.x + ev.clientX - startX)),
            y: Math.max(0, Math.min(window.innerHeight - 40, base.y + ev.clientY - startY)),
          })
        }
        const up = () => {
          lastResizeRef.current = Date.now()
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }
      // DEV-108/110：拖拽调整弹框大小——dir: 'right'(改宽) | 'bottom'(改高) | 'se'(宽+高)
      // DEV-110/112：拖拽调整弹框大小——dir 8 方向（四边+四角）
      //   right/bottom/se：只改尺寸；left/top/nw/ne/sw：同时改位置（对面边固定）
      const onResizeStart = (e, dir) => {
        e.preventDefault()
        e.stopPropagation()
        const card = e.currentTarget.parentElement
        if (!card) return
        const startX = e.clientX, startY = e.clientY
        const startW = card.offsetWidth, startH = card.offsetHeight
        const basePos = pos || centerBySize(startW, startH) // 当前左/上
        const move = (ev) => {
          const dx = ev.clientX - startX, dy = ev.clientY - startY
          let w = startW, h = startH, x = basePos.x, y = basePos.y
          if (dir === 'right' || dir === 'se' || dir === 'ne') w = Math.max(320, startW + dx)
          if (dir === 'bottom' || dir === 'se' || dir === 'sw') h = Math.max(180, startH + dy)
          if (dir === 'left' || dir === 'nw' || dir === 'sw') { // 左边缘：右缘固定
            const nw = Math.max(320, startW - dx)
            w = nw; x = basePos.x + (startW - nw)
          }
          if (dir === 'top' || dir === 'nw' || dir === 'ne') { // 上边缘：下缘固定
            const nh = Math.max(180, startH - dy)
            h = nh; y = basePos.y + (startH - nh)
          }
          setCustomSize({ w, h })
          if (x !== basePos.x || y !== basePos.y) setPos({ x, y })
        }
        const up = () => {
          lastResizeRef.current = Date.now()
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }
      // DEV-043：ESC 关闭弹框（源文件/删除确认/归档查看等全部弹框统一生效）
      useEffect(() => {
        if (typeof onClose !== 'function') return undefined
        const onKey = (e) => {
          if (e.key === 'Escape' || e.key === 'Esc') onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])
      return h('div', {
        className: 'awf-modal-mask',
        style: { position: 'fixed', inset: 0, zIndex: 9999, background: C.bgMask },
        // DEV-110：仅 ✕ 或 ESC 关闭；点击遮罩不关闭（避免拖拽调大小后松手误关弹框）
      },
        h('div', {
          className: 'awf-modal-card',
          ref: cardRef,
          style: {
            // DEV-111：absolute 定位（默认居中，拖动标题栏移动）；高度 auto（children 内 minHeight 兜底）
            width: customSize ? customSize.w : (width || 720),
            // 默认高度：传入 height 则固定（如源文件弹框预览/编辑两态一致）；否则内容撑起（小弹框）
            height: customSize ? customSize.h : height,
            maxWidth: 'calc(100vw - 40px)', maxHeight: '88vh',
            minWidth: 320, minHeight: 180,
            // DEV-111：absolute 定位（默认居中，拖动标题栏移动）
            position: 'absolute',
            left: pos ? pos.x : '50%',
            top: pos ? pos.y : '50%',
            // 居中偏移用独立 translate 属性（不占用 transform，避免被入场动画 awf-pop 的 transform 覆盖导致先出现在右下角再跳中）
            translate: pos ? undefined : '-50% -50%',
            display: 'flex', flexDirection: 'column',
            background: 'var(--dsw-alias-bg-layer-3, #ffffff)',
            border: '1px solid ' + C.border, borderRadius: C.radius,
            boxShadow: '0 12px 40px rgba(0,0,0,0.35)', overflow: 'hidden',
          },
        },
          h('div', { // DEV-111：标题栏可拖动移动弹框
            onMouseDown: onMoveStart,
            style: {
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
              padding: '9px 14px', borderBottom: '1px solid ' + C.hairline, flexShrink: 0,
              cursor: 'move', userSelect: 'none',
            },
          },
            h('div', { style: { fontSize: F(13), fontWeight: 800, color: C.text, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
            h('button', {
              onClick: onClose,
              onMouseDown: (e) => e.stopPropagation(), // 不触发标题栏拖动
              style: Object.assign(buttonStyle(), {
                padding: '0 7px', fontSize: F(11), lineHeight: '17px', flexShrink: 0,
                background: 'transparent', borderColor: 'transparent',
              }),
            }, '✕')),
          h('div', {
            style: { padding: '12px 14px', overflowY: 'auto', fontSize: F(12), color: C.text, flex: 1, minHeight: 460, display: 'flex', flexDirection: 'column' },
          }, children),
          // DEV-108/110：拖拽调整弹框大小 —— 右边缘(改宽) / 下边缘(改高) / 右下角(宽高)
          // DEV-110/112：拖拽调整弹框大小 —— 四边 + 四角热区
          h('div', { // 左边缘热区
            onMouseDown: (e) => onResizeStart(e, 'left'),
            title: '拖动调整弹框宽度',
            style: { position: 'absolute', top: 0, left: 0, bottom: 0, width: 8, cursor: 'ew-resize', zIndex: 2 },
          }),
          h('div', { // 右边缘热区
            onMouseDown: (e) => onResizeStart(e, 'right'),
            title: '拖动调整弹框宽度',
            style: { position: 'absolute', top: 0, right: 0, bottom: 0, width: 8, cursor: 'ew-resize', zIndex: 2 },
          }),
          h('div', { // 下边缘热区
            onMouseDown: (e) => onResizeStart(e, 'bottom'),
            title: '拖动调整弹框高度',
            style: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 8, cursor: 'ns-resize', zIndex: 2 },
          }),
          h('div', { // 左上角
            onMouseDown: (e) => onResizeStart(e, 'nw'),
            title: '拖动调整弹框大小',
            style: { position: 'absolute', left: 0, top: 0, width: 14, height: 14, cursor: 'nwse-resize', zIndex: 3 },
          }),
          h('div', { // 右上角
            onMouseDown: (e) => onResizeStart(e, 'ne'),
            title: '拖动调整弹框大小',
            style: { position: 'absolute', right: 0, top: 0, width: 14, height: 14, cursor: 'nesw-resize', zIndex: 3 },
          }),
          h('div', { // 左下角
            onMouseDown: (e) => onResizeStart(e, 'sw'),
            title: '拖动调整弹框大小',
            style: { position: 'absolute', left: 0, bottom: 0, width: 14, height: 14, cursor: 'nesw-resize', zIndex: 3 },
          }),
          h('div', { // 右下角手柄（斜纹三角视觉）
            onMouseDown: (e) => onResizeStart(e, 'se'),
            title: '拖动调整弹框大小',
            style: {
              position: 'absolute', right: 0, bottom: 0, width: 16, height: 16,
              cursor: 'nwse-resize', zIndex: 3,
              background: 'linear-gradient(135deg, transparent 50%, ' + C.border + ' 50%, ' + C.border + ' 58%, transparent 58%)',
            },
          })))
    }

    function fmtTime(iso) {
      if (!iso) return '—'
      const d = new Date(iso)
      const p = (n) => String(n).padStart(2, '0')
      return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
    }

    // ---- 请求封装（fetchImpl 可注入，供测试 mock） --------------------------

    /**
     * 解析 fetch 响应：HTTP 非 2xx 或 {ok:false} 一律抛错。
     * 错误对象带 .code / .status / .message（优先取 body error 字段，回退 HTTP 状态）。
     */
    async function parseResponse(r) {
      let data = null
      try { data = await r.json() } catch { /* 非 JSON 响应 */ }
      if (!r.ok || (data && data.ok === false)) {
        const info = (data && data.error) || {}
        const err = new Error(info.message || info.code || 'HTTP ' + r.status)
        err.code = info.code || ''
        err.status = r.status
        throw err
      }
      return data
    }

    async function getJson(url, fetchImpl) {
      const f = fetchImpl || fetch
      const r = await f(url, { cache: 'no-store' })
      return parseResponse(r)
    }

    async function postJson(url, body, fetchImpl) {
      const f = fetchImpl || fetch
      const r = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        cache: 'no-store',
      })
      return parseResponse(r)
    }

    // DEBUG-002：锁与 React 渲染分离。ref 同步占位，避免同一渲染闭包内重复点击；
    // key 不含 action，使同卡不同动作互斥，但不同项目/类型/任务可并行。
    function taskActionKey(project, task) {
      return JSON.stringify([project || '', task.type || '', task.id || ''])
    }

    function createTaskActionLock(publish) {
      const active = Object.create(null)
      const emit = () => publish && publish(Object.assign({}, active))
      return {
        acquire(project, task, action) {
          const key = taskActionKey(project, task)
          if (active[key]) return null
          const token = { key, action }
          active[key] = token
          emit()
          return token
        },
        release(token) {
          if (!token || active[token.key] !== token) return
          delete active[token.key]
          emit()
        },
        busy(project, task) { return !!active[taskActionKey(project, task)] },
      }
    }

    function readLocalSelection() {
      try { return localStorage.getItem(LS_KEY) || '' } catch { return '' }
    }

    // ---- 默认锚定（纯函数，导出供测试） ------------------------------------

    /**
     * 把「当前会话工作区根路径」匹配到项目索引：
     *   - 精确相等优先；
     *   - 否则取项目路径是根路径之最长前缀者（项目根下的子目录 cwd）；
     *   - 若根路径是容器目录，仅当恰好一个项目挂在其下时才选中（避免歧义）。
     * @param {Array<{path:string}>|null} projects /awf/projects 索引
     * @param {string} root 工作区根路径（cwd / workspace root）
     * @returns {string} 选中的项目 path；无可信匹配返回 ''
     */
    function resolveDefaultProject(projects, root) {
      if (!root || !Array.isArray(projects) || projects.length === 0) return ''
      const r = String(root)
      const list = projects.filter((p) => p && typeof p.path === 'string' && p.path)
      if (list.some((p) => p.path === r)) return r // 精确匹配
      let best = ''
      for (const p of list) {
        const pp = p.path
        if (r.length > pp.length && r.startsWith(pp) && (pp === '/' || r[pp.length] === '/')) {
          if (pp.length > best.length) best = pp // 最长前缀（项目根是 cwd 的祖先）
        }
      }
      if (best) return best
      // cwd 是容器目录：唯一归属时才自动选中
      const under = list.filter((p) => p.path.length > r.length && p.path.startsWith(r) && p.path[r.length] === '/')
      return under.length === 1 ? under[0].path : ''
    }

    /**
     * 从宿主注入的会话/工作区信息解析当前工作区根路径（优先级从高到低）：
     *   1) useWorkspaces 快照：items[].sessionIds 含当前 sessionId 的 workspace.path
     *   2) useSessions 快照：byId[sessionId].cwd
     *   3) 会话快照 cwd（兼容宿主版本差异，含 header.cwd）
     *   4) better-sidebar 通道注入的 scope.cwd
     * @returns {string} 工作区根路径，未知返回 ''
     */
    function resolveAnchorRoot(workspacesSnap, sessionSnap, sessionsSnap, scope, sessionId) {
      if (workspacesSnap && Array.isArray(workspacesSnap.items) && sessionId) {
        const ws = workspacesSnap.items.find(
          (it) => it && Array.isArray(it.sessionIds) && it.sessionIds.indexOf(sessionId) !== -1)
        if (ws && ws.path) return ws.path
      }
      if (sessionsSnap && sessionsSnap.byId && sessionId) {
        const row = sessionsSnap.byId[sessionId]
        if (row && row.cwd) return row.cwd
      }
      if (sessionSnap && sessionSnap.cwd) return sessionSnap.cwd
      if (sessionSnap && sessionSnap.header && sessionSnap.header.cwd) return sessionSnap.header.cwd
      if (scope && scope.cwd) return scope.cwd
      return ''
    }

    /** 读取宿主标准 props（sidebar.right.pane.tab 槽位契约）解析工作区根。 */
    function useAnchorRoot(props) {
      const workspacesSnap = typeof props.useWorkspaces === 'function'
        ? props.useWorkspaces((s) => s || null)
        : null
      const sessionSnap = typeof props.useSession === 'function'
        ? props.useSession((s) => s || null)
        : null
      const sessionsSnap = typeof props.useSessions === 'function'
        ? props.useSessions((s) => s || null)
        : null
      const sessionId = props.sessionId || (props.scope && props.scope.sessionId) || ''
      return resolveAnchorRoot(workspacesSnap, sessionSnap, sessionsSnap, props.scope || null, sessionId)
    }

    // ---- 未初始化判定 / todo 行 / 删除回退视图（纯函数，导出供测试） --------

    /**
     * 判定项目是否未初始化：
     *   - ledger 响应带 uninitialized / doesNotExist 标识（后端契约）；
     *   - 否则缺省回退：/awf/ledger 报错且错误含 project.yaml / 未初始化 字样
     *     （服务端对非项目根目录的 400 bad-request）。
     * @param {object|null} data /awf/ledger 的 ok 响应体
     * @param {object|null} err getJson 抛出的错误
     * @returns {boolean}
     */
    function detectNotInitialized(data, err) {
      if (data) {
        const L = data.ledger
        if (L && (L.uninitialized === true || L.doesNotExist === true)) return true
        if (data.uninitialized === true || data.doesNotExist === true) return true
      }
      if (err) {
        const code = err.code || ''
        const msg = String(err.message || '')
        // DEV-041：needs-upgrade（有 agent-workflow/ 文件夹但项目事实不完整）= 半初始化，也走引导卡（升级整理）
        if (code === 'not-initialized' || code === 'uninitialized' || code === 'needs-upgrade') return true
        if (msg.indexOf('project.yaml') !== -1 || msg.indexOf('未初始化') !== -1) return true
      }
      return false
    }

    /**
     * 收集「未开始任务」可操作列表（todo 表格行）。
     * 优先读 ledger.todoRows（[{type, rows:[{id,prio,desc,date}]}]，后端契约）；
     * 缺省回退读 ledger.todo[i].rows；都没有则返回空数组（渲染时仅保留进度条）。
     * @param {object|null} ledger
     * @returns {Array<{type:string,id:string,prio:string,desc:string,date:string}>}
     */
    function collectTodoRows(ledger) {
      const out = []
      const push = (type, rows) => {
        if (!Array.isArray(rows)) return
        for (const r of rows) {
          if (!r || typeof r.id !== 'string' || !r.id) continue
          out.push({
            type: (type || '') + '',
            id: r.id,
            prio: r.prio || '',
            desc: r.desc || '',
            date: r.date || '',
          })
        }
      }
      if (!ledger) return out
      if (Array.isArray(ledger.todoRows)) {
        for (const item of ledger.todoRows) push(item && item.type, item && item.rows)
        return out
      }
      if (Array.isArray(ledger.todo)) {
        for (const item of ledger.todo) push(item && item.type, item && item.rows)
      }
      return out
    }

    /**
     * 把 dry-run 响应规整为删除确认框视图模型：
     *   {rollbackable:boolean, files:[{path,status}], reason:string}
     * files 只保留有 path 的条目；rollbackable 缺省 = 有文件且服务端未否定。
     * @param {object|null} dryRun /awf/task/delete/dry-run 的 dryRun 字段
     */
    function buildDeleteView(dryRun) {
      const d = dryRun || {}
      const files = (Array.isArray(d.files) ? d.files : [])
        .filter((f) => f && typeof f.path === 'string' && f.path)
        .map((f) => ({ path: f.path, status: String(f.status || 'modified') }))
      const rollbackable = !!(d.rollbackable && files.length > 0)
      let reason = ''
      if (!rollbackable) {
        reason = d.reason || (files.length === 0 ? 'no-scope' : 'unknown')
      }
      return { rollbackable, files, reason }
    }

    /** 无法回退原因 → 用户可读文案。 */
    function deleteReasonText(reason) {
      if (reason && DELETE_REASON_TEXT[reason]) return DELETE_REASON_TEXT[reason]
      return reason
        ? '无法自动回退未提交修改：' + reason + '。'
        : '无法自动回退未提交修改。'
    }

    /** 文件改动状态徽标文案。 */
    function fileStatusLabel(status) {
      const st = FILE_STATUS_STYLE[status]
      return st ? st.label : (status || '已修改')
    }

    /**
     * 删除任务回退流程（前端契约，fetchImpl 可注入）：
     *   1) POST /awf/task/delete/dry-run → {ok, dryRun:{rollbackable, files:[{path,status}], reason}}
     *   2) 把 dryRun 交给 confirm 回调（UI 展示确认框），用户返回
     *      'rollback' | 'ledger-only' | null（取消）
     *   3) 仅当用户确认（非 null）后才 POST /awf/task/delete/execute（mode=用户选择）
     * @param {object} o {path, type, id, workspaceRoot?, confirm, fetchImpl?}
     * @returns {Promise<{cancelled:boolean, dryRun?:object, result?:object}>}
     */
    async function runDeleteFlow(o) {
      const { path, type, id, workspaceRoot, confirm, fetchImpl } = o || {}
      const dryRunResp = await postJson('/awf/task/delete/dry-run',
        { path, type, id, workspaceRoot }, fetchImpl)
      const dryRun = (dryRunResp && dryRunResp.dryRun) || {}
      const choice = typeof confirm === 'function' ? await confirm(dryRun) : null
      if (!choice) return { cancelled: true, dryRun }
      const result = await postJson('/awf/task/delete/execute',
        { path, type, id, mode: choice, workspaceRoot }, fetchImpl)
      return { cancelled: false, dryRun, result }
    }

    // ---- t5：todo / 当前任务 CRUD 纯函数（导出供测试） -----------------------

    /** 任务状态可选值（铁律：只写 active/blocked/review/verify/handoff）。 */
    const STATUS_OPTIONS = ['active', 'blocked', 'review', 'verify', 'handoff']

    /** 服务端错误码 → 用户可读文案（code → 前缀；bad-request/internal 追加服务端明细）。 */
    const ERROR_COPY = {
      'not-found': '未找到目标（可能已被移除，请刷新后重试）。',
      'duplicate': '已存在同 ID 的待办行，请换一个 ID。',
      'invalid-id': '任务 ID 需为 TYPE-xxx 格式（如 DEV-001）。',
      'invalid-prio': '优先级需为 P0–P3。',
      'not-git-repo': '该目录不是 git 仓库，无法查询/回退修改。',
      'nothing-to-revert': '修改范围为空或无未提交改动，没有可回退的文件。',
      'path-not-allowed': '路径不在白名单：必须位于全局项目索引或当前工作区根。',
      'forbidden': '无权限：认证未通过，请先登录。',
      'already-initialized': '该项目已初始化过工作流，无需重复初始化。',
      'bad-request': '请求不合法：',
      'internal': '服务端处理失败：',
    }

    /**
     * 错误 → 友好文案。已知错误码用 ERROR_COPY，未知回退 fallback + message。
     * @param {Error} e getJson/postJson 抛出的错误（带 .code/.message）
     * @param {string} [fallback] 未知错误的前缀
     */
    function apiErrorText(e, fallback) {
      const code = e && e.code
      const msg = String((e && e.message) || '').trim()
      if (code && ERROR_COPY[code]) {
        const base = ERROR_COPY[code]
        if (code === 'bad-request' || code === 'internal') return base + msg
        if (msg) return base + '（' + msg + '）'
        return base
      }
      return (fallback || '操作失败') + '：' + (msg || code || String(e))
    }

    /**
     * 调用 POST /awf/todo（todo CRUD）。
     * body: {path, type, action: add|update|delete, row:{id, 优先级?, 描述?, date?}, workspaceRoot?}
     */
    async function runTodoAction(o) {
      const { path, type, action, row, workspaceRoot, fetchImpl } = o || {}
      return postJson('/awf/todo',
        { path, type, action, row: row || {}, workspaceRoot }, fetchImpl)
    }

    /**
     * 调用 POST /awf/task（当前任务 update/pause/resume）。
     * body: {path, type, id, action, fields?, workspaceRoot?}；update 必须带非空 fields。
     */
    async function runTaskAction(o) {
      const { path, type, id, action, fields, workspaceRoot, fetchImpl } = o || {}
      const body = { path, type, id, action, workspaceRoot }
      if (action === 'update') body.fields = fields || {}
      return postJson('/awf/task', body, fetchImpl)
    }

    /**
     * DEV-039：面板动作 → 服务端子代理通道端点。
     * 回填走 /awf/backfill/agent（专用路由），其余判断型动作走 /awf/action/agent（通用路由）。
     */
    function actionAgentEndpoint(action) {
      return action === 'progress-backfill' ? '/awf/backfill/agent' : '/awf/action/agent'
    }

    /**
     * DEV-039：调服务端子代理通道执行面板动作（回填/返回待办/删除）。
     * 服务端通过宿主 subagents.startActivation 注册可见子代理，继承父预设；
     * delivery=parent 由宿主向父会话回执。缺服务或 live 父代理直接失败，禁止裸会话降级。
     * 响应：{ok, channel:'agent', action, task, agent?,failed?}
     */
    async function runAgentAction(o) {
      const { action, path, type, id, reason, sessionId, workspaceRoot, fetchImpl } = o || {}
      return postJson(actionAgentEndpoint(action), {
        path, type, id, action,
        reason: reason || undefined,
        sessionId: sessionId || undefined,
        workspaceRoot,
      }, fetchImpl)
    }

    /**
     * DEV-039：把动作子代理响应规整为面板通知对象（channel 感知）。
     * channel='agent' → 服务端子代理执行（成功/失败分色）；'inject' → 曾走降级注入（提示不可用）。
     * 无 channel（旧响应）→ 兼容 {id, prompted} 建队通知语义。
     */
    function agentNotice(id, resp) {
      const r = resp || {}
      if (r.channel === 'agent') {
        if (r.failed || !r.agent) {
          return { id, channel: 'agent', prompted: false, error: (r.agent && r.agent.error) || '子代理执行失败', phases: (r.agent && r.agent.phases) || [] }
        }
        return { id, channel: 'agent', prompted: true, text: String(r.agent.text || '').slice(0, 140) || '已执行', phases: r.agent.phases || [] }
      }
      return { id, channel: 'inject', prompted: !!(r.team && r.team.prompted) }
    }

    /**
     * 调用 GET /awf/source（只读 .md 源文件）。
     * 返回 {ok:true, source:{type,file,absPath,content}}；路由未就绪（404）抛错
     * code='not-found'，由调用方映射「源文件接口未就绪」。
     */
    async function fetchSource(o) {
      const { path, type, file, id, fetchImpl } = o || {}
      const q = new URLSearchParams({ path: path || '', type: type || '', file: file || '' })
      if (id) q.set('id', id)
      return getJson('/awf/source?' + q.toString(), fetchImpl)
    }

    /** 复制文本：优先 clipboard API，缺省（测试/非安全上下文）回退无操作并置 copied。 */
    function copyText(text, onDone) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text || '')).then(
          () => onDone && onDone(true),
          () => onDone && onDone(false))
        return
      }
      onDone && onDone(true)
    }

    // ---- 看板组件 ---------------------------------------------------------

    /**
     * 当前任务卡：徽章行 / 标题 / Owner·更新 / 操作按钮（编辑 · 暂停/继续 · 删除）。
     * 编辑时原位展开表单改字段（优先级/状态/Owner/修改范围/描述）。
     * DEV-024：flush=true 时去掉底部 margin（两列网格容器内用 gap 撑间距）。
     */
    // ---- DEV-036/DEV-038：置信度行（仅保留 L3 命令类验证按钮；回填提醒 UI 已按用户要求移除）----
    // DISC-2026-11-02：进度由「每阶段启动代理 → 完成 → 填写」驱动，面板不再显示
    // 「账本过期/可能未回填/让 agent 回填/回填指令已发给主对话」等回填催办 UI。
    function FreshnessRow({ t, verifyBusy, onVerifyCmd, verifyNotice }) {
      const list = Array.isArray(t.checkItems) ? t.checkItems : ((t.checkItems && t.checkItems.items) || [])
      const cmdPending = list.some((i) => i && !i.checked && String((i && i.text) || '').startsWith('[cmd]'))
      const showVerify = cmdPending && (t.status === 'verify' || t.status === 'review')
      if (!showVerify) return null
      const vBusy = !!verifyBusy && verifyBusy.id === t.id
      const vn = verifyNotice && verifyNotice.id === t.id ? verifyNotice : null
      return h('div', {
        className: 'awf-freshness',
        style: {
          marginTop: 4, marginBottom: 6, padding: '7px 9px', borderRadius: C.radiusSm,
          border: '1px solid color-mix(in srgb, ' + C.warn + ' 45%, transparent)',
          background: 'color-mix(in srgb, ' + C.warn + ' 7%, transparent)',
          display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: F(11),
        },
      },
        h('span', { style: row({ gap: 6, alignItems: 'center', flexWrap: 'wrap' }) },
          h('button', {
            onClick: vBusy ? undefined : () => onVerifyCmd(t),
            disabled: vBusy,
            title: '程序运行 [cmd] 命令类验收标准并写入带证据勾选（命令/退出码/时间/摘要，不写判断型内容）',
            style: Object.assign(buttonStyle(true), {
              padding: '2px 9px', fontSize: F(11),
              opacity: vBusy ? 0.4 : 1, cursor: vBusy ? 'default' : 'pointer',
            }),
          }, '⚙ 程序验证命令类标准'),
          vn
            ? h('span', { style: { color: vn.ok ? C.success : C.error } },
                vn.ok ? '✅ ' + vn.message : '⚠️ ' + vn.message)
            : null))
    }

    // DEV-041：面板收敛为纯看板——TaskCard 只读展示（ID/标题/徽章行/更新行），
    // 移除编辑/暂停/删除/放回待办/回填/验证等全部操作交互；状态徽章判断不准，
    // 徽章行只保留账本事实：类型/优先级/Owner。
    // DEV-043：进行中任务可打开源文件（current.md）并编辑。徽章行只保留账本事实。
    // DEV-182：移除行内联「流程阶段」（原 DEV-179）——阶段由 status 静态映射、
    // 非真实流程数据，UI 不再呈现；inferWorkflowStage/stageSummary 纯函数保留导出
    // （供单测或将来接入真实流程数据监控复用）。
    /**
     * 当前任务行（DEV-044 对齐「最近完成」轻量行风格）：无卡片边框、hairline 分隔、
     * 紧凑布局。徽章行只保留账本事实：类型 / 优先级 / Owner；阶段行内联展示当前流程阶段。
     */
    function TaskCard({ t, flush, onOpenSource }) {
      const type = TYPE_STYLE[t.type] || { label: t.type || '任务', color: C.faint }
      const pst = PRIO_STYLE[t.prio] || { color: C.faint }
      const clickable = typeof onOpenSource === 'function'
      // DEV-216：停滞/逾期内联小徽章（纯静态单行；overdue 优先于 stale）
      const aging = agingBadge(t)

      // 徽章行：类型=中性 chip / 优先级=实底或浅底（Owner 进 meta 行，避免重复展示）
      // DEV-043：无图标角标——整行点击直达源文件查看/编辑界面（悬停反馈即可）
      const badgeRow = h('div', { className: 'awf-badge-row', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' } },
        h(Pill, { color: type.color, variant: 'chip' }, type.label),
        t.prio ? h(Pill, { color: pst.color, variant: 'soft', dataPrio: t.prio }, t.prio) : null,
        aging
          ? h('span', {
              className: 'awf-aging awf-aging-' + aging.kind,
              title: aging.kind === 'overdue'
                ? '认领/最近更新距今 ≥ 7 天未推进（逾期）'
                : '最近更新距今 ≥ 3 天未推进（停滞）',
              style: {
                color: aging.kind === 'overdue' ? C.error : C.warn,
                border: '1px solid color-mix(in srgb, ' + (aging.kind === 'overdue' ? C.error : C.warn) + ' 45%, transparent)',
                background: 'color-mix(in srgb, ' + (aging.kind === 'overdue' ? C.error : C.warn) + ' 8%, transparent)',
              },
            }, aging.label)
          : null)

      // 行头：ID（左）+ 徽章行（右），与最近完成行的紧凑间距一致
      const rowHead = h('div', {
        style: {
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
          marginBottom: 3,
        },
      },
        h('span', { style: { fontFamily: C.mono, fontWeight: 700, fontSize: F(11), color: C.text } }, t.id || '?'),
        badgeRow)

      const meta = h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: F(11), color: C.faint, marginTop: 3 } },
        t.owner
          ? h('span', { style: row({ gap: 4 }) },
              h('span', { style: { color: C.dim } }, '👤'), h('span', {}, t.owner))
          : null,
        t.updated ? h('span', { style: row({ gap: 4 }) },
          h('span', { style: { color: C.faint } }, '↻'), h('span', {}, '更新 ' + t.updated)) : null,
        t.mode ? h('span', { style: { color: C.faint } }, t.mode) : null)

      // DEV-182：移除行内联「流程阶段」（原 DEV-179 阶段徽章 + 迷你分段）——
      // 阶段由 status 静态映射、非真实流程数据，用户确认无具体数据监控意义，UI 不再呈现。

      return h('div', {
        className: 'awf-row' + (clickable ? ' awf-row-clickable' : ''),
        title: clickable ? '点击查看/编辑源文件（' + t.id + ' → ' + (t.type || 'dev') + '/current/<ID>.md）' : undefined,
        onClick: clickable ? () => onOpenSource(t.type || 'dev', 'current', t) : undefined,
        style: {
          display: 'flex', flexDirection: 'column', gap: 0,
          padding: '7px 2px', borderBottom: '1px solid ' + C.hairline, fontSize: F(12),
          cursor: clickable ? 'pointer' : 'default',
          borderRadius: 6,
          transition: 'background .15s ease',
        },
      },
        rowHead,
        h('div', { style: { fontSize: F(13), fontWeight: 600, color: C.text, lineHeight: 1.45 } },
          t.title || '（无标题）'),
        meta)
    }

    /** 最近完成行：完成标记 / 日期 / ID / 描述，可点击查看归档（DEV-044：无源文件按钮）。 */
    function RecentRow({ r, onOpen }) {
      const clickable = typeof onOpen === 'function'
      return h('div', {
        className: 'awf-row',
        onClick: clickable ? () => onOpen(r) : undefined,
        title: clickable ? '点击查看归档' : undefined,
        style: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '6px 2px',
          borderBottom: '1px solid ' + C.hairline, fontSize: F(12),
          cursor: clickable ? 'pointer' : 'default',
        },
      },
        h('span', { style: { color: C.success, fontSize: F(11), flexShrink: 0, fontWeight: 700 } }, '✓'),
        h('span', { style: { fontFamily: C.mono, fontSize: F(11), color: C.sub, flexShrink: 0 } }, r.date),
        h('span', { style: { fontFamily: C.mono, fontWeight: 700, fontSize: F(11), color: C.text, flexShrink: 0 } }, r.id),
        h('span', {
          style: {
            // DEV-043：描述文字提亮（dim→sub），最近完成行更易读
            color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis',
            whiteSpace: 'nowrap', flex: 1, minWidth: 0,
          },
        }, r.desc || '—'),
        clickable ? h('span', { style: { color: C.sub, fontSize: F(12), flexShrink: 0 } }, '›') : null)
    }

    /**
     * 待办行（含 CRUD）：开始 / 编辑（原位表单）/ 删除（行内二次确认）。
     * 参数：{row, onStart, starting} 基础；编辑态 {editing, editForm, onEditChange, onEditSave, onEditCancel}；
     *      删除确认态 {deleting, onDeleteConfirm, onDeleteCancel, busy}。
     */
    /**
     * 待办行（DEV-044 对齐「最近完成」轻量行风格）：只读展示 类型/ID/描述/优先级，
     * 无任何操作按钮（含源文件）。
     */
    function TodoRow({ row, onOpen }) {
      const typeStyle = TYPE_STYLE[row.type] || { color: C.faint }
      const clickable = typeof onOpen === 'function'
      return h('div', {
        className: 'awf-row' + (clickable ? ' awf-row-clickable' : ''),
        title: clickable ? '点击查看/编辑源文件（' + row.id + ' → ' + (row.type || 'dev') + '/todo/<ID>.md）' : undefined,
        onClick: clickable ? () => onOpen(row.type || 'dev', 'todo', row) : undefined,
        style: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '6px 2px',
          borderBottom: '1px solid ' + C.hairline, fontSize: F(12),
          cursor: clickable ? 'pointer' : 'default',
          borderRadius: 6,
          transition: 'background .15s ease',
        },
      },
        h(Pill, { color: typeStyle.color, variant: 'chip' }, TYPE_LABEL(row.type)),
        h('span', { style: { fontFamily: C.mono, fontWeight: 700, fontSize: F(11), color: C.text, flexShrink: 0 } }, row.id),
        h('span', {
          style: {
            // DEV-043：待办描述提亮（dim→sub），与最近完成一致更易读
            color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis',
            whiteSpace: 'nowrap', flex: 1, minWidth: 0,
          },
        }, row.desc || '—'),
        row.prio ? h(Pill, { color: (PRIO_STYLE[row.prio] || { color: C.faint }).color, variant: 'soft', dataPrio: row.prio }, row.prio) : null)
    }

    /**
     * 待办类型三态切换器（dev/debug/docs）。todo.md 是表格行格式、无 checkbox，
     * 不再渲染进度条；各类型按 toggle 展示自己的未开始任务行。
     * DEV-024：24px 控件高度，选中态用 hoverAccent 底 + accent 描边（对齐宿主 kit chipActive）。
     * DEV-100：counts = {dev,debug,docs} 各类型未开始任务数（取自 ledger.todoRows 过滤计数），
     * 每个 tab 按钮右侧挂数量徽章（选中态 accent 底、未选中中性底；0 也显示，区块常驻）。
     */
    function TypeToggle({ value, onChange, counts }) {
      const items = [['dev', '开发'], ['debug', '调试'], ['docs', '文档']]
      return h('div', {
        className: 'awf-toggle',
        style: {
          display: 'inline-flex', padding: 2, borderRadius: 8,
          background: 'color-mix(in srgb, ' + C.raised + ' 55%, transparent)',
          border: '1px solid ' + C.hairline, gap: 2,
        },
      },
        items.map(([v, label]) => h('button', {
          key: v,
          className: 'awf-toggle-btn' + (value === v ? ' awf-toggle-btn-active' : ''),
          onClick: () => onChange(v),
          style: {
            fontSize: F(11), padding: '3px 10px', borderRadius: 6, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: 5,
            border: '1px solid ' + (value === v ? 'color-mix(in srgb, ' + C.accent + ' 45%, transparent)' : 'transparent'),
            background: value === v ? C.hoverAccent : 'transparent',
            color: value === v ? C.text : C.sub,
            fontWeight: value === v ? 700 : 500,
          },
        },
          label,
          counts && counts[v] != null
            ? h('span', {
                key: 'count-' + v,
                className: 'awf-toggle-count',
                style: {
                  fontSize: F(10), lineHeight: '15px', fontWeight: 700, minWidth: 16,
                  textAlign: 'center', borderRadius: 999, padding: '0 4px',
                  background: value === v
                    ? 'color-mix(in srgb, ' + C.accent + ' 22%, transparent)'
                    : C.raised,
                  color: value === v ? C.accent : C.sub,
                },
              }, String(counts[v] || 0))
            : null)))
    }

    /**
     * 当前任务块内的验收勾选框进度（仅当后端/账本提供 checkItems 时渲染；无则纯徽章）。
     * DEV-024 修复：服务端契约产出对象形态 {done,total,items:[…]}（src/ledger.js ledgerOf），
     * 同时兼容单测注入的数组形态 —— 此前只按数组消费导致真实面板永不渲染。
     * 容器带 awf-check 类供单测断言。
     * 语义（用户反馈）：active/blocked=实现阶段 →「实现进度」；
     * verify/review/handoff=验收与交接阶段 →「验收进度」。
     */
    function TaskCheckProgress({ items, status }) {
      if (!items) return null
      const list = Array.isArray(items) ? items : (items.items || [])
      if (!list.length) return null
      const done = Array.isArray(items) ? list.filter((i) => i && i.done).length : Math.max(0, Number(items.done) || 0)
      const total = Array.isArray(items) ? list.length : (Number(items.total) > 0 ? Number(items.total) : list.length)
      const pct = total > 0 ? Math.round((done / total) * 100) : 0
      const label = (status === 'verify' || status === 'review' || status === 'handoff') ? '验收进度' : '进度'
      // DEV-037：进行中（active/verify/review/handoff）且未满 100% 时挂流光动画类
      const live = !!(LIVE_STATUS[status]) && pct > 0 && pct < 100
      return h('div', { className: 'awf-check', style: { marginBottom: 6 } },
        h('div', { style: row({ gap: 6, fontSize: F(11), color: C.sub }) },
          h('span', { style: { fontWeight: 600, color: C.text } }, label),
          h('span', {}, String(done) + '/' + String(total) + ' · ' + String(pct) + '%')),
        h('div', {
          className: 'awf-progress' + (live ? ' awf-progress-live' : ''),
          style: {
            background: 'color-mix(in srgb, ' + C.faint + ' 22%, transparent)',
          },
        },
          h('div', {
            className: 'awf-progress-fill',
            style: {
              width: pct + '%',
              background: pct >= 100 ? C.success : C.accent,
            },
          })))
    }

    /**
     * 新增待办行表单（todo CRUD add）。form: {type, id, prio, desc, busy, error}。
     */
    function TodoAddForm({ form, onChange, onSave, onCancel }) {
      const f = form || {}
      const busy = !!f.busy
      return h('div', {
        style: {
          marginTop: 8, padding: '9px 11px', borderRadius: 8,
          border: '1px dashed ' + C.accent,
          background: 'color-mix(in srgb, ' + C.accent + ' 6%, transparent)',
        },
      },
        h('div', { style: { fontSize: F(12), fontWeight: 700, color: C.text, marginBottom: 7 } }, '＋ 新增待办行'),
        h('div', { style: row({ gap: 6, flexWrap: 'wrap' }) },
          h('select', {
            value: f.type || 'dev', disabled: busy,
            onChange: (e) => onChange('type', e.target.value), style: inputStyle,
          }, ['dev', 'debug', 'docs'].map((t) => h('option', { key: t, value: t }, TYPE_LABEL(t)))),
          h('input', {
            value: f.id || '', placeholder: '任务 ID（如 DEV-200）', disabled: busy,
            onChange: (e) => onChange('id', e.target.value),
            style: Object.assign({}, inputStyle, { width: 128 }),
          }),
          h('select', {
            value: f.prio || 'P2', disabled: busy,
            onChange: (e) => onChange('prio', e.target.value), style: inputStyle,
          }, ['P0', 'P1', 'P2', 'P3'].map((p) => h('option', { key: p, value: p }, p)))),
        h('input', {
          value: f.desc || '', placeholder: '描述（可留空，默认与 ID 一致）', disabled: busy,
          onChange: (e) => onChange('desc', e.target.value),
          style: Object.assign({}, inputStyle, { width: '100%', marginTop: 6, boxSizing: 'border-box' }),
        }),
        f.error
          ? h('div', { style: { marginTop: 6, fontSize: F(11), color: C.error, wordBreak: 'break-all' } }, '⚠️ ' + f.error)
          : null,
        h('div', { style: row({ gap: 6, justifyContent: 'flex-end', marginTop: 8 }) },
          h('button', {
            onClick: busy ? undefined : onSave, disabled: busy,
            style: Object.assign(buttonStyle(true), { opacity: busy ? 0.4 : 1, cursor: busy ? 'default' : 'pointer' }),
          }, '保存'),
          h('button', { onClick: onCancel, disabled: busy, style: buttonStyle() }, '取消')))
    }

    /** 轻量 markdown → HTML（安全转义，仅支持源文件常见的语法子集）。
     *  支持：# 标题 / ## 任务块标题 / -·或 1. 列表 / **粗体** / `行内代码` /
     *  ``` 代码块 / | 表格 | / [链接](url) / > 引用 / --- 分隔线。
     *  所有原文先转义，再按行规则组块，避免 XSS。 */
    function mdToHtml(md) {
      const esc = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
      const inline = (s) => esc(s)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code style="background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.10));padding:1px 4px;border-radius:4px;font-size:' + F(13) + 'px">$1</code>')
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--dsw-alias-brand-primary,#4f8ef7)">$1</a>')
      const lines = String(md == null ? '' : md).split('\n')
      const html = []
      let inCode = false
      let codeBuf = []
      let inTable = false
      let tableBuf = []
      const flushTable = () => {
        if (tableBuf.length === 0) return
        const cellText = (r) => r.split('|').filter((_, i, a) => !(i === 0 || i === a.length - 1 || (i === 1 && a.length === 2))).map((c) => c.trim())
        // 第一行=表头（th），第二行=分隔行（|----|）跳过，其余=数据行
        const first = cellText(tableBuf[0])
        const isSep = (r) => /^[\s|:-]+$/.test(r.replace(/\|/g, '')) && r.includes('-')
        const bodyRows = tableBuf.slice(1).filter((r) => !isSep(r)).map((r) => cellText(r))
        const maxCols = Math.max(first.length, ...bodyRows.map((r) => r.length))
        const tdStyle = 'padding:3px 8px;border:1px solid var(--dsw-alias-hairline,rgba(127,127,127,.16));font-size:' + F(13) + 'px;vertical-align:top'
        const head = '<tr>' + first.map((c, i) => '<th style="' + tdStyle + ';font-weight:700;text-align:left;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06))">' + inline(c) + '</th>').join('') + '</tr>'
        // DEBUG-001：全部 td 统一允许换行（word-break + overflow-wrap:anywhere），
        // 去掉 nowrap——此前仅第 3 列可换行，长摘要（无空格长串/路径/commit hash/JSON）
        // 在 table-layout:fixed 下不换行直接绘出单元格边界，横向覆盖完成日期/状态列、
        // 纵向压贴下一行（见 rokid_system_components dev/done.md 看板重叠）
        const rows = bodyRows.map((r) => '<tr>' + Array.from({ length: maxCols }, (_, i) => '<td style="' + tdStyle + ';word-break:break-word;overflow-wrap:anywhere">' + inline(r[i] || '') + '</td>').join('') + '</tr>').join('')
        // 列宽比例：描述（第3列）最宽，其余按内容自适应；按比例归一化保证合计 100%
        // （固定布局下显式分配；6 列时旧值 18+12+52+18+16+16=132% 溢出加剧重叠）
        const colWidths = [18, 12, 52, 18]
        const rawW = Array.from({ length: maxCols }, (_, i) => colWidths[i] != null ? colWidths[i] : 100 / maxCols)
        const sumW = rawW.reduce((a, b) => a + b, 0)
        const colgroup = '<colgroup>' + rawW.map((w) => '<col style="width:' + Math.round((w / sumW) * 1000) / 10 + '%">').join('') + '</colgroup>'
        html.push('<table style="border-collapse:collapse;margin:6px 0;max-width:100%;table-layout:fixed;width:100%">' + colgroup + head + rows + '</table>')
        tableBuf = []
        inTable = false
      }
      for (const raw of lines) {
        const line = raw
        if (inCode) {
          if (/^```/.test(line)) { inCode = false; html.push('<pre style="background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.10));padding:8px 10px;border-radius:6px;overflow:auto;font-size:' + F(13) + 'px;line-height:1.5"><code>' + esc(codeBuf.join('\n')) + '</code></pre>') ; codeBuf = [] }
          else codeBuf.push(line)
          continue
        }
        if (/^```/.test(line)) { flushTable(); inCode = true; codeBuf = []; continue }
        if (/^\|/.test(line)) { if (!inTable) { inTable = true; tableBuf = [] } tableBuf.push(line); continue }
        flushTable()
        if (/^#{1,4}\s/.test(line)) {
          const level = line.match(/^#+/)[0].length
          const text = inline(line.replace(/^#+\s*/, ''))
          html.push(level <= 2
            ? '<div style="font-weight:800;font-size:' + (level === 1 ? F(16) : F(14)) + 'px;color:var(--dsw-alias-label-primary,#2c3138);margin:10px 0 4px">' + text + '</div>'
            : '<div style="font-weight:700;font-size:' + F(13) + 'px;color:var(--dsw-alias-label-secondary,#8a919c);margin:8px 0 3px">' + text + '</div>')
          continue
        }
        if (/^---+\s*$/.test(line)) { html.push('<hr style="border:none;border-top:1px solid var(--dsw-alias-hairline,rgba(127,127,127,.16));margin:8px 0">'); continue }
        if (/^>\s?/.test(line)) { html.push('<blockquote style="margin:6px 0;padding:4px 10px;border-left:3px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16));color:var(--dsw-alias-label-secondary,#8a919c)">' + inline(line.replace(/^>\s?/, '')) + '</blockquote>'); continue }
        if (/^\s*[-*]\s+/.test(line)) { html.push('<div style="padding:1px 0;font-size:' + F(14) + 'px;line-height:1.6">• ' + inline(line.replace(/^\s*[-*]\s+/, '')) + '</div>'); continue }
        if (/^\s*\d+[.)]\s+/.test(line)) { html.push('<div style="padding:1px 0;font-size:' + F(14) + 'px;line-height:1.6">' + inline(line.replace(/^\s*\d+[.)]\s+/, '') ) + '</div>'); continue }
        if (/^\s*$/.test(line)) { continue }
        html.push('<div style="padding:1px 0;font-size:' + F(14) + 'px;line-height:1.6">' + inline(line) + '</div>')
      }
      if (inCode) html.push('<pre style="background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.10));padding:8px 10px;border-radius:6px;overflow:auto;font-size:' + F(13) + 'px;line-height:1.5"><code>' + esc(codeBuf.join('\n')) + '</code></pre>')
      flushTable()
      return html.join('\n')
    }

    /**
     * 源文件查看面板（只读）：README/任务字段编辑态的「打开源文件」目标。
     * 展示本地绝对路径（可复制）+ macOS「在访达显示」提示 + .md 原文（等宽、可滚动）。
     * src: {type, file, busy, data:{absPath,content}, error}
     */
    // DEV-043：源文件面板——查看/编辑一体，信息与样式对齐「归档查看」弹层：
      //   标题带任务 ID、顶部徽章行（类型/优先级/日期）、描述粗体、
      //   「任务块原文（markdown）」小节标题、raised 内容区（编辑态 textarea 保存写回）。
      function SourcePanel({ src, onClose, onCopy, onSave, onEditStart, onEditCancel, onDraftChange }) {
        const s = src || {}
        const data = s.data || null
        const editing = !!s.editing
        const saving = !!s.saving
        // DEV-106：阅读/编辑双模式——viewMode 由 props.editing 推导（编辑态=edit，否则 read），
        // 底部「编辑」按钮进 edit；保存/取消回 read。渲染内容互斥：read=mdToHtml 预览，edit=textarea。
        const viewMode = editing ? 'edit' : 'read'
        // DEV-043：dirty = 草稿与原文不一致（保存按钮默认禁用，修改后激活）
        const dirty = !!data && (s.draft != null ? s.draft !== data.content : false)
        const meta = s.meta || {} // 任务对象（id/prio/title/updated）或归档行（id/prio/desc/date）
        const metaTitle = meta.title || meta.desc || ''
        const metaUpdated = meta.updated || meta.date || ''
        const typeStyle = TYPE_STYLE[s.type] || { color: C.faint }
        const prioStyle = PRIO_STYLE[meta.prio] || { color: C.faint }
        // DEV-106：预览/编辑分段控件（参照目标样式：同一胶囊容器内两个选项，选中项高亮）
        const segBtn = (label, active, onClick) => h('button', {
          onClick: () => onClick && onClick(),
          style: {
            position: 'relative',
            fontSize: F(12), padding: '4px 14px 6px', cursor: 'pointer',
            border: 'none', borderRadius: 6,
            background: 'transparent',
            // DEV-109：选中=文字高亮（accent 色 + 加粗 + 底部指示条），不用实心底
            color: active ? C.accent : C.text,
            fontWeight: active ? 700 : 500,
            transition: 'color .12s ease',
            whiteSpace: 'nowrap',
          },
          // 底部指示条走标准 children 第三参数（勿再传 null 覆盖）
        }, active
          ? [
              label,
              h('span', { key: 'bar', style: { position: 'absolute', left: 8, right: 8, bottom: 1, height: 2, borderRadius: 1, background: C.accent } }),
            ]
          : label)
        return h(ModalShell, {
          title: '源文件 · ' + (meta.id || (s.type || '') + '/' + (s.file || '') + '.md'),
          onClose, width: 800,
          // DEV-113：源文件弹框默认固定高度（预览/编辑两态内容区 flex 才能撑满一致；auto 时 flex 无参照高度）
          height: 800,
        },
          s.busy
            ? h('div', { style: { padding: '16px 0', textAlign: 'center', color: C.dim, fontSize: F(12) } }, '加载中…')
            : s.error
              ? h('div', { style: { padding: '12px', color: C.error, fontSize: F(12), wordBreak: 'break-all' } }, '⚠️ ' + s.error)
              : data
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 } },
                    // 顶部徽章行（对齐归档查看）：类型 / 优先级 / 文件名
                    // （不再显示超长「更新于…」备注，避免挤占；任务信息以内容区为准）
                    h('div', { style: row({ gap: 8, flexWrap: 'wrap' }) },
                      h(Pill, { color: typeStyle.color, variant: 'chip' }, TYPE_LABEL(s.type)),
                      meta.prio ? h(Pill, { color: prioStyle.color, variant: 'soft', dataPrio: meta.prio }, meta.prio) : null,
                      h('span', { style: Object.assign({ fontFamily: C.mono }, muted({})) }, s.file + '.md')),
                    // 任务描述（粗体，对齐归档查看）
                    h('div', { style: { fontSize: F(14), fontWeight: 700, color: C.text, lineHeight: 1.5 } },
                      metaTitle || '（无描述）'),
                    // 小节标题：任务块原文（markdown）+ 右侧拷贝按钮（DEV-109，样式对齐标题路径 awf-icon-btn）
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, margin: '2px 0 6px' } },
                      h('div', { style: { fontSize: F(13), fontWeight: 700, color: C.sub, letterSpacing: '.03em' } },
                        '任务块原文（markdown）' + (editing ? ' · 可编辑' : '')),
                      h('button', {
                        className: 'awf-icon-btn' + (s.copied ? ' awf-icon-btn-ok' : ''),
                        onClick: () => onCopy && onCopy(data && data.content ? data.content : ''),
                        title: '复制任务内容到剪贴板',
                      }, s.copied ? '✓' : '⧉')),
                    // DEV-106：预览/编辑 tab（不铺满；选中项 accent 实心底+白字，未选透明灰字）
                    h('div', {
                      style: { display: 'flex', gap: 6, marginBottom: 2, alignSelf: 'flex-start' },
                    },
                      segBtn('预览', viewMode === 'read', () => { if (editing) onEditCancel && onEditCancel() }),
                      segBtn('编辑', viewMode === 'edit', () => { if (!editing) onEditStart && onEditStart() })),
                    // 内容区（阅读=渲染 / 编辑=textarea，flex 撑满弹框剩余高度，拖拽拉高自动跟随）
                    viewMode === 'read'
                      ? h('div', {
                            style: {
                              margin: 0, padding: '10px 12px', borderRadius: 8, overflow: 'auto',
                              flex: 1, minHeight: 0,
                              background: C.raised, border: '1px solid ' + C.hairline,
                              fontSize: F(14), lineHeight: 1.6, color: C.text, wordBreak: 'break-word',
                            },
                            // 渲染结果以 HTML 注入（mdToHtml 已转义，安全）
                          }, h('span', { dangerouslySetInnerHTML: { __html: mdToHtml(data.content || '') } }))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 } },
                          h('textarea', {
                            value: s.draft != null ? s.draft : data.content,
                            onChange: (e) => onDraftChange && onDraftChange(e.target.value),
                            spellCheck: false,
                            style: {
                              margin: 0, padding: '10px 12px', borderRadius: 8,
                              fontFamily: C.mono, fontSize: F(13), lineHeight: 1.55,
                              color: 'var(--dsw-alias-label-primary, #2c3138)',
                              background: C.raised, border: '1px solid ' + C.hairline,
                              flex: 1, minHeight: 0, overflowY: 'auto',
                              resize: 'vertical', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                            },
                          }),
                          h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' } },
                            s.saveError
                              ? h('span', { style: { fontSize: F(11), color: C.error, marginRight: 'auto' } }, '⚠️ ' + s.saveError)
                              : null,
                            h('button', {
                              onClick: onEditCancel,
                              style: buttonStyle(),
                            }, '取消'),
                            h('button', {
                              onClick: saving ? undefined : () => onSave && onSave(s.draft != null ? s.draft : data.content),
                              disabled: saving || !dirty,
                              title: dirty ? '保存修改到 ' + s.file + '.md' : '未修改',
                              style: Object.assign(buttonStyle({ color: C.accent }), { opacity: saving || !dirty ? 0.5 : 1, cursor: saving || !dirty ? 'default' : 'pointer' }),
                            }, saving ? '保存中…' : '保存'))))
                : h('div', { style: { padding: '12px', color: C.dim, fontSize: F(12) } }, '无内容'))
    }

    /** 删除任务二次确认弹框。state: {task, view, busy, error}；handlers: {onRollback, onLedgerOnly, onCancel}。 */
    function renderDeleteModal(state, handlers) {
      const s = state || {}
      const H = handlers || {}
      const task = s.task || {}
      const view = s.view
      const busy = !!s.busy

      const errorLine = s.error
        ? h('div', { key: 'err', style: { fontSize: F(12), color: C.error, marginTop: 10, wordBreak: 'break-all' } }, '⚠️ ' + s.error)
        : null

      const actionButtons = (withRollback) => h('div', {
        style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14, flexWrap: 'wrap' },
      },
        withRollback
          ? h('button', {
              onClick: busy ? undefined : H.onRollback,
              disabled: busy,
              autoFocus: false,
              style: Object.assign(dangerSolid, { opacity: busy ? 0.6 : 1, cursor: busy ? 'default' : 'pointer' }),
            }, '删除并回退修改')
          : null,
        h('button', {
          onClick: busy ? undefined : H.onLedgerOnly,
          disabled: busy,
          style: Object.assign(buttonStyle(), { opacity: busy ? 0.6 : 1, cursor: busy ? 'default' : 'pointer' }),
        }, '仅删除账本'),
        h('button', {
          onClick: H.onCancel,
          disabled: busy,
          autoFocus: true, // 默认聚焦取消，防止误触危险动作
          style: buttonStyle(true),
        }, '取消'))

      let body
      if (!view) {
        // dry-run 失败（如后端路由未就绪 / 服务端报错）：只给「取消」
        body = h('div', {},
          h('div', {
            style: {
              display: 'flex', gap: 8, alignItems: 'center', padding: '9px 11px', borderRadius: 8,
              border: '1px solid color-mix(in srgb, ' + C.error + ' 45%, transparent)',
              background: 'color-mix(in srgb, ' + C.error + ' 8%, transparent)',
            },
          },
            h('span', { style: { fontSize: 15 } }, '⚠️'),
            h('span', { style: { fontSize: F(12), color: C.error, fontWeight: 600 } }, '无法获取回退文件清单')),
          errorLine,
          h('div', { style: { textAlign: 'center', marginTop: 14 } },
            h('button', { onClick: H.onCancel, style: buttonStyle() }, '取消')))
      } else if (view.rollbackable) {
        body = h('div', {},
          h('div', {
            style: {
              display: 'flex', gap: 8, alignItems: 'flex-start', padding: '9px 11px', borderRadius: 8,
              border: '1px solid color-mix(in srgb, ' + C.error + ' 50%, transparent)',
              background: 'color-mix(in srgb, ' + C.error + ' 10%, transparent)',
            },
          },
            h('span', { style: { fontSize: 15 } }, '⚠️'),
            h('span', {
              style: { fontSize: F(12), color: C.error, fontWeight: 700, lineHeight: 1.5 },
            }, '删除后将回退这些文件的未提交修改，不可恢复')),
          h('div', { style: { fontSize: F(12), color: C.sub, margin: '10px 0 6px' } },
            '将回退以下 ' + view.files.length + ' 个文件：'),
          h('div', { style: { border: '1px solid ' + C.border, borderRadius: 8, overflow: 'hidden' } },
            view.files.map((f, i) => {
              const st = FILE_STATUS_STYLE[f.status] || { color: C.faint }
              return h('div', {
                key: i,
                style: {
                  display: 'flex', alignItems: 'center', gap: 8, padding: '5px 9px', fontSize: F(12),
                  borderBottom: i < view.files.length - 1 ? '1px solid ' + C.hairline : 'none',
                  background: C.surface,
                },
              },
                h(Pill, { color: st.color }, fileStatusLabel(f.status)),
                h('span', {
                  style: {
                    fontFamily: C.mono, fontSize: F(11), color: C.text,
                    wordBreak: 'break-all', flex: 1, minWidth: 0,
                  },
                }, f.path))
            })),
          errorLine,
          actionButtons(true))
      } else {
        body = h('div', {},
          h('div', {
            style: {
              display: 'flex', gap: 8, alignItems: 'flex-start', padding: '9px 11px', borderRadius: 8,
              border: '1px solid color-mix(in srgb, ' + C.warn + ' 50%, transparent)',
              background: 'color-mix(in srgb, ' + C.warn + ' 10%, transparent)',
            },
          },
            h('span', { style: { fontSize: 15 } }, '⚠️'),
            h('div', {},
              h('div', { style: { fontSize: F(12), color: C.warn, fontWeight: 700 } }, '无法回退未提交修改'),
              h('div', { style: { fontSize: F(12), color: C.sub, marginTop: 3, lineHeight: 1.5 } },
                deleteReasonText(view.reason)))),
          h('div', { style: { fontSize: F(12), color: C.sub, marginTop: 10, lineHeight: 1.5 } },
            '仍可「仅删除账本」：跳过回退，只从账本中移除该任务文件（done/ 目录记「已撤销」）。'),
          errorLine,
          actionButtons(false))
      }

      return h(ModalShell, { title: '删除任务确认 · ' + (task.id || ''), onClose: H.onCancel, width: 480 }, body)
    }

    /** 归档查看弹层。state: {id, busy, data:{type,row,block}, error}。 */
    function renderArchiveModal(state, onClose) {
      const s = state || {}
      let body
      if (s.busy) {
        body = h('div', { style: { textAlign: 'center', color: C.dim, padding: '14px 0' } }, '加载归档…')
      } else if (s.error) {
        body = h('div', { style: { textAlign: 'center', color: C.error, padding: '10px 0' } },
          h('div', { style: { fontSize: F(13), fontWeight: 700 } }, '归档读取失败'),
          h('div', { style: muted({ marginTop: 6, wordBreak: 'break-all' }) }, s.error))
      } else if (s.data) {
        const doneRow = s.data.row || {}
        const typeStyle = TYPE_STYLE[s.data.type] || { color: C.faint }
        body = h('div', {},
          h('div', { style: row({ gap: 8, flexWrap: 'wrap' }) },
            h(Pill, { color: typeStyle.color, variant: 'chip' }, TYPE_LABEL(s.data.type)),
            doneRow.prio ? h(Pill, { color: (PRIO_STYLE[doneRow.prio] || { color: C.faint }).color, variant: 'soft', dataPrio: doneRow.prio }, doneRow.prio) : null,
            doneRow.date ? h('span', { style: Object.assign({ fontFamily: C.mono }, muted({})) }, '完成于 ' + doneRow.date) : null),
          h('div', { style: { fontSize: F(14), fontWeight: 700, color: C.text, marginTop: 8, lineHeight: 1.5 } },
            doneRow.desc || '（无描述）'),
          h('div', { style: { fontSize: F(13), fontWeight: 700, color: C.sub, margin: '12px 0 6px', letterSpacing: '.03em' } },
            '任务块原文（markdown）'),
          // DEV-106：归档查看同样走 md 渲染（与源文件面板阅读态一致）
          h('div', {
            style: {
              margin: 0, padding: '10px 12px', borderRadius: 8, overflow: 'auto', maxHeight: 320,
              background: C.raised, border: '1px solid ' + C.hairline,
              fontSize: F(12), lineHeight: 1.6, color: C.text, wordBreak: 'break-word',
            },
          }, h('span', { dangerouslySetInnerHTML: { __html: mdToHtml(s.data.block || '（该任务归档时未保留详细任务块，仅摘要）') } })),
          h('div', { style: { textAlign: 'center', marginTop: 12 } },
            h('button', { onClick: onClose, style: buttonStyle() }, '关闭')))
      } else {
        body = h('div', { style: { textAlign: 'center', color: C.dim, padding: '14px 0' } }, '（无归档数据）')
      }
      return h(ModalShell, { title: '归档查看' + (s.id ? ' · ' + s.id : ''), onClose, width: 720 }, body)
    }

    /**
     * 统一空态/错误/引导卡（DEV-024）：dashed 边框 + 语义底色 + 图标 + 主/副文案 + 可选动作。
     * tone: 'error'（红）| 'accent'（引导）| 其他（中性）；容器带 awf-empty 类供单测断言。
     */
    function EmptyState({ icon, title, desc, tone, action, extra }) {
      const err = tone === 'error'
      const accentTone = tone === 'accent'
      return h('div', {
        className: 'awf-empty',
        style: {
          display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
          padding: '18px 16px', borderRadius: C.radius,
          border: '1px dashed ' + (err
            ? 'color-mix(in srgb, ' + C.error + ' 40%, transparent)'
            : accentTone ? 'color-mix(in srgb, ' + C.accent + ' 45%, transparent)' : C.border),
          background: err
            ? 'color-mix(in srgb, ' + C.error + ' 7%, transparent)'
            : accentTone ? 'color-mix(in srgb, ' + C.accent + ' 5%, transparent)' : C.surface,
        },
      },
        h('span', { style: { fontSize: 24, lineHeight: 1 } }, icon),
        h('div', { style: { fontWeight: 800, fontSize: F(13), color: C.text, marginTop: 10 } }, title),
        desc ? h('div', {
          // DEV-043：引导卡说明文字提亮（muted/dim→sub），与待办/最近完成/底部提示一致
          style: { color: C.sub, fontSize: F(12), lineHeight: 1.5, marginTop: 6, maxWidth: 260 },
        }, desc) : null,
        extra || null,
        action || null)
    }

    /** 未初始化引导卡：图标 + 文案 + 「初始化工作流」按钮（EmptyState accent 形态）。 */
    /** 未初始化/半初始化引导卡：区分「从未初始化」（初始化骨架）与「已有工作流文件夹但项目事实不完整」（引导升级整理）。 */
    function renderInitCard({ busy, error, onInit, needsUpgrade, onUpgrade, gitignore, onGitignoreToggle }) {
      if (needsUpgrade) {
        // DEV-041+升级中：按钮「更新中…」+ 旋转动画图标 + 禁点（busy=upgrading）
        const spin = busy
          ? h('span', {
              className: 'awf-spin',
              style: {
                display: 'inline-block', width: 10, height: 10, marginRight: 6,
                border: '2px solid ' + C.surface,
                borderTopColor: C.text,
                borderRadius: '50%',
                animation: 'awf-rot 0.9s linear infinite',
                verticalAlign: '-1px',
              },
            })
          : null
        return h(EmptyState, {
          icon: '🔄', tone: 'accent',
          title: '工作流需要更新整理',
          desc: '检测到该项目已有 agent-workflow/ 文件夹但工作流不完整或版本不可读。点击下方按钮进入升级/整理流程：由 agent 合并保留自定义内容并更新框架文件。',
          action: typeof onUpgrade === 'function'
            ? h('button', {
                onClick: busy ? undefined : onUpgrade,
                disabled: busy,
                style: Object.assign(buttonStyle(true), {
                  marginTop: 12, padding: '5px 16px', fontSize: F(12),
                  opacity: busy ? 0.65 : 1, cursor: busy ? 'wait' : 'pointer',
                }),
              }, spin, busy ? '更新中…' : '更新/整理工作流')
            : null,
          extra: error
            ? h('div', { style: { marginTop: 10, fontSize: F(12), color: C.error, maxWidth: 280, wordBreak: 'break-all' } },
                '⚠️ ' + error)
            : null,
        })
      }
      if (busy) {
        const spin = h('span', {
          className: 'awf-spin',
          style: {
            display: 'inline-block', width: 12, height: 12, marginRight: 6,
            border: '2px solid ' + C.surface,
            borderTopColor: C.text,
            borderRadius: '50%',
            animation: 'awf-rot 0.9s linear infinite',
            verticalAlign: '-1px',
          },
        })
        // DEV-183：初始化与升级一致——指令已注入主会话，由当前会话 agent 完整配置
        return h(EmptyState, {
          icon: '🚀', tone: 'accent',
          title: '初始化中…',
          desc: '已向当前会话注入初始化指令，由 agent 读取项目上下文生成完整工作流框架（project.yaml、工作流文件与初始账本），完成后面板自动刷新。',
          extra: error
            ? h('div', { style: { marginTop: 10, fontSize: F(12), color: C.error, maxWidth: 280, wordBreak: 'break-all' } },
                '⚠️ ' + error)
            : null,
        })
      }
      // DEV-183：gitignore toggle（仅未初始化卡显示；UI 对齐升级卡按钮风格）
      const gitignoreToggle = typeof onGitignoreToggle === 'function'
        ? h('label', {
            style: {
              display: 'flex', alignItems: 'center', gap: 6, marginTop: 12,
              fontSize: F(11.5), color: C.sub, cursor: 'pointer', userSelect: 'none',
            },
          },
            h('input', {
              type: 'checkbox',
              checked: !!gitignore,
              onChange: (e) => onGitignoreToggle(!!(e && e.target && e.target.checked)),
              style: { accentColor: C.accent, cursor: 'pointer' },
            }),
            '在 .gitignore 中忽略工作流（agent-workflow/、AGENTS.md、CLAUDE.md 不入库）')
        : null
      return h(EmptyState, {
        icon: '🚀', tone: 'accent',
        title: '工作流未初始化',
        desc: '该项目尚未初始化 agent-workflow。点击下方按钮，由当前会话 agent 读取项目上下文生成完整框架：project.yaml（项目事实）+ AGENTS.md 入口 + 工作流规范 + 任务账本骨架（与升级/整理流程一致，在主会话中处理）。',
        action: typeof onInit === 'function'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center' } },
              h('button', {
                onClick: busy ? undefined : onInit,
                disabled: busy,
                style: Object.assign(buttonStyle(true), {
                  marginTop: 12, padding: '5px 16px', fontSize: F(12),
                  opacity: busy ? 0.6 : 1, cursor: busy ? 'default' : 'pointer',
                }),
              }, '初始化工作流（主会话）'),
              gitignoreToggle)
          : gitignoreToggle,
        extra: error
          ? h('div', { style: { marginTop: 10, fontSize: F(12), color: C.error, maxWidth: 280, wordBreak: 'break-all' } },
              '⚠️ ' + error)
          : null,
      })
    }

    // ---- 看板主体 ---------------------------------------------------------

    function Dashboard(p) {
      const props = p || {}
      const anchorRoot = useAnchorRoot(props)

      // DEV-243：可见性门控——better-sidebar 会 keepMounted 保留每个会话的页签 body，
      //   面板切走后仍在 DOM 里（display:none / 尺寸为 0）。隐藏时暂停轮询与 SSE，
      //   避免「每开过一个会话就多一个面板在后台打服务端」。
      const paneRef = useRef(null)
      const [paneInView, setPaneInView] = useState(true)
      const [docVisible, setDocVisible] = useState(true)
      useEffect(() => {
        const onVis = () => setDocVisible(document.visibilityState !== 'hidden')
        try { document.addEventListener('visibilitychange', onVis) } catch { /* 忽略 */ }
        onVis()
        return () => { try { document.removeEventListener('visibilitychange', onVis) } catch { /* 忽略 */ } }
      }, [])
      useEffect(() => {
        const el = paneRef.current
        if (!el || typeof IntersectionObserver === 'undefined') return undefined
        let io = null
        try {
          io = new IntersectionObserver((entries) => {
            for (const e of entries) setPaneInView(!!e.isIntersecting)
          })
          io.observe(el)
        } catch { return undefined }
        return () => { try { io.disconnect() } catch { /* 忽略 */ } }
      }, [])
      const paneVisible = paneInView && docVisible

      // DEV-108：跟随宿主字体——root 字号变化时刷新 scale 并强制重渲染
      const [, forceFontTick] = useState(0)
      useEffect(() => {
        refreshHostFontScale()
        if (typeof MutationObserver === 'undefined') return undefined
        const onMut = () => {
          const before = HOST_FONT_SCALE
          refreshHostFontScale()
          if (HOST_FONT_SCALE !== before) forceFontTick((t) => t + 1)
        }
        // DEV-243：只监听根元素属性（字号切换走 class/style/data-font-size），
        //   不再 subtree+childList 监听整棵文档——否则每次 DOM 变更都触发一次
        //   getComputedStyle 强制样式计算（会话打开/流式输出时会成百次）。
        const obs = new MutationObserver(onMut)
        obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-font-size'] })
        return () => obs.disconnect()
      }, [])

      const [projects, setProjects] = useState(null)
      const [indexReady, setIndexReady] = useState(false)
      const [selected, setSelected] = useState('')
      const [auto, setAuto] = useState(false) // 当前选中是否来自自动锚定
      const [ledger, setLedger] = useState(null)
      const [notInit, setNotInit] = useState(false) // 选中项目未初始化 → 引导卡
      const [needsUpgrade, setNeedsUpgrade] = useState(false) // DEV-041：有工作流文件夹但项目事实不完整 → 引导升级
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(false)
      const [initBusy, setInitBusy] = useState(false)
      const [initError, setInitError] = useState(null)
      const [initGitignore, setInitGitignore] = useState(false) // DEV-183：初始化时把工作流写入 .gitignore
      // DEV-035：登记当前项目 / 仅本地模式 / 框架版本监测
      const [regBusy, setRegBusy] = useState(false)
      const [regError, setRegError] = useState(null)
      const [regLocal, setRegLocal] = useState(false) // 仅本地（不推送到远端）
      const [versions, setVersions] = useState(null) // {status, installed, scaffold, latestAWF, latestRelease, latestFramework, installedFramework, skillVersion, upgradeTo}
      const [upgrading, setUpgrading] = useState(false) // 升级指令已注入 / 升级进行中
      const [upError, setUpError] = useState(null)
      const [taskActions, setTaskActions] = useState({})
      const taskLocksRef = useRef(null)
      if (!taskLocksRef.current) taskLocksRef.current = createTaskActionLock(setTaskActions)
      const taskLocks = taskLocksRef.current
      const [actionError, setActionError] = useState(null) // 开始/操作失败提示
      const [archive, setArchive] = useState(null) // {id,busy,data,error}

      // t5：todo / 当前任务 CRUD 交互状态
      const [addForm, setAddForm] = useState(null) // 新增待办表单 {type,id,prio,desc,busy,error} | null
      const [todoEdits, setTodoEdits] = useState({}) // key='type:id' → {prio,desc,busy,error}
      const [todoDeleteKey, setTodoDeleteKey] = useState(null) // 行内删除确认中的 key
      const [todoType, setTodoType] = useState('dev') // 待办区类型切换（默认 dev）
      const [taskEdit, setTaskEdit] = useState(null) // 当前任务编辑表单 {id,type,prio,status,owner,scope,desc,busy,error} | null
      const [source, setSource] = useState(null) // 源文件面板 {type,file,busy,data,copied,error} | null

      // 1) 项目索引（只读）
      useEffect(() => {
        let alive = true
        getJson('/awf/projects')
          .then((data) => {
            if (!alive) return
            setProjects(data.projects || [])
            setIndexReady(true)
          })
          .catch((e) => {
            if (!alive) return
            setError(String((e && e.message) || e))
            setIndexReady(true)
          })
        return () => { alive = false }
      }, [])

      // 2) 默认锚定（无下拉，只跟随当前会话）：
      //    解析当前会话工作区根 → 优先匹配全局索引（精确/最长前缀）；
      //    未命中索引也直接以该根路径为目标（看板与初始化均支持 workspaceRoot 白名单，
      //    未登记项目同样能初始化/查看）。localStorage 手动选择不再参与（无项目选择器）。
      useEffect(() => {
        if (!indexReady) return
        if (!anchorRoot) {
          setAuto(false)
          setSelected((prev) => (prev === '' ? prev : ''))
          return
        }
        const autoPath = resolveDefaultProject(projects || [], anchorRoot) || anchorRoot
        setSelected((prev) => (prev === autoPath ? prev : autoPath))
        setAuto(true) // 始终自动锚定，跟随当前会话
      }, [indexReady, projects, anchorRoot])

      // 3) 账本加载：只在索引就绪且已有选中项目时工作；15s 自动刷新
      const loadLedger = useCallback(() => {
        if (!selected || !indexReady) return
        let alive = true
        setLoading(true)
        getJson('/awf/ledger?path=' + encodeURIComponent(selected))
          .then((data) => {
            if (!alive) return
            if (detectNotInitialized(data, null)) {
              setNotInit(true)
              setNeedsUpgrade(false)
              setLedger(null)
            } else {
              setNotInit(false)
              setNeedsUpgrade(false)
              setLedger(data.ledger || null)
              // DEV-185：账本可读 = 初始化已完成 → 结束「初始化中…」动画，进入进度面板
              //   （对齐升级流程 versions.status==='latest' 结束「升级中」态的数据驱动方式）
              setInitBusy(false)
              if (initDoneRef) initDoneRef.current = true
            }
            // DEV-035：版本状态随账本一起刷新；升级完成后自动结束「升级中」态
            if (data && data.versions) {
              setVersions(data.versions)
              if (data.versions.status === 'latest') setUpgrading(false)
            }
            setError(null)
          })
          .catch((e) => {
            if (!alive) return
            if (detectNotInitialized(null, e)) {
              // 缺省回退：400 bad-request（缺 project.yaml）= 未初始化；
              // DEV-041：needs-upgrade（有 agent-workflow/ 文件夹但项目事实不完整）= 半初始化 → 引导升级
              setNotInit(true)
              setNeedsUpgrade(!!(e && e.code === 'needs-upgrade'))
              setLedger(null)
              setError(null)
            } else {
              setNotInit(false)
              setError(String((e && e.message) || e))
            }
          })
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [selected, indexReady])

      useEffect(() => {
        // DEV-243：面板不可见（切走页签 / 收起侧栏 / 窗口后台）时暂停轮询与 SSE，
        //   重新可见时补一次刷新。避免 keepMounted 的隐藏面板在后台持续打服务端。
        if (!paneVisible) return undefined
        loadLedger()
        // DEV-033 块 B：SSE 事件驱动刷新（数据状态驱动页面）——
        // 账本文件变化（agent/程序/手动写者）→ 服务端广播 → 匹配项目立即刷新；
        // 15s 轮询保留为兜底降级（SSE 断线/不支持时自动退回轮询）。
        const t = setInterval(loadLedger, POLL_MS)
        // DEV-244：SSE 改全局单例（模块级共享），不再每个面板各开一条。
        //   原因：better-sidebar keepMounted 让每个会话的面板常驻，旧实现每份面板
        //   各持一条 /awf/events；HTTP/1.1 单域 6 连接上限被占满后，会话打开等所有
        //   请求会永久排队（实测 6 条 SSE 时普通 fetch 8s 不返回）。单例后至多 1 条。
        // DEBUG-008：事件突发时客户端也合并刷新（200ms 内多次事件只触发一次 loadLedger）。
        let reloadTimer = 0
        const scheduleReload = () => {
          if (reloadTimer) return
          reloadTimer = setTimeout(() => { reloadTimer = 0; loadLedger() }, 200)
        }
        const unsubscribe = subscribeLedgerEvents((msg) => {
          if (msg && msg.projectPath === selected) {
            if (msg.type === 'ledger-changed' || msg.type === 'upgrade-complete') {
              scheduleReload()
              // DEV-041：完成回调（无论成功/失败）都结束「升级整理中」态，
              //   失败时 loadLedger 刷新后版本仍 outdated，用户可再次发起升级
              if (msg.type === 'upgrade-complete') setUpgrading(false)
            }
          }
        })
        return () => {
          clearInterval(t)
          clearTimeout(reloadTimer)
          unsubscribe()
        }
      }, [loadLedger, selected, paneVisible])

      // （无项目切换：只跟随当前会话，锚定在步骤 2）

      // 5) 初始化工作流（未初始化引导）
      // DEV-185：初始化动画状态机对齐升级流程——
      //   注入成功 → 保持「初始化中…」动画 → loadLedger 检测账本可读（初始化完成）→ 结束动画显示进度面板；
      //   注入被拒 / 子代理失败 / 超出兜底时限才显式结束动画并报错（不再无条件 finally 结束）。
      const initTimerRef = useRef(null)
      const initDoneRef = useRef(false)
      const handleInit = useCallback(async () => {
        if (!selected || initBusy) return
        setInitBusy(true)
        setInitError(null)
        initDoneRef.current = false
        try {
          // DEV-183：初始化与升级一致——注入主会话由 agent 完整配置（读项目上下文生成骨架）；
          //   gitignore=true 时指令附加「写入 .gitignore」步骤
          const out = await postJson('/awf/init/agent', {
            path: selected,
            workspaceRoot: anchorRoot || undefined,
            sessionId: props.sessionId || (props.scope && props.scope.sessionId) || undefined,
            gitignore: initGitignore,
          })
          if (out && out.channel === 'inject') {
            const team = out.team || {}
            if (team.prompted === false) {
              // 注入未被宿主接受：立即结束动画并明确报错（不挂起空转）
              setInitError('未能向主会话注入初始化指令' + (team.error ? '：' + team.error : '（宿主未接受注入，可能缺 sessionId 或 sessionController）') + '。请重启 DSH 后重试。')
              setInitBusy(false)
              return
            }
            // 注入成功：保持动画，由 loadLedger 检测账本可读后自动结束（对齐升级流程）
            loadLedger()
            clearTimeout(initTimerRef.current)
            initTimerRef.current = setTimeout(() => {
              // 兜底：3 分钟仍未完成（主会话未收到指令 / agent 未完成）→ 结束动画并提示
              if (initDoneRef.current) return
              setInitBusy(false)
              setInitError('初始化未在 3 分钟内完成：请确认主会话已收到初始化指令（面板与主会话不同步时请重启 DSH 后重试）。')
            }, 180_000)
            return
          }
          if (out && out.channel === 'agent' && out.failed) {
            // 旧版服务端子代理通道失败（宿主仍运行旧服务端路由时出现）
            setInitError('初始化子代理未完成：' + String((out.agent && (out.agent.error || out.agent.code)) || '未知原因'))
            setInitBusy(false)
            return
          }
          loadLedger() // 其他成功响应：刷新账本（账本可读时 loadLedger 会结束动画）
        } catch (e) {
          if (e.code === 'already-initialized') {
            loadLedger() // 已在别处初始化：直接刷新账本（账本可读时 loadLedger 会结束动画）
          } else if (e.code === 'path-not-allowed') {
            setInitError('路径不在白名单：必须位于全局项目索引或当前工作区根。')
          } else if (e.code === 'forbidden') {
            setInitError('无权限：认证未通过，请先登录。')
          } else if (e.code === 'bad-request') {
            setInitError('请求不合法：' + String(e.message || e))
          } else {
            setInitError('初始化失败：' + String((e && e.message) || e))
          }
          setInitBusy(false)
        }
      }, [selected, initBusy, initGitignore, anchorRoot, loadLedger])

      // DEV-035：重取项目索引（登记成功后 / 手动刷新时，修复索引只在挂载时取一次的陈旧问题）
      const reloadProjects = useCallback(async () => {
        try {
          const data = await getJson('/awf/projects')
          setProjects(data.projects || [])
          setIndexReady(true)
        } catch (e) {
          setError(String((e && e.message) || e))
          setIndexReady(true)
        }
      }, [])

      // DEV-035：面板「登记当前项目」。
      //   已有 agent-workflow/ → 直接登记；没有 → 服务端先初始化骨架再登记。
      //   regLocal=仅本地（不推送远端）：service 写 project.yaml track:false + .gitignore 忽略区块。
      const handleRegister = useCallback(async () => {
        if (!anchorRoot || regBusy) return
        setRegBusy(true)
        setRegError(null)
        try {
          const resp = await postJson('/awf/register', {
            path: anchorRoot,
            workspaceRoot: anchorRoot || undefined,
            local: regLocal,
          })
          await reloadProjects()
          if (resp && resp.project && resp.project.path) {
            setSelected(resp.project.path)
            setAuto(true)
          }
          loadLedger()
        } catch (e) {
          if (e.code === 'path-not-allowed') {
            setRegError('路径不在白名单：必须位于全局项目索引或当前工作区根。')
          } else if (e.code === 'forbidden') {
            setRegError('无权限：认证未通过，请先登录。')
          } else if (e.code === 'bad-request') {
            setRegError('请求不合法：' + String(e.message || e))
          } else if (e.status === 404 || e.status === 405) {
            // 页面已用新客户端，但宿主还加载着旧插件服务端 → 路由未注册
            setRegError('服务端插件路由未加载（HTTP ' + e.status + '）：请重启 DSH 让新路由生效后重试。')
          } else {
            setRegError('登记失败：' + String((e && e.message) || e))
          }
        } finally {
          setRegBusy(false)
        }
      }, [anchorRoot, regBusy, regLocal, reloadProjects, loadLedger])

      // DEV-035：框架版本落后 → 注入升级意图（升级由 agent 执行并跑 awf check）。
      //   面板不执行升级，只监听版本文件/账本变化：versions 变 latest 时自动结束「升级中」态。
      const handleUpgrade = useCallback(async () => {
        if (!selected || upgrading) return
        setUpgrading(true)
        setUpError(null)
        try {
          await postJson('/awf/upgrade', {
            path: selected,
            workspaceRoot: anchorRoot || undefined,
            sessionId: props.sessionId || (props.scope && props.scope.sessionId) || undefined,
          })
          loadLedger() // 触发 versions 刷新
        } catch (e) {
          if (e.code === 'up-to-date') {
            loadLedger()
          } else if (e.status === 404 || e.status === 405) {
            // 页面已用新客户端，但宿主还加载着旧插件服务端 → 路由未注册
            setUpError('服务端插件路由未加载（HTTP ' + e.status + '）：请重启 DSH 让新路由生效后重试。')
            setUpgrading(false)
          } else {
            setUpError('升级指令发送失败：' + String((e && e.message) || e))
            setUpgrading(false)
          }
        }
      }, [selected, upgrading, anchorRoot, loadLedger, props.sessionId, props.scope])

      // 6) 开始任务（managed agent 通道）
      //    调 /awf/team/start：服务端通过宿主托管子代理开始任务。
      //    managed 子代理执行；结果由宿主 parent 回执，插件仅刷新账本。
      const handleStart = useCallback(async (row) => {
        if (!selected || !row || !row.id || !row.type) return
        const token = taskLocks.acquire(selected, row, 'start')
        if (!token) return
        setActionError(null)
        try {
          await postJson('/awf/team/start', {
            path: selected, type: row.type, id: row.id,
            sessionId: props.sessionId || (props.scope && props.scope.sessionId) || undefined,
            workspaceRoot: anchorRoot || undefined,
          })
          loadLedger()
        } catch (e) {
          if (e.code === 'not-found') {
            setActionError('未在 todo/ 中找到该任务：' + row.id + '（可能已被移除，请刷新）')
          } else if (e.code === 'path-not-allowed') {
            setActionError('路径不在白名单，无法开始任务。')
          } else {
            setActionError('开始任务失败：' + String((e && e.message) || e))
          }
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger, props.sessionId, props.scope])

      // 7) 归档查看
      const handleOpenArchive = useCallback(async (r) => {
        const id = r && r.id
        if (!selected || !id || archive) return
        setArchive({ id, busy: true, data: null, error: null })
        try {
          const data = await getJson('/awf/archive?path=' + encodeURIComponent(selected) + '&id=' + encodeURIComponent(id))
          setArchive({ id, busy: false, data: (data && data.done) || null, error: null })
        } catch (e) {
          setArchive({
            id, busy: false, data: null,
            error: e.code === 'not-found'
              ? '归档中未找到该任务：' + id
              : ('归档读取失败：' + String((e && e.message) || e)),
          })
        }
      }, [selected, archive])

      // 8) 删除任务（DEV-033/DEV-039）：优先服务端子代理通道执行，
      //    程序不再 dry-run/回退——子代理判断能否删除（未提交改动/修改范围/依赖）后
      //    执行并更新账本；agents 服务不可用时服务端自动降级注入主对话。
      const handleDeleteClick = useCallback(async (t) => {
        if (!selected || !t || !t.id) return
        const token = taskLocks.acquire(selected, t, 'delete')
        if (!token) return
        setActionError(null)
        try {
          await runAgentAction({
            action: 'delete', path: selected, type: t.type, id: t.id,
            sessionId: props.sessionId || (props.scope && props.scope.sessionId) || undefined,
            workspaceRoot: anchorRoot || undefined,
          })
          loadLedger()
        } catch (e) {
          setActionError('删除动作执行失败：' + String((e && e.message) || e))
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger, props.sessionId, props.scope])

      // ---- DEV-036/DEV-039：回填置信度（L1 按钮 + L3 程序验证 + L2 自动）----

      // L1：「让 agent 回填」——优先服务端子代理通道执行，程序不改账本。
      const [verifyNotice, setVerifyNotice] = useState(null) // {id, ok, message}

      const handleBackfill = useCallback(async (t) => {
        if (!selected || !t || !t.id) return
        const token = taskLocks.acquire(selected, t, 'backfill')
        if (!token) return
        try {
          await runAgentAction({
            action: 'progress-backfill', path: selected, type: t.type, id: t.id,
            reason: (t.freshness && t.freshness.signals && t.freshness.signals.length)
              ? t.freshness.signals.join('/') : undefined,
            sessionId: props.sessionId || (props.scope && props.scope.sessionId) || undefined,
            workspaceRoot: anchorRoot || undefined,
          })
          loadLedger()
        } catch (e) {
          setActionError('回填动作执行失败：' + String((e && e.message) || e))
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger, props.sessionId, props.scope])

      // L3：「程序验证命令类标准」——服务端运行 [cmd] 命令并写入带证据勾选（只写机器证据）。
      const handleVerifyCmd = useCallback(async (t) => {
        if (!selected || !t || !t.id) return
        const token = taskLocks.acquire(selected, t, 'verify')
        if (!token) return
        try {
          const resp = await postJson('/awf/verify-evidence', {
            path: selected, type: t.type, id: t.id, workspaceRoot: anchorRoot || undefined,
          })
          loadLedger()
          setVerifyNotice({
            id: t.id, ok: true,
            message: resp && resp.checked > 0
              ? resp.checked + ' 项命令类标准已带证据勾选'
              : '没有未勾选的命令类标准',
          })
        } catch (e) {
          setVerifyNotice({
            id: t.id, ok: false,
            message: e.code === 'verify-failed' ? String((e && e.message) || '验证未通过') : String((e && e.message) || e),
          })
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger])

      // DEV-042：L2 自动回填已停用（AUTO_BACKFILL_ENABLED=false），不再在账本刷新后
      //   自动派发回填子代理写开发进度；函数保留供手动触发路径引用（如需恢复置 true）。
      const maybeAutoBackfill = useCallback(() => {
        if (!AUTO_BACKFILL_ENABLED) return
        if (!selected) return
        const sid = props.sessionId || (props.scope && props.scope.sessionId)
        if (!sid) return
        const now = Date.now()
        if (autoBackfillThrottle.project === selected && now - autoBackfillThrottle.last < 60000) return
        autoBackfillThrottle = { project: selected, last: now }
        postJson('/awf/backfill/auto', {
          path: selected, sessionId: sid, workspaceRoot: anchorRoot || undefined,
        }).catch(() => { /* 自动注入失败静默（不打扰） */ })
      }, [selected, anchorRoot, props.sessionId, props.scope])

      // L2 自动触发：每次账本数据刷新（轮询/SSE/手动）后延时评估一次，避免加载风暴。
      useEffect(() => {
        if (!ledger) return
        const t = setTimeout(maybeAutoBackfill, 1500)
        return () => clearTimeout(t)
      }, [ledger, maybeAutoBackfill])

      // ---- t5：todo CRUD ---------------------------------------------------

      // 新增：打开表单
      const openAddForm = useCallback(() => {
        setAddForm({ type: 'dev', id: '', prio: 'P2', desc: '', busy: false, error: null })
      }, [])
      const onAddFormChange = useCallback((field, value) => {
        setAddForm((f) => (f ? Object.assign({}, f, { [field]: value }) : f))
      }, [])
      const closeAddForm = useCallback(() => setAddForm(null), [])

      // 新增：提交（POST /awf/todo add）
      const handleTodoAddSave = useCallback(async () => {
        const f = addForm
        if (!f || !selected || f.busy) return
        const id = String(f.id || '').trim()
        if (!/^[A-Z]+-[0-9]+$/.test(id)) {
          setAddForm(Object.assign({}, f, { error: '任务 ID 需为 TYPE-xxx 格式（如 DEV-001）。' }))
          return
        }
        const token = taskLocks.acquire(selected, { type: f.type, id }, 'todo-add')
        if (!token) return
        setAddForm(Object.assign({}, f, { busy: true, error: null }))
        try {
          await runTodoAction({
            path: selected, type: f.type, action: 'add', workspaceRoot: anchorRoot || undefined,
            row: { id, 优先级: f.prio, 描述: String(f.desc || '').trim() || id },
          })
          setAddForm(null)
          loadLedger()
        } catch (e) {
          setAddForm((cur) => (cur ? Object.assign({}, cur, { busy: false, error: apiErrorText(e, '新增失败') }) : cur))
        } finally {
          taskLocks.release(token)
        }
      }, [addForm, selected, anchorRoot, loadLedger])

      // 编辑：打开原位表单（ID 不可改，仅优先级/描述）
      const handleTodoEdit = useCallback((row) => {
        if (taskLocks.busy(selected, row)) return
        const key = row.type + ':' + row.id
        setTodoEdits((m) => Object.assign({}, m, {
          [key]: { prio: row.prio || 'P2', desc: row.desc || '', busy: false, error: null },
        }))
      }, [selected, taskLocks])
      const onTodoEditChange = useCallback((key, field, value) => {
        setTodoEdits((m) => {
          const cur = m[key]
          if (!cur) return m
          return Object.assign({}, m, { [key]: Object.assign({}, cur, { [field]: value }) })
        })
      }, [])
      const closeTodoEdit = useCallback((key) => {
        setTodoEdits((m) => {
          const n = Object.assign({}, m)
          delete n[key]
          return n
        })
      }, [])

      // 编辑：保存（POST /awf/todo update）
      const handleTodoEditSave = useCallback(async (key) => {
        const cur = todoEdits[key]
        if (!cur || !selected || cur.busy) return
        const parts = key.split(':')
        const type = parts[0]
        const id = parts[1]
        const token = taskLocks.acquire(selected, { type, id }, 'todo-edit-save')
        if (!token) return
        setTodoEdits((m) => Object.assign({}, m, { [key]: Object.assign({}, m[key], { busy: true, error: null }) }))
        try {
          await runTodoAction({
            path: selected, type, action: 'update', workspaceRoot: anchorRoot || undefined,
            row: { id, 优先级: cur.prio, 描述: String(cur.desc || '').trim() },
          })
          closeTodoEdit(key)
          loadLedger()
        } catch (e) {
          setTodoEdits((m) => Object.assign({}, m, { [key]: Object.assign({}, m[key], { busy: false, error: apiErrorText(e, '保存失败') }) }))
        } finally {
          taskLocks.release(token)
        }
      }, [todoEdits, selected, anchorRoot, loadLedger, closeTodoEdit])

      // 删除：进入行内二次确认 → 确认后 POST /awf/todo delete
      const handleTodoDeleteAsk = useCallback((row) => {
        if (taskLocks.busy(selected, row)) return
        setTodoDeleteKey(row.type + ':' + row.id)
      }, [selected, taskLocks])
      const handleTodoDeleteCancel = useCallback(() => setTodoDeleteKey(null), [])
      const handleTodoDeleteConfirm = useCallback(async (key) => {
        if (!selected) return
        const parts = key.split(':')
        const type = parts[0]
        const id = parts[1]
        const token = taskLocks.acquire(selected, { type, id }, 'todo-delete')
        if (!token) return
        setActionError(null)
        try {
          await runTodoAction({ path: selected, type, action: 'delete', row: { id }, workspaceRoot: anchorRoot || undefined })
          setTodoDeleteKey((cur) => cur === key ? null : cur)
          loadLedger()
        } catch (e) {
          setActionError('删除待办失败：' + apiErrorText(e, '删除失败'))
          setTodoDeleteKey((cur) => cur === key ? null : cur)
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger])

      // ---- t5：当前任务编辑 / 暂停 / 继续 -----------------------------------

      const handleTaskEdit = useCallback((t) => {
        if (taskLocks.busy(selected, t)) return
        setTaskEdit({
          id: t.id, type: t.type,
          prio: t.prio || 'P2', status: t.status || 'active',
          owner: t.owner || '', scope: '', desc: t.title || '',
          busy: false, error: null,
        })
      }, [selected, taskLocks])
      const onTaskEditChange = useCallback((field, value) => {
        setTaskEdit((f) => (f ? Object.assign({}, f, { [field]: value }) : f))
      }, [])
      const closeTaskEdit = useCallback(() => setTaskEdit(null), [])

      // 编辑：保存（POST /awf/task update；fields 用中文键，描述→标题）
      const handleTaskEditSave = useCallback(async () => {
        const f = taskEdit
        if (!f || !selected || f.busy) return
        const fields = {}
        if (String(f.prio || '')) fields['优先级'] = f.prio
        if (String(f.status || '')) fields['状态'] = f.status
        if (String(f.owner || '').trim()) fields['Owner'] = String(f.owner).trim()
        if (String(f.scope || '').trim()) fields['修改范围'] = String(f.scope).trim()
        if (String(f.desc || '').trim()) fields['描述'] = String(f.desc).trim()
        if (Object.keys(fields).length === 0) {
          setTaskEdit(Object.assign({}, f, { error: '没有可保存的字段变更。' }))
          return
        }
        const token = taskLocks.acquire(selected, f, 'edit-save')
        if (!token) return
        setTaskEdit(Object.assign({}, f, { busy: true, error: null }))
        try {
          await runTaskAction({
            path: selected, type: f.type, id: f.id, action: 'update',
            fields, workspaceRoot: anchorRoot || undefined,
          })
          setTaskEdit((cur) => cur && cur.id === f.id && cur.type === f.type ? null : cur)
          loadLedger()
        } catch (e) {
          setTaskEdit((cur) => (cur && cur.id === f.id && cur.type === f.type ? Object.assign({}, cur, { busy: false, error: apiErrorText(e, '保存失败') }) : cur))
        } finally {
          taskLocks.release(token)
        }
      }, [taskEdit, selected, anchorRoot, loadLedger])

      // 暂停 / 继续（active↔blocked）
      // DEV-039：确定性状态字段写入（程序直写 /awf/task，非判断型动作）——保持不经主会话，
      // 不引入子代理开销；判断型动作（回填/返回待办/删除）才走服务端子代理通道。
      const handleTaskToggle = useCallback(async (t, action) => {
        if (!selected || !t || !t.id) return
        const token = taskLocks.acquire(selected, t, action)
        if (!token) return
        setActionError(null)
        try {
          await runTaskAction({
            path: selected, type: t.type, id: t.id, action,
            workspaceRoot: anchorRoot || undefined,
          })
          loadLedger()
        } catch (e) {
          setActionError((action === 'pause' ? '暂停失败：' : '恢复失败：') + apiErrorText(e, '操作失败'))
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger])
      const handleTaskPause = useCallback((t) => handleTaskToggle(t, 'pause'), [handleTaskToggle])
      const handleTaskResume = useCallback((t) => handleTaskToggle(t, 'resume'), [handleTaskToggle])

      // 放回待办（撤销开始登记 → 恢复 todo.md 行）
      const handleReturnTodo = useCallback(async (t) => {
        if (!selected || !t || !t.id) return
        const token = taskLocks.acquire(selected, t, 'return-todo')
        if (!token) return
        setActionError(null)
        try {
          // DEV-039：优先服务端子代理通道执行；agents 不可用时服务端自动降级注入主对话
          await runAgentAction({
            action: 'return-todo', path: selected, type: t.type, id: t.id,
            sessionId: props.sessionId || (props.scope && props.scope.sessionId) || undefined,
            workspaceRoot: anchorRoot || undefined,
          })
          loadLedger()
        } catch (e) {
          setActionError('返回待办动作执行失败：' + apiErrorText(e, '操作失败'))
        } finally {
          taskLocks.release(token)
        }
      }, [selected, anchorRoot, loadLedger, props.sessionId, props.scope])

      // ---- t5：待办类型切换 / 源文件查看 ------------------------------------

      const handleTodoTypeChange = useCallback((v) => {
        setTodoType(v === 'debug' || v === 'docs' ? v : 'dev')
        setAddForm(null)
        setTodoEdits({})
        setTodoDeleteKey(null)
      }, [])

      // 打开源文件面板：GET /awf/source（只读）；404 → 「源文件接口未就绪」
      const openSource = useCallback(async (type, file, task) => {
        const t = type === 'debug' || type === 'docs' ? type : 'dev'
        const f = (file === 'current' || file === 'done') ? file : 'todo'
        const meta = task || null // DEV-043：携带任务对象（id/prio/date/title），面板徽章行与归档查看一致
        if (!selected) {
          setSource({ type: t, file: f, busy: false, data: null, copied: false, error: '未选择项目，无法读取源文件。', meta })
          return
        }
        setSource({ type: t, file: f, busy: true, data: null, copied: false, error: null, meta })
        try {
          const res = await fetchSource({ path: selected, type: t, file: f, id: (task && task.id) || undefined })
          const src = (res && res.source) || null
          if (!src || !src.content) {
            setSource({ type: t, file: f, busy: false, data: null, copied: false, error: '源文件为空或返回异常。', meta })
            return
          }
          setSource({
            type: t, file: f, busy: false, data: src, copied: false, error: null, meta,
            // DEV-106：打开默认预览（阅读态），点「编辑」tab 才进入编辑
            editing: false, draft: null, saveError: null,
          })
        } catch (e) {
          const code = e && e.code
          setSource({
            type: t, file: f, busy: false, data: null, copied: false, error: null, meta,
            error: code === 'not-found'
              ? '源文件接口未就绪（GET /awf/source 不存在或文件缺失）。'
              : apiErrorText(e, '读取源文件失败'),
          })
        }
      }, [selected])

      const closeSource = useCallback(() => setSource(null), [])

      const copySourcePath = useCallback((pathStr) => {
        copyText(pathStr, (ok) => {
          setSource((s) => (s ? Object.assign({}, s, { copied: ok }) : s))
        })
      }, [])

      // DEV-044：项目卡路径复制（短暂反馈「已复制」）
      const [pathCopied, setPathCopied] = useState(false)
      const copyProjectPath = useCallback((pathStr) => {
        copyText(pathStr, (ok) => {
          setPathCopied(ok)
          if (ok) setTimeout(() => setPathCopied(false), 1600)
        })
      }, [])

      // ---- DEV-043：源文件编辑（打开并编辑保存）----
      // 编辑态字段：editing（是否编辑中）/ draft（草稿）/ saving（保存中）/ saveError。
      const sourceEditStart = useCallback(() => {
        setSource((s) => {
          if (!s || !s.data) return s
          return Object.assign({}, s, { editing: true, draft: s.data.content, saveError: null })
        })
      }, [])

      const sourceEditCancel = useCallback(() => {
        setSource((s) => (s ? Object.assign({}, s, { editing: false, draft: null, saveError: null }) : s))
      }, [])

      const sourceDraftChange = useCallback((text) => {
        setSource((s) => (s ? Object.assign({}, s, { draft: text }) : s))
      }, [])

      // 保存写回：POST /awf/source-write → 成功刷新账本并关闭面板；失败内联提示
      const sourceSave = useCallback(async (content) => {
        if (!selected || !source) return
        const s = source
        if (typeof content !== 'string') return
        setSource(Object.assign({}, s, { saving: true, saveError: null }))
        try {
          await postJson('/awf/source-write', {
            path: selected, type: s.type, file: s.file, content,
          })
          setSource(null) // 关闭面板
          loadLedger()    // 刷新账本反映新内容
        } catch (e) {
          setSource(Object.assign({}, s, {
            saving: false,
            saveError: (e && e.code === 'not-found')
              ? '账本文件不存在（只允许写回已存在文件）。'
              : apiErrorText(e, '保存源文件失败'),
          }))
        }
      }, [selected, source, loadLedger])

      // DEV-044 头部工具条已移除：项目名/路径/版本由项目卡集中展示，刷新由 SSE + 15s 轮询承担。
      const header = null

      // DEV-044：版本状态条并入项目卡（见 renderLedgerBody 项目卡），此处不再单独渲染。
      const versionBar = null

      // 加载/锚定中不渲染空态或引导卡，避免打开时闪一帧初始化界面
      const pending = !indexReady
        || (!selected && !!anchorRoot)
        || (!!selected && !ledger && !notInit && !error)
      const body = pending
        ? h('div', { style: { height: '100%' } })
        : notInit
        ? renderInitCard({
            // DEV-041：needsUpgrade 引导卡按钮的 busy 绑定升级中态（upgrading），
            //   点击后变「更新中…」+旋转动画+禁点；未初始化卡仍用 initBusy
            busy: needsUpgrade ? upgrading : initBusy,
            error: needsUpgrade ? upError : initError,
            onInit: handleInit,
            needsUpgrade,
            onUpgrade: needsUpgrade ? handleUpgrade : undefined,
            gitignore: initGitignore,
            onGitignoreToggle: setInitGitignore,
          })
        : error
          ? renderErrorBody(error, loadLedger)
          : ledger
            ? renderLedgerBody(ledger, {
                // DEV-044 纯看板：只读交互（类型 toggle / 项目路径复制）
                // DEV-043：归档查看与源文件面板同步——最近完成行点击打开 done.md 源文件
                //   （复用 SourcePanel：同款徽章行/内容区/保存按钮，可编辑写回 done.md）
                onOpenArchive: (r) => r && openSource(r.type || 'dev', 'done', r),
                onOpenSource: openSource, // DEV-043：任务行点击打开源文件（current.md）查看/编辑
                actionError,
                todoType,
                onTodoTypeChange: handleTodoTypeChange,
                onCopyPath: copyProjectPath,
                pathCopied,
                versions,
                onUpgrade: handleUpgrade,
                upgrading,
                upError,
                source,
                onCloseSource: closeSource,
                onCopySourcePath: copySourcePath,
                onSourceEditStart: sourceEditStart,
                onSourceEditCancel: sourceEditCancel,
                onSourceDraftChange: sourceDraftChange,
                onSourceSave: sourceSave,
              })
            : renderEmptyBody(projects, {
                onRegister: anchorRoot ? handleRegister : null,
                regBusy,
                regError,
                regLocal,
                onRegLocalToggle: setRegLocal,
                anchorRoot,
              })

      return h('div', {
        ref: paneRef,
        style: {
          fontSize: F(13), color: C.text, height: '100%', overflowY: 'auto',
          padding: '12px 12px 20px', boxSizing: 'border-box',
        },
      },
        // 卡片/行 hover 质感 + 焦点/按压反馈 + 统一基础样式 + 进行中动画：一次性注入静态样式（纯手写 h() 无构建）
        h('style', { key: 'awf-hover-css' }, AWF_HOVER_CSS + AWF_UI_CSS + AWF_MOTION_CSS),
        header, versionBar, body,
        archive ? renderArchiveModal(archive, () => setArchive(null)) : null)
    }

    // ---- 纯渲染函数（导出于 module.exports，供测试直接调用） ----------------

    function renderErrorBody(error, onRetry) {
      const msg = String(error || '')
      return h(EmptyState, {
        icon: '⚠️', tone: 'error', title: '账本读取失败',
        desc: msg || null,
        action: typeof onRetry === 'function'
          ? h('button', { onClick: onRetry, style: Object.assign(buttonStyle(true), { marginTop: 10 }) }, '重试')
          : null,
      })
    }

    /**
     * DEV-035 空态：无法定位当前会话项目时提供「登记当前项目」入口（含仅本地开关）。
     * 看板只跟随当前会话：锚定不到 cwd 才走到这里；无项目下拉选择器。
     * @param {Array<object>|null} projects 项目索引（null=索引未就绪/为空）
     * @param {object} [ui] {onRegister, regBusy, regError, regLocal, onRegLocalToggle, anchorRoot}
     */
    function renderEmptyBody(projects, ui) {
      const U = ui || {}
      // 语义契约：null/undefined=索引未就绪；任何情况都只提示定位当前会话目录。
      const emptyIndex = !Array.isArray(projects)
      const canRegister = typeof U.onRegister === 'function'
      const extras = []
      if (U.anchorRoot) {
        extras.push(h('div', { style: muted({ marginTop: 8, maxWidth: 280, wordBreak: 'break-all' }) },
          '当前会话目录：' + U.anchorRoot))
      }
      if (canRegister) {
        extras.push(h('label', {
          style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: F(12), color: C.text, cursor: 'pointer' },
        },
          h('input', {
            type: 'checkbox',
            checked: !!U.regLocal,
            onChange: (ev) => { if (typeof U.onRegLocalToggle === 'function') U.onRegLocalToggle(!!ev.target.checked) },
            style: { accentColor: C.accent },
          }),
          '仅本地（不推送到远端）'))
        extras.push(h('button', {
          onClick: U.onRegister,
          disabled: !!U.regBusy,
          title: U.anchorRoot ? '登记当前会话目录：' + U.anchorRoot : undefined,
          style: Object.assign(buttonStyle(true), {
            marginTop: 12, opacity: U.regBusy ? 0.6 : 1,
            cursor: U.regBusy ? 'default' : 'pointer',
          }),
        }, '登记当前项目'))
      }
      if (U.regError) {
        extras.push(h('div', { style: { marginTop: 8, fontSize: F(12), color: C.error } }, U.regError))
      }
      return h(EmptyState, {
        icon: '🗂️',
        title: emptyIndex ? '无法定位当前会话项目' : '无法定位当前会话项目',
        desc: emptyIndex
          ? '看板只显示当前会话所在项目。未能从会话信息解析出工作目录，可一键登记当前项目（无工作流时自动生成骨架）。'
          : '看板只显示当前会话所在项目。未能从会话信息解析出工作目录，可一键登记当前会话目录。',
        extra: extras.length ? h('div', null, ...extras) : null,
      })
    }

    /**
     * DEV-035 框架版本状态条（双版本模型 DEV-205：outdated 文案按骨架版差量展示）。
     * @param {object} vs {status: latest|outdated|unknown, installed, scaffold, latestAWF, latestRelease, latestFramework, installedFramework, skillVersion, upgradeTo}
     * @param {object} [ui] {onUpgrade, upgrading, upError}
     */
    function renderVersionBar(vs, ui) {
      const U = ui || {}
      if (!vs) return null
      if (vs.status === 'latest') {
        return h('div', {
          style: Object.assign(muted({ marginBottom: 8 }), {
            fontSize: F(11), display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
          }),
        },
          h('span', { style: { color: C.success } }, '●'),
          '工作流已最新',
          vs.installed ? h('span', null, `（${vs.installed}${vs.scaffold ? ' · ' + vs.scaffold : ''}）`) : null)
      }
      if (vs.status === 'outdated') {
        return h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, padding: '6px 8px',
            fontSize: F(12), borderRadius: C.radiusSm, flexWrap: 'wrap',
            background: 'color-mix(in srgb, ' + C.error + ' 10%, transparent)',
            color: C.text, border: '1px solid ' + C.error,
          },
        },
          h('span', { style: { color: C.error } }, '⚠'),
          h('span', null, (vs.installedFramework && vs.latestFramework)
            ? `工作流可升级（骨架 ${vs.installedFramework} → ${vs.latestFramework}）`
            : `工作流可升级：${vs.installed || vs.scaffold || '未知'} → ${vs.upgradeTo || '最新'}`),
          U.upgrading ? h('span', { style: { fontSize: F(11), color: C.success } }, '升级指令已发给 agent，完成后自动刷新')
            : typeof U.onUpgrade === 'function'
              ? h('button', {
                  onClick: U.onUpgrade,
                  style: Object.assign(buttonStyle(true), {
                    padding: '2px 10px', minHeight: 0, fontSize: F(12), cursor: 'pointer',
                  }),
                }, '去升级')
              : null,
          U.upError ? h('div', { style: { fontSize: F(11), color: C.error, width: '100%' } }, U.upError) : null)
      }
      return h('div', {
        style: Object.assign(muted({ marginBottom: 8 }), { fontSize: F(11) }),
      }, '未检测到版本源（登记 agent-workflow-kit 项目后可对比框架版本）')
    }

    /**
     * 账本看板主体。
     * @param {object} ledger /awf/ledger 的 ledger 字段
     * @param {object} [ui] 交互回调（均可选）：
     *   t2：{onStart, onOpenArchive, onDelete, deleting, actionError}
     *   t5 todo CRUD：{todoType, onTodoTypeChange, onTodoAdd, todoAddForm, onTodoAddChange,
     *                  onTodoAddSave, onTodoAddCancel, onTodoEdit, todoEdits, onTodoEditChange,
     *                  onTodoEditSave, onTodoEditCancel, onTodoDelete, todoDeleteKey,
     *                  onTodoDeleteConfirm, onTodoDeleteCancel}
     *   t5 任务 CRUD：{onTaskEdit, taskEdit, onTaskEditChange, onTaskEditSave, onTaskEditCancel,
     *                  onTaskPause, onTaskResume, taskWorking}
     *   t5 源文件：{onOpenSource(type,file), source, onCloseSource, onCopySourcePath}
     */
    function renderLedgerBody(ledger, ui) {
      const items = []
      const U = ui || {}
      const recent = (Array.isArray(ledger.recent) ? ledger.recent : []).slice(0, 5) // DEV-022：只显示最近 5 条
      const todoRows = collectTodoRows(ledger)

      if (U.actionError) {
        items.push(h('div', {
          key: 'action-error',
          style: {
            display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8, padding: '7px 10px',
            borderRadius: 8, fontSize: F(12), color: C.error, wordBreak: 'break-all',
            border: '1px solid color-mix(in srgb, ' + C.error + ' 40%, transparent)',
            background: 'color-mix(in srgb, ' + C.error + ' 7%, transparent)',
          },
        }, h('span', {}, '⚠️'), h('span', {}, U.actionError)))
      }

      // ---- 项目卡（DEV-044 简洁版）：名称（+版本号）/ 路径 + 复制按钮（无账本状态徽章）
      const proj = ledger.project || {}
      const vs = U.versions || null
      // 单一版本 chip：沿用原版本显示位置，版本号只显示技能版本；
      // Framework-Version 只决定状态颜色、title、升级点击，不作为用户看到的版本号。
      // 不新增 skillChip，不展示项目残留发布版号/骨架版本号。
      const upgradable = vs && (vs.status === 'outdated' || vs.status === 'unknown') && typeof U.onUpgrade === 'function'
      const versionChip = vs && vs.skillVersion
        ? h('button', {
            onClick: upgradable ? U.onUpgrade : undefined,
            disabled: !upgradable || !!U.upgrading,
            title: vs.status === 'latest' ? '工作流已最新（由 Framework-Version 对比）'
              : (vs.status === 'outdated'
                ? '工作流可升级（由 Framework-Version 对比决定）：点击升级'
                : '骨架版本未知（未登记 agent-workflow-kit 或版本不可读）'),
            style: {
              display: 'inline-flex', alignItems: 'center', gap: 4,
              fontSize: F(11), fontWeight: 700, color: vs.status === 'outdated' ? C.warn : C.sub,
              background: C.surface,
              border: '1px solid color-mix(in srgb, ' + (vs.status === 'outdated' ? C.warn : C.border) + ' 72%, transparent)',
              borderRadius: C.radiusSm, padding: '1px 7px', flexShrink: 0, fontWeight: 600,
              opacity: U.upgrading ? 0.6 : 1, cursor: upgradable && !U.upgrading ? 'pointer' : 'default',
            },
          },
            vs.status === 'latest' ? h('span', { style: { color: C.success, fontWeight: 700 } }, '●') : null,
            vs.status === 'outdated' ? h('span', { style: { color: C.warn, fontWeight: 700 } }, '⚠') : null,
            String(vs.skillVersion))
        : null
      const copyBtn = typeof U.onCopyPath === 'function' && proj.path
        ? h('button', {
            className: 'awf-icon-btn' + (U.pathCopied ? ' awf-icon-btn-ok' : ''),
            onClick: () => U.onCopyPath(proj.path),
            title: '复制项目路径到剪贴板',
          }, U.pathCopied ? '✓' : '⧉')
        : null
      items.push(h('div', {
        key: 'proj',
        style: Object.assign({}, cardStyle, {
          padding: '12px 14px', marginBottom: 0,
          background: 'linear-gradient(180deg, ' + C.raised + ', ' + C.surface + ')',
        }),
      },
        h('div', {
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        },
          h('div', { style: { fontSize: 14, fontWeight: 800, color: C.text, lineHeight: 1.3, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            proj.name || '未命名项目'),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 } },
            versionChip)),
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 6,
            marginTop: 3, minWidth: 0,
          },
        },
          h('div', { style: { fontFamily: C.mono, fontSize: F(11), color: C.faint, wordBreak: 'break-all', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            proj.path || ''),
          copyBtn)))

      // ---- 当前任务（DEV-024：宽面板两列网格，窄面板 auto-fit 自动回退单列）
      // 列表滚动框统一几何：width:100% + border-box + 隐藏滚动条但保留滚动能力，
      // item 始终占满整宽并与分区标题/其他分区左缘对齐。
      const listScrollBox = {
        width: '100%', boxSizing: 'border-box', scrollbarWidth: 'none',
      }
      items.push(h(SectionTitle, { key: 'cur-h', label: '当前任务', count: ledger.current.length, section: 'current' }))
      if (ledger.current.length > 0) {
        const taskCards = []
        ledger.current.forEach((t, i) => {
          taskCards.push(h(TaskCard, {
            key: 'cur-' + i, t, flush: true,
            onOpenSource: U.onOpenSource,
          }))
        })
        items.push(h('div', {
          key: 'cur-grid',
          className: 'awf-tasks awf-scroll-hidden',
          style: Object.assign({}, listScrollBox, {
            // 任务卡恢复单列：步骤条、验收进度和操作区内容高度不同，双列会造成行内卡片错位。
            display: 'flex', flexDirection: 'column',
            gap: 10,
            // DEV-043：长列表滚动容器——任务多时不撑高面板，区域内滚动
            maxHeight: 320, overflowY: 'auto',
          }),
        }, taskCards))
      } else {
        items.push(h('div', {
          key: 'cur-none',
          style: {
            color: C.faint, fontSize: F(12), textAlign: 'center',
            padding: '10px 0', borderBottom: '1px solid ' + C.hairline,
          },
        }, '当前无进行中任务 · 全部空闲'))
      }

      // ---- 待办（类型 toggle + 该类型未开始任务行；todo.md 是表格行，无进度条）
      // DEV-100：区块常驻渲染——某类型 todo/todoRows 全空也渲染（「未开始任务 · 类型」+ 空态）；
      // 各类型 tab 挂未开始任务数量徽章（数据只取自 ledger.todoRows 过滤计数）；
      // 标题行不再重复数量（用户反馈：tab 徽章与标题数量重复，保留 tab 徽章一处）。
      const selType = (U.todoType && (U.todoType === 'dev' || U.todoType === 'debug' || U.todoType === 'docs')) ? U.todoType : 'dev'
      const typeRows = todoRows.filter((r) => r.type === selType)
      const todoCounts = { dev: 0, debug: 0, docs: 0 }
      for (const r of todoRows) {
        if (r.type === 'dev' || r.type === 'debug' || r.type === 'docs') todoCounts[r.type]++
      }
      items.push(h(SectionTitle, { key: 'todo-h', label: '待办', section: 'todo' }))
      const cardChildren = []
      cardChildren.push(h('div', { key: 'toggle', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' } },
        h(TypeToggle, { value: selType, counts: todoCounts, onChange: U.onTodoTypeChange })))
      cardChildren.push(h('div', {
        key: 'rows-title',
        style: {
          display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, paddingTop: 8,
          borderTop: '1px solid ' + C.hairline,
        },
      },
        h('span', { style: { fontSize: F(12), fontWeight: 700, color: C.sub } }, '未开始任务 · ' + TYPE_LABEL(selType))))
      if (typeRows.length > 0) {
        cardChildren.push(h('div', {
          key: 'rows',
          className: 'awf-row-list awf-scroll-hidden',
          style: Object.assign({}, listScrollBox, {
            // DEV-043：待办长列表滚动容器（同当前任务）
            maxHeight: 280, overflowY: 'auto',
          }),
        },
          typeRows.map((r) => {
            const key = r.type + ':' + r.id
            return h(TodoRow, { key, row: r, onOpen: U.onOpenSource })
          })))
      } else {
        cardChildren.push(h('div', {
          key: 'rows-empty',
          style: {
            padding: '10px 0', textAlign: 'center',
            color: C.faint, fontSize: F(12),
          },
        }, '该类型暂无未开始任务'))
      }
      items.push(h('div', { key: 'todo' }, cardChildren))

      // ---- 最近完成（仅 5 条，可点击查看归档）
      if (recent.length > 0) {
        items.push(h(SectionTitle, { key: 'recent-h', label: '最近完成', count: recent.length, section: 'done' }))
        items.push(h('div', { key: 'recent' },
          recent.map((r, i) => h(RecentRow, { key: 'recent-' + i, r, onOpen: U.onOpenArchive }))))
      }

      // 源文件查看面板（覆盖层；只读 .md 展示 + 复制路径；DEV-043 起可编辑保存）
      if (U.source) {
        items.push(h(SourcePanel, {
          key: 'source-panel',
          src: U.source,
          onClose: U.onCloseSource,
          onCopy: U.onCopySourcePath,
          onSave: U.onSourceSave,
          onEditStart: U.onSourceEditStart,
          onEditCancel: U.onSourceEditCancel,
          onDraftChange: U.onSourceDraftChange,
        }))
      }

      return h('div', { style: { marginTop: 6 } }, items)
    }

    function TYPE_LABEL(type) {
      const s = TYPE_STYLE[type]
      return s ? s.label : (type || '其他')
    }

    function TabTitle() {
      return h('span', { style: { fontWeight: 600, fontSize: F(12) } }, 'Agent Workflow')
    }

    // DEV-245：插件图标（内联 SVG）。不依赖宿主图标 sprite——DSH 0.3 把
    //   dsw-icon-checklist-outline-regular 改名为 checklist-outline，旧 <use> 引用
    //   会渲染成空白（页签/按钮“没有 icon”）。内联后跨版本稳定。
    function AwfIcon(props) {
      const size = F((props && props.size) || 14)
      if (DSHChecklistIcon) return h(DSHChecklistIcon, { size })
      const path = (d) => h('path', { 'vector-effect': 'non-scaling-stroke', d, stroke: 'currentColor' })
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': 'true',
      },
        path('M3.75 6.25C4.7165 6.25 5.5 5.4665 5.5 4.5C5.5 3.5335 4.7165 2.75 3.75 2.75C2.7835 2.75 2 3.5335 2 4.5C2 5.4665 2.7835 6.25 3.75 6.25Z'),
        path('M7.5 4.5H13.5'),
        path('M3.75 13.25C4.7165 13.25 5.5 12.4665 5.5 11.5C5.5 10.5335 4.7165 9.75 3.75 9.75C2.7835 9.75 2 10.5335 2 11.5C2 12.4665 2.7835 13.25 3.75 13.25Z'),
        path('M7.5 11.5H13.5'))
    }

    // ---- DEBUG-008：工作流按钮高亮态——模块级共享 watcher（防「越用越卡」）------------
    //   旧实现每个 OpenWorkflowButton 实例各自挂一个 body MutationObserver + 500ms
    //   interval，回调里各自 querySelector + getBoundingClientRect + innerText（强制布局）。
    //   宿主按会话保留隐藏的 header DOM（每个会话各一份）→ 会话越开越多，实例线性增长。
    //   现在所有按钮共享 1 个 observer + 1 个 interval + 1 次可见性计算，结果广播给订阅者。
    const wfVisSubscribers = new Set()
    let wfVisObserver = null
    let wfVisTimer = 0
    let wfVisRaf = 0
    let wfVisLast = null

    function awfRightbarRoot() {
      try { return document.querySelector('[class*="rightbar"],[class*="Rightbar"]') || null } catch { return null }
    }

    function awfRightbarOpen() {
      const root = awfRightbarRoot()
      if (!root) return false
      try {
        const r = root.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      } catch { return false }
    }

    function awfWorkflowVisible() {
      const root = awfRightbarRoot()
      if (!root) return false
      try {
        const r = root.getBoundingClientRect()
        if (!(r.width > 0 && r.height > 0)) return false
        const text = root.innerText || ''
        return text.indexOf('当前任务') >= 0
          || text.indexOf('工作流已最新') >= 0
          || text.indexOf('最近完成') >= 0
          || text.indexOf('待办') >= 0
      } catch { return false }
    }

    function wfVisRefresh() {
      const v = awfWorkflowVisible()
      if (v === wfVisLast) return
      wfVisLast = v
      for (const fn of Array.from(wfVisSubscribers)) {
        try { fn(v) } catch { /* 忽略 */ }
      }
    }

    function wfVisSchedule() {
      if (wfVisRaf) return
      wfVisRaf = (typeof requestAnimationFrame === 'function')
        ? requestAnimationFrame(() => { wfVisRaf = 0; wfVisRefresh() })
        : 0
      if (!wfVisRaf) wfVisRefresh()
    }

    /** 订阅「工作流页签当前可见」（所有按钮共用一套检测）；返回退订函数（可重复调用）。 */
    function subscribeWorkflowVisible(listener) {
      wfVisSubscribers.add(listener)
      if (!wfVisObserver) {
        try {
          wfVisObserver = new MutationObserver(wfVisSchedule)
          wfVisObserver.observe(document.body, {
            subtree: true, attributes: true,
            attributeFilter: ['aria-selected', 'class', 'style', 'hidden'],
          })
        } catch { wfVisObserver = null }
        wfVisTimer = setInterval(wfVisSchedule, 500)
      }
      wfVisSchedule()
      let active = true
      return () => {
        if (!active) return
        active = false
        wfVisSubscribers.delete(listener)
        if (wfVisSubscribers.size === 0) {
          try { if (wfVisObserver) wfVisObserver.disconnect() } catch { /* 忽略 */ }
          wfVisObserver = null
          clearInterval(wfVisTimer); wfVisTimer = 0
          wfVisLast = null // 下次订阅必须重新触发一次判定
        }
      }
    }

    // DEV-226：对话右上角「工作流」入口——点击直接打开右侧栏的 Agent Workflow 页签。
    // 优先 better-sidebar 的 openTab（本 profile 已装，点击展开侧边栏并聚焦页签）；
    // 未装时回退宿主 layout.openRightbar（右侧栏显示后用户点 Agent Workflow 页签）。
    // 服务用 ctx.get 动态读取（不写进 exports.inject，避免宿主无该服务时整个插件 pending）。
    function OpenWorkflowButton(props) {
      const ctx = (props && props.ctx) || null
      const [active, setActive] = useState(false)
      const savedRef = useRef(null)

      const rightbarRoot = () => awfRightbarRoot()
      const rightbarOpen = () => awfRightbarOpen()
      // 元素是否真正可见：宿主会在 DOM 里保留大量 w/h=0 的隐藏占位按钮
      // （例如每个会话各自的「收起右侧边栏」），按选择器顺序取第一个会命中隐藏按钮，
      // 点击无效 → 表现为「切换会话后工作流按钮失效」。
      const isVisibleEl = (el) => {
        if (!el || !el.isConnected) return false
        try {
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return false
          const cs = getComputedStyle(el)
          return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'
        } catch { return false }
      }
      const awfTab = () => {
        const root = rightbarRoot()
        if (!root) return null
        try {
          const btn = Array.from(root.querySelectorAll('[role="tab"],button')).find((el) => {
            return (el.textContent || '').trim().indexOf('Agent Workflow') >= 0 && isVisibleEl(el)
          })
          if (btn) return btn
          // 页签可能是普通 DIV（无 role/aria-selected），取文本精确匹配的叶子节点
          const leaf = Array.from(root.querySelectorAll('div,span')).find((el) => {
            return el.children.length === 0 && (el.textContent || '').trim() === 'Agent Workflow' && isVisibleEl(el)
          })
          return leaf ? (leaf.closest('button,[role="tab"]') || leaf.parentElement || leaf) : null
        } catch { return null }
      }
      const findBtn = (kw) => {
        try {
          const all = Array.from(document.querySelectorAll('button')).filter((b) => {
            const t = (b.getAttribute('title') || b.getAttribute('aria-label') || '')
            return t.indexOf(kw) >= 0
          })
          return all.find(isVisibleEl) || null
        } catch { return null }
      }
      // 真实点击序列：宿主部分按钮只响应 pointer/mouse down-up，element.click() 不生效
      const realClick = (el) => {
        if (!el) return
        const fire = (name, isPointer) => {
          try {
            if (isPointer && typeof PointerEvent === 'function') {
              el.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, pointerId: 1, button: 0 }))
            } else {
              el.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, view: window, button: 0 }))
            }
          } catch { /* 忽略 */ }
        }
        fire('pointerdown', true)
        fire('mousedown', false)
        fire('pointerup', true)
        fire('mouseup', false)
        fire('click', false)
      }
      const menuItem = () => {
        try {
          return Array.from(document.querySelectorAll('span')).find((e) => {
            return e.children.length === 0 && (e.textContent || '').trim() === 'Agent Workflow'
              && e.closest('button')
          }) || null
        } catch { return null }
      }
      const isWorkflowVisible = () => awfWorkflowVisible()

      const moveTo = (el) => {
        try {
          if (!el) return
          setTimeout(() => {
            try {
              if (!el.parentElement) return
              const parent = el.parentElement
              const siblings = Array.from(parent.querySelectorAll('button')).filter((b) => b !== el)
              const target = siblings[3] || null
              if (target) parent.insertBefore(el, target)
            } catch { /* 忽略 */ }
          }, 60)
        } catch { /* 忽略 */ }
      }

      // 会话/项目切换时，宿主可能复用 header action 组件但重建右侧栏；
      // 清掉旧会话的按钮状态，避免把新项目的面板误判为已打开。
      useEffect(() => {
        savedRef.current = null
        setActive(false)
      }, [props.sessionId])

      // DEBUG-008：不再每个按钮各挂一套 observer/interval，改订阅模块级共享 watcher
      //   （单 observer + 单 interval + 单次可见性计算；无订阅者时全部停掉）。
      useEffect(() => subscribeWorkflowVisible((v) => setActive(v)), [])

      const open = () => {
        const layout = ctx && typeof ctx.get === 'function' ? ctx.get('layout') : null
        try {
          // 优先：直接打开工作流页签（stage-1 tab 类型注册后 openTab 直达，跳过默认页签/菜单）
          const sr = ctx && typeof ctx.get === 'function' ? ctx.get('sidebarRight') : null
          if (sr && typeof sr.openTab === 'function') {
            if (rightbarOpen() && isWorkflowVisible()) {
              // 当前激活的正是工作流看板才关闭；显示其他页签时走下面「切到工作流看板」
              // 用按钮：模拟点击侧边栏「收起右侧边栏」按钮（保留工作流页签）
              try {
                const closeBtn = findBtn('收起右侧边栏')
                if (closeBtn) realClick(closeBtn)
                else if (layout && typeof layout.closeRightbar === 'function') layout.closeRightbar()
              } catch { /* 忽略 */ }
              setActive(false)
              setTimeout(() => setActive(isWorkflowVisible()), 350)
              return
            }
            let opened = false
             try { sr.openTab('awf-dashboard'); opened = true } catch { /* 继续走 DOM 兜底 */ }
            try { if (layout && typeof layout.openRightbar === 'function') layout.openRightbar(true, false) } catch { /* 忽略 */ }
            setActive(true)
            setTimeout(() => {
              if (isWorkflowVisible()) { setActive(true); return }
              const tab = awfTab()
              if (tab) { realClick(tab); setTimeout(() => setActive(isWorkflowVisible()), 250); return }
              const item = menuItem()
              if (item) { realClick(item.closest('button')); setTimeout(() => setActive(isWorkflowVisible()), 350); return }
              if (!opened) setActive(false)
            }, 400)
            return
          }
          if (isWorkflowVisible()) {
            // 关闭工作流：点击右侧栏页签自带的「关闭」按钮；
            // 关掉最后一个页签时宿主会自动收起侧栏，开着其他页签则保持侧栏（即恢复打开前状态）
            try {
              const root = rightbarRoot()
              const closeBtn = root ? Array.from(root.querySelectorAll('button')).find((b) => {
                const t = b.getAttribute('title') || b.getAttribute('aria-label') || ''
                return t.indexOf('关闭') >= 0
              }) : null
              if (closeBtn) realClick(closeBtn)
              else if (layout && typeof layout.closeRightbar === 'function') layout.closeRightbar()
            } catch { /* 忽略 */ }
            savedRef.current = null
            setActive(false)
            setTimeout(() => setActive(isWorkflowVisible()), 350)
            return
          }
          // 打开：记录当前侧栏状态，未开则先点「打开右侧边栏」，再激活 Agent Workflow 页签
          const wasOpen = rightbarOpen()
          let prevTab = null
          if (wasOpen) {
            const root = rightbarRoot()
            const activeTab = root ? Array.from(root.querySelectorAll('[role="tab"],button')).find((el) => {
              return el.getAttribute('aria-selected') === 'true'
            }) : null
            prevTab = activeTab ? (activeTab.textContent || '').trim() : null
            if (prevTab && prevTab.indexOf('Agent Workflow') >= 0) prevTab = null
          }
          savedRef.current = { wasOpen, prevTab }
          if (!wasOpen) {
            const openBtn = findBtn('打开右侧边栏')
            if (openBtn) realClick(openBtn)
            else if (layout && typeof layout.openRightbar === 'function') layout.openRightbar(true, false)
          }
          setActive(true)
          // 确保工作流显示：有页签则激活；没有页签（空面板）则走「新标签页 → Agent Workflow」添加
          const ensureWorkflow = (tries) => {
            try {
              if (isWorkflowVisible()) { setActive(true); return }
              if (tries <= 0) { setActive(isWorkflowVisible()); return }
              if (!rightbarOpen()) { setTimeout(() => ensureWorkflow(tries - 1), 150); return }
              const tab = awfTab()
              if (tab) {
                if (tab.getAttribute('aria-selected') !== 'true') realClick(tab)
                setTimeout(() => {
                  if (isWorkflowVisible()) setActive(true)
                  else ensureWorkflow(tries - 1)
                }, 250)
                return
              }
              // 菜单可能已弹出（打开右侧栏时自动弹），优先点菜单项
              const item = menuItem()
              if (item) {
                realClick(item.closest('button'))
                setTimeout(() => {
                  if (isWorkflowVisible()) setActive(true)
                  else ensureWorkflow(tries - 1)
                }, 350)
                return
              }
              const newTabBtn = Array.from(document.querySelectorAll('button')).find((b) => {
                const t = b.getAttribute('title') || b.getAttribute('aria-label') || ''
                return t.indexOf('新标签页') >= 0
              })
              if (!newTabBtn) { setTimeout(() => ensureWorkflow(tries - 1), 150); return }
              realClick(newTabBtn)
              setTimeout(() => {
                try {
                  const it2 = menuItem()
                  if (it2) realClick(it2.closest('button'))
                } catch { /* 忽略 */ }
                setTimeout(() => {
                  if (isWorkflowVisible()) setActive(true)
                  else ensureWorkflow(tries - 1)
                }, 350)
              }, 220)
            } catch { setActive(isWorkflowVisible()) }
          }
          ensureWorkflow(6)
        } catch (err) {
          try { console.warn('[awf] 切换工作流看板失败', err) } catch { /* 忽略 */ }
        }
      }

      // 选中态调淡（老板 2026-12-22 截图：参考左侧 Logcat 按钮）：0.30→0.10 白。
      // 0.10 白 × opacity 0.82 在 21,21,22 底上 ≈ 39,39,40，与宿主 hover 淡灰同观感。
      const activeBg = 'rgba(255,255,255,0.10)'
      return h('button', {
        type: 'button',
        title: '打开/关闭 Agent Workflow 工作流看板',
        'aria-label': '打开或关闭 Agent Workflow 工作流看板',
        'aria-pressed': active ? 'true' : 'false',
        ref: moveTo,
        onMouseEnter: (ev) => {
          try {
            const el = ev && ev.currentTarget
            if (el) el.style.background = active ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.10)'
          } catch { /* 忽略 */ }
        },
        onMouseLeave: (ev) => {
          try {
            const el = ev && ev.currentTarget
            if (el) el.style.background = active ? activeBg : 'transparent'
          } catch { /* 忽略 */ }
        },
        onClick: open,
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: F(24), height: F(24), marginLeft: F(4), padding: 0,
          border: 'none', borderRadius: F(6), background: active ? activeBg : 'transparent',
          color: 'inherit', cursor: 'pointer', opacity: 0.82,
        },
      }, h(AwfIcon, { size: 14 }))
    }

    // ---- 插件体 -----------------------------------------------------------
    //
    // 注意：这里是 cordis **服务注入**（ctx.get 可取的键），不是包名！
    //   web boot 的 pending 检测 = fiber.ctx.get(inject 里的键)，包名取不到
    //   会一直 pending（参考 dsh-better-sidebar 的 chunk exports.inject 用
    //   ["slots", "sessions", "locale", ...] 服务键）。本插件只用 ctx.slots。

    const inject = [
      'slots',
      'uiConversation',
    ]


    function apply(ctx) {
      ctx.effect(() => {
        const disposers = []
        // 通道 1：宿主原生 rightbar（未装 better-sidebar 的环境可见）。
        // sidebar.right.pane.tab 是 session 作用域槽位，宿主注入标准 props
        // （useWorkspaces/useSession/useSessions/sessionId），Dashboard 据此
        // 自动锚定当前会话项目。
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: 'awf-dashboard',
          inject: (sessionId) => ({ sessionId }),
        }, Dashboard)))
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: 'awf-dashboard',
          inject: (sessionId) => ({ sessionId }),
        }, TabTitle)))
        // DEV-170 v2：会话头部回执入口已移除（用户弃用）；回执经 --report 投递派发方会话，无独立 UI 面板（DEV-195 移除 awf-reports）
        // 通道 2：better-sidebar 接管右侧边栏时（本 profile 已装），把页签注册进它的
        // registerTab 服务，用户才看得到。注意必须用 ctx.inject(['betterSidebar'], cb)
        // **动态注入**，而不是 apply 时 ctx.get('betterSidebar')：ctx.get 是**非响应式**
        // 读取（cordis 只对 declared inject deps 重算），服务若在我们插件 apply 之后才
        // provide（插件激活顺序不保证），静态读取永远拿不到，registerTab 静默不注册。
        // ctx.inject 的服务一出现/重新出现就重跑回调（dsh-better-sidebar 自己对接宿主的
        // sidebarRightTabs 就是这种 seat 写法）。未安装 better-sidebar 时回调永不触发、
        // 不阻塞 boot（exports.inject 只声明了 'slots'）。
        // 组件透传 TabComponentProps（含 scope.sessionId / scope.cwd），供默认锚定使用。
        disposers.push(ctx.inject(['betterSidebar'], (injected) => {
          const better = injected.get('betterSidebar')
          if (!better || typeof better.registerTab !== 'function') return () => {}
          try {
            const ends = []
            const end1 = better.registerTab({
              id: 'awf-dashboard',
              title: 'Agent Workflow',
              description: 'agent-workflow 账本看板：当前任务 / todo 进度 / 最近完成 / 初始化引导 / 开始任务 / 归档查看',
              // 右侧栏页签图标：better-sidebar 只认 descriptor.icon（无默认图标），
              // 不传则页签只有文字。与对话右上角「工作流」按钮同用清单图标。
              icon: (size) => h(AwfIcon, { size }),
              single: true,
              component: (tabProps) => {
                 const tp = tabProps || {}
                 // 原生右栏会 keepMounted 复用 tab body；给每个会话独立 React identity，
                 // 避免切换会话后沿用旧项目的 selected/ledger 状态。
                 const sid = tp.sessionId || (tp.scope && tp.scope.sessionId) || 'default'
                 return h(Dashboard, { ...tp, key: 'awf-dashboard:' + sid })
               },
            })
            ends.push(end1)
            return () => { ends.forEach((end) => { try { end() } catch { /* 忽略 */ } }) }
          } catch { return () => {} }
        }))

        // DEV-226：对话右上角「工作流」按钮——actions 是 list 槽（corner 是 single，注册不进去），
        // 放在所有核心注册之后 + 异常隔离，按钮注册失败不影响工作流页签。
        // DEV-232：better-sidebar（0.28+）会把 registerTab 注册的外部页签自动镜像为原生
        // kind（id/kind 同值、priority extension，body 直接渲染我们传入的 component），
        // 此时我们再调 sidebarRightTabs.register 会撞车：
        //   [dsh-better-sidebar] native register awf-dashboard error:
        //   sidebarRight: tab kind "awf-dashboard" is already registered (extension)
        // 因此只在「没有 better-sidebar 的宿主原生右栏环境」自注册 kind；
        // 判定延迟一拍——better-sidebar 的服务在 apply 期可能还没 provide（激活顺序不定）。
        let disposedNow = false
        const armNativeKind = setTimeout(() => {
          if (disposedNow) return
          let hasBetter = false
          try { hasBetter = ctx.get('betterSidebar') !== undefined && ctx.get('betterSidebar') !== null } catch { hasBetter = false }
          if (hasBetter) return // better-sidebar 的 native surface 负责注册该 kind
          disposers.push(ctx.inject(['sidebarRightTabs'], (injected) => {
            const tabs = injected.get('sidebarRightTabs')
            if (!tabs || typeof tabs.register !== 'function') return () => {}
            try {
              // 仍可能被别的插件抢先注册同 kind：已存在就不重复注册
              if (typeof tabs.get === 'function' && tabs.get('awf-dashboard') !== undefined) return () => {}
              const end = tabs.register({
                id: 'awf-dashboard',
                kind: 'awf-dashboard',
                title: () => 'Agent Workflow',
                priority: 'extension',
              })
              return () => { try { end() } catch { /* 忽略 */ } }
            } catch { return () => {} }
          }))
        }, 0)
        disposers.push(() => { disposedNow = true; clearTimeout(armNativeKind) })

        try {
          disposers.push(ctx.slots.inject('conversation.session.header.utilities', () => {
            try {
              return ctx.slots.register({
                name: 'conversation.session.header.utilities',
                id: 'awf-open-workflow',
                priority: 1,
                inject: (sessionId) => ({ sessionId }),
              }, (props) => h(OpenWorkflowButton, { ctx: ctx, sessionId: props && props.sessionId }))
            } catch (err) {
              return () => {}
            }
          }))
        } catch (err) {
          try { console.warn('[awf] 注册对话右上角按钮失败（不影响工作流页签）', err) } catch { /* 忽略 */ }
        }

        return () => disposers.forEach((d) => { try { d() } catch { /* 忽略 */ } })
      })
    }

    exports.inject = inject
    exports.apply = apply
    exports.Dashboard = Dashboard
    exports.renderLedgerBody = renderLedgerBody
    exports.renderErrorBody = renderErrorBody
    exports.renderEmptyBody = renderEmptyBody
    exports.renderVersionBar = renderVersionBar
    exports.renderInitCard = renderInitCard
    exports.renderArchiveModal = renderArchiveModal
    exports.renderDeleteModal = renderDeleteModal
    exports.resolveDefaultProject = resolveDefaultProject
    exports.resolveAnchorRoot = resolveAnchorRoot
    exports.detectNotInitialized = detectNotInitialized
    exports.collectTodoRows = collectTodoRows
    exports.buildDeleteView = buildDeleteView
    exports.deleteReasonText = deleteReasonText
    exports.getJson = getJson
    exports.AwfIcon = AwfIcon
    exports.subscribeLedgerEvents = subscribeLedgerEvents
    exports.isLedgerEventsOpen = () => ledgerEventSource !== null
    exports.postJson = postJson
    exports.runDeleteFlow = runDeleteFlow
    exports.apiErrorText = apiErrorText
    exports.runTodoAction = runTodoAction
    exports.runTaskAction = runTaskAction
    exports.runAgentAction = runAgentAction
    exports.actionAgentEndpoint = actionAgentEndpoint
    exports.agentNotice = agentNotice
    exports.taskActionKey = taskActionKey
    exports.createTaskActionLock = createTaskActionLock
    exports.fetchSource = fetchSource
    exports.copyText = copyText
    exports.WORKFLOW_STEPS = WORKFLOW_STEPS
    exports.inferWorkflowStage = inferWorkflowStage
    exports.stageSummary = stageSummary
    exports.agingBadge = agingBadge
    return module.exports
  },
})
