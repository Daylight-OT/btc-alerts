# backend/alerts.py - WhatsApp Cap System
from datetime import datetime, date
import json
import os

MAX_WHATSAPP_PER_DAY = 30
COUNTER_FILE = "whatsapp_counter.json"

# Priority: 1 = Most Important, 3 = Least
PRIORITY_MAP = {
    "zone_hit": 1,          # BTC hits Demand/Supply Zone
    "trend_flip_4h": 1,     # 4h trend flips
    "trend_flip_24h": 1,    # 24h trend flips
    "big_news": 1,          # Fed, ETF, SEC, CPI, Trump
    "trend_flip_1h": 2,
    "trend_flip_2h": 2,
    "trend_flip_15m": 3,    # In-app only mostly
    "normal_news": 3,
}

def _load_counter():
    if not os.path.exists(COUNTER_FILE):
        return {"date": str(date.today()), "count": 0}
    with open(COUNTER_FILE) as f:
        data = json.load(f)
    # Reset at midnight automatically
    if data["date"] != str(date.today()):
        return {"date": str(date.today()), "count": 0}
    return data

def _save_counter(data):
    with open(COUNTER_FILE, "w") as f:
        json.dump(data, f)

def send_alert(event_type, message, price):
    """
    Sends to In-App ALWAYS, WhatsApp ONLY if under cap
    Returns what was sent
    """
    # 1. IN-APP - ALWAYS, NO LIMIT
    in_app_alert = {
        "type": event_type,
        "message": message,
        "price": price,
        "time": datetime.now().isoformat(),
        "priority": PRIORITY_MAP.get(event_type, 3)
    }
    # Save to in-app feed (frontend reads this)
    # ... save_in_app(in_app_alert)

    # 2. WHATSAPP - CHECK CAP
    counter = _load_counter()
    
    # Priority 3 events NEVER go to WhatsApp - save your 30 slots
    if PRIORITY_MAP.get(event_type, 3) == 3:
        return {"in_app": True, "whatsapp": False, "reason": "Low priority - in-app only"}

    if counter["count"] >= MAX_WHATSAPP_PER_DAY:
        return {"in_app": True, "whatsapp": False, "reason": "Daily cap 30 reached - in-app only"}

    # Send WhatsApp here via Meta Cloud API
    # send_whatsapp_message(message)
    counter["count"] += 1
    _save_counter(counter)

    return {
        "in_app": True, 
        "whatsapp": True, 
        "whatsapp_left_today": MAX_WHATSAPP_PER_DAY - counter["count"]
    }

# Example test:
# send_alert("zone_hit", "🚨 BTC hit Supply Zone $97,400 - Trend turning DOWN", 97400)
# send_alert("trend_flip_15m", "BTC 15m trend UP", 97400) -> WhatsApp: False, In-App: True