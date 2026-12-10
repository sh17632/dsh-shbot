/**
 * 浏览器端：设置 →「记忆与情绪」。
 *
 * 版式按原项目（girlfriend-chat）的页面搬：深色侧栏、page-wrap 640、
 * 白卡 10px 圆角、#07c160 绿、粉色情绪条、日历格子、开关样式，
 * 样式值直接取自它的 public/style.css，只加 .cmp- 前缀防冲突。
 * 只搬已经实现的三块：记忆 / 情绪 / 消息；不搬日程、朋友圈等未实现页面。
 */
window.__ModuleLoader__.load({
  id: 'dsh-shbot',
  factory: (require) => {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const DOW = ['日', '一', '二', '三', '四', '五', '六']
    const KIND_LABEL = { fact: '事实', episode: '事件', commitment: '约定', reflection: '反思', canon: '设定' }
    const DIMENSIONS = [
      ['affection', '好感', 0, 100, 1, (v) => String(Math.round(v))],
      ['trust', '信任', 0, 1, 0.01, (v) => v.toFixed(2)],
      ['valence', '心情', -1, 1, 0.01, (v) => v.toFixed(2)],
      ['arousal', '唤醒', 0, 1, 0.01, (v) => v.toFixed(2)],
      ['dominance', '安全感', 0, 1, 0.01, (v) => v.toFixed(2)],
    ]

    const CSS = `
.cmp-app{display:flex;min-height:100%;background:#f5f5f5;color:#111;
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif}
.cmp-rail{width:68px;background:#2b2b2b;display:flex;flex-direction:column;align-items:center;padding:14px 0;gap:4px;flex:none}
.cmp-nav{width:48px;height:52px;border:0;background:transparent;border-radius:10px;cursor:pointer;color:#b0b0b0;
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
.cmp-nav:hover{background:#3a3a3a;color:#fff}
.cmp-nav.active{background:#3a3a3a;color:#fff}
.cmp-nav .icon{font-size:22px;line-height:1}
.cmp-nav .label{font-size:10px}
.cmp-main{flex:1;min-width:0;overflow:auto;background:#f5f5f5}
.cmp-wrap{max-width:860px;margin:0 auto;padding:20px}
.cmp-page-title{font-size:20px;font-weight:600;margin:0 0 16px;color:#111}
.cmp-card{background:#fff;border-radius:10px;padding:16px;margin-bottom:14px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.cmp-card-title{font-size:14px;font-weight:600;color:#333;margin-bottom:10px}
.cmp-hint{font-size:12px;color:#999;margin:4px 0 10px;line-height:1.5}
.cmp-card-sub{font-size:13px;color:#888;margin:14px 0 10px}
.cmp-search-box{display:flex;gap:8px;margin-bottom:12px}
.cmp-search-box input{flex:1;border:1px solid #ddd;border-radius:8px;padding:10px 12px;font-size:14px;outline:none}
.cmp-search-box input:focus{border-color:#07c160}
.cmp-search-box button{border:1px solid #ddd;background:#fff;border-radius:8px;padding:0 14px;font-size:14px;cursor:pointer;color:#333}
.cmp-mem-tabs{display:flex;gap:8px;margin-bottom:12px}
.cmp-mem-tab{border:1px solid #ddd;background:#fff;border-radius:6px;padding:7px 18px;font-size:14px;cursor:pointer;color:#333}
.cmp-mem-tab:hover{border-color:#07c160;color:#07c160}
.cmp-mem-tab.active{background:#07c160;border-color:#07c160;color:#fff}
.cmp-mem-cal-head{display:flex;align-items:center;justify-content:center;gap:14px;margin-bottom:8px}
.cmp-mem-cal-head button{border:1px solid #ddd;background:#fff;border-radius:6px;padding:4px 12px;cursor:pointer;font-size:13px}
.cmp-mem-cal-head span{font-size:16px;font-weight:600;min-width:110px;text-align:center}
.cmp-mem-calendar{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}
.cmp-mem-cal-cell{min-height:46px;border-radius:6px;background:#fafafa;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:14px;color:#333}
.cmp-mem-cal-dow{background:transparent;color:#999;font-size:12px;min-height:22px}
.cmp-mem-cal-blank{background:transparent}
.cmp-mem-cal-day.has-data{cursor:pointer;background:#eafaf1}
.cmp-mem-cal-day.has-data:hover{background:#d4f4e2}
.cmp-mem-cal-day.today{border:1px solid #07c160}
.cmp-mem-cal-day.selected{outline:2px solid #07c160}
.cmp-mem-cal-dot{width:6px;height:6px;border-radius:50%;background:#bbb;margin-top:3px}
.cmp-mem-cal-dot.has-mem{background:#07c160}
.cmp-mem-day-detail{margin-top:14px;background:#fff;border-radius:10px;padding:14px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.cmp-mem-detail-head{font-weight:600;margin-bottom:8px;color:#111}
.cmp-mem-detail-line{font-size:13px;color:#555;margin:4px 0;line-height:1.6;display:flex;gap:8px;align-items:baseline}
.cmp-mem-detail-line b{color:#07c160;font-weight:600}
.cmp-mem-week-list{display:flex;flex-direction:column;gap:10px}
.cmp-mem-week-card{background:#fff;border-radius:10px;padding:14px;box-shadow:0 1px 2px rgba(0,0,0,.04);margin-bottom:10px}
.cmp-mem-week-key{font-weight:600;color:#111;margin-bottom:6px}
.cmp-mem-week-summary{font-size:14px;color:#333;margin-bottom:6px}
.cmp-mem-range-list{display:flex;flex-direction:column;gap:8px}
.cmp-mem-range-row{display:flex;align-items:center;gap:10px;background:#fff;border-radius:8px;padding:10px 12px;font-size:13px}
.cmp-mem-range-name{font-weight:600;color:#07c160;flex:none}
.cmp-mem-range-win{flex:1;color:#333}
.cmp-mem-range-count{color:#999;flex:none}
.cmp-kind{font-size:10px;border-radius:4px;padding:1px 6px;flex:none;border:1px solid #ddd;color:#888}
.cmp-kind.fact{color:#0a7d4a;border-color:#bfe8cf;background:#f0fbf5}
.cmp-kind.episode{color:#6b4fd8;border-color:#ddd4f8;background:#f6f3ff}
.cmp-kind.commitment{color:#b06a00;border-color:#f3ddb5;background:#fff9ee}
.cmp-kind.reflection{color:#0d6c8a;border-color:#bfe0ea;background:#f0fafd}
.cmp-emotion-list{display:flex;flex-direction:column;gap:8px}
.cmp-emotion-row{display:flex;align-items:center;gap:10px}
.cmp-emotion-row-emoji{font-size:20px;width:28px;text-align:center;flex:none}
.cmp-emotion-row-name{width:44px;font-size:14px;color:#333;flex:none}
.cmp-emotion-row-bar{flex:1;height:10px;background:#eee;border-radius:5px;overflow:hidden}
.cmp-emotion-row-fill{height:100%;background:linear-gradient(90deg,#f9a8d4,#f472b6);border-radius:5px;transition:width .4s ease}
.cmp-emotion-row-num{width:44px;text-align:right;font-size:12px;color:#999;flex:none}
.cmp-affection-badge{display:inline-flex;align-items:center;gap:4px;background:#fff;border:1px solid #f0c0d0;border-radius:20px;padding:3px 10px;font-size:13px;color:#e75480}
.cmp-affection-badge .heart{color:#ff4d6d}
.cmp-affection-bar{height:5px;background:#eee;border-radius:3px;overflow:hidden;margin-top:8px}
.cmp-affection-fill{height:100%;background:linear-gradient(90deg,#ff9a9e,#ff4d6d);border-radius:3px}
.cmp-field{display:flex;align-items:center;gap:10px;margin-bottom:10px;background:#f7f8fa;border:1px solid #eef0f3;border-radius:14px;padding:6px 12px;transition:border-color .2s,box-shadow .2s}
.cmp-field:focus-within{border-color:#07c160;box-shadow:0 0 0 3px rgba(7,193,96,.1)}
.cmp-field>span{width:128px;font-size:13px;color:#555;flex:none;line-height:1.35}
.cmp-field input{flex:1;border:none;background:transparent;border-radius:10px;padding:8px 4px;font-size:14px;outline:none;min-width:0}
.cmp-field input:focus{border-color:#07c160}
.cmp-field input[type=range]{-webkit-appearance:none;appearance:none;height:6px;border-radius:3px;outline:none;cursor:pointer;
  background:linear-gradient(to right,#07c160 0%,#07c160 var(--val,50%),#e5e7eb var(--val,50%))}
.cmp-field input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:20px;height:20px;border-radius:50%;
  background:#fff;border:2.5px solid #07c160;box-shadow:0 2px 6px rgba(0,0,0,.18);cursor:grab}
.cmp-field input[type=range]::-moz-range-thumb{width:20px;height:20px;border-radius:50%;background:#fff;border:2.5px solid #07c160;cursor:grab}
.cmp-pers-dim-val{flex:0 0 40px;text-align:right;font-size:13px;color:#07c160;font-weight:600}
.cmp-feature-switch{display:inline-flex;align-items:center;gap:10px;cursor:pointer;user-select:none;margin:6px 0}
.cmp-feature-switch input{display:none}
.cmp-toggle{position:relative;width:46px;height:26px;border-radius:13px;background:#e3e3e3;transition:background .2s;flex:none}
.cmp-knob{position:absolute;top:2px;left:2px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:left .2s}
.cmp-feature-switch input:checked+.cmp-toggle{background:#34c759}
.cmp-feature-switch input:checked+.cmp-toggle .cmp-knob{left:22px}
.cmp-fs-text{font-size:14px;color:#333;display:inline-flex;flex-direction:column;gap:2px;line-height:1.35}
.cmp-fs-hint{font-size:12px;color:#999;font-weight:normal}
.cmp-btn{border:1px solid #ddd;background:#fff;border-radius:6px;padding:7px 14px;font-size:13px;cursor:pointer;color:#333}
.cmp-btn:hover{background:#f6f6f6}
.cmp-btn.primary{background:#07c160;border-color:#07c160;color:#fff}
.cmp-btn.danger{color:#d33}
.cmp-btn[disabled]{opacity:.5;cursor:default}
.cmp-link{border:0;background:transparent;color:#999;font-size:12px;cursor:pointer;text-decoration:underline;padding:0}
.cmp-link:hover{color:#d33}
.cmp-status{font-size:11px;color:#999}
.cmp-empty{padding:28px 0;text-align:center;color:#999;font-size:13px}
.cmp-err{background:#fdecec;color:#c33;border:1px solid #f5c6c6;border-radius:6px;padding:8px 10px;font-size:12px;margin-bottom:12px}
.cmp-edit{background:#fafafa;border:1px solid #eee;border-radius:8px;padding:10px;margin-top:10px}
.cmp-row{display:flex;align-items:center;gap:8px}
.cmp-grow{flex:1}
.cmp-modal-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;z-index:80}
.cmp-modal{width:92%;max-width:460px;background:#fff;border-radius:12px;padding:18px;max-height:88vh;overflow-y:auto}
.cmp-typing{display:inline-flex;align-items:center;gap:6px;background:#f0f0f0;border-radius:12px;padding:3px 10px;font-size:12px;color:#666}
.cmp-typing .dot{width:6px;height:6px;border-radius:50%;background:#07c160;animation:cmp-blink 1s infinite}
@keyframes cmp-blink{0%,100%{opacity:1}50%{opacity:.25}}
.cmp-overlay{position:fixed;inset:0;z-index:60;background:#f5f5f5;display:flex;flex-direction:column}
.cmp-overlay-bar{height:46px;display:flex;align-items:center;justify-content:space-between;padding:0 16px;background:#fff;border-bottom:1px solid #e0e0e0;flex:none}
.cmp-app-full{flex:1;min-height:0}
`

    const SESSION_KEY = 'companion.session'

    function currentSession() {
      try {
        return window.localStorage.getItem(SESSION_KEY) || 'default'
      } catch {
        return 'default'
      }
    }

    async function callApi(endpoint, payload) {
      const response = await fetch('/api/companion', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          endpoint,
          payload: endpoint.startsWith('sessions.') || endpoint === 'typing.get'
            ? (payload ?? {})
            : { ...(payload ?? {}), sessionId: currentSession() },
        }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const result = await response.json()
      if (!result || !result.ok) throw new Error(result?.error?.code ?? 'failed')
      return result.value
    }

    const pad = (n) => String(n).padStart(2, '0')
    const dayKey = (value) => {
      const d = new Date(value)
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }
    const weekKey = (value) => {
      const d = new Date(value)
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate())
      t.setDate(t.getDate() - ((t.getDay() + 6) % 7))
      return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
    }

    function Switch({ checked, onChange, label, hint }) {
      return h('label', { className: 'cmp-feature-switch' },
        h('input', { type: 'checkbox', checked, onChange: (e) => onChange(e.target.checked) }),
        h('span', { className: 'cmp-toggle' }, h('span', { className: 'cmp-knob' })),
        h('span', { className: 'cmp-fs-text' }, label, hint ? h('span', { className: 'cmp-fs-hint' }, hint) : null),
      )
    }

    function emotionsFrom(state) {
      const clamp01 = (n) => Math.max(0, Math.min(1, n))
      const vp = clamp01(0.5 + 0.5 * state.valence)
      const vn = 1 - vp
      const a = state.arousal
      const d = state.dominance
      const t = clamp01(state.trust)
      const aff = clamp01(state.affection / 100)
      return [
        ['开心', vp * (0.4 + 0.6 * a) * (0.7 + 0.3 * aff)],
        ['难过', vn * (1 - 0.6 * a)],
        ['安心', t * (0.6 + 0.4 * d) * (0.5 + 0.5 * vp)],
        ['不安', vn * (0.4 + 0.6 * a) * (1 - d) * (1 - 0.6 * t)],
        ['放松', vp * (1 - 0.7 * a) * (0.5 + 0.5 * d)],
        ['生气', vn * (0.3 + 0.7 * a) * (0.4 + 0.6 * d)],
        ['害羞', vp * (0.3 + 0.7 * a) * (1 - d)],
        ['委屈', vn * (0.5 + 0.5 * a) * (1 - d) * (0.4 + 0.6 * t)],
      ]
    }

    function Radar({ values }) {
      const size = 340
      const height = 250
      const cx = size / 2
      const cy = 118
      const radius = 76
      const axes = emotionsFrom(values)
      const step = 360 / axes.length
      const point = (index, ratio) => {
        const angle = (-90 + index * step) * (Math.PI / 180)
        return [cx + Math.cos(angle) * radius * ratio, cy + Math.sin(angle) * radius * ratio]
      }
      const ring = (ratio) => axes.map((_, i) => point(i, ratio).map((n) => n.toFixed(1)).join(',')).join(' ')
      const shape = axes.map(([, ratio], i) => point(i, Math.max(0.02, Math.min(1, ratio))).map((n) => n.toFixed(1)).join(',')).join(' ')
      return h('svg', {
        viewBox: `0 0 ${size} ${height}`,
        style: { width: '100%', maxWidth: 320, display: 'block', margin: '0 auto' },
      },
        [0.25, 0.5, 0.75, 1].map((ratio) => h('polygon', {
          key: ratio, points: ring(ratio), fill: ratio === 1 ? '#fafafa' : 'none', stroke: '#e3e3e3', strokeWidth: 1,
        })),
        axes.map(([label, ratio], i) => {
          const [x, y] = point(i, 1)
          const [lx, ly] = point(i, 1.2)
          const anchor = Math.abs(lx - cx) < 4 ? 'middle' : lx > cx ? 'start' : 'end'
          return h('g', { key: label },
            h('line', { x1: cx, y1: cy, x2: x, y2: y, stroke: '#e3e3e3', strokeWidth: 1 }),
            h('text', { x: lx, y: ly - 3, 'text-anchor': anchor, 'font-size': 10, fill: '#555' }, label),
            h('text', { x: lx, y: ly + 8, 'text-anchor': anchor, 'font-size': 8, fill: '#aaa' }, ratio.toFixed(2)),
          )
        }),
        h('polygon', { points: shape, fill: 'rgba(231,84,128,.16)', stroke: '#e75480', strokeWidth: 2 }),
        axes.map(([, ratio], i) => {
          const [x, y] = point(i, Math.max(0.02, Math.min(1, ratio)))
          return h('circle', { key: i, cx: x, cy: y, r: 2.5, fill: '#e75480' })
        }),
      )
    }

    function MemoryPage({ data, reload, onError }) {
      const [tab, setTab] = useState('daily')
      const [query, setQuery] = useState('')
      const active = useMemo(() => data.memories.filter((m) => !m.validTo), [data.memories])
      const filtered = useMemo(() => {
        const q = query.trim()
        return q ? active.filter((m) => m.text.includes(q) || (m.initials ?? '').includes(q.toLowerCase())) : null
      }, [active, query])

      return h('div', null,
        h('h2', { className: 'cmp-page-title' }, '记忆'),
        h('div', { className: 'cmp-search-box' },
          h('input', { placeholder: '搜索记忆里的关键词…', value: query, onChange: (e) => setQuery(e.target.value) }),
          h('button', { onClick: () => setQuery('') }, query ? '清除' : '搜索'),
        ),
        filtered
          ? h('div', { className: 'cmp-card' },
              h('div', { className: 'cmp-card-title' }, `搜索结果 · ${filtered.length} 条`),
              filtered.length === 0
                ? h('div', { className: 'cmp-empty' }, '没有匹配')
                : filtered.slice(0, 30).map((record) => h('div', { key: record.id, className: 'cmp-mem-detail-line' },
                    h('span', { className: 'cmp-kind ' + record.kind }, KIND_LABEL[record.kind] ?? record.kind),
                    h('span', null, record.text),
                  )),
            )
          : h('div', null,
              h('div', { className: 'cmp-mem-tabs' },
                [['daily', '每日'], ['weekly', '周'], ['range', '范围'], ['admin', '管理']].map(([id, label]) =>
                  h('button', {
                    key: id,
                    className: 'cmp-mem-tab' + (tab === id ? ' active' : ''),
                    onClick: () => setTab(id),
                  }, label)),
              ),
              tab === 'daily'
                ? h(DailyMemory, { memories: active })
                : tab === 'weekly'
                  ? h(WeeklyMemory, { memories: active })
                  : tab === 'admin'
                    ? h(MemoryAdmin, { data, reload, onError })
                    : h(RangeMemory, { memories: active }),
            ),
      )
    }

    function DailyMemory({ memories }) {
      const now = new Date()
      const [month, setMonth] = useState({ y: now.getFullYear(), m: now.getMonth() })
      const [selected, setSelected] = useState(null)
      const byDay = useMemo(() => {
        const map = new Map()
        for (const record of memories) {
          const key = dayKey(record.createdAt)
          if (!map.has(key)) map.set(key, [])
          map.get(key).push(record)
        }
        return map
      }, [memories])

      const blanks = new Date(month.y, month.m, 1).getDay()
      const days = new Date(month.y, month.m + 1, 0).getDate()
      const todayKey = dayKey(now)
      const cells = []
      for (let i = 0; i < blanks; i += 1) cells.push(h('div', { key: `b${i}`, className: 'cmp-mem-cal-cell cmp-mem-cal-blank' }))
      for (let dd = 1; dd <= days; dd += 1) {
        const key = `${month.y}-${pad(month.m + 1)}-${pad(dd)}`
        const has = byDay.has(key)
        cells.push(h('div', {
          key,
          className: 'cmp-mem-cal-cell cmp-mem-cal-day' + (has ? ' has-data' : '') + (key === todayKey ? ' today' : '') + (key === selected ? ' selected' : ''),
          onClick: has ? () => setSelected(key) : undefined,
        },
          String(dd),
          h('span', { className: 'cmp-mem-cal-dot' + (has ? ' has-mem' : '') }),
        ))
      }

      const records = selected ? byDay.get(selected) ?? [] : null
      return h('div', { className: 'cmp-card' },
        h('div', { className: 'cmp-mem-cal-head' },
          h('button', { onClick: () => setMonth(({ y, m }) => (m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 })) }, '上个月'),
          h('span', null, `${month.y} 年 ${month.m + 1} 月`),
          h('button', { onClick: () => setMonth(({ y, m }) => (m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 })) }, '下个月'),
        ),
        h('div', { className: 'cmp-mem-calendar' },
          DOW.map((d) => h('div', { key: d, className: 'cmp-mem-cal-cell cmp-mem-cal-dow' }, d)),
          cells,
        ),
        records
          ? h('div', { className: 'cmp-mem-day-detail' },
              h('div', { className: 'cmp-mem-detail-head' }, `${selected} · ${records.length} 条`),
              records.length === 0
                ? h('div', { className: 'cmp-empty' }, '这一天没有记忆')
                : records.map((record) => h('div', { key: record.id, className: 'cmp-mem-detail-line' },
                    h('span', { className: 'cmp-kind ' + record.kind }, KIND_LABEL[record.kind] ?? record.kind),
                    h('span', null, record.text),
                  )),
            )
          : h('div', { className: 'cmp-hint', style: { textAlign: 'center' } }, '点有绿点的日期查看当天记忆'),
      )
    }

    function WeeklyMemory({ memories }) {
      const groups = useMemo(() => {
        const map = new Map()
        for (const record of memories) {
          const key = weekKey(record.createdAt)
          if (!map.has(key)) map.set(key, [])
          map.get(key).push(record)
        }
        return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
      }, [memories])
      if (groups.length === 0) return h('div', { className: 'cmp-empty' }, '还没有记忆')
      return h('div', { className: 'cmp-mem-week-list' },
        groups.map(([key, items]) => h('div', { key, className: 'cmp-mem-week-card' },
          h('div', { className: 'cmp-mem-week-key' }, `${key} 起这一周 · ${items.length} 条`),
          items.slice(0, 6).map((record) => h('div', { key: record.id, className: 'cmp-mem-detail-line' },
            h('span', { className: 'cmp-kind ' + record.kind }, KIND_LABEL[record.kind] ?? record.kind),
            h('span', null, record.text),
          )),
        )),
      )
    }

    function RangeMemory({ memories }) {
      const groups = useMemo(() => {
        const map = new Map()
        for (const record of memories) {
          if (!map.has(record.kind)) map.set(record.kind, [])
          map.get(record.kind).push(record)
        }
        return [...map.entries()]
      }, [memories])
      if (groups.length === 0) return h('div', { className: 'cmp-empty' }, '还没有记忆')
      return h('div', { className: 'cmp-mem-week-list' },
        groups.map(([kind, items]) => h('div', { key: kind, className: 'cmp-mem-week-card' },
          h('div', { className: 'cmp-mem-week-key' }, `${KIND_LABEL[kind] ?? kind} · ${items.length} 条`),
          items.slice(0, 12).map((record) => h('div', { key: record.id, className: 'cmp-mem-detail-line' },
            h('b', { style: { color: '#999', fontWeight: 400, fontSize: 12 } }, dayKey(record.createdAt)),
            h('span', null, record.text),
          )),
        )),
      )
    }

    function MemoryTools({ data, reload, onError }) {
      const settings = data.settings ?? {}
      const [draft, setDraft] = useState(() => ({
        memory: { ...(settings.memory ?? {}) },
        tools: { ...(settings.tools ?? {}) },
        embedding: { ...(settings.embedding ?? {}) },
        strategy: settings.extraction?.strategy ?? 'heuristic',
      }))
      const [status, setStatus] = useState('')
      const [probe, setProbe] = useState(null)
      const [embeddingOnline, setEmbeddingOnline] = useState(null)
      const [discovered, setDiscovered] = useState(null)
      const [busy, setBusy] = useState(false)

      // 进页面就探一次向量服务：只看「连上没有」，不做任何写操作
      useEffect(() => {
        let alive = true
        const cfg = draft.embedding ?? {}
        if (!cfg.url && !cfg.model) {
          setEmbeddingOnline({ ok: false, text: '未配置' })
          return () => { alive = false }
        }
        ;(async () => {
          try {
            const value = await callApi('embedding.probe', cfg)
            if (!alive) return
            setEmbeddingOnline(value?.ok
              ? { ok: true, text: `在线${Number.isInteger(value.dim) ? ` · ${value.dim} 维` : ''}` }
              : { ok: false, text: '连不上' })
          } catch {
            if (alive) setEmbeddingOnline({ ok: false, text: '连不上' })
          }
        })()
        return () => { alive = false }
      }, [draft.embedding?.url, draft.embedding?.model])

      const save = async (patch) => {
        setBusy(true)
        try {
          await callApi('settings.update', patch)
          const fresh = await callApi('settings.get')
          setDraft((previous) => ({
            memory: fresh.memory ?? previous.memory,
            embedding: fresh.embedding ?? previous.embedding,
            tools: fresh.tools ?? previous.tools,
            strategy: fresh.extraction?.strategy ?? previous.strategy,
          }))
          await reload()
          setStatus('已保存')
        } catch (error) {
          onError(error.message)
          setStatus('保存失败')
        } finally {
          setBusy(false)
        }
      }

      const setMemory = (patch) => setDraft({ ...draft, memory: { ...draft.memory, ...patch } })
      const setEmbedding = (patch) => setDraft({ ...draft, embedding: { ...draft.embedding, ...patch } })

      const runProbe = async () => {
        setBusy(true)
        setProbe(null)
        try {
          setProbe(await callApi('embedding.probe', draft.embedding))
        } catch (error) {
          setProbe({ ok: false, reason: error.message })
        } finally {
          setBusy(false)
        }
      }

      const runBackfill = async () => {
        setBusy(true)
        try {
          const result = await callApi('embedding.backfill', { limit: 500 })
          setProbe({ ok: result.ok, reason: result.ok ? `已补 ${result.embedded} 条，剩 ${result.remaining}` : result.reason })
        } catch (error) {
          setProbe({ ok: false, reason: error.message })
        } finally {
          setBusy(false)
        }
      }

      const runConsolidate = async () => {
        setBusy(true)
        try {
          const result = await callApi('memory.consolidate', { days: draft.memory.consolidateDays })
          setStatus(result.ok ? `已归纳 ${result.from} 条事件` : result.reason)
          await reload()
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy(false)
        }
      }

      return h('div', { className: 'cmp-card' },
        h('div', { className: 'cmp-card-title' }, '记忆维护'),
        h(Switch, {
          checked: Boolean(draft.memory.retentionEnabled),
          onChange: (v) => setMemory({ retentionEnabled: v }),
          label: '启用遗忘',
          hint: '超过天数的低重要度事件会被归档（不再注入）',
        }),
        h('div', { className: 'cmp-field' },
          h('span', null, '保留天数'),
          h('input', { type: 'number', value: draft.memory.retentionDays, onChange: (e) => setMemory({ retentionDays: e.target.value === '' ? '' : Number(e.target.value) }) }),
        ),
        h('div', { className: 'cmp-field' },
          h('span', null, '归档阈值'),
          h('input', { type: 'number', step: '0.05', value: draft.memory.minImportance, onChange: (e) => setMemory({ minImportance: e.target.value === '' ? '' : Number(e.target.value) }) }),
        ),
        h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end' } },
          h('button', {
            className: 'cmp-btn', disabled: busy,
            onClick: () => save({ memory: draft.memory }),
          }, '保存遗忘设置'),
        ),

        h(Switch, {
          checked: draft.memory?.canon?.enabled !== false,
          onChange: (v) => {
            const nextMemory = { ...draft.memory, canon: { ...(draft.memory?.canon ?? {}), enabled: v } }
            setDraft({ ...draft, memory: nextMemory })
            void save({ memory: nextMemory })
          },
          label: '允许角色编自己的设定',
          hint: '写入 [角色设定]，与事实分开；涉及用户的内容不会写入',
        }),

        h('div', { className: 'cmp-card-sub' }, '🔁 归纳'),
        h('p', { className: 'cmp-hint' }, '把最近 N 天的事件交给模型归纳成一条反思，注入时显示为「角色想法」。'),
        h('div', { className: 'cmp-field' },
          h('span', null, '归纳天数'),
          h('input', { type: 'number', value: draft.memory.consolidateDays, onChange: (e) => setMemory({ consolidateDays: e.target.value === '' ? '' : Number(e.target.value) }) }),
        ),
        h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end' } },
          h('button', { className: 'cmp-btn primary', disabled: busy, onClick: runConsolidate }, '归纳最近事件'),
        ),

        h('div', { className: 'cmp-card-sub', style: { display: 'flex', alignItems: 'center', gap: 8 } },
          '🧠 向量检索',
          embeddingOnline
            ? h('span', {
              style: {
                fontSize: 11, padding: '1px 6px', borderRadius: 10,
                color: embeddingOnline.ok ? '#07c160' : '#c33',
                border: `1px solid ${embeddingOnline.ok ? '#07c160' : '#c33'}`,
                opacity: embeddingOnline.ok ? 1 : 0.75,
              },
            }, embeddingOnline.ok ? `● ${embeddingOnline.text}` : `○ ${embeddingOnline.text}`)
            : null,
        ),
        h('p', { className: 'cmp-hint' }, '填本地 OpenAI 兼容地址（如 llama.cpp / LM Studio 的 /v1），先点检测，通过后再启用。'),
        h('div', { className: 'cmp-field' },
          h('span', null, '地址'),
          h('input', { value: draft.embedding.url ?? '', placeholder: '自动检测，或 http://127.0.0.1:1235', onChange: (e) => setEmbedding({ url: e.target.value }) }),
        ),
        h('div', { className: 'cmp-field' },
          h('span', null, '模型'),
          h('input', { value: draft.embedding.model ?? '', placeholder: 'bge-m3 / nomic-embed', onChange: (e) => setEmbedding({ model: e.target.value }) }),
        ),
        h('div', { className: 'cmp-field' },
          h('span', null, '维度'),
          h('input', { type: 'number', value: draft.embedding.dimensions ?? 1024, onChange: (e) => setEmbedding({ dimensions: e.target.value === '' ? '' : Number(e.target.value) }) }),
        ),
        h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end', gap: 8 } },
          h('button', {
            className: 'cmp-btn', disabled: busy,
            onClick: async () => {
              setBusy(true)
              setProbe(null)
              try {
                const value = await callApi('embedding.discover')
                setDiscovered(value.found ?? [])
                if ((value.found ?? []).length > 0) {
                  const first = value.found[0]
                  setDraft({ ...draft, embedding: { ...draft.embedding, url: first.url, model: first.model, dimensions: first.dim } })
                  setProbe({ ok: true, reason: '发现 ' + value.found.length + ' 个服务，已填入第一个，可下拉换' })
                } else {
                  setProbe({ ok: false, reason: '没发现本地 embedding 服务' })
                }
              } catch (error) {
                setProbe({ ok: false, reason: error.message })
              } finally {
                setBusy(false)
              }
            },
          }, '自动检测'),
          h('button', { className: 'cmp-btn', disabled: busy, onClick: runProbe }, '检测'),
          h('button', {
            className: 'cmp-btn primary', disabled: busy,
            onClick: async () => {
              await save({ embedding: { ...draft.embedding, mode: 'external' } })
              await runBackfill()
            },
          }, '启用并回填'),
          h('button', {
            className: 'cmp-btn', disabled: busy,
            onClick: () => save({ embedding: { ...draft.embedding, mode: 'off' } }),
          }, '关闭'),
          h('button', {
            className: 'cmp-btn', disabled: busy,
            onClick: async () => {
              setBusy(true)
              try {
                await callApi('embedding.globalSet', { ...draft.embedding, mode: 'external' })
                setProbe({ ok: true, reason: '已设为全局默认：新会话自动使用这套向量配置' })
              } catch (error) {
                setProbe({ ok: false, reason: error.message })
              } finally {
                setBusy(false)
              }
            },
          }, '设为全局默认'),
          h('button', {
            className: 'cmp-btn', disabled: busy,
            onClick: async () => {
              setBusy(true)
              setProbe(null)
              try {
                const result = await callApi('embedding.reembed', { limit: 500 })
                setProbe({ ok: result.ok, reason: result.ok ? `已重算 ${result.embedded}/${result.total}` : result.reason })
              } catch (error) {
                setProbe({ ok: false, reason: error.message })
              } finally {
                setBusy(false)
              }
            },
          }, '重算全部'),
        ),
        (discovered ?? []).length > 0
          ? h('div', { className: 'cmp-field' },
              h('span', null, '发现'),
              h('select', {
                style: { flex: 1, border: 'none', background: 'transparent', fontSize: 13, outline: 'none' },
                value: `${draft.embedding.url}|${draft.embedding.model}`,
                onChange: (e) => {
                  const [url, model] = e.target.value.split('|')
                  const hit = discovered.find((item) => item.url === url && item.model === model)
                  setDraft({ ...draft, embedding: { ...draft.embedding, url, model, dimensions: hit?.dim ?? draft.embedding.dimensions } })
                },
              }, discovered.map((item) => h('option', { key: item.url + item.model, value: `${item.url}|${item.model}` }, `${item.url} · ${item.model} · ${item.dim}维`))),
            )
          : null,
        probe
          ? h('p', { className: 'cmp-hint', style: { color: probe.ok ? '#07c160' : '#c33' } },
              probe.ok && Number.isInteger(probe.dim)
                ? `检测通过：模型 ${probe.modelId ?? '未知'}，维度 ${probe.dim}，延迟 ${probe.latencyMs ?? '?'}ms，语义差 ${Number(probe.gap ?? 0).toFixed(3)}`
                : `${probe.ok ? '提示' : '检测失败'}：${probe.reason}`)
          : null,

        h('div', { className: 'cmp-card-sub' }, '🛠 记忆工具'),
        h(Switch, {
          checked: Boolean(draft.tools?.memory),
          onChange: (v) => save({ tools: { memory: v } }),
          label: '允许模型读写记忆',
          hint: '开启后注册 memory_search / memory_add / memory_update 三个工具；默认关闭',
        }),

        h('div', { className: 'cmp-card-sub' }, '✂️ 抽取策略'),
        h('div', { className: 'cmp-field' },
          h('span', null, '策略'),
          h('select', {
            value: draft.strategy,
            onChange: (e) => { setDraft({ ...draft, strategy: e.target.value }); save({ extraction: { strategy: e.target.value } }) },
            style: { flex: 1, border: 'none', background: 'transparent', fontSize: 14, outline: 'none' },
          },
            h('option', { value: 'heuristic' }, '规则（最快）'),
            h('option', { value: 'hybrid' }, '规则 + LLM 混合（推荐）'),
            h('option', { value: 'llm' }, 'LLM（最准，慢）'),
          ),
        ),
        status ? h('p', { className: 'cmp-hint' }, status) : null,
      )
    }

    function MemoryAdmin({ data, reload, onError }) {
      const [editing, setEditing] = useState(null)
      const [text, setText] = useState('')
      const [importance, setImportance] = useState(0.6)
      const [kind, setKind] = useState('fact')
      const [dueAt, setDueAt] = useState('')
      const [pinned, setPinned] = useState(false)
      const [draft, setDraft] = useState({ kind: 'fact', text: '' })
      const [busy, setBusy] = useState(false)
      const [filter, setFilter] = useState('all')
      const [q, setQ] = useState('')
      const [notice, setNotice] = useState('')
      const [gapPreview, setGapPreview] = useState(null)
      const [gapBusy, setGapBusy] = useState(false)
      const fileRef = useRef(null)
      const active = data.memories.filter((m) => !m.validTo)
      const pinnedCount = active.filter((m) => m.pinned).length
      const query = q.trim().toLowerCase()
      const visible = active.filter((record) => {
        if (filter === 'pinned' && record.pinned !== true) return false
        if (filter !== 'all' && filter !== 'pinned' && record.kind !== filter) return false
        if (!query) return true
        if (record.text.toLowerCase().includes(query)) return true
        return (record.initials ?? '').includes(query)
      })

      const run = async (fn) => {
        setBusy(true)
        try { await fn(); await reload() } catch (e) { onError(e.message) } finally { setBusy(false) }
      }

      const openEditor = (record) => {
        setEditing(record.id)
        setText(record.text)
        setImportance(record.importance)
        setKind(record.kind)
        setPinned(record.pinned === true)
        setDueAt(record.dueAt ? String(record.dueAt).slice(0, 16) : '')
      }

      const closeEditor = () => setEditing(null)

      return h('div', null,
        h(MemoryTools, { data, reload, onError }),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-row', style: { justifyContent: 'space-between', marginBottom: 8 } },
            h('div', { className: 'cmp-card-title', style: { margin: 0 } }, `管理 · ${active.length} 条有效 · ${pinnedCount} 条置顶`),
            h('div', { className: 'cmp-row', style: { gap: 6 } },
              h('button', {
                className: 'cmp-btn', disabled: busy,
                onClick: async () => {
                  try {
                    const value = await callApi('memory.export')
                    const blob = new Blob([value.jsonl ?? ''], { type: 'application/jsonl' })
                    const url = URL.createObjectURL(blob)
                    const anchor = document.createElement('a')
                    anchor.href = url
                    anchor.download = `companion-memories-${new Date().toISOString().slice(0, 10)}.jsonl`
                    anchor.click()
                    URL.revokeObjectURL(url)
                  } catch (error) { onError(error.message) }
                },
              }, '导出'),
              h('button', {
                className: 'cmp-btn', disabled: busy || gapBusy,
                title: '空白时间对齐器预览：按当前场景 + 6 小时空档跑一次，只算不改',
                onClick: async () => {
                  setGapBusy(true)
                  try {
                    const value = await callApi('reconcile.preview', { gapMinutes: 360 })
                    setGapPreview(value)
                  } catch (error) { onError(error.message) } finally { setGapBusy(false) }
                },
              }, gapBusy ? '推算中…' : '时间对齐'),
              h('button', {
                className: 'cmp-btn', disabled: busy,
                title: '导出诊断包：最近 50 轮对话 + 判断器 + 场景 + 各层日志，提 issue 时附上',
                onClick: async () => {
                  try {
                    const bundle = await callApi('diagnostics.export')
                    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
                    const url = URL.createObjectURL(blob)
                    const anchor = document.createElement('a')
                    anchor.href = url
                    anchor.download = `dsh-shbot-diag-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`
                    anchor.click()
                    URL.revokeObjectURL(url)
                  } catch (error) { onError(error.message) }
                },
              }, '诊断包'),
              h('button', { className: 'cmp-btn', disabled: busy, onClick: () => fileRef.current?.click() }, '导入'),
              h('input', {
                ref: fileRef, type: 'file', accept: '.jsonl,.json,text/plain', style: { display: 'none' },
                onChange: async (event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (!file) return
                  try {
                    const jsonl = await file.text()
                    const result = await callApi('memory.import', { jsonl, mode: 'merge' })
                    await reload()
                    setNotice(`导入完成：新增 ${result.added}，跳过 ${result.skipped}`)
                  } catch (error) { onError(error.message) }
                },
              }),
            ),
          ),
          gapPreview ? h('div', {
            style: {
              marginBottom: 10, padding: 10, borderRadius: 8,
              background: 'rgba(127,127,127,0.08)', fontSize: 12, lineHeight: 1.6,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            },
          },
            h('div', { className: 'cmp-row', style: { justifyContent: 'space-between', marginBottom: 6 } },
              h('span', null, `时间对齐预览 · 间隔 ${gapPreview.gapText ?? '—'} · 把握 ${gapPreview.parsed?.confidence ?? '无'} · ${gapPreview.ms ?? 0}ms`),
              h('button', { className: 'cmp-btn', onClick: () => setGapPreview(null) }, '关闭'),
            ),
            h('div', null, gapPreview.ok
              ? (gapPreview.decision?.advance
                ? `会改场景 → ${JSON.stringify(gapPreview.decision.advance)}`
                : `不改场景（${gapPreview.decision?.reason ?? '—'}）`)
              : `没有结论：${gapPreview.error ?? '解析失败'}`),
            gapPreview.block ? h('div', { style: { marginTop: 6, opacity: 0.85 } }, gapPreview.block) : null,
          ) : null,
          h('div', { className: 'cmp-search-box' },
            h('input', {
              placeholder: '搜索正文 / 首字母（sj=手机）',
              value: q,
              onChange: (e) => setQ(e.target.value),
            }),
            h('button', { onClick: () => setQ('') }, q ? '清除' : '搜索'),
          ),
          h('div', { className: 'cmp-mem-tabs' },
            [['all', '全部'], ['fact', '事实'], ['episode', '事件'], ['commitment', '约定'], ['reflection', '反思'], ['canon', '设定'], ['pinned', '置顶']]
              .map(([id, label]) => h('button', {
                key: id,
                className: 'cmp-mem-tab' + (filter === id ? ' active' : ''),
                onClick: () => setFilter(id),
              }, label)),
          ),
          h('div', { className: 'cmp-row', style: { marginBottom: 8 } },
            h('input', {
              placeholder: '新记忆，例如：你喜欢吉他', value: draft.text,
              onChange: (e) => setDraft({ ...draft, text: e.target.value }),
              style: { flex: 1, border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14, outline: 'none' },
            }),
            h('select', {
              value: draft.kind,
              onChange: (e) => setDraft({ ...draft, kind: e.target.value }),
              style: { border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14 },
            }, Object.entries(KIND_LABEL).map(([k, label]) => h('option', { key: k, value: k }, label))),
            h('button', {
              className: 'cmp-btn primary', disabled: busy || !draft.text.trim(),
              onClick: () => run(async () => {
                await callApi('memory.add', { kind: draft.kind, text: draft.text.trim(), importance: 0.6 })
                setDraft({ ...draft, text: '' })
              }),
            }, '添加'),
          ),
          notice ? h('p', { className: 'cmp-hint', style: { color: '#07c160' } }, notice) : null,
          visible.length === 0
            ? h('div', { className: 'cmp-empty' }, '没有匹配的记忆')
            : visible.map((record) => h('div', { key: record.id, className: 'cmp-mem-detail-line', style: { alignItems: 'flex-start' } },
                h('span', { className: 'cmp-kind ' + record.kind }, KIND_LABEL[record.kind] ?? record.kind),
                h('span', { className: 'cmp-grow' },
                  record.text,
                  record.dueAt ? h('span', { className: 'cmp-hint', style: { display: 'block', margin: '2px 0 0' } }, `日期：${String(record.dueAt).slice(0, 10)}`) : null,
                ),
                h('button', {
                  className: 'cmp-btn', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => run(() => callApi('memory.update', { id: record.id, pinned: !record.pinned })),
                }, record.pinned ? '取消置顶' : '置顶'),
                h('button', {
                  className: 'cmp-btn', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => openEditor(record),
                }, '编辑'),
              )),
        ),

        editing ? h('div', { className: 'cmp-modal-backdrop' },
          h('div', { className: 'cmp-modal' },
            h('div', { className: 'cmp-card-title' }, '编辑记忆'),
            h('textarea', {
              rows: 3, value: text,
              onChange: (e) => setText(e.target.value),
              style: { width: '100%', border: '1px solid #eef0f3', background: '#f7f8fa', borderRadius: 12, padding: '10px 12px', fontSize: 14, outline: 'none', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, boxSizing: 'border-box' },
            }),
            h('div', { className: 'cmp-field', style: { marginTop: 8 } },
              h('span', null, '类型'),
              h('select', {
                value: kind,
                onChange: (e) => setKind(e.target.value),
                style: { flex: 1, border: 'none', background: 'transparent', fontSize: 14, outline: 'none' },
              }, Object.entries(KIND_LABEL).map(([k, label]) => h('option', { key: k, value: k }, label))),
            ),
            h('div', { className: 'cmp-field' },
              h('span', null, '日期'),
              h('input', {
                type: 'datetime-local', value: dueAt,
                onChange: (e) => setDueAt(e.target.value),
              }),
            ),
            h('div', { className: 'cmp-field' },
              h('span', null, '重要度'),
              h('input', {
                type: 'range', min: 0, max: 1, step: 0.05, value: importance,
                style: { '--val': `${importance * 100}%` },
                onChange: (e) => setImportance(Number(e.target.value)),
              }),
              h('span', { className: 'cmp-pers-dim-val' }, importance.toFixed(2)),
            ),
            h(Switch, { checked: pinned, onChange: setPinned, label: '置顶', hint: '检索时优先入选' }),
            h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end', marginTop: 10 } },
              h('button', {
                className: 'cmp-btn primary', disabled: busy,
                onClick: () => run(async () => {
                  await callApi('memory.update', {
                    id: editing, text, kind, importance, pinned,
                    dueAt: dueAt ? new Date(dueAt).toISOString() : null,
                  })
                  closeEditor()
                }),
              }, '保存'),
              h('button', { className: 'cmp-btn', onClick: closeEditor }, '取消'),
              h('button', {
                className: 'cmp-btn', disabled: busy,
                onClick: () => run(async () => { await callApi('memory.update', { id: editing, enabled: false }); closeEditor() }),
              }, '失效'),
              h('button', {
                className: 'cmp-btn danger', disabled: busy,
                onClick: () => run(async () => { await callApi('memory.remove', { id: editing }); closeEditor() }),
              }, '删除'),
            ),
          ),
        ) : null,
      )
    }

    function EmotionPage({ data, reload, onError }) {
      const build = (source) => ({
        affection: source.affection, trust: source.trust, valence: source.valence,
        arousal: source.arousal, dominance: source.dominance,
      })
      const [draft, setDraft] = useState(() => build(data.state))
      const [status, setStatus] = useState('idle')
      const skipRef = useRef(true)
      const [multiPreview, setMultiPreview] = useState('')
      const [multiLog, setMultiLog] = useState([])
      const [elastic, setElastic] = useState(null)
      const elasticSkip = useRef(true)

      useEffect(() => {
        callApi('settings.get').then((value) => setElastic(value.emotion?.elastic ?? value.settings?.emotion?.elastic ?? null)).catch((error) => onError(error.message))
      }, [])

      useEffect(() => {
        if (!elastic) return undefined
        if (elasticSkip.current) { elasticSkip.current = false; return undefined }
        const timer = setTimeout(() => {
          callApi('settings.update', { emotion: { elastic } }).catch((error) => onError(error.message))
        }, 500)
        return () => clearTimeout(timer)
      }, [elastic])

      useEffect(() => {
        if (skipRef.current) { skipRef.current = false; return undefined }
        setStatus('saving')
        const timer = setTimeout(async () => {
          try {
            const next = await callApi('emotion.set', draft)
            skipRef.current = true
            setDraft(build(next))
            setStatus('saved')
            await reload()
          } catch (error) {
            setStatus('error')
            onError(error.message)
          }
        }, 500)
        return () => clearTimeout(timer)
      }, [draft])

      const reset = async () => {
        if (typeof window !== 'undefined' && !window.confirm('恢复为初始值？当前情绪会被覆盖。')) return
        try {
          const next = await callApi('emotion.reset', {})
          skipRef.current = true
          setDraft(build(next))
          setStatus('saved')
          await reload()
        } catch (error) { onError(error.message) }
      }

      const statusText = { idle: '', saving: '保存中…', saved: '已保存', error: '保存失败' }[status]
      const state = data.state
      const mood = data.label ?? '平淡'

      return h('div', null,
        h('h2', { className: 'cmp-page-title' }, '情绪'),
        h('div', { className: 'cmp-card' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 } },
            h('div', { style: { fontSize: 30 } }, '🙂'),
            h('div', { className: 'cmp-grow' },
              h('div', { style: { fontSize: 18, fontWeight: 600 } }, mood),
              h('div', { className: 'cmp-hint', style: { margin: '2px 0 0' } }, data.expression ?? ''),
            ),
            h('span', { className: 'cmp-affection-badge' }, h('span', { className: 'heart' }, '♥'), String(Math.round(state.affection))),
          ),
          h('div', { className: 'cmp-affection-bar' },
            h('div', { className: 'cmp-affection-fill', style: { width: `${Math.max(2, Math.min(100, state.affection))}%` } })),
        ),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, '角色此刻的情绪'),
          h('div', { className: 'cmp-emotion-list' },
            DIMENSIONS.map(([field, label, min, max, step, format]) => {
              const value = draft[field]
              const ratio = field === 'valence' ? (value + 1) / 2 : field === 'affection' ? value / 100 : value
              return h('div', { key: field, className: 'cmp-field' },
                h('span', null, label),
                h('input', {
                  type: 'range', min, max, step, value,
                  style: { '--val': `${Math.max(0, Math.min(100, ratio * 100))}%` },
                  onChange: (e) => setDraft({ ...draft, [field]: Number(e.target.value) }),
                }),
                h('span', { className: 'cmp-pers-dim-val' }, format(value)),
              )
            }),
          ),
          h('div', { className: 'cmp-row', style: { justifyContent: 'space-between', marginTop: 6 } },
            h('span', { className: 'cmp-status' }, statusText),
            h('button', { className: 'cmp-link', onClick: reset }, '恢复初始值'),
          ),
        ),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, '弹性回归'),
          elastic ? h(React.Fragment, null,
            h(Switch, {
              checked: elastic.enabled !== false,
              onChange: (v) => setElastic({ ...elastic, enabled: v }),
              label: '启用弹性回归',
              hint: '偏离越大回落越快；回落的一部分沉淀为好感/信任',
            }),
            (() => {
              const rows = [
                ['单轮最大变化', 'clamp', 0.05, 1, 0.05, 2, '一句话最多能把心情推多远'],
                ['衰减系数 k', 'k', 0, 2, 0.05, 2, '越大，大偏离回落越快'],
                ['最低回落', 'minStep', 0, 0.1, 0.005, 3, '每轮至少回落多少'],
                ['好感沉淀', 'affectionRetain', 0, 0.5, 0.01, 2, '回落量转成好感的比例'],
                ['信任沉淀', 'trustRetain', 0, 0.2, 0.005, 3, '回落量转成信任的比例'],
                ['标签迟滞', 'labelHysteresis', 0, 0.2, 0.01, 2, '防止心情标签来回跳'],
                ['闲置半衰期(小时)', 'idleHalfLifeHours', 0.5, 48, 0.5, 1, '长时间不说话时按小时回落'],
              ]
              return rows.map(([label, key, min, max, step, digits, hint]) => h(React.Fragment, { key },
                h('label', { className: 'cmp-field' },
                  h('span', null, label),
                  h('input', {
                    type: 'number', min, max, step,
                    value: elastic[key],
                    onChange: (e) => setElastic({ ...elastic, [key]: e.target.value === '' ? '' : Number(e.target.value) }),
                  }),
                  h('span', { className: 'cmp-pers-dim-val' }, Number(elastic[key] ?? 0).toFixed(digits)),
                ),
                h('p', { className: 'cmp-hint' }, hint),
              ))
            })(),
            h('p', { className: 'cmp-hint' }, '修改后下一轮生效；关闭则回到固定半衰期。'),
          ) : h('div', { className: 'cmp-empty' }, '正在读取…'),
        ),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, '情绪轮廓（由五维换算）'),
          h(Radar, { values: draft }),
        ),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, '最近评价'),
          (data.appraisals ?? []).length === 0
            ? h('div', { className: 'cmp-empty' }, '还没有评价记录')
            : (data.appraisals ?? []).slice(0, 10).map((item) => h('div', { key: item.id, className: 'cmp-mem-detail-line' },
                h('span', { className: 'cmp-kind' }, item.source === 'llm' ? 'LLM' : '规则'),
                h('span', null, `${item.reason || '（无理由）'} · ${Object.entries(item.delta ?? {}).map(([k, v]) => `${k}${v > 0 ? '+' : ''}${v}`).join(' ')}`),
              )),
        ),
      )
    }

    function MessagingPage({ data, onError }) {
      const [draft, setDraft] = useState(null)
      const [status, setStatus] = useState('idle')
      const skipRef = useRef(true)
      const busPeers = useMemo(
        () => (data?.peers ?? []).filter((peer) => peer && peer.id && peer.id !== data?.characterId),
        [data],
      )

      useEffect(() => {
        callApi('settings.get').then((value) => setDraft(value)).catch((error) => onError(error.message))
      }, [])

      useEffect(() => {
        if (!draft) return undefined
        if (skipRef.current) {
          skipRef.current = false
          return undefined
        }
        setStatus('saving')
        const timer = setTimeout(async () => {
          try {
            await callApi('settings.update', draft)
            setStatus('saved')
          } catch (error) {
            setStatus('error')
            onError(error.message)
          }
        }, 500)
        return () => clearTimeout(timer)
      }, [draft])

      if (!draft) return h('div', null, h('h2', { className: 'cmp-page-title' }, '消息'), h('div', { className: 'cmp-empty' }, '正在读取…'))

      const msg = (patch) => setDraft({ ...draft, messaging: { ...draft.messaging, ...patch } })
      const rhy = (patch) => setDraft({ ...draft, rhythm: { ...draft.rhythm, ...patch } })
      const bus = (patch) => setDraft({ ...draft, bus: { ...(draft.bus ?? {}), ...patch } })
      const follow = (patch) => setDraft({ ...draft, messaging: { ...draft.messaging, followUp: { ...(draft.messaging.followUp ?? {}), ...patch } } })
      const pro = (patch) => setDraft({ ...draft, proactive: { ...(draft.proactive ?? {}), ...patch } })
      const statusText = { idle: '', saving: '保存中…', saved: '已保存', error: '保存失败' }[status]

      const field = (label, value, onChange, hint) => h(React.Fragment, null,
        h('label', { className: 'cmp-field' },
          h('span', null, label),
          h('input', { type: 'number', value, onChange: (e) => onChange(e.target.value === '' ? '' : Number(e.target.value)) }),
        ),
        hint ? h('p', { className: 'cmp-hint' }, hint) : null,
      )

      const rangeField = (label, value, onChange, hint) => h(React.Fragment, null,
        h('label', { className: 'cmp-field' },
          h('span', null, label),
          h('input', {
            type: 'range', min: 0, max: 1, step: 0.05, value,
            style: { '--val': `${Number(value) * 100}%` },
            onChange: (e) => onChange(Number(e.target.value)),
          }),
          h('span', { className: 'cmp-pers-dim-val' }, Number(value).toFixed(2)),
        ),
        hint ? h('p', { className: 'cmp-hint' }, hint) : null,
      )

      return h('div', null,
        h('h2', { className: 'cmp-page-title' }, '消息'),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, '⏱️ 回复判定节奏'),
          field('打每一个字的速度(ms)', draft.rhythm.typingCharMs, (v) => rhy({ typingCharMs: v }), '每个字打多久. 默认 280.'),
          field('打字加速(ms/字)', draft.rhythm.typingAccelMs, (v) => rhy({ typingAccelMs: v }), '字越多，每个字越快（每字减这么多）. 默认 20.'),
          h('div', { className: 'cmp-card-sub' }, '📖 阅读停顿'),
          field('阅读最短停顿(ms)', draft.rhythm.readMinMs, (v) => rhy({ readMinMs: v }), '你这次发的话整体至少读这么久（只生效一次），各小段再按字数累加. 默认 2700.'),
          field('阅读每字时间(ms)', draft.rhythm.readCharMs, (v) => rhy({ readCharMs: v }), '每读一个字多久. 默认 400.'),
          field('连读加速(ms/字)', draft.rhythm.readAccelMs, (v) => rhy({ readAccelMs: v }), '字越多读得越快（每字减这么多）. 默认 110.'),
          field('随机抖动(ms)', draft.rhythm.jitterMs, (v) => rhy({ jitterMs: v }), '总等待上随机多加的时间. 默认 3800.'),
          h('div', { className: 'cmp-card-sub' }, '✂️ 内容判定'),
          field('每段最大字数', draft.messaging.maxPartChars, (v) => msg({ maxPartChars: v }), 'API 回复超过这个字数就拆成多条短消息.'),
          h('div', { className: 'cmp-card-sub' }, '🧭 回复判断'),
          field('参考最近几轮', draft.replyPlan?.historyTurns ?? 3, (v) => setDraft({ ...draft, replyPlan: { ...(draft.replyPlan ?? {}), historyTurns: v } }), 'planner 会读最近 N 轮原文，1–6，默认 3'),
          h(Switch, {
            checked: draft.messaging.noStageDirections,
            onChange: (v) => msg({ noStageDirections: v }),
            label: '禁止括号动作',
            hint: '不写“（笑）”这类舞台说明',
          }),
          h(Switch, {
            checked: draft.messaging.emojiEnabled !== false,
            onChange: (v) => msg({ emojiEnabled: v }),
            label: '启用表情',
            hint: '关闭后整轮不会出现 emoji',
          }),
          draft.messaging.emojiEnabled !== false
            ? rangeField('表情概率', draft.messaging.emojiChance, (v) => msg({ emojiChance: v }), '0~1，越高越常带表情. 默认 0.35.')
            : null,
          h('div', { className: 'cmp-card-sub' }, '💬 多条与主动'),
          h(Switch, {
            checked: draft.messaging.followUp?.enabled !== false,
            onChange: (v) => follow({ enabled: v }),
            label: '允许补话',
            hint: '说完一句后，隔几秒再补一句；真消息，不需要拆分主回复',
          }),
          field('补话概率(%)', Math.round((draft.messaging.followUp?.chance ?? 0.35) * 100), (v) => follow({ chance: (Number(v) || 0) / 100 }), '0–100，默认 35'),
          field('每次最多几条', draft.messaging.followUp?.max ?? 2, (v) => follow({ max: v }), '1–3，默认 2'),
          field('补话间隔最小(ms)', draft.messaging.followUp?.gapMinMs ?? 1500, (v) => follow({ gapMinMs: v }), '默认 1500'),
          field('补话间隔最大(ms)', draft.messaging.followUp?.gapMaxMs ?? 4000, (v) => follow({ gapMaxMs: v }), '默认 4000'),
          h(Switch, {
            checked: draft.proactive?.enabled === true,
            onChange: (v) => pro({ enabled: v }),
            label: '允许主动开口',
            hint: '你不说话时她先发一条（要挂由头，默认关闭）',
          }),
          field('静默多久才主动(分钟)', draft.proactive?.idleMinutes ?? 25, (v) => pro({ idleMinutes: v }), '默认 25'),
          field('主动冷却(分钟)', draft.proactive?.cooldownMinutes ?? 90, (v) => pro({ cooldownMinutes: v }), '默认 90'),
          field('每天最多主动几条', draft.proactive?.dailyLimit ?? 3, (v) => pro({ dailyLimit: v }), '默认 3'),
          field('免打扰开始(0-23)', draft.proactive?.quietStart ?? 0, (v) => pro({ quietStart: v }), '默认 0'),
          field('免打扰结束(0-24)', draft.proactive?.quietEnd ?? 7, (v) => pro({ quietEnd: v }), '默认 7'),
          h('div', { className: 'cmp-row', style: { justifyContent: 'flex-start', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              className: 'cmp-btn',
              onClick: async () => {
                try { setMultiPreview((await callApi('multimsg.preview', { kind: 'followup' })).text ?? '') } catch (e) { onError(e.message) }
              },
            }, '预览一条补充'),
            h('button', {
              className: 'cmp-btn',
              onClick: async () => {
                try { setMultiLog((await callApi('multimsg.log')).log ?? []) } catch (e) { onError(e.message) }
              },
            }, '刷新记录'),
          ),
          multiPreview ? h('p', { className: 'cmp-hint' }, '示例：' + multiPreview) : null,
          multiLog.length > 0
            ? h('div', null, multiLog.slice(-5).map((item, index) => h('p', { className: 'cmp-hint', key: index },
              new Date(item.at).toLocaleTimeString('zh-CN') + ' ' + (item.type === 'proactive' ? '主动' : '补话') + ' ' + (item.text || item.reason || ''))))
            : null,
          h('div', { className: 'cmp-card-sub' }, '🔞 成人向'),
          h(Switch, {
            checked: draft.adult?.enabled === true,
            onChange: (v) => {
              if (v && typeof window !== 'undefined' && !window.confirm('仅限成年人；不会绕过服务商审核，只调整提示词。继续？')) return
              setDraft({ ...draft, adult: { ...(draft.adult ?? {}), enabled: v, ageConfirmed: v } })
            },
            label: '允许亲密/情欲内容',
            hint: '仅调整提示词；云端模型仍可能拒绝或截断',
          }),

          h('div', { className: 'cmp-card-sub' }, '🔗 会话互通'),
          h(Switch, {
            checked: draft.bus?.enabled !== false,
            onChange: (v) => bus({ enabled: v }),
            label: '允许角色之间互发消息',
            hint: '发送成功才算发出；对方下一轮处理',
          }),
          field('互通限流(条/分钟)', draft.bus?.ratePerMinute ?? 2, (v) => bus({ ratePerMinute: v }), '每对角色每分钟最多几条，默认 2'),
          busPeers.length === 0
            ? h('p', { className: 'cmp-hint' }, '还没有可联系的角色')
            : h('div', { className: 'cmp-memory-list' }, busPeers.map((peer) => h('div', { key: peer.id, className: 'cmp-mem-detail-line' },
                h('span', { className: 'cmp-kind' }, peer.live ? '在线' : '离线'),
                h('span', null, peer.label + (peer.name !== peer.label ? '（' + peer.name + '）' : '')),
              ))),
          h('div', { className: 'cmp-card-sub' }, '🚫 抗拒词'),
          h('label', { className: 'cmp-field' },
            h('span', null, '抗拒词'),
            h('input', {
              value: (draft.messaging.reluctantWords ?? []).join('，'),
              onChange: (e) => msg({ reluctantWords: e.target.value.split(/[，,]/).map((s) => s.trim()).filter(Boolean) }),
            }),
          ),
          h('p', { className: 'cmp-hint' }, '逗号分隔；命中会小幅掉好感、心情、安全感.'),
          h('div', { className: 'cmp-card-sub' }, '📤 发送判定'),
          field('提前发送阈值(ms)', draft.rhythm.earlySendMs, (v) => rhy({ earlySendMs: v }), '流停顿超过这个值就先显示已有文本.'),
          field('合并窗口(ms)', draft.rhythm.mergeMs, (v) => rhy({ mergeMs: v }), '相邻两条之间小于这个值就合并成一条. 默认 1800.'),
          h(Switch, {
            checked: draft.rhythm.preReplyDelay,
            onChange: (v) => rhy({ preReplyDelay: v }),
            label: '回复前停顿',
            hint: '模拟她读完再回；DSH 会显示正在运行，消息不再秒出',
          }),
          field('最长停顿(ms)', draft.rhythm.maxDelayMs, (v) => rhy({ maxDelayMs: v }), '防止停顿过久. 默认 12000.'),
          h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end' } },
            h('span', { className: 'cmp-status' }, statusText)),
        ),
      )
    }

    function parseVoiceExamples(text) {
      const source = String(text ?? '')
      const matches = [...source.matchAll(/用户[：:]\s*(.+?)\s*\n\s*(?:她|[^\n：:]{1,6})[：:]\s*([\s\S]*?)(?=\n\s*用户[：:]|$)/g)]
      return matches
        .map((match) => ({ user: match[1].trim(), her: match[2].trim() }))
        .filter((item) => item.user && item.her)
    }

    function toPersonaPayload(form) {
      return {
        name: form.name,
        gender: form.gender,
        playerName: form.playerName,
        persona: form.persona,
        brief: form.brief,
        voice: {
          self: form.voiceSelf,
          catchphrases: String(form.voiceCatch ?? '').split(/[，,]/).map((item) => item.trim()).filter(Boolean),
          examples: parseVoiceExamples(form.voiceExamples),
        },
      }
    }

    function PersonaPage({ onError }) {
      const [data, setData] = useState(null)
      const [form, setForm] = useState(null)
      const [status, setStatus] = useState('idle')
      const skipRef = useRef(true)
      const [q, setQ] = useState('')
      const [who, setWho] = useState('all')
      const [draft, setDraft] = useState({ text: '', keys: '', who: 'her' })
      const [editing, setEditing] = useState(null)
      const [editText, setEditText] = useState('')
      const [editKeys, setEditKeys] = useState('')
      const [testText, setTestText] = useState('')
      const [hits, setHits] = useState(null)
      const [suggest, setSuggest] = useState(null)
      const [busy, setBusy] = useState(false)
      const [characters, setCharacters] = useState(null)
      const [charId, setCharId] = useState('')

      const applyData = (value) => {
        setData(value)
        skipRef.current = true
        setForm({
          name: value.profile.name,
          gender: value.profile.gender,
          playerName: value.profile.playerName,
          persona: value.profile.persona,
          brief: value.profile.brief,
          voiceSelf: value.profile.voice?.self ?? '',
          voiceCatch: (value.profile.voice?.catchphrases ?? []).join('，'),
          voiceExamples: (value.profile.voice?.examples ?? []).map((item) => `用户：${item.user}\n她：${item.her}`).join('\n\n'),
        })
      }

      useEffect(() => {
        callApi('persona.get').then(applyData).catch((error) => onError(error.message))
        callApi('character.list').then((value) => {
          setCharacters(value)
          setCharId(value.current)
        }).catch(() => {})
      }, [])

      useEffect(() => {
        if (!form) return undefined
        if (skipRef.current) {
          skipRef.current = false
          return undefined
        }
        setStatus('saving')
        const timer = setTimeout(async () => {
          try {
            applyData(await callApi('persona.update', toPersonaPayload(form)))
            setStatus('saved')
          } catch (error) {
            setStatus('error')
            onError(error.message)
          }
        }, 600)
        return () => clearTimeout(timer)
      }, [form])

      if (!data || !form) return h('div', null, h('h2', { className: 'cmp-page-title' }, '人设'), h('div', { className: 'cmp-empty' }, '正在读取…'))

      const run = async (fn) => {
        setBusy(true)
        try { applyData(await fn()) } catch (error) { onError(error.message) } finally { setBusy(false) }
      }
      const statusText = { idle: '', saving: '保存中…', saved: '已保存', error: '保存失败' }[status]
      const facts = data.profile.facts ?? []
      const query = q.trim().toLowerCase()
      const visible = facts.filter((fact) => {
        if (who !== 'all' && fact.who !== who) return false
        if (!query) return true
        if (fact.text.toLowerCase().includes(query)) return true
        if ((fact.keys ?? []).some((key) => key.toLowerCase().includes(query))) return true
        return (fact.initials ?? '').includes(query)
      })

      return h('div', null,
        h('h2', { className: 'cmp-page-title' }, '人设'),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, '角色档案'),
          h('div', { className: 'cmp-row' },
            h('select', {
              value: charId,
              onChange: (e) => setCharId(e.target.value),
              style: { flex: 1, border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14 },
            }, (characters?.list ?? []).map((id) => h('option', { key: id, value: id }, id))),
            h('button', {
              className: 'cmp-btn primary',
              onClick: async () => {
                try {
                  await callApi('character.switch', { id: charId })
                  window.location.reload()
                } catch (error) { onError(error.message) }
              },
            }, '切换'),
          ),
          h('p', { className: 'cmp-hint' }, '每个角色有独立的记忆、情绪、人设和设置；切换会刷新页面。新建角色：在目录里放一个同名空文件夹即可。'),
        ),

        h('div', { className: 'cmp-mem-tabs' },
          [['cmp-persona-basic', '基础信息'], ['cmp-persona-tone', '人设基调'], ['cmp-persona-facts', '小目条池'], ['cmp-persona-preview', '注入预览'], ['cmp-persona-test', '命中测试']]
            .map(([id, label]) => h('button', {
              key: id,
              className: 'cmp-mem-tab',
              onClick: () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
            }, label)),
        ),
        h('div', { className: 'cmp-card', id: 'cmp-persona-basic' },
          h('div', { className: 'cmp-card-title' }, '基础信息'),
          h('label', { className: 'cmp-field' },
            h('span', null, '角色名称'),
            h('input', { value: form.name, onChange: (e) => setForm({ ...form, name: e.target.value }) }),
          ),
          h('label', { className: 'cmp-field' },
            h('span', null, '角色性别'),
            h('select', {
              value: form.gender,
              onChange: (e) => setForm({ ...form, gender: e.target.value }),
              style: { flex: 1, border: 'none', background: 'transparent', fontSize: 14, outline: 'none' },
            },
              [['female', '女'], ['male', '男'], ['neutral', '中性（TA）']].map(([value, label]) => h('option', { key: value, value }, label)),
            ),
          ),
          h('p', { className: 'cmp-hint' }, '影响提示词里的她/他/TA 称呼'),
          h('label', { className: 'cmp-field', style: { alignItems: 'flex-start' } },
            h('span', null, '角色人设原文'),
            h('textarea', {
              rows: 4, value: form.persona,
              onChange: (e) => setForm({ ...form, persona: e.target.value }),
              style: { flex: 1, border: 'none', background: 'transparent', fontSize: 14, outline: 'none', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 },
            }),
          ),
          h('p', { className: 'cmp-hint' }, '一段人物描述；留空则用默认设定'),
          h('label', { className: 'cmp-field' },
            h('span', null, '你的名字'),
            h('input', { value: form.playerName, onChange: (e) => setForm({ ...form, playerName: e.target.value }) }),
          ),
          h('label', { className: 'cmp-field' },
            h('span', null, '自称'),
            h('input', { value: form.voiceSelf, placeholder: '本小姐', onChange: (e) => setForm({ ...form, voiceSelf: e.target.value }) }),
          ),
          h('p', { className: 'cmp-hint' }, '她会怎么称呼自己；留空则用名字'),
          h('label', { className: 'cmp-field' },
            h('span', null, '口头禅'),
            h('input', { value: form.voiceCatch, placeholder: '好呀好呀，奶茶', onChange: (e) => setForm({ ...form, voiceCatch: e.target.value }) }),
          ),
          h('p', { className: 'cmp-hint' }, '逗号分隔，最多 8 个'),
          h('div', { className: 'cmp-card-sub' }, '示例对话'),
          h('textarea', {
            rows: 5, value: form.voiceExamples,
            placeholder: '用户：你今天好漂亮\n她：突然说这个干嘛。本小姐哪天不漂亮。\n\n用户：帮我个忙\n她：好呀好呀——等等，你又使唤我。',
            onChange: (e) => setForm({ ...form, voiceExamples: e.target.value }),
            style: { width: '100%', border: '1px solid #eef0f3', background: '#f7f8fa', borderRadius: 12, padding: '10px 12px', fontSize: 13, outline: 'none', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, boxSizing: 'border-box' },
          }),
          h('p', { className: 'cmp-hint' }, '每段两行：用户：… / 她：…，空行分隔；示例比规则更能固定口吻'),
          h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end' } },
            h('span', { className: 'cmp-status' }, statusText)),
        ),

        h('div', { className: 'cmp-card', id: 'cmp-persona-tone' },
          h('div', { className: 'cmp-card-title' }, '🧡 人设基调'),
          h('p', { className: 'cmp-hint' }, '只写性格 / 说话风格 / 口头禅；手机、宿舍这类物件别写这里，放小目条池。'),
          h('textarea', {
            rows: 3, value: form.brief,
            onChange: (e) => setForm({ ...form, brief: e.target.value }),
            placeholder: '性格慢热，熟了之后话很多…',
            style: { width: '100%', border: '1px solid #eef0f3', background: '#f7f8fa', borderRadius: 12, padding: '10px 12px', fontSize: 14, outline: 'none', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, boxSizing: 'border-box' },
          }),
          h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end', marginTop: 8 } },
            h('button', {
              className: 'cmp-btn', disabled: busy,
              onClick: async () => {
                setBusy(true)
                try { setSuggest(await callApi('persona.suggest')) } catch (error) { onError(error.message) } finally { setBusy(false) }
              },
            }, '🪄 AI 补全'),
          ),
          suggest
            ? h('div', { className: 'cmp-edit' },
                h('div', { className: 'cmp-hint', style: { marginTop: 0 } }, '建议的基调：'),
                h('div', { className: 'cmp-mem-detail-line' }, suggest.brief || '（无）'),
                h('button', {
                  className: 'cmp-btn primary', style: { marginTop: 6 },
                  onClick: () => { setForm({ ...form, brief: suggest.brief }); setSuggest(null) },
                }, '采纳基调'),
                (suggest.facts ?? []).length > 0 ? h('div', { style: { marginTop: 8 } },
                  h('div', { className: 'cmp-hint', style: { marginTop: 0 } }, '建议的小目条：'),
                  suggest.facts.map((fact, index) => h('div', { key: index, className: 'cmp-mem-detail-line' },
                    h('span', { className: 'cmp-grow' }, fact.text),
                    h('button', {
                      className: 'cmp-btn', style: { padding: '2px 8px', fontSize: 12 },
                      onClick: () => run(() => callApi('facts.add', { text: fact.text, keys: fact.keys, who: 'her' })),
                    }, '采纳'),
                  )),
                ) : null,
              )
            : null,
        ),

        h('div', { className: 'cmp-card', id: 'cmp-persona-facts' },
          h('div', { className: 'cmp-card-title' }, '小目条池'),
          h('div', { className: 'cmp-search-box' },
            h('input', { placeholder: '搜索正文 / 关键词 / 首字母（sj=手机）', value: q, onChange: (e) => setQ(e.target.value) }),
            h('button', { onClick: () => setQ('') }, q ? '清除' : '搜索'),
          ),
          h('div', { className: 'cmp-mem-tabs' },
            [['all', '全部'], ['her', '她'], ['you', '你']].map(([id, label]) =>
              h('button', { key: id, className: 'cmp-mem-tab' + (who === id ? ' active' : ''), onClick: () => setWho(id) }, label)),
          ),
          h('div', { className: 'cmp-row', style: { marginBottom: 8 } },
            h('input', {
              placeholder: '新条目，如：手机:你送的 iPhone', value: draft.text,
              onChange: (e) => setDraft({ ...draft, text: e.target.value }),
              style: { flex: 1, border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14, outline: 'none' },
            }),
            h('input', {
              placeholder: '关键词，逗号分隔', value: draft.keys,
              onChange: (e) => setDraft({ ...draft, keys: e.target.value }),
              style: { flex: '0 0 160px', border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14, outline: 'none' },
            }),
            h('select', {
              value: draft.who, onChange: (e) => setDraft({ ...draft, who: e.target.value }),
              style: { border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14 },
            }, h('option', { value: 'her' }, '她'), h('option', { value: 'you' }, '你')),
            h('button', {
              className: 'cmp-btn primary', disabled: busy || !draft.text.trim(),
              onClick: () => run(async () => {
                const value = await callApi('facts.add', { text: draft.text, keys: draft.keys.split(/[，,]/).map((s) => s.trim()).filter(Boolean), who: draft.who })
                setDraft({ text: '', keys: '', who: draft.who })
                return value
              }),
            }, '添加'),
          ),
          visible.length === 0
            ? h('div', { className: 'cmp-empty' }, '没有匹配的条目')
            : visible.map((fact) => h('div', { key: fact.id, className: 'cmp-mem-detail-line', style: { alignItems: 'flex-start', opacity: fact.enabled ? 1 : 0.45 } },
                h('span', { className: 'cmp-kind ' + (fact.who === 'you' ? 'fact' : 'episode') }, fact.who === 'you' ? '你' : '她'),
                h('span', { className: 'cmp-grow' }, fact.text, (fact.keys ?? []).length ? h('span', { className: 'cmp-hint', style: { display: 'block', margin: '2px 0 0' } }, '关键词：' + fact.keys.join('、')) : null),
                h('button', {
                  className: 'cmp-btn', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => run(() => callApi('facts.update', { id: fact.id, enabled: !fact.enabled })),
                }, fact.enabled ? '停用' : '启用'),
                h('button', {
                  className: 'cmp-btn', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => {
                    if (editing === fact.id) { setEditing(null); return }
                    setEditing(fact.id); setEditText(fact.text); setEditKeys((fact.keys ?? []).join('，'))
                  },
                }, editing === fact.id ? '收起' : '编辑'),
                h('button', {
                  className: 'cmp-btn danger', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => run(() => callApi('facts.remove', { id: fact.id })),
                }, '删除'),
              )),
          editing ? h('div', { className: 'cmp-edit' },
            h('input', {
              value: editText, onChange: (e) => setEditText(e.target.value),
              style: { width: '100%', border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14, outline: 'none', boxSizing: 'border-box' },
            }),
            h('input', {
              value: editKeys, onChange: (e) => setEditKeys(e.target.value),
              placeholder: '关键词，逗号分隔',
              style: { width: '100%', marginTop: 6, border: '1px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 14, outline: 'none', boxSizing: 'border-box' },
            }),
            h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end', marginTop: 8 } },
              h('button', {
                className: 'cmp-btn primary', disabled: busy,
                onClick: () => run(async () => {
                  const value = await callApi('facts.update', { id: editing, text: editText, keys: editKeys.split(/[，,]/).map((s) => s.trim()).filter(Boolean) })
                  setEditing(null)
                  return value
                }),
              }, '保存'),
            ),
          ) : null,
        ),

        h('div', { className: 'cmp-card', id: 'cmp-persona-preview' },
          h('div', { className: 'cmp-card-title' }, '📋 原文合并视图'),
          h('textarea', {
            rows: 7, readOnly: true, value: data.preview,
            style: { width: '100%', background: '#f7f8fa', border: '1px solid #eef0f3', borderRadius: 12, padding: '10px 12px', fontSize: 13, lineHeight: 1.5, fontFamily: 'inherit', boxSizing: 'border-box' },
          }),
          h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end', marginTop: 8 } },
            h('button', {
              className: 'cmp-btn',
              onClick: async () => {
                try { await navigator.clipboard.writeText(data.preview) } catch { /* 忽略 */ }
              },
            }, '复制全文'),
          ),
        ),

        h('div', { className: 'cmp-card', id: 'cmp-persona-test' },
          h('div', { className: 'cmp-card-title' }, '🔍 命中测试'),
          h('div', { className: 'cmp-search-box' },
            h('input', { placeholder: '输入一句话，看会命中哪些小目条', value: testText, onChange: (e) => setTestText(e.target.value) }),
            h('button', {
              onClick: async () => {
                try { setHits((await callApi('persona.match', { text: testText })).facts) } catch (error) { onError(error.message) }
              },
            }, '测试'),
          ),
          hits
            ? (hits.length === 0
                ? h('div', { className: 'cmp-hint' }, '没有命中，会走兜底的前几条')
                : hits.map((fact) => h('div', { key: fact.id, className: 'cmp-mem-detail-line' },
                    h('span', { className: 'cmp-kind ' + (fact.who === 'you' ? 'fact' : 'episode') }, fact.who === 'you' ? '你' : '她'),
                    h('span', null, fact.text),
                  )))
            : h('div', { className: 'cmp-hint' }, '输入后点测试'),
        ),

        (data.pending ?? []).length > 0
          ? h('div', { className: 'cmp-card' },
              h('div', { className: 'cmp-card-title' }, '⏳ 待确认的设定更新'),
              data.pending.map((item) => h('div', { key: item.id, className: 'cmp-mem-detail-line' },
                h('span', { className: 'cmp-grow' }, `${item.text}（${item.reason}）`),
                h('button', {
                  className: 'cmp-btn primary', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => run(() => callApi('pending.accept', { id: item.id })),
                }, '采纳'),
                h('button', {
                  className: 'cmp-btn', style: { padding: '2px 8px', fontSize: 12 },
                  onClick: () => run(() => callApi('pending.reject', { id: item.id })),
                }, '忽略'),
              )),
            )
          : null,
      )
    }

    function TypingPill() {
      const [typing, setTyping] = useState(false)
      useEffect(() => {
        let stopped = false
        const tick = async () => {
          try {
            const value = await callApi("typing.get")
            if (!stopped) setTyping((value.typing ?? []).length > 0)
          } catch {
            if (!stopped) setTyping(false)
          }
        }
        void tick()
        const timer = setInterval(tick, 900)
        return () => {
          stopped = true
          clearInterval(timer)
        }
      }, [])
      if (!typing) return null
      return h("span", { className: "cmp-typing" }, h("span", { className: "dot" }), "打字中…")
    }

    function SessionsPage({ onSwitch, onError }) {
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [status, setStatus] = useState('')
      const backupRef = useRef(null)
      const targetRef = useRef(null)

      const load = async () => {
        try {
          setData(await callApi('sessions.list'))
        } catch (error) {
          onError(error.message)
        }
      }

      useEffect(() => { void load() }, [])

      const run = async (fn, message) => {
        setBusy(true)
        try {
          await fn()
          setStatus(message)
          await load()
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy(false)
        }
      }

      const current = currentSession()

      const exportSession = async (session) => {
        try {
          const backup = await callApi('sessions.export', { sessionId: session.id })
          const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = `companion-${session.id.slice(0, 12)}.json`
          anchor.click()
          URL.revokeObjectURL(url)
          setStatus(`已导出「${session.label ?? session.title}」`)
        } catch (error) {
          onError(error.message)
        }
      }

      return h('div', null,
        h('h2', { className: 'cmp-page-title' }, '会话'),
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, `使用此 Agent 的会话 · ${(data?.sessions ?? []).length}`),
          h('p', { className: 'cmp-hint' }, '每个会话有独立的记忆、情绪、人设和设置；新会话从空白开始。'),
          h('input', {
            ref: backupRef, type: 'file', accept: '.json,application/json', style: { display: 'none' },
            onChange: async (event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (!file) return
              const target = targetRef.current
              try {
                const bundle = JSON.parse(await file.text())
                const result = await callApi('sessions.importBackup', { sessionId: target, files: bundle.files ?? bundle })
                setStatus(`已导入 ${result.written} 个文件到「${target}」，切换会话后生效`)
                await load()
              } catch (error) { onError(error.message) }
            },
          }),

          !data
            ? h('div', { className: 'cmp-empty' }, '正在读取…')
            : data.sessions.length === 0
              ? h('div', { className: 'cmp-empty' }, '还没有使用此 Agent 的会话')
              : data.sessions.map((session) => h('div', { key: session.id, className: 'cmp-mem-detail-line', style: { alignItems: 'flex-start' } },
                  h('span', { className: 'cmp-kind' + (session.id === current ? ' episode' : '') }, session.id === current ? '当前' : '会话'),
                  h('span', { className: 'cmp-grow' },
                    session.title,
                    h('span', { className: 'cmp-hint', style: { display: 'block', margin: '2px 0 0' } },
                      `${String(session.lastActive).slice(0, 16).replace('T', ' ')} · ${session.memories} 条记忆`),
                  ),
                  h('button', {
                    className: 'cmp-btn primary', style: { padding: '2px 6px', fontSize: 12 },
                    disabled: busy || session.id === current,
                    onClick: () => onSwitch(session.id),
                  }, session.id === current ? '已选' : '选择'),
                  h('button', {
                    className: 'cmp-btn', style: { padding: '2px 6px', fontSize: 12 }, disabled: busy,
                    onClick: () => exportSession(session),
                  }, '导出'),
                  h('button', {
                    className: 'cmp-btn', style: { padding: '2px 6px', fontSize: 12 }, disabled: busy,
                    onClick: () => {
                      targetRef.current = session.id
                      backupRef.current?.click()
                    },
                  }, '导入'),
                  h('button', {
                    className: 'cmp-btn', style: { padding: '2px 6px', fontSize: 12 }, disabled: busy,
                    onClick: () => {
                      if (!window.confirm(`清空「${session.label ?? session.title}」的记忆/情绪/人设/设置？`)) return
                      void run(() => callApi('sessions.reset', { sessionId: session.id }), `已清空「${session.label ?? session.title}」`)
                    },
                  }, '清空'),
                  h('button', {
                    className: 'cmp-btn danger', style: { padding: '2px 6px', fontSize: 12 }, disabled: busy,
                    onClick: () => {
                      if (!window.confirm(`删除「${session.title}」：会同时删掉这个会话在 DSH 里的记录，无法恢复。确定？`)) return
                      void run(async () => {
                        await callApi('sessions.delete', { sessionId: session.id })
                        if (session.id === current) {
                          try { window.localStorage.removeItem(SESSION_KEY) } catch { /* 忽略 */ }
                        }
                      }, `已删除「${session.title}」`)
                    },
                  }, '删除'),
                )),
          status ? h('p', { className: 'cmp-hint', style: { color: '#07c160' } }, status) : null,
        ),
      )
    }

    const inputStyle = {
      border: '1px solid #ddd', borderRadius: 6, padding: '6px 8px', fontSize: 13, background: '#fff', minWidth: 0,
    }

    function SchedulePage({ onError }) {
      const [day, setDay] = useState('')
      const [today, setToday] = useState('')
      const [isToday, setIsToday] = useState(true)
      const [items, setItems] = useState([])
      const [windows, setWindows] = useState([])
      const [block, setBlock] = useState('')
      const [busy, setBusy] = useState(false)

      const load = useCallback(async (target) => {
        try {
          const data = await callApi('schedule.get', target ? { date: target } : {})
          setDay(data.day ?? '')
          setToday((current) => current || (data.isToday ? data.day : current))
          setIsToday(data.isToday !== false)
          setItems((data.schedule?.items ?? []).map((item) => ({
            id: item.id,
            what: item.what,
            window: item.window?.[0] ?? '',
            kind: item.kind,
            place: item.place ?? '',
            status: item.status,
          })))
          setWindows(data.windows ?? [])
          setBlock(data.block ?? '')
        } catch (error) {
          onError?.(error.message)
        }
      }, [onError])

      useEffect(() => { void load() }, [load])

      const go = (offset) => {
        if (!day) return
        const date = new Date(`${day}T12:00:00`)
        date.setDate(date.getDate() + offset)
        const next = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        void load(next)
      }

      const patch = (index, next) => setItems((list) => list.map((item, i) => (i === index ? { ...item, ...next } : item)))
      const remove = (index) => setItems((list) => list.filter((_, i) => i !== index))
      const add = () => setItems((list) => [...list, { id: '', what: '', window: windows[2] ?? '', kind: 'own', place: '' }])

      const save = async () => {
        try {
          setBusy(true)
          const data = await callApi('schedule.save', {
            date: day,
            items: items
              .filter((item) => String(item.what ?? '').trim())
              .map((item) => ({
                id: item.id || undefined,
                what: item.what,
                window: [item.window, item.window],
                kind: item.kind,
                place: item.place,
              })),
          })
          setItems((data.schedule?.items ?? []).map((item) => ({
            id: item.id, what: item.what, window: item.window?.[0] ?? '', kind: item.kind, place: item.place ?? '', status: item.status,
          })))
          setBlock(data.block ?? '')
        } catch (error) {
          onError?.(error.message)
        } finally {
          setBusy(false)
        }
      }

      const regenerate = async () => {
        try {
          setBusy(true)
          await callApi('schedule.preview', { force: true })
          await load(today)
        } catch (error) {
          onError?.(error.message)
        } finally {
          setBusy(false)
        }
      }

      return h('div', null,
        h('div', { className: 'cmp-card' },
          h('div', { className: 'cmp-card-title' }, isToday ? `今天的行程 · ${day}` : `行程 · ${day}`),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' } },
            h('button', { className: 'cmp-btn', onClick: () => go(-1), disabled: busy }, '‹ 前一天'),
            h('button', { className: 'cmp-btn', onClick: () => load(today), disabled: busy || !today }, '今天'),
            h('button', { className: 'cmp-btn', onClick: () => go(1), disabled: busy }, '后一天 ›'),
            h('input', {
              style: { ...inputStyle, width: 150 },
              type: 'date',
              value: day,
              onChange: (event) => { if (event.target.value) void load(event.target.value) },
            }),
          ),
          h('div', { className: 'cmp-hint' }, isToday
            ? '这里改的是「角色今天打算做什么」。改完点保存，下一轮就按这个走。'
            : '这是别的日期：可以提前安排，也可以回看过去。当天自动生成不会覆盖你已经写好的内容。'),
          items.map((item, index) => h('div', {
            key: item.id || `new-${index}`,
            style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' },
          },
            h('select', {
              style: { ...inputStyle, width: 84 },
              value: item.window,
              onChange: (event) => patch(index, { window: event.target.value }),
            }, windows.map((name) => h('option', { key: name, value: name }, name))),
            h('input', {
              style: { ...inputStyle, flex: 1, minWidth: 180 },
              value: item.what,
              placeholder: '在做什么（具体动作）',
              onChange: (event) => patch(index, { what: event.target.value }),
            }),
            h('select', {
              style: { ...inputStyle, width: 92 },
              value: item.kind,
              onChange: (event) => patch(index, { kind: event.target.value }),
            },
              h('option', { value: 'own' }, '自己的事'),
              h('option', { value: 'routine' }, '日常'),
              h('option', { value: 'commitment' }, '约定'),
            ),
            h('input', {
              style: { ...inputStyle, width: 120 },
              value: item.place,
              placeholder: '地点（可空）',
              onChange: (event) => patch(index, { place: event.target.value }),
            }),
            item.status ? h('span', { className: 'cmp-kind' }, item.status) : null,
            h('button', { className: 'cmp-link', onClick: () => remove(index) }, '删除'),
          )),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 14 } },
            h('button', { className: 'cmp-btn', onClick: add, disabled: busy }, '＋ 加一条'),
            h('button', { className: 'cmp-btn', onClick: save, disabled: busy }, busy ? '保存中…' : '保存'),
            isToday ? h('button', { className: 'cmp-btn', onClick: regenerate, disabled: busy }, '重新生成') : null,
          ),
        ),
        block
          ? h('div', { className: 'cmp-card' },
              h('div', { className: 'cmp-card-title' }, '注入效果预览'),
              h('pre', { style: { margin: 0, fontSize: 13, whiteSpace: 'pre-wrap', color: '#333' } }, block),
            )
          : null,
      )
    }

    const SECTIONS = [
      { id: 'sessions', label: '会话', icon: '🗂' },
      { id: 'persona', label: '人设', icon: '👤' },
      { id: 'memory', label: '记忆', icon: '📝' },
      { id: 'emotion', label: '情绪', icon: '♥' },
      { id: 'schedule', label: '日程', icon: '📅' },
      { id: 'messaging', label: '消息', icon: '💬' },
    ]

    function Page() {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [section, setSection] = useState('sessions')
      const [fullscreen, setFullscreen] = useState(false)
      const [sessionKey, setSessionKey] = useState(0)

      const reload = useCallback(async () => {
        try {
          setData(await callApi('snapshot'))
          setError(null)
        } catch (e) {
          setError(e.message)
        }
      }, [])

      useEffect(() => { void reload() }, [reload])

      useEffect(() => {
        if (!fullscreen) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setFullscreen(false)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [fullscreen])

      const nav = h('nav', { className: 'cmp-rail' },
        SECTIONS.map((item) => h('button', {
          key: item.id,
          className: 'cmp-nav' + (section === item.id ? ' active' : ''),
          onClick: () => setSection(item.id),
          title: item.label,
        },
          h('span', { className: 'icon' }, item.icon),
          h('span', { className: 'label' }, item.label),
        )),
      )

      const body = h('main', { className: 'cmp-main' },
        h('div', { className: 'cmp-wrap' },
          h('div', { className: 'cmp-row', style: { justifyContent: 'flex-end', marginBottom: 8 } },
            h('button', {
              className: 'cmp-btn',
              onClick: () => setFullscreen(!fullscreen),
            }, fullscreen ? '退出全屏' : '⛶ 全屏'),
          ),
          error ? h('div', { className: 'cmp-err' }, error) : null,
          !data
            ? h('div', { className: 'cmp-empty' }, '正在读取…')
            : section === 'sessions'
              ? h(SessionsPage, {
                  key: sessionKey,
                  onError: setError,
                  onSwitch: (id) => {
                    try { window.localStorage.setItem(SESSION_KEY, id) } catch { /* 忽略 */ }
                    setSessionKey((value) => value + 1)
                    void reload()
                  },
                })
              : section === 'persona'
              ? h(PersonaPage, { key: sessionKey, onError: setError })
              : section === 'memory'
                ? h(MemoryPage, { key: sessionKey, data, reload, onError: setError })
                : section === 'emotion'
                  ? h(EmotionPage, { key: sessionKey, data, reload, onError: setError })
                  : section === 'schedule'
                    ? h(SchedulePage, { key: sessionKey, onError: setError })
                    : h(MessagingPage, { data, onError: setError }),
        ),
      )

      const shell = h(React.Fragment, null, nav, body)

      if (fullscreen) {
        return h('div', { className: 'cmp-overlay' },
          h('div', { className: 'cmp-overlay-bar' },
            h('span', { style: { fontWeight: 600 } }, '记忆与情绪'),
            h('button', { className: 'cmp-btn', onClick: () => setFullscreen(false) }, '关闭 (Esc)'),
          ),
          h('div', { className: 'cmp-app cmp-app-full' }, shell),
        )
      }

      return h('div', { className: 'cmp-app' }, shell)
    }

    const inject = ['slots']

    function apply(ctx) {
      const slots = ctx.get('slots')
      if (!slots) return

      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-companion'
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'dsh-companion: styles')

      ctx.effect(() => slots.inject('conversation.input.right', () => slots.register({
        name: 'conversation.input.right',
        id: 'companion-typing',
        order: 90,
      }, () => h(TypingPill))), 'dsh-companion: typing pill')

      ctx.effect(() => slots.inject('settings.section', () => slots.register({
        name: 'settings.section',
        id: 'companion',
        order: 50,
        label: () => '记忆与情绪',
      }, () => h(Page))), 'dsh-companion: settings section')
    }

    return { apply, inject, name: 'dsh-companion-ui' }
  },
})
