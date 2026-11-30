import type { CSSProperties } from "react";

export type PieDatum = { label: string; count: number; color: string };

export default function AnalyticsPieChart({
  data,
  variant = "donut",
  centerLabel,
  centerValue,
}: {
  data: PieDatum[];
  variant?: "pie" | "donut";
  centerLabel?: string;
  centerValue?: string;
}) {
  const items = data.filter((item) => item.count > 0);
  const total = items.reduce((sum, item) => sum + item.count, 0);
  let cursor = 0;
  const stops = items.map((item) => {
    const start = cursor;
    cursor += total ? item.count / total * 100 : 0;
    return `${item.color} ${start}% ${cursor}%`;
  });
  const chartStyle = {
    background: total ? `conic-gradient(${stops.join(", ")})` : "#edf1ed",
  } as CSSProperties;

  return (
    <div className="analytics-pie-layout">
      <div
        className={`analytics-pie-chart ${variant === "donut" ? "is-donut" : "is-pie"}`}
        style={chartStyle}
        role="img"
        aria-label={items.length ? items.map((item) => `${item.label}: ${item.count} (${Math.round(item.count / total * 100)}%)`).join(", ") : "No data"}
      >
        {variant === "donut" && (
          <span className="analytics-pie-center">
            <strong>{centerValue ?? total.toLocaleString()}</strong>
            <small>{centerLabel ?? "Total"}</small>
          </span>
        )}
      </div>
      <div className="analytics-pie-legend">
        {data.map((item) => (
          <div key={item.label}>
            <span className="analytics-pie-swatch" style={{ background: item.color }} />
            <span>{item.label}</span>
            <strong>{item.count.toLocaleString()}</strong>
            <small>{total ? Math.round(item.count / total * 100) : 0}%</small>
          </div>
        ))}
        {total === 0 && <p className="corrections-empty">No records to display for this period.</p>}
      </div>
    </div>
  );
}
