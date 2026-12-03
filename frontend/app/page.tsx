'use client'
import { useEffect, useRef, useState, useCallback } from 'react'
import { createChart, ColorType, CandlestickSeries, LineStyle } from 'lightweight-charts'

const API = process.env.NEXT_PUBLIC_API_URL || "https://btc-alerts-a8td.onrender.com"

type Tool = 'cross' | 'trend' | 'hline' | 'fib' | 'short' | 'range' | 'long' | 'path' | 'rect'
type Pt = { l: number, p: number }
type Drawing = { id: number, type: Tool, pts: Pt[], label: string }
type OB = { id: number, type: 'bullish' | 'bearish', top: number, bottom: number, time: number, endTime: number }

const strengthScore = (s: string) => s === 'strong' ? 3 : s === 'medium' ? 2 : 1

function getInitialLockedZones(): any[] {
  if (typeof window !== 'undefined') {
    try {
      const saved = JSON.parse(localStorage.getItem("lockedZones") || "[]")
      if (saved && saved.length) return saved
    } catch {}
  }
  return [
    { type: 'supply', top: 61751, bottom: 61400, strength: 'strong' },
    { type: 'demand', top: 57900, bottom: 57742, strength: 'strong' },
  ]
}

function mergeLockedZones(prev: any[], incoming: any[], price: number) {
  if (!prev || prev.length === 0) return incoming
  if (!incoming || incoming.length === 0) return prev
  const pickBest = (list: any[]) => [...list].sort((a,b) => strengthScore(b.strength) - strengthScore(a.strength))[0]
  const lockedSupply = pickBest(prev.filter(z => z.type === 'supply'))
  const lockedDemand = pickBest(prev.filter(z => z.type === 'demand'))
  const newSupply = pickBest(incoming.filter(z => z.type === 'supply'))
  const newDemand = pickBest(incoming.filter(z => z.type === 'demand'))
  const pick = (locked: any, fresh: any, isSupply: boolean) => {
    if (!locked) return fresh
    if (!fresh) return locked
    const broken = isSupply ? price > Number(locked.top) : price < Number(locked.bottom)
    if (broken) return fresh
    if (strengthScore(fresh.strength) > strengthScore(locked.strength)) return fresh
    return locked
  }
  const out = []
  const s = pick(lockedSupply, newSupply, true)
  const d = pick(lockedDemand, newDemand, false)
  if (s) out.push(s)
  if (d) out.push(d)
  return out
}

function mergeLockedOB(prev: OB[], incoming: OB[], price: number) {
  if (!prev.length) return incoming
  if (!incoming.length) return prev
  const pick = (type: 'bullish' | 'bearish') => {
    const locked = prev.find(o => o.type === type)
    const fresh = incoming.find(o => o.type === type)
    if (!locked) return fresh
    if (!fresh) return locked
    const broken = type === 'bullish' ? price < locked.bottom : price > locked.top
    if (broken) return fresh
    if (Math.abs(Number(fresh.time) - Number(locked.time)) < 3600) return locked
    return locked
  }
  const out: OB[] = []
  const b = pick('bullish'); if (b) out.push(b)
  const s = pick('bearish'); if (s) out.push(s)
  return out
}

export default function Home() {
  const [price, setPrice] = useState(0)
  const [zones, setZones] = useState<any[]>([])
  const [patterns, setPatterns] = useState<any[]>([])
  const [status, setStatus] = useState('Connecting...')
  const [news, setNews] = useState<any[]>([])
  const [events, setEvents] = useState<any[]>([])
  const [timeframe, setTimeframe] = useState("1h")
  const TIMEFRAMES = ["15m","30m","1h","2h","4h","12h","24h"]
  const chartRef = useRef<HTMLDivElement>(null)
  const chartObj = useRef<any>(null)
  const candleRef = useRef<any>(null)
  const priceRef = useRef(0)
  const lastWsAtRef = useRef(0)
  const [showRight, setShowRight] = useState(false)
  const [showBottom, setShowBottom] = useState(false)
  const [showDrawPanel, setShowDrawPanel] = useState(false)
  const [tool, setTool] = useState<Tool>('cross')
  const toolRef = useRef<Tool>('cross')
  const [drawings, setDrawings] = useState<Drawing[]>([])
  const drawingsRef = useRef<Drawing[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [info, setInfo] = useState('Drawings are GLOBAL - they stay on ALL timeframes. Magnet ON.')
  const [hint, setHint] = useState('')
  const [, setTick] = useState(0)
  const dragRef = useRef<{ drawingId: number, handleIdx: number, isNew: boolean } | null>(null)
  const startPtRef = useRef<Pt | null>(null)
  const pathPtsRef = useRef<Pt[]>([])
  const [magnet, setMagnet] = useState(true)
  const magnetRef = useRef(true)
  const candlesRef = useRef<any[]>([])
  const hasLoadedGlobalRef = useRef(false)
  const [showTopBar, setShowTopBar] = useState(true)
  const [showForecast, setShowForecast] = useState(false)
  const [showOB, setShowOB] = useState(false)
  const [orderBlocks, setOrderBlocks] = useState<OB[]>([])
  const lockedOBRef = useRef<OB[]>([])
  const [isLandscape, setIsLandscape] = useState(false)
  const [showLandscapeControls, setShowLandscapeControls] = useState(false)
  const lockedZonesRef = useRef<any[]>(getInitialLockedZones())
  const [history, setHistory] = useState<any[]>(() => {
    if (typeof window === 'undefined') return []
    try { return JSON.parse(localStorage.getItem("alertHistory") || "[]") } catch { return [] }
  })
  const [forecast] = useState([
    { horizon: '15m', trend: 'UP', conf: 68 },
    { horizon: '30m', trend: 'UP', conf: 64 },
    { horizon: '1h', trend: 'DOWN', conf: 59 },
    { horizon: '4h', trend: 'UP', conf: 66 },
    { horizon: '24h', trend: 'UP', conf: 58 },
  ])

  const calcOrderBlocks = useCallback((candles: any[]) => {
    if (candles.length < 15) return []
    const lastPrice = candles[candles.length - 1].close
    const lastTime = candles[candles.length - 1].time
    const interval = candles.length > 1 ? Number(candles[1].time) - Number(candles[0].time) : 3600
    const cutoff = lastTime - interval * 60
    type ScoredOB = OB & { disp: number }
    const candidates: ScoredOB[] = []
    for (let i = 2; i < candles.length - 3; i++) {
      const c = candles[i]
      const bodyPct = Math.abs(c.close - c.open) / c.open
      if (bodyPct < 0.002) continue
      const bodyTop = Math.max(c.open, c.close)
      const bodyBottom = Math.min(c.open, c.close)
      const isDown = c.close < c.open
      const isUp = c.close > c.open
      if (c.time < cutoff) continue
      if (isDown) {
        const disp = (candles[i + 3].close - c.low) / c.low
        if (disp < 0.02) continue
        candidates.push({ id: i, type: 'bullish', top: bodyTop, bottom: bodyBottom, time: c.time, endTime: lastTime, disp })
      }
      if (isUp) {
        const disp = (c.high - candles[i + 3].close) / c.high
        if (disp < 0.02) continue
        candidates.push({ id: 10000 + i, type: 'bearish', top: bodyTop, bottom: bodyBottom, time: c.time, endTime: lastTime, disp })
      }
    }
    const valid = candidates.filter(o => {
      const idx = candles.findIndex((c: any) => Number(c.time) === Number(o.time))
      if (idx === -1) return false
      for (let j = idx + 4; j < candles.length; j++) {
        const c = candles[j]
        if (o.type === 'bullish') {
          if (c.close < o.bottom) return false
          if (c.low <= o.top) return false
        } else {
          if (c.close > o.top) return false
          if (c.high >= o.bottom) return false
        }
      }
      return true
    })
    const pickBest = (type: 'bullish' | 'bearish') => {
      const list = valid.filter(o => o.type === type)
      if (!list.length) return null
      if (type === 'bullish') {
        const below = list.filter(o => lastPrice > o.bottom)
        if (!below.length) return null
        return below.sort((a, b) => (b.disp - a.disp) || (Math.abs(lastPrice - a.top) - Math.abs(lastPrice - b.top)))[0]
      } else {
        const above = list.filter(o => lastPrice < o.top)
        if (!above.length) return null
        return above.sort((a, b) => (b.disp - a.disp) || (Math.abs(lastPrice - a.top) - Math.abs(lastPrice - b.top)))[0]
      }
    }
    const bestBull = pickBest('bullish')
    const bestBear = pickBest('bearish')
    const out: OB[] = []
    if (bestBull) out.push({ id: bestBull.id, type: bestBull.type, top: bestBull.top, bottom: bestBull.bottom, time: bestBull.time, endTime: bestBull.endTime })
    if (bestBear) out.push({ id: bestBear.id, type: bestBear.type, top: bestBear.top, bottom: bestBear.bottom, time: bestBear.time, endTime: bestBear.endTime })
    return out
  }, [])

  const applyOB = useCallback((candles: any[]) => {
    const fresh = calcOrderBlocks(candles)
    const merged = mergeLockedOB(lockedOBRef.current, fresh, candles[candles.length-1]?.close || priceRef.current)
    const same = merged.length === lockedOBRef.current.length && merged.every((m,i) => m.time === lockedOBRef.current[i]?.time && m.top === lockedOBRef.current[i]?.top)
    if (!same) { lockedOBRef.current = merged; setOrderBlocks(merged) }
  }, [calcOrderBlocks])

  useEffect(() => {
    let ws: WebSocket | null = null
    let retry: any = null
    let poll: any = null
    let stopped = false
    let useBybit = false
    const applyPrice = (p: number) => {
      if (!p || !isFinite(p)) return
      lastWsAtRef.current = Date.now()
      priceRef.current = p
      setPrice(p)
      setStatus(useBybit ? 'LIVE • Bybit Perp (fallback)' : 'LIVE • Binance Futures Perp')
      const series = candleRef.current
      const candles = candlesRef.current
      if (series && candles.length) {
        const last = candles[candles.length - 1]
        const INTERVAL_SECONDS:any = { "15m":900,"30m":1800,"1h":3600,"2h":7200,"4h":14400,"12h":43200,"24h":86400 }
        const intervalSec = INTERVAL_SECONDS[timeframe] || 3600
        const candleTime = Math.floor(Math.floor(Date.now()/1000)/intervalSec)*intervalSec
        if (candleTime === last.time) {
          const updated = { ...last, close: p, high: Math.max(last.high, p), low: Math.min(last.low, p) }
          candles[candles.length-1] = updated
          series.update(updated)
        } else if (candleTime > last.time) {
          const nc = { time: candleTime as any, open: p, high: p, low: p, close: p }
          candles.push(nc)
          series.update(nc)
          candlesRef.current = [...candles]
          applyOB(candles)
        }
      }
    }
    const connect = () => {
      if (stopped) return
      try {
        if (!useBybit) {
          ws = new WebSocket('wss://fstream.binance.com/ws/btcusdt@trade')
          ws.onmessage = (e) => {
            try {
              const d = JSON.parse(e.data)
              const p = Number(d?.p)
              if (p) applyPrice(p)
            } catch {}
          }
          ws.onclose = () => {
            if (!stopped && Date.now() - lastWsAtRef.current > 5000) {
              useBybit = true
              retry = setTimeout(connect, 1000)
            } else if (!stopped) {
              retry = setTimeout(connect, 1000)
            }
          }
          ws.onerror = () => { try { ws?.close() } catch {} }
          return
        }
        ws = new WebSocket('wss://stream.bybit.com/v5/public/linear')
        ws.onopen = () => { try { ws?.send(JSON.stringify({ op: 'subscribe', args: ['tickers.BTCUSDT'] })) } catch {} }
        ws.onmessage = (e) => {
          try {
            const d = JSON.parse(e.data)
            const p = Number(d?.data?.lastPrice)
            if (p) applyPrice(p)
          } catch {}
        }
        ws.onclose = () => { if (!stopped) retry = setTimeout(connect, 1000) }
        ws.onerror = () => { try { ws?.close() } catch {} }
      } catch {}
    }
    connect()
    poll = setInterval(async () => {
      if (stopped) return
      if (Date.now() - lastWsAtRef.current < 2000) return
      try {
        const r = await fetch('https://fapi.binance.com/fapi/v1/ticker/price?symbol=BTCUSDT')
        const d = await r.json()
        const p = Number(d?.price)
        if (p) { useBybit = false; applyPrice(p); return }
      } catch {}
      try {
        const r = await fetch('https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT')
        const d = await r.json()
        const p = Number(d?.result?.list?.[0]?.lastPrice)
        if (p) { useBybit = true; applyPrice(p) }
      } catch {}
    }, 1000)
    return () => { stopped = true; if (retry) clearTimeout(retry); if (poll) clearInterval(poll); try { ws?.close() } catch {} }
  }, [timeframe, applyOB])

  useEffect(() => {
    const check = () => setIsLandscape(window.innerWidth > window.innerHeight)
    check()
    window.addEventListener('resize', check)
    window.addEventListener('orientationchange', check)
    return () => { window.removeEventListener('resize', check); window.removeEventListener('orientationchange', check) }
  }, [])

  useEffect(() => { fetch(`${API}/api/events`).then(r=>r.json()).then(d=>setEvents(d.events||[])).catch(()=>{}) }, [])
  const pushAlert = (a:any) => {
    setHistory(prev => {
      if (prev.some((x:any) => x.id === a.id)) return prev
      const item = { ...a, time: new Date().toLocaleTimeString(), tf: timeframe }
      const updated = [item, ...prev].slice(0, 50)
      localStorage.setItem("alertHistory", JSON.stringify(updated))
      return updated
    })
  }
  useEffect(() => {
    const load = async () => { try { const r = await fetch(`${API}/api/news`); const d = await r.json(); setNews(d.items || []) } catch {} }
    load(); const t = setInterval(load, 60000); return () => clearInterval(t)
  }, [])

  const loadGlobalDrawings = (): Drawing[] => {
    try {
      const globalRaw = localStorage.getItem("drawings_global")
      if (globalRaw) { const p = JSON.parse(globalRaw); if (Array.isArray(p)) return p }
      const merged: Drawing[] = []; const seen = new Set<number>()
      ;["15m","30m","1h","2h","4h","12h","24h"].forEach(tf => {
        try { const raw = localStorage.getItem(`drawings_${tf}`); if (!raw) return; const arr = JSON.parse(raw); if (!Array.isArray(arr)) return; arr.forEach((d:any) => { if (d && !seen.has(d.id)) { seen.add(d.id); merged.push(d) } }) } catch {}
      })
      if (merged.length) localStorage.setItem("drawings_global", JSON.stringify(merged))
      return merged
    } catch { return [] }
  }
  const saveGlobalDrawings = (list: Drawing[]) => { try { localStorage.setItem("drawings_global", JSON.stringify(list)) } catch {} }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setTool('cross'); toolRef.current = 'cross'; setSelectedId(null); dragRef.current = null; pathPtsRef.current = []; setHint('Deselected (Esc).'); setInfo('Deselected — chart is in Pan mode.') }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId != null) { if ((e.target as any)?.tagName === 'INPUT') return; deleteSelected() }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selectedId != null) { e.preventDefault(); duplicateSelected() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedId, drawings])

  const toXY2 = useCallback((pt: Pt) => {
    const chart = chartObj.current, series = candleRef.current
    if (!chart || !series) return { x: 0, y: 0 }
    try {
      let x: any = null
      try { x = chart.timeScale().timeToCoordinate(pt.l as any) } catch {}
      if (x == null) {
        const last = candlesRef.current[candlesRef.current.length-1]
        if (last) {
          const lastX = chart.timeScale().timeToCoordinate(last.time as any)
          if (lastX != null) {
            const width = chartRef.current?.clientWidth || 800
            const range = chart.timeScale().getVisibleLogicalRange()
            const barsVisible = range ? (range.to - range.from) : candlesRef.current.length
            const pxPerBar = (width - 70) / Math.max(barsVisible, 1)
            const interval = candlesRef.current.length > 1 ? Number(candlesRef.current[1].time) - Number(candlesRef.current[0].time) : 3600
            const barsAhead = (pt.l - Number(last.time)) / Math.max(interval, 1)
            x = lastX + barsAhead * pxPerBar
          }
        }
      }
      const y = series.priceToCoordinate(pt.p)
      return { x: x ?? 0, y: y ?? 0 }
    } catch { return { x: 0, y: 0 } }
  }, [])
  const fromXY = useCallback((x: number, y: number): Pt | null => {
    const chart = chartObj.current, series = candleRef.current
    if (!chart || !series) return null
    try {
      let t: any = null
      try { t = chart.timeScale().coordinateToTime(x) } catch {}
      if (t == null) {
        const last = candlesRef.current[candlesRef.current.length-1]
        if (last) {
          const lastX = chart.timeScale().timeToCoordinate(last.time as any)
          if (lastX != null) {
            const width = chartRef.current?.clientWidth || 800
            const range = chart.timeScale().getVisibleLogicalRange()
            const barsVisible = range ? (range.to - range.from) : candlesRef.current.length
            const pxPerBar = (width - 70) / Math.max(barsVisible, 1)
            const interval = candlesRef.current.length > 1 ? Number(candlesRef.current[1].time) - Number(candlesRef.current[0].time) : 3600
            const barsAhead = (x - lastX) / Math.max(pxPerBar, 1)
            t = Number(last.time) + barsAhead * interval
          }
        }
      }
      let p = series.coordinateToPrice(y)
      if (t == null || p == null) return null
      if (magnetRef.current && candlesRef.current.length) {
        const nearest = candlesRef.current.reduce((best: any, c: any) => { const dt = Math.abs(Number(c.time) - Number(t)); return !best || dt < Math.abs(Number(best.time) - Number(t)) ? c : best }, null)
        if (nearest) {
          const candidates = [Number(nearest.open), Number(nearest.high), Number(nearest.low), Number(nearest.close)]
          let bestSnap = p; let bestDist = Infinity
          const snapThreshold = p * 0.004
          candidates.forEach(v => { const d = Math.abs(v - p); if (d < bestDist) { bestDist = d; bestSnap = v } })
          if (bestDist < snapThreshold) p = bestSnap
        }
      }
      return { l: Number(t), p }
    } catch { return null }
  }, [])
  const updateDrawings = (list: Drawing[], save = true) => { drawingsRef.current = list; setDrawings([...list]); setTick(t=>t+1); if (save) saveGlobalDrawings(list) }
  const getPtFromClient = useCallback((clientX: number, clientY: number): Pt | null => {
    const el = chartRef.current; if (!el) return null
    const rect = el.getBoundingClientRect()
    const x = clientX - rect.left; const y = clientY - rect.top
    if (x < 0 || x > rect.width - 65 || y < 0 || y > rect.height - 25) return null
    return fromXY(x, y)
  }, [fromXY])

  useEffect(() => {
    if (chartObj.current) {
      const drawing = tool !== 'cross'
      chartObj.current.applyOptions({ handleScroll: !drawing, handleScale: !drawing })
    }
  }, [tool])
  useEffect(() => { magnetRef.current = magnet }, [magnet])

  useEffect(() => {
    if (!chartRef.current) return
    const ro = new ResizeObserver(() => { if (chartObj.current && chartRef.current) chartObj.current.applyOptions({ width: chartRef.current.clientWidth, height: chartRef.current.clientHeight }); setTick(t=>t+1) })
    ro.observe(chartRef.current)
    const t = setTimeout(()=>setTick(x=>x+1), 80)
    return () => { ro.disconnect(); clearTimeout(t) }
  }, [showRight, showBottom, showDrawPanel, showTopBar, isLandscape, showLandscapeControls])

  useEffect(() => {
    if (!chartRef.current) return
    const chart = createChart(chartRef.current, {
      layout: { background: { type: ColorType.Solid, color: '#0a0e17' }, textColor: '#d1d5db' },
      grid: { vertLines: { color: '#1f2937' }, horzLines: { color: '#1f2937' } },
      width: chartRef.current.clientWidth, height: chartRef.current.clientHeight || 600,
      timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 8 },
      handleScroll: true,
      handleScale: true,
      kineticScroll: { mouse: true, touch: true },
    })
    chartObj.current = chart
    const candles = chart.addSeries(CandlestickSeries, { upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350' })
    candleRef.current = candles
    let formatted: any[] = []
    if (!hasLoadedGlobalRef.current) { const saved = loadGlobalDrawings(); drawingsRef.current = saved; setDrawings([...saved]); hasLoadedGlobalRef.current = true; setInfo(`Loaded ${saved.length} saved drawing(s) — they stay on ALL timeframes.`) }
    chart.timeScale().subscribeVisibleLogicalRangeChange(()=>setTick(t=>t+1))
    chart.timeScale().subscribeVisibleTimeRangeChange(()=>setTick(t=>t+1))
    // @ts-ignore
    if (candles.priceScale) candles.priceScale().subscribeVisiblePriceRangeChange?.(()=>setTick(t=>t+1))
    fetch(`${API}/api/zones?interval=${timeframe}`).then(r=>r.json()).then(d=>{
      const currentPrice = d.current_price || priceRef.current || (d.candles?.length ? Number(d.candles[d.candles.length-1].close) : 0)
      const locked = mergeLockedZones(lockedZonesRef.current, d.zones || [], currentPrice)
      lockedZonesRef.current = locked
      try { localStorage.setItem("lockedZones", JSON.stringify(locked)) } catch {}
      setZones(locked); setPatterns(d.patterns||[]); setStatus('LIVE • Binance Futures Perp')
      if (d.alerts) d.alerts.forEach(pushAlert)
      if (d.candles) {
        formatted = d.candles.map((c:any)=>({ time: Math.floor(new Date(c.time).getTime()/1000) as any, open: parseFloat(c.open), high: parseFloat(c.high), low: parseFloat(c.low), close: parseFloat(c.close) }))
        candles.setData(formatted); candlesRef.current = formatted
        if (formatted.length) { setPrice(formatted[formatted.length-1].close); priceRef.current = formatted[formatted.length-1].close }
        applyOB(formatted)
      }
      ;(locked||[]).forEach((z:any)=>{
        const isSupply = z.type === 'supply'
        const color = isSupply ? '#ef4444' : '#22c55e'
        candles.createPriceLine({ price: Number(z.top), color, lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: false, title: '' })
        candles.createPriceLine({ price: Number(z.bottom), color, lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: `${isSupply ? 'SUPPLY' : 'DEMAND'} $${Math.round(Number(z.bottom)).toLocaleString()}-${Math.round(Number(z.top)).toLocaleString()} • ${z.strength}` })
      })
      setTick(t=>t+1)
    }).catch(()=>setStatus('Backend offline'))
    return () => { chart.remove() }
  }, [timeframe])

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current; if (!drag) return
      const pt = getPtFromClient(e.clientX, e.clientY); if (!pt) return
      const list = drawingsRef.current.map(d => {
        if (d.id !== drag.drawingId) return d
        const newPts = [...d.pts]
        if (drag.handleIdx === -1) { const dxL = pt.l - (startPtRef.current?.l || 0); const dxP = pt.p - (startPtRef.current?.p || 0); newPts.forEach((p, i) => { newPts[i] = { l: p.l + dxL, p: p.p + dxP } }); startPtRef.current = pt }
        else { newPts[drag.handleIdx] = pt; if ((d.type === 'long' || d.type === 'short') && drag.isNew && drag.handleIdx === 1) { const entry = newPts[0].p; const tp = pt.p; const diff = tp - entry; newPts[2] = { l: pt.l, p: entry - diff / 2 } } if (d.type === 'hline') { newPts[0].p = pt.p; newPts[1].p = pt.p } }
        return { ...d, pts: newPts }
      })
      updateDrawings(list)
      const cur = list.find(d => d.id === drag.drawingId)
      if (cur) {
        if (cur.type === 'long' || cur.type === 'short') { const entry = cur.pts[0].p, tp = cur.pts[1].p, sl = cur.pts[2].p; const risk = Math.abs(entry - sl); const reward = Math.abs(tp - entry); const rr = risk ? (reward / risk).toFixed(2) : '0'; setInfo(`${cur.type === 'long' ? '🟢 LONG' : '🔴 SHORT'} Entry $${Math.round(entry).toLocaleString()} | SL $${Math.round(sl).toLocaleString()} | TP $${Math.round(tp).toLocaleString()} | R:R 1:${rr}`) }
        else if (cur.type === 'range') { const a = cur.pts[0].p, b = cur.pts[1].p; setInfo(`📏 Range: $${Math.round(a).toLocaleString()} → $${Math.round(b).toLocaleString()} (${(((b-a)/a)*100).toFixed(2)}%)`) }
      }
    }
    const onUp = () => { dragRef.current = null }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp)
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
  }, [getPtFromClient])

  const deselectAll = () => { setTool('cross'); toolRef.current = 'cross'; setSelectedId(null); dragRef.current = null; pathPtsRef.current = []; setHint('Deselected.'); setInfo('Deselected — chart is in Pan mode.') }
  const onOverlayMouseDown = (e: React.MouseEvent) => {
    if (toolRef.current === 'cross') { setSelectedId(null); return }
    const pt = getPtFromClient(e.clientX, e.clientY); if (!pt) return
    if (toolRef.current === 'path') { pathPtsRef.current = [...pathPtsRef.current, pt]; setHint(`Path: ${pathPtsRef.current.length} points - click to add, double-click to finish`); const existing = drawingsRef.current.find(d => d.id === -1); if (existing) { existing.pts = [...pathPtsRef.current]; updateDrawings(drawingsRef.current) } else updateDrawings([...drawingsRef.current, { id: -1, type: 'path', pts: [...pathPtsRef.current], label: 'Path' }]); return }
    startPtRef.current = pt; const id = Date.now(); let pts: Pt[] = [pt, { ...pt }]; if (toolRef.current === 'long' || toolRef.current === 'short') pts = [pt, { ...pt }, { l: pt.l, p: pt.p }]; updateDrawings([...drawingsRef.current, { id, type: toolRef.current, pts, label: toolRef.current }]); setSelectedId(id); dragRef.current = { drawingId: id, handleIdx: 1, isNew: true }; setInfo(`Drawing ${toolRef.current}... keep holding + drag, then release`)
  }
  const onOverlayDoubleClick = () => { if (toolRef.current !== 'path') return; const list = drawingsRef.current.map(d => d.id === -1 ? { ...d, id: Date.now(), label: 'Path' } : d); updateDrawings(list); pathPtsRef.current = []; setHint('Path done.'); deselectAll() }
  const startDragHandle = (e: React.MouseEvent, drawingId: number, handleIdx: number) => { e.stopPropagation(); setSelectedId(drawingId); const pt = getPtFromClient(e.clientX, e.clientY); if (pt) startPtRef.current = pt; dragRef.current = { drawingId, handleIdx, isNew: false } }
  const selectTool = (t: Tool) => { setTool(t); toolRef.current = t; setSelectedId(null); pathPtsRef.current = []; if (t==='cross') setHint('Cross: pan / zoom'); if (t==='trend') setHint('Trend: PRESS + DRAG'); if (t==='hline') setHint('H-Line: PRESS + DRAG'); if (t==='fib') setHint('Fib: PRESS + DRAG High to Low'); if (t==='long') setHint('Long: PRESS + DRAG Entry to TP'); if (t==='short') setHint('Short: PRESS + DRAG Entry to TP'); if (t==='range') setHint('Price Range: PRESS + DRAG'); if (t==='path') setHint('Path: click points, double-click to finish'); if (t==='rect') setHint('Rectangle: PRESS + DRAG') }
  const deleteSelected = () => { if (selectedId == null) return; updateDrawings(drawingsRef.current.filter(d => d.id !== selectedId)); setSelectedId(null); setInfo('Deleted') }
  const duplicateSelected = () => { if (selectedId == null) return; const orig = drawingsRef.current.find(d => d.id === selectedId); if (!orig) return; const interval = candlesRef.current.length > 1 ? Number(candlesRef.current[1].time) - Number(candlesRef.current[0].time) : 3600; const copy: Drawing = { id: Date.now(), type: orig.type, label: orig.label + ' (copy)', pts: orig.pts.map(p => ({ l: p.l + interval * 3, p: p.p })) }; updateDrawings([...drawingsRef.current, copy]); setSelectedId(copy.id); setInfo(`Duplicated ${orig.type} - drag it to position`) }
  const clearAllDrawings = () => { updateDrawings([]); setSelectedId(null); setInfo('All drawings cleared (all timeframes)') }

  const focusOrderBlock = (ob: OB) => {
    const chart = chartObj.current
    if (!chart) return
    const idx = candlesRef.current.findIndex((c:any) => Number(c.time) === Number(ob.time))
    const total = candlesRef.current.length
    const from = Math.max(0, (idx >= 0 ? idx : total - 50) - 10)
    const to = Math.min(total + 5, from + 60)
    try { chart.timeScale().setVisibleLogicalRange({ from, to }) } catch {}
    setSelectedId(ob.id)
    setInfo(`${ob.type === 'bullish' ? '⬛ BULL OB' : '⬛ BEAR OB'} $${Math.round(ob.bottom).toLocaleString()} — $${Math.round(ob.top).toLocaleString()} • Tap again to reset`)
    setTick(t=>t+1)
  }

  const renderOrderBlocks = () => {
    if (!showOB) return null
    return orderBlocks.map(ob => {
      const pTop = toXY2({ l: ob.time, p: ob.top })
      const pBot = toXY2({ l: ob.time, p: ob.bottom })
      const interval = candlesRef.current.length > 1 ? Number(candlesRef.current[1].time) - Number(candlesRef.current[0].time) : 3600
      const pEnd = toXY2({ l: Number(ob.time) + interval * 12, p: ob.top })
      const x = pTop.x
      const w = Math.max(40, pEnd.x - pTop.x)
      const y = Math.min(pTop.y, pBot.y)
      const h = Math.max(8, Math.abs(pBot.y - pTop.y))
      const isBull = ob.type === 'bullish'
      const labelColor = isBull ? '#a3e635' : '#fb923c'
      const isSel = selectedId === ob.id
      const label = isBull ? 'BULL OB' : 'BEAR OB'
      const labelW = label.length * 7 + 14
      return (<g key={ob.id} onClick={(e)=>{e.stopPropagation(); focusOrderBlock(ob)}} style={{cursor:'pointer', pointerEvents:'auto'}}><rect x={x} y={y} width={w} height={h} fill="#000000" fillOpacity={isSel ? 0.25 : 0.12} stroke="#ffffff" strokeWidth={isSel ? 2 : 1.2} strokeDasharray="6 4" /><rect x={x} y={y - 20} width={labelW} height={16} rx={8} fill="#000000" fillOpacity={0.9} stroke="#ffffff" strokeWidth={0.8} /><text x={x+7} y={y - 8} fill={labelColor} fontSize={10} fontWeight="bold">{label}</text><rect x={x} y={y + h + 4} width={64} height={14} rx={7} fill="#ffffff" /><text x={x+6} y={y + h + 14} fill="#000000" fontSize={9} fontWeight="bold">${Math.round(ob.bottom).toLocaleString()}</text></g>)
    })
  }

  const renderDrawing = (d: Drawing) => {
    const isSel = d.id === selectedId
    const stroke = isSel ? '#facc15' : d.type==='long' ? '#22c55e' : d.type==='short' ? '#ef4444' : d.type==='fib' ? '#f59e0b' : d.type==='range' ? '#38bdf8' : d.type==='hline' ? '#facc15' : '#a78bfa'
    const ptsXY = d.pts.map(toXY2)
    if (d.type === 'hline') { const y = ptsXY[0]?.y || 0; const w = chartRef.current?.clientWidth || 800; return <g key={d.id} onClick={(e)=>{e.stopPropagation(); setSelectedId(d.id)}}><line x1={0} y1={y} x2={w-70} y2={y} stroke={stroke} strokeWidth={isSel?2:1} strokeDasharray="6 4" /><circle cx={ptsXY[0]?.x||0} cy={y} r={8} fill="#fff" stroke={stroke} strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, 0)} style={{cursor:'grab'}} /><text x={10} y={y-6} fill={stroke} fontSize={11}>H ${Math.round(d.pts[0].p).toLocaleString()}</text></g> }
    if (d.type === 'trend' || d.type === 'range') { if (ptsXY.length < 2) return null; return <g key={d.id} onClick={(e)=>{e.stopPropagation(); setSelectedId(d.id)}}><line x1={ptsXY[0].x} y1={ptsXY[0].y} x2={ptsXY[1].x} y2={ptsXY[1].y} stroke={stroke} strokeWidth={isSel?2.5:1.8} strokeDasharray={d.type==='range'?'6 4':undefined} />{ptsXY.map((p,i)=>(<circle key={i} cx={p.x} cy={p.y} r={8} fill="#fff" stroke={stroke} strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, i)} style={{cursor:'grab'}} />))}{d.type==='range' && <text x={ptsXY[1].x+8} y={ptsXY[1].y} fill={stroke} fontSize={11}>{(((d.pts[1].p-d.pts[0].p)/d.pts[0].p)*100).toFixed(2)}%</text>}</g> }
    if (d.type === 'rect') { if (ptsXY.length < 2) return null; const x = Math.min(ptsXY[0].x, ptsXY[1].x); const y = Math.min(ptsXY[0].y, ptsXY[1].y); const w = Math.abs(ptsXY[1].x-ptsXY[0].x); const h = Math.abs(ptsXY[1].y-ptsXY[0].y); return <g key={d.id} onClick={(e)=>{e.stopPropagation(); setSelectedId(d.id)}}><rect x={x} y={y} width={w} height={h} fill={stroke} fillOpacity={0.15} stroke={stroke} strokeWidth={isSel?2:1.5} />{ptsXY.map((p,i)=>(<circle key={i} cx={p.x} cy={p.y} r={8} fill="#fff" stroke={stroke} strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, i)} style={{cursor:'grab'}} />))}</g> }
    if (d.type === 'fib') { if (ptsXY.length < 2) return null; const top = Math.min(ptsXY[0].y, ptsXY[1].y); const bottom = Math.max(ptsXY[0].y, ptsXY[1].y); const high = Math.max(d.pts[0].p, d.pts[1].p); const low = Math.min(d.pts[0].p, d.pts[1].p); const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]; const w = chartRef.current?.clientWidth || 800; const x1 = Math.min(ptsXY[0].x, ptsXY[1].x); return <g key={d.id} onClick={(e)=>{e.stopPropagation(); setSelectedId(d.id)}}>{levels.map(lvl => { const y = bottom - (bottom-top)*lvl; const price = low + (high-low)*lvl; return <g key={lvl}><line x1={x1} y1={y} x2={w-70} y2={y} stroke={stroke} strokeWidth={1} strokeDasharray="4 3" opacity={0.8} /><text x={x1+6} y={y-4} fill="#fff" fontSize={10}>{lvl} — ${Math.round(price).toLocaleString()}</text></g> })}{ptsXY.map((p,i)=>(<circle key={i} cx={p.x} cy={p.y} r={8} fill="#fff" stroke={stroke} strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, i)} style={{cursor:'grab'}} />))}</g> }
    if (d.type === 'long' || d.type === 'short') { if (ptsXY.length < 3) return null; const entryY = ptsXY[0].y; const tpY = ptsXY[1].y; const slY = ptsXY[2].y; const x1 = ptsXY[0].x; const x2 = ptsXY[1].x; const entry = d.pts[0].p, tp = d.pts[1].p, sl = d.pts[2].p; const risk = Math.abs(entry-sl); const reward = Math.abs(tp-entry); const rr = risk ? (reward/risk).toFixed(2) : '0'; const profitTop = Math.min(entryY, tpY); const profitBot = Math.max(entryY, tpY); const lossTop = Math.min(entryY, slY); const lossBot = Math.max(entryY, slY); return <g key={d.id} onClick={(e)=>{e.stopPropagation(); setSelectedId(d.id)}}><rect x={Math.min(x1,x2)} y={profitTop} width={Math.abs(x2-x1)||80} height={Math.abs(profitBot-profitTop)} fill="#22c55e" fillOpacity={0.25} stroke="#22c55e" strokeWidth={1} /><rect x={Math.min(x1,x2)} y={lossTop} width={Math.abs(x2-x1)||80} height={Math.abs(lossBot-lossTop)} fill="#ef4444" fillOpacity={0.25} stroke="#ef4444" strokeWidth={1} /><line x1={Math.min(x1,x2)} y1={entryY} x2={Math.max(x1,x2)} y2={entryY} stroke="#3b82f6" strokeWidth={1.5} strokeDasharray="4 3" /><text x={Math.min(x1,x2)+6} y={entryY-4} fill="#fff" fontSize={11}>Entry ${Math.round(entry).toLocaleString()} • R:R 1:{rr}</text><circle cx={ptsXY[0].x} cy={entryY} r={9} fill="#3b82f6" stroke="#fff" strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, 0)} style={{cursor:'grab'}} /><circle cx={ptsXY[1].x} cy={tpY} r={9} fill="#22c55e" stroke="#fff" strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, 1)} style={{cursor:'grab'}} /><circle cx={ptsXY[2].x} cy={slY} r={9} fill="#ef4444" stroke="#fff" strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, 2)} style={{cursor:'grab'}} /></g> }
    if (d.type === 'path') { if (ptsXY.length < 2) return null; const pathD = ptsXY.map((p,i)=>`${i===0?'M':'L'}${p.x},${p.y}`).join(' '); return <g key={d.id} onClick={(e)=>{e.stopPropagation(); setSelectedId(d.id)}}><path d={pathD} fill="none" stroke={stroke} strokeWidth={2} />{ptsXY.map((p,i)=>(<circle key={i} cx={p.x} cy={p.y} r={7} fill="#fff" stroke={stroke} strokeWidth={2} onMouseDown={(e)=>startDragHandle(e, d.id, i)} style={{cursor:'grab'}} />))}</g> }
    return null
  }

  const DRAW_GROUPS = [
    { title: 'TREND LINES', items: [{id:'trend', label:'Trend Line', icon:'╱'}, {id:'hline', label:'Horizontal Line', icon:'―'}] },
    { title: 'GANN AND FIBONACCI', items: [{id:'fib', label:'Fib Retracement', icon:'≣'}] },
    { title: 'FORECASTING AND MEASUREMENT', items: [{id:'short', label:'Short Position', icon:'↓'}, {id:'range', label:'Price Range', icon:'↕'}, {id:'long', label:'Long Position', icon:'↑'}] },
    { title: 'GEOMETRIC SHAPES', items: [{id:'path', label:'Path', icon:'↗'}, {id:'rect', label:'Rectangle', icon:'▭'}] },
  ]

  return (
    <div className="h-[100dvh] flex flex-col bg-[#0a0e17] text-white overflow-hidden relative">
      {(!isLandscape || showLandscapeControls) && (
        <>
          {showTopBar ? (
            <header className="shrink-0 flex justify-between items-center px-3 py-2 border-b border-white/10">
              <h1 className="text-base font-bold truncate">BTC Live ⚡ <span className="text-green-400">${price.toLocaleString()}</span></h1>
              <div className="flex gap-2 items-center">
                <span className={`w-2 h-2 rounded-full animate-pulse ${status.includes('LIVE')?'bg-green-500':'bg-yellow-500'}`}></span>
                <span className="text-xs">{status}</span>
                <button onClick={()=>setShowTopBar(false)} className="bg-white/10 w-7 h-7 rounded-full text-xs">v</button>
                {isLandscape && <button onClick={()=>setShowLandscapeControls(false)} className="bg-red-500 w-7 h-7 rounded-full text-xs font-bold">X</button>}
              </div>
            </header>
          ) : (
            <button onClick={()=>setShowTopBar(true)} className="absolute top-2 left-1/2 -translate-x-1/2 z-30 bg-black/70 border border-white/20 w-7 h-7 rounded-full text-xs">^</button>
          )}
          <div className="shrink-0 flex gap-1 px-2 py-1.5 overflow-x-auto items-center">
            {TIMEFRAMES.map(tf=>(<button key={tf} onClick={()=>setTimeframe(tf)} className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold ${timeframe===tf?"bg-orange-500 text-black":"bg-white/10 text-white/70"}`}>{tf.toUpperCase()}</button>))}
            <button onClick={()=>setMagnet(!magnet)} className={`shrink-0 px-3 py-1.5 rounded-full font-bold text-xs ${magnet?'bg-orange-500 text-black':'bg-white/10'}`}>🧲 {magnet?'ON':'OFF'}</button>
            <button onClick={()=>setShowOB(!showOB)} className="shrink-0 px-2 py-1.5 rounded-full font-bold text-xs bg-white/10 flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-full ${showOB ? 'bg-white shadow-[0_0_6px_#ffffff]' : 'bg-gray-500'}`}></span> OB
            </button>
            <button onClick={()=>{ if(document.fullscreenElement) document.exitFullscreen(); else (document.documentElement as any).requestFullscreen?.() }} className="shrink-0 px-3 py-1.5 rounded-full font-bold text-xs bg-white/10">⛶ Fullscreen</button>
            <span className="text-xs text-white/50 self-center ml-1 whitespace-nowrap">Drawings: {drawings.length} • Global</span>
          </div>
        </>
      )}
      {isLandscape && !showLandscapeControls && (
        <button onClick={(e)=>{e.stopPropagation(); setShowLandscapeControls(true)}} className="absolute top-2 right-2 z-40 bg-black/80 border border-white/30 rounded-full w-10 h-10 text-base">⋯</button>
      )}
      <div className="flex-1 flex gap-2 px-2 pb-2 min-h-0">
        {(!isLandscape || showLandscapeControls) && (showDrawPanel ? (
          <div className="w-[260px] shrink-0 bg-[#1a1a1a] rounded-xl p-3 overflow-y-auto">
            <div className="flex justify-between items-center mb-3"><h2 className="font-bold text-lg">Drawings</h2><button onClick={()=>setShowDrawPanel(false)} className="text-xs bg-white/10 px-2 py-1 rounded">◀ Hide</button></div>
            {DRAW_GROUPS.map(g=>(
              <div key={g.title} className="mb-4"><p className="text-[11px] tracking-wider text-gray-400 font-bold mb-2">{g.title}</p><div className="grid grid-cols-2 gap-2">{g.items.map((it:any)=>(<button key={it.id} onClick={()=>selectTool(it.id)} className={`rounded-xl p-3 text-center relative ${tool===it.id?'bg-orange-500 text-black':'bg-[#2a2a2a] hover:bg-[#333]'}`}><div className="text-2xl">{it.icon}</div><div className="text-xs mt-1 leading-tight">{it.label}</div></button>))}</div></div>
            ))}
            <button onClick={()=>selectTool('cross')} className="w-full bg-white/10 rounded-lg py-2 text-sm">✚ Cross / Pan</button>
            <button onClick={deselectAll} className="w-full bg-orange-500 text-black rounded-lg py-2 text-sm mt-2 font-bold">✕ Deselect (Esc)</button>
            {selectedId != null && (<><button onClick={duplicateSelected} className="w-full bg-blue-500 rounded-lg py-2 text-sm mt-2 font-bold">⧉ Duplicate Selected</button><button onClick={deleteSelected} className="w-full bg-red-500 rounded-lg py-2 text-sm mt-2 font-bold">🗑️ Delete Selected</button></>)}
            <button onClick={clearAllDrawings} className="w-full bg-white/10 rounded-lg py-2 text-sm mt-2">🗑️ Clear All</button>
          </div>
        ) : (
          <button onClick={()=>setShowDrawPanel(true)} className="bg-[#1a1a1a] rounded-xl px-2 py-4 h-fit sticky top-4 text-xs font-bold shrink-0">▶<br/>D<br/>R<br/>A<br/>W</button>
        ))}
        <div className="flex-1 flex flex-col min-w-0 bg-[#111827] rounded-xl overflow-hidden relative">
          <div className="flex-1 relative min-h-0">
            <div ref={chartRef} className="absolute inset-0" />
            {tool !== 'cross' ? (
              <svg className="absolute inset-0 w-full h-full" style={{ touchAction: 'none', zIndex: 10 }} onMouseDown={onOverlayMouseDown} onDoubleClick={onOverlayDoubleClick}>
                <rect x={0} y={0} width="100%" height="100%" fill="transparent" />
                {renderOrderBlocks()}
                {drawings.map(renderDrawing)}
              </svg>
            ) : (
              <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{zIndex: 11}}>
                <g style={{ pointerEvents: 'auto' }}>{renderOrderBlocks()}{drawings.map(renderDrawing)}</g>
              </svg>
            )}
            {(!isLandscape || showLandscapeControls) && (
              <div className="absolute top-2 left-2 z-20">
                <button onClick={()=>setShowForecast(!showForecast)} className="bg-black/80 border border-white/20 backdrop-blur rounded-full px-3 py-1.5 text-xs font-bold flex gap-1 items-center"><span className="text-green-400">▲</span> BTC Bullish 58% <span>{showForecast?'▲':'▼'}</span></button>
                {showForecast && (<div className="mt-1 bg-black/90 border border-white/20 rounded-xl p-3 w-[190px] text-xs"><p className="font-bold mb-2">24H Forecast</p>{forecast.map(f=>(<div key={f.horizon} className="flex justify-between py-1 border-b border-white/10"><span>{f.horizon}</span><span className={f.trend==='UP'?'text-green-400':'text-red-400'}>{f.trend}</span><span>{f.conf}%</span></div>))}<p className="text-white/50 mt-2">{info}</p></div>)}
              </div>
            )}
            {!isLandscape && <div className="absolute bottom-2 left-2 z-20 bg-black/70 rounded-full px-3 py-1 text-[11px] max-w-[80%] truncate">{tool.toUpperCase()} — {hint || 'Pan / Zoom'} • {info}</div>}
          </div>
        </div>
        {(!isLandscape || showLandscapeControls) && (showRight ? (
          <div className="w-[320px] shrink-0 flex flex-col gap-4 overflow-y-auto">
            <button onClick={()=>setShowRight(false)} className="self-end bg-white/10 px-2 py-1 rounded text-xs">Hide Panel ▶</button>
            <div className="bg-[#111827] rounded-xl p-4"><h2 className="font-bold mb-2">Order Blocks</h2>
              <label className="flex justify-between text-sm py-1"><span>Show OB</span>
                <button onClick={()=>setShowOB(!showOB)} className="flex items-center gap-2"><span className={`w-3 h-3 rounded-full ${showOB ? 'bg-white shadow-[0_0_6px_#ffffff]' : 'bg-gray-500'}`}></span><span className="text-xs">{showOB?'ON':'OFF'}</span></button>
              </label>
              <p className="text-xs text-gray-400">Tap an OB box on the chart to zoom to it. Showing {showOB ? orderBlocks.length : 0} fresh OBs.</p>
              {showOB && orderBlocks.map((ob:any)=>(<button key={ob.id} onClick={()=>focusOrderBlock(ob)} className="w-full text-left mt-2 bg-white/5 rounded-lg px-2 py-2 text-xs"><span className={ob.type==='bullish'?'text-[#a3e635]':'text-[#fb923c]'}>{ob.type==='bullish'?'⬛ BULL OB':'⬛ BEAR OB'}</span> <span>${Math.round(ob.bottom).toLocaleString()} — ${Math.round(ob.top).toLocaleString()}</span></button>))}
            </div>
            <div className="bg-[#111827] rounded-xl p-4"><h2 className="font-bold mb-3">📊 Patterns ({timeframe})</h2>{patterns.length===0 && <p className="text-sm text-gray-400">No strong pattern yet.</p>}{patterns.map((p:any,i:number)=>(<div key={i} className="flex justify-between py-1 border-b border-gray-800 text-sm"><span>{p.name} — Tier {p.tier}</span><span className={p.dir==='bullish'?'text-green-400':p.dir==='bearish'?'text-red-400':'text-gray-300'}>{p.dir} • ${Math.round(p.price).toLocaleString()}</span></div>))}</div>
            <div className="bg-[#111827] rounded-xl p-4"><h2 className="font-bold mb-3">🔔 Alert History</h2>{history.length===0 && <p className="text-sm text-gray-400">No alerts yet.</p>}{history.map((h:any,i:number)=>(<div key={i} className="flex justify-between py-2 border-b border-gray-800 text-sm"><span>{h.time} • {h.tf} • {h.type}</span><span className={h.dir==='bullish'?'text-green-400':'text-red-400'}>${Math.round(h.price).toLocaleString()} • {h.confidence}</span></div>))}</div>
            <div className="bg-[#111827] rounded-xl p-4"><h2 className="font-bold mb-3">📰 Live News</h2>{news.length===0 && <p className="text-sm text-gray-400">Loading...</p>}{news.map((n:any,i:number)=>(<a key={i} href={n.link} target="_blank" className="block py-2 border-b border-gray-800"><p className="text-sm font-medium">{n.title}</p><p className="text-xs text-gray-400">{n.source} • {n.sentiment}</p></a>))}</div>
          </div>
        ) : (
          <button onClick={()=>setShowRight(true)} className="bg-[#111827] rounded-xl px-2 py-4 h-fit sticky top-4 text-xs font-bold shrink-0">◀<br/>P<br/>A<br/>N<br/>E<br/>L</button>
        ))}
      </div>
      {showBottom ? (
        <div className="shrink-0 bg-[#111827] mx-2 mb-2 rounded-xl p-3 max-h-[30vh] overflow-y-auto"><div className="flex justify-between items-center"><h2 className="font-bold">📅 News For The Week</h2><button onClick={()=>setShowBottom(false)} className="bg-white/10 px-2 py-1 rounded text-xs">Hide ▲</button></div>{events.length===0 && <p className="text-sm text-gray-400 mt-2">Loading events… if this stays empty, your backend /api/events is down.</p>}<div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-2">{events.map((e:any,i:number)=>(<div key={i} className="py-2 border-b border-gray-800 text-sm"><div className="flex justify-between"><span className="font-bold">{e.day} {e.time} • {e.currency}</span><span className={e.impact==='HIGH'?'text-red-400':'text-yellow-400'}>{e.impact}</span></div><p className="mt-1">{e.name}</p></div>))}</div></div>
      ) : (
        <button onClick={()=>setShowBottom(true)} className="shrink-0 mx-2 mb-2 bg-[#111827] rounded-xl p-2 text-xs font-bold">Show Events This Week ▼</button>
      )}
    </div>
  )
}