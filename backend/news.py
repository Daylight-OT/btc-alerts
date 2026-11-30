# backend/news.py - Crypto + Macro News Control Panel
from datetime import datetime

# HIGH = will move BTC hard, MEDIUM = may move, LOW = small move
WEEK_NEWS = [
    {"day": "Tue", "time": "2:30pm", "currency": "USD", "name": "CPI Inflation", "impact": "HIGH", "type": "Macro", "meaning": "Measures inflation. Moves USD + BTC strongly."},
    {"day": "Wed", "time": "8:00pm", "currency": "USD", "name": "Fed Rate Decision + FOMC", "impact": "HIGH", "type": "Macro", "meaning": "Interest rate. Most important news for BTC."},
    {"day": "Fri", "time": "2:30pm", "currency": "USD", "name": "NFP Jobs Report", "impact": "HIGH", "type": "Macro", "meaning": "Jobs strong = Fed won't cut = Bad for BTC."},
    {"day": "Thu", "time": "4:00pm", "currency": "BTC", "name": "Bitcoin ETF Inflows", "impact": "MEDIUM", "type": "Crypto", "meaning": "Big ETF buy = BTC UP. Big sell = BTC DOWN."},
    {"day": "Mon", "time": "All Day", "currency": "BTC", "name": "SEC / Trump Crypto News", "impact": "MEDIUM", "type": "Crypto", "meaning": "Good regulation = BTC UP. Ban / lawsuit = BTC DOWN."},
]

def interpret_news(name, actual, expected, previous):
    """You type Actual vs Expected vs Previous, app tells you what to do"""
    if actual is None:
        return {"verdict": "WAIT", "text": "Wait for release. Price may stay quiet before news.", "action": "DON'T TRADE"}

    diff = actual - expected
    upper_name = (name or "").upper()

    # For CPI, NFP, Fed - Higher = Strong USD = Bad for BTC
    if "CPI" in upper_name or "NFP" in upper_name or "FED" in upper_name or "FOMC" in upper_name:
        if diff > 0:
            return {"verdict": "STRONG USD", "text": "Better than expected = Strong USD = BTC DOWN", "action": "SELL / WAIT"}
        elif diff < 0:
            return {"verdict": "WEAK USD", "text": "Worse than expected = Weak USD = BTC UP", "action": "BUY / WAIT"}
        else:
            return {"verdict": "AS EXPECTED", "text": "Same as expected = No big move expected", "action": "WAIT"}

    # For Crypto - Higher = Good for BTC
    if diff > 0:
        return {"verdict": "BULLISH BTC", "text": "Better than expected = Good for BTC", "action": "BUY"}
    elif diff < 0:
        return {"verdict": "BEARISH BTC", "text": "Worse than expected = Bad for BTC", "action": "SELL / WAIT"}
    else:
        return {"verdict": "NEUTRAL", "text": "Same as expected = No big move", "action": "WAIT"}

def get_news_panel():
    return {
        "week": WEEK_NEWS,
        "updated_at": datetime.now().isoformat()
    }

def get_interpretation(name, actual, expected, previous):
    return interpret_news(name, actual, expected, previous)