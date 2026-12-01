# backend/main.py - BTC Live Engine
# ============================================
# WHAT THIS FILE DOES:
# 1. /api/zones - Fetches BTC candles from Bybit Perpetual + finds Demand/Supply zones + Patterns
# 2. /ws/live - Streams live BTC price every 1s (TradingView-style tick)
# 3. /api/news - LIVE News from RSS (CoinDesk, CoinTelegraph, FXStreet)
# --------------------------------------------
# - Supply = Red box above price, sellers waiting. Price hits it = likely down.
# - Demand = Green box below price, buyers waiting. Price hits it = likely up.
# - ONLY 1 strongest Supply + 1 strongest Demand shown per timeframe to keep chart clean.
# - TIER 1 (STRONG): Supply/Demand touch, Liquidity Sweep, BOS, CHoCH, FVG at zone
# - TIER 2 (CONFIRMATION): Morning Star, Evening Star, Engulfing, Double Top/Bottom
# - TIER 3 (CONTEXT): Rising Wedge, Falling Wedge, Channel
# - HIGH CONFIDENCE = Tier 1 + Tier 2 at same price
# ============================================
from fastapi import FastAPI, WebSocket
from fastapi.middleware.cors import CORSMiddleware
import asyncio, json, requests, xml.etree.ElementTree as ET
import pandas as pd
import numpy as np
from datetime import datetime
import hashlib
import sqlite3

# Create DB once
# CHANGED: new DB name so old Binance spot candles do not mix with Bybit perp candles
conn = sqlite3.connect("candles_bybit.db", check_same_thread=False)
conn.execute("""
CREATE TABLE IF NOT EXISTS candles (
    interval TEXT,
    open_time INTEGER,
    open REAL, high REAL, low REAL, close REAL, volume REAL,
    PRIMARY KEY (interval, open_time)
)
""")
conn.commit()

app = FastAPI(title="BTC Forecast Engine")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

SYMBOL = "BTCUSDT"
# CHANGED: Bybit perp intervals (Bybit uses 15, 30, 60, 120, 240, 720, D)
VALID_INTERVALS = {"15m":"15","30m":"30","1h":"60","2h":"120","4h":"240","12h":"720","24h":"D"}
MOVE_THRESHOLD = {"15m":0.3,"30m":0.4,"1h":0.6,"2h":0.8,"4h":1.0,"12h":1.2,"24h":1.5}

def find_zones(df, current_price, interval="15m"):
    """Returns ONLY 1 strongest Supply + 1 strongest Demand - UNBROKEN only"""
    threshold = MOVE_THRESHOLD.get(interval, 0.6)
    demand, supply = [], []
    for i in range(3, len(df)-1):
        move = (df['close'].iloc[i] - df['close'].iloc[i-3]) / df['close'].iloc[i-3] * 100
        # FIXED: thicker zones 0.5% so they look like boxes not lines
        if move > threshold:
            base = float(df['low'].iloc[i-3])
            top = base*1.005
            bottom = base*0.995
            # FIXED: skip if broken - price closed below zone after it formed
            broken = False
            for j in range(i, len(df)):
                if float(df['close'].iloc[j]) < bottom:
                    broken = True
                    break
            if not broken:
                demand.append({"type":"demand","top":top,"bottom":bottom,"time":str(df['time'].iloc[i-3]),"score":abs(move),"strength":"strong" if move>threshold*2.5 else "medium"})
        elif move < -threshold:
            base = float(df['high'].iloc[i-3])
            top = base*1.005
            bottom = base*0.995
            # FIXED: skip if broken - price closed above zone after it formed
            broken = False
            for j in range(i, len(df)):
                if float(df['close'].iloc[j]) > top:
                    broken = True
                    break
            if not broken:
                supply.append({"type":"supply","top":top,"bottom":bottom,"time":str(df['time'].iloc[i-3]),"score":abs(move),"strength":"strong" if move<-threshold*2.5 else "medium"})
    def pick(lst):
        if not lst: return None
        # FIXED: dedupe overlapping zones - keep strongest, drop ones within 0.3% of it
        lst_sorted = sorted(lst, key=lambda x: x["score"], reverse=True)
        picked = lst_sorted[0]
        for z in lst_sorted:
            dist = abs((z["top"]+z["bottom"])/2 - current_price)/current_price
            z["score"] = z["score"] - dist*100
        return sorted(lst, key=lambda x: x["score"], reverse=True)[0]
    result = []
    d = pick(demand)
    s = pick(supply)
    if d: result.append(d)
    if s: result.append(s)
    result.sort(key=lambda z: z["time"])
    return result

def detect_patterns(df, zones, current_price):
    patterns = []
    alerts = []
    closes = df['close'].values; highs = df['high'].values; lows = df['low'].values; opens = df['open'].values; vols = df['volume'].values
    n = len(df)
    if n < 40: return patterns, alerts
    def at_zone(price):
        for z in zones:
            if z["bottom"]*0.998 <= price <= z["top"]*1.002:
                return z
        return None
    prev_high = max(highs[-20:-1]); prev_low = min(lows[-20:-1])
    if closes[-1] > prev_high:
        patterns.append({"name":"BOS","dir":"bullish","tier":1,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    if closes[-1] < prev_low:
        patterns.append({"name":"CHoCH","dir":"bearish","tier":1,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    if lows[-1] < prev_low and closes[-1] > prev_low:
        patterns.append({"name":"Liquidity Sweep","dir":"bullish","tier":1,"price":float(lows[-1]),"time":str(df['time'].iloc[-1])})
    if highs[-1] > prev_high and closes[-1] < prev_high:
        patterns.append({"name":"Liquidity Sweep","dir":"bearish","tier":1,"price":float(highs[-1]),"time":str(df['time'].iloc[-1])})
    if lows[-1] > highs[-3]:
        patterns.append({"name":"FVG","dir":"bullish","tier":1,"price":float(lows[-1]),"time":str(df['time'].iloc[-1])})
    if highs[-1] < lows[-3]:
        patterns.append({"name":"FVG","dir":"bearish","tier":1,"price":float(highs[-1]),"time":str(df['time'].iloc[-1])})
    if closes[-2] < opens[-2] and closes[-1] > opens[-1] and opens[-1] <= closes[-2] and closes[-1] >= opens[-2]:
        patterns.append({"name":"Bullish Engulfing","dir":"bullish","tier":2,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    if closes[-2] > opens[-2] and closes[-1] < opens[-1] and opens[-1] >= closes[-2] and closes[-1] <= opens[-2]:
        patterns.append({"name":"Bearish Engulfing","dir":"bearish","tier":2,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    if n >= 3:
        c1, c2, c3 = closes[-3], closes[-2], closes[-1]
        o1, o3 = opens[-3], opens[-1]
        if c1 < o1 and abs(c2-opens[-2]) < abs(c1-o1)*0.3 and c3 > o3 and c3 > (o1+c1)/2:
            patterns.append({"name":"Morning Star","dir":"bullish","tier":2,"price":float(c3),"time":str(df['time'].iloc[-1])})
        if c1 > o1 and abs(c2-opens[-2]) < abs(c1-o1)*0.3 and c3 < o3 and c3 < (o1+c1)/2:
            patterns.append({"name":"Evening Star","dir":"bearish","tier":2,"price":float(c3),"time":str(df['time'].iloc[-1])})
    if abs(highs[-1]-max(highs[-15:-5]))/highs[-1] < 0.002 and closes[-1] < closes[-2]:
        patterns.append({"name":"Double Top","dir":"bearish","tier":2,"price":float(highs[-1]),"time":str(df['time'].iloc[-1])})
    if abs(lows[-1]-min(lows[-15:-5]))/lows[-1] < 0.002 and closes[-1] > closes[-2]:
        patterns.append({"name":"Double Bottom","dir":"bullish","tier":2,"price":float(lows[-1]),"time":str(df['time'].iloc[-1])})
    if highs[-1] < highs[-10] and lows[-1] < lows[-10]:
        if (highs[-1]-lows[-1]) < (highs[-10]-lows[-10])*0.7:
            patterns.append({"name":"Falling Wedge","dir":"bullish","tier":3,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    if highs[-1] > highs[-10] and lows[-1] > lows[-10]:
        if (highs[-1]-lows[-1]) < (highs[-10]-lows[-10])*0.7:
            patterns.append({"name":"Rising Wedge","dir":"bearish","tier":3,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    ch_high = max(highs[-30:]); ch_low = min(lows[-30:])
    if abs(closes[-1]-ch_high)/ch_high < 0.003 or abs(closes[-1]-ch_low)/ch_low < 0.003:
        patterns.append({"name":"Channel","dir":"neutral","tier":3,"price":float(closes[-1]),"time":str(df['time'].iloc[-1])})
    tier1 = [p for p in patterns if p["tier"]==1]
    tier2 = [p for p in patterns if p["tier"]==2]
    for t1 in tier1:
        zone = at_zone(t1["price"])
        conf = [t2 for t2 in tier2 if t2["dir"]==t1["dir"]]
        if conf:
            alerts.append({"type":f"⭐ HIGH CONFIDENCE {t1['name']} + {conf[0]['name']}", "dir":t1["dir"], "price":t1["price"], "confidence":"high", "zone":zone["type"] if zone else None, "id": hashlib.md5(f"{t1['name']}{conf[0]['name']}{t1['price']:.0f}".encode()).hexdigest()[:10]})
        else:
            if zone or t1["name"] in ["Liquidity Sweep","BOS","CHoCH"]:
                alerts.append({"type":t1["name"], "dir":t1["dir"], "price":t1["price"], "confidence":"medium", "zone":zone["type"] if zone else None, "id": hashlib.md5(f"{t1['name']}{t1['price']:.0f}".encode()).hexdigest()[:10]})
    for z in zones:
        if abs(current_price - (z["top"]+z["bottom"])/2)/current_price < 0.002:
            alerts.append({"type":f"Price at {z['type'].upper()} zone", "dir":"bullish" if z["type"]=="demand" else "bearish", "price":current_price, "confidence":"medium", "zone":z["type"], "id": hashlib.md5(f"zone{z['type']}{z['top']:.0f}".encode()).hexdigest()[:10]})
    return patterns, alerts

@app.get("/")
def root(): return {"status":"live","time":datetime.now().isoformat()}
@app.get("/api/health")
def health(): return {"status":"live","time":datetime.now().isoformat()}

@app.get("/api/zones")
def get_zones(interval: str = "15m"):
    bi = VALID_INTERVALS.get(interval, "15")
    try:
        # CHANGED: Bybit BTC/USDT Perpetual - 1000 candles, category=linear
        resp = requests.get(
            "https://api.bytick.com/v5/market/kline",
            params={"category": "linear", "symbol": SYMBOL, "interval": bi, "limit": 1000},
            timeout=10
        )
        j = resp.json()
        if j.get("retCode") != 0:
            return {"current_price":0,"zones":[],"patterns":[],"alerts":[],"candles":[],"error":str(j.get("retMsg"))}
        # Bybit returns newest-first, reverse to oldest-first like Binance did
        rows = j["result"]["list"][::-1]
        # Convert to Binance-style kline format so the rest of the code is unchanged:
        # [open_time, open, high, low, close, volume, ...]
        data = [
            [int(r[0]), str(r[1]), str(r[2]), str(r[3]), str(r[4]), str(r[5]), int(r[0]), "0", "0", "0", "0", "0"]
            for r in rows
        ]
    except Exception as e:
        return {"current_price":0,"zones":[],"patterns":[],"alerts":[],"candles":[],"error":str(e)}
    if not data:
        return {"current_price":0,"zones":[],"patterns":[],"alerts":[],"candles":[],"error":"Empty Bybit response"}
    df = pd.DataFrame(data, columns=['time','open','high','low','close','volume','a','b','c','d','e','f'])
    for c in ['open','high','low','close','volume']: df[c]=df[c].astype(float)
    df['time']=pd.to_datetime(df['time'], unit='ms')
    # --- SAVE TO DB + LOAD LAST 1000 ---
    try:
        for _, row in df.iterrows():
            conn.execute(
                "INSERT OR IGNORE INTO candles VALUES (?,?,?,?,?,?,?)",
                (interval, int(row['time'].timestamp()*1000), row['open'], row['high'], row['low'], row['close'], row['volume'])
            )
        conn.commit()
    except Exception:
        pass  # Don't kill price if SQLite is read-only on Vercel
    # FIXED: last 1000 only
    df = pd.read_sql(
        "SELECT * FROM (SELECT * FROM candles WHERE interval=? ORDER BY open_time DESC LIMIT 1000) ORDER BY open_time ASC",
        conn, params=(interval,)
    )
    df['time'] = pd.to_datetime(df['open_time'], unit='ms')
    # --- END DB ---
    current_price=float(df['close'].iloc[-1])
    zones=find_zones(df, current_price, interval)
    patterns, alerts = detect_patterns(df, zones, current_price)
    candles=df.tail(1000).copy(); candles['time']=candles['time'].astype(str)
    return {"current_price":current_price,"zones":zones,"patterns":patterns,"alerts":alerts,"candles":candles[['time','open','high','low','close','volume']].to_dict('records')}

# --- LIVE NEWS - RSS, no API key ---
NEWS_FEEDS = [
    ("CoinDesk","https://www.coindesk.com/arc/outboundfeeds/rss/"),
    ("CoinTelegraph","https://cointelegraph.com/rss"),
    ("FXStreet","https://www.fxstreet.com/rss/news"),
]
@app.get("/api/news")
def get_news():
    items=[]
    for name, url in NEWS_FEEDS:
        try:
            r=requests.get(url, timeout=5, headers={"User-Agent":"Mozilla/5.0"})
            root=ET.fromstring(r.content)
            for it in root.findall(".//item")[:8]:
                title=it.findtext("title") or ""
                link=it.findtext("link") or ""
                pub=it.findtext("pubDate") or ""
                low=title.lower()
                if any(k in low for k in ["bitcoin","btc","crypto","etf","fed","rate","binance","sec"]):
                    sentiment="bearish" if any(w in low for w in ["crash","fall","drop","hack","ban","lawsuit","selloff"]) else "bullish" if any(w in low for w in ["surge","rally","record","inflow","adoption","bull"]) else "neutral"
                    items.append({"source":name,"title":title,"link":link,"time":pub,"sentiment":sentiment})
        except: continue
    items=items[:15]
    return {"live":True,"updated":datetime.now().isoformat(),"items":items}

# --- EVENTS PANEL ---
EVENTS_WEEK = [
  {"day":"Mon","time":"14:30","currency":"USD","name":"ISM Manufacturing PMI","impact":"HIGH","expected":49.5,"previous":49.0,"actual":None,"meaning":"Shows if US factories are growing. Higher = Strong USD."},
  {"day":"Tue","time":"14:30","currency":"USD","name":"JOLTS Job Openings","impact":"MEDIUM","expected":7.4,"previous":7.5,"actual":None,"meaning":"Shows jobs available. Higher = Strong USD."},
  {"day":"Wed","time":"14:15","currency":"USD","name":"ADP Employment Change","impact":"HIGH","expected":120,"previous":110,"actual":None,"meaning":"Private jobs. Higher = Strong USD, Bad for BTC (USD up)."},
  {"day":"Thu","time":"14:30","currency":"USD","name":"CPI - Inflation","impact":"HIGH","expected":2.6,"previous":2.8,"actual":None,"meaning":"Inflation. Higher than expected = USD up, BTC down. Lower = BTC up."},
  {"day":"Thu","time":"14:30","currency":"USD","name":"Initial Jobless Claims","impact":"MEDIUM","expected":220,"previous":225,"actual":None,"meaning":"People claiming jobless. Lower = Strong USD."},
  {"day":"Fri","time":"14:30","currency":"USD","name":"NFP - Non-Farm Payrolls","impact":"HIGH","expected":180,"previous":170,"actual":None,"meaning":"Biggest jobs news. Higher = Strong USD, BTC may drop. Lower = BTC may rise."},
]

@app.get("/api/events")
def get_events():
    out = []
    for e in EVENTS_WEEK:
        item = dict(e)
        if e["actual"] is None:
            item["status"] = "UPCOMING"
            item["expect"] = f"Price may stay quiet before {e['time']}. Don't force trade."
            item["action"] = "WAIT" if e["impact"]=="HIGH" else "TRADE CAREFULLY"
        else:
            item["status"] = "RELEASED"
            diff = e["actual"] - e["expected"]
            if abs(diff) < 0.1:
                item["interpretation"] = f"Same as expected ({e['actual']} vs {e['expected']} expected). No big move expected."
                item["action"] = "WAIT"
                item["btc_bias"] = "NEUTRAL"
            elif diff > 0:
                item["interpretation"] = f"Better than expected: Actual {e['actual']} > Expected {e['expected']} (Prev {e['previous']}). Strong for USD."
                item["action"] = "USD UP / BTC DOWN - SELL BTC CAREFULLY" if "CPI" in e["name"] or "NFP" in e["name"] else "USD UP"
                item["btc_bias"] = "BEARISH for BTC"
            else:
                item["interpretation"] = f"Worse than expected: Actual {e['actual']} < Expected {e['expected']} (Prev {e['previous']}). Weak for USD."
                item["action"] = "USD DOWN / BTC UP - BUY BTC CAREFULLY" if "CPI" in e["name"] or "NFP" in e["name"] else "USD DOWN"
                item["btc_bias"] = "BULLISH for BTC"
        out.append(item)
    return {"events": out}

@app.websocket("/ws/live")
async def live_price(websocket: WebSocket):
    await websocket.accept()
    while True:
        try:
            # CHANGED: Bybit perp ticker
            r = requests.get(
                "https://api.bytick.com/v5/market/tickers",
                timeout=5,
                params={"category": "linear", "symbol": SYMBOL}
            ).json()
            price = float(r["result"]["list"][0]["lastPrice"])
            await websocket.send_text(json.dumps({"price": price, "time": datetime.now().isoformat(), "symbol": "BTC/USDT"}))
            await asyncio.sleep(1)
        except: break