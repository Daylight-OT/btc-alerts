export default async function handler(req, res) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  const priceRes = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true');
  const data = await priceRes.json();
  const price = data.bitcoin.usd;
  const change = data.bitcoin.usd_24h_change.toFixed(2);

  const text = `🚨 BTC Alert\nPrice: $${price.toLocaleString()}\n24h Change: ${change}%`;

  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text })
  });

  res.status(200).json({ ok: true, price });
}
