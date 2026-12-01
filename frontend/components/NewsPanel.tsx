"use client";
import { useEffect, useState } from "react";

export default function NewsPanel() {
  const [news, setNews] = useState<any[]>([]);

  useEffect(() => {
    fetch("http://localhost:8000/api/news")
      .then(r => r.json())
      .then(d => setNews(d.week || d.week_news || []))
      .catch(() => {});
  }, []);

  return (
    <div style={{ background: "#111", padding: 20, borderRadius: 12, marginTop: 20 }}>
      <h2>📰 News For The Week</h2>
      {news.map((n, i) => (
        <div key={i} style={{ borderBottom: "1px solid #333", padding: "10px 0" }}>
          <b>{n.day} {n.time} - {n.name}</b> <span style={{ color: n.impact === "HIGH" ? "red" : "orange" }}>[{n.impact}]</span>
          <div style={{ color: "#aaa", fontSize: 13 }}>{n.meaning}</div>
        </div>
      ))}
      {news.length === 0 && <p>Loading news...</p>}
    </div>
  );
}