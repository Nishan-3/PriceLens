import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useHistory } from "../../api/queries";
import type { GroupCompatibility } from "../../api/types";
import { ErrorState, Skeleton } from "../../components/States";
import { conditionKeyLabel, variantLabel } from "../../lib/comparison";
import { formatAxisTime, formatDateTime, plural } from "../../lib/format";
import {
  RANGES,
  buildSeries,
  compatibleObservations,
  computeStats,
  rangeFrom,
  type Point,
  type RangeKey,
  type Series,
} from "../../lib/history";
import { formatCents } from "../../lib/money";
import styles from "./PriceHistoryChart.module.css";

const COLORS = ["#2457EB", "#087C59", "#B4540A", "#7A3FB8", "#0E7490", "#A3345F", "#4D7C0F", "#586276"];
const H = 240;
const PAD = { top: 16, right: 16, bottom: 30, left: 64 };

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    const pad = Math.max(1, Math.round(min * 0.1));
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw;
  // Ticks always enclose the data: first ≤ min, last ≥ max.
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 0.001; v += step) ticks.push(Math.max(0, Math.round(v)));
  return [...new Set(ticks)];
}

interface Props {
  cardId: string;
  compatibility: GroupCompatibility;
}

export function PriceHistoryChart({ cardId, compatibility }: Props) {
  const [range, setRange] = useState<RangeKey>("30d");
  // `from` is fixed when the range is chosen so the query key stays stable between renders.
  const [from, setFrom] = useState<string | undefined>(() => rangeFrom("30d"));
  const history = useHistory(cardId, compatibility.variantId, compatibility.currency, from);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const bodyId = useId();

  useEffect(() => {
    const el = wrapRef.current;
    if (!open) return;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(Math.max(280, Math.round(w)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  const { series, points, stats } = useMemo(() => {
    const obs = history.data ? compatibleObservations(history.data.observations, compatibility) : [];
    const s: Series[] = buildSeries(obs);
    const pts = s
      .flatMap((ser, i) =>
        ser.points.map(p => ({
          ...p,
          seriesIndex: i,
          retailerName: ser.retailerName,
        })),
      )
      .sort((a, b) => a.t - b.t || a.priceCents - b.priceCents);
    return { series: s, points: pts, stats: computeStats(s) };
  }, [history.data, compatibility]);

  const complete = history.data?.complete ?? false;
  // No listing has been checked more than once: there is no trend to draw yet.
  const limited = series.length > 0 && series.every(ser => ser.points.length < 2);
  const strip = limited
    ? series
        .map(ser => ({
          key: ser.key,
          name: ser.retailerName,
          p: ser.points[ser.points.length - 1]!,
        }))
        .sort((a, b) => a.p.priceCents - b.p.priceCents)
    : [];
  const currency = compatibility.currency;
  const fmt = (c: number) => formatCents(c, currency) ?? "—";
  const groupLabel = `${variantLabel(compatibility)}, ${conditionKeyLabel(compatibility)}`;

  // Scales
  const innerW = width - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const tMin = points.length ? points[0]!.t : 0;
  const tMax = points.length ? points[points.length - 1]!.t : 1;
  const yTicks = stats ? niceTicks(stats.lowCents, stats.highCents) : [];
  const yMin = yTicks.length ? Math.min(yTicks[0]!, stats!.lowCents) : 0;
  const yMax = yTicks.length ? Math.max(yTicks[yTicks.length - 1]!, stats!.highCents) : 1;
  const x = (t: number) => PAD.left + (tMax === tMin ? innerW / 2 : ((t - tMin) / (tMax - tMin)) * innerW);
  const y = (c: number) => PAD.top + innerH - ((c - yMin) / (yMax - yMin || 1)) * innerH;
  const xTickCount = Math.max(2, Math.min(6, Math.floor(innerW / 110)));
  const xTicks =
    tMax === tMin ? [tMin] : Array.from({ length: xTickCount }, (_, i) => tMin + ((tMax - tMin) * i) / (xTickCount - 1));

  // `active` may point past the end after the range changes; treat that as no selection.
  const activePoint = active !== null ? points[active] : undefined;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!points.length) return;
    const last = points.length - 1;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = active === null ? 0 : Math.min(last, active + 1);
    else if (e.key === "ArrowLeft") next = active === null ? last : Math.max(0, active - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") {
      setActive(null);
      return;
    }
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  }

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    if (!points.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const py = ((e.clientY - rect.top) / rect.height) * H;
    let best = 0;
    let bestD = Infinity;
    points.forEach((p, i) => {
      const d = (x(p.t) - px) ** 2 + ((y(p.priceCents) - py) / 3) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    setActive(best);
  }

  return (
    <section className={styles.section} aria-labelledby="history-title">
      <h2 className={styles.heading}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(o => !o)}
        >
          <span aria-hidden="true" className={styles.sign}>
            {open ? "−" : "+"}
          </span>
          <span id="history-title" className={styles.title}>
            Price history · {conditionKeyLabel(compatibility)}
          </span>
          {limited && <span className={styles.badge}>Limited history</span>}
          {stats && (
            <span className={styles.summary}>
              {plural(stats.observationCount, "price")} seen · <span className="num">{fmt(stats.lowCents)}</span>
              {stats.highCents > stats.lowCents && (
                <>
                  {" "}
                  to <span className="num">{fmt(stats.highCents)}</span>
                </>
              )}
            </span>
          )}
        </button>
      </h2>
      <div id={bodyId} className={styles.body} hidden={!open}>
        {limited ? (
          <div>
            <p className={styles.limitedNote}>
              Each store has been checked once so far
              {points[0] && points[points.length - 1]
                ? ` (${formatDateTime(points[0].observation.observedAt)} to ${formatDateTime(points[points.length - 1]!.observation.observedAt)})`
                : ""}
              . A trend chart with date ranges appears once stores have been checked again. Prices from different stores are never
              joined into one line.
            </p>
            <ul role="list" className={styles.strip} aria-label={`Prices seen per store, ${groupLabel}`}>
              {strip.map(row => {
                const span = (stats?.highCents ?? 0) - (stats?.lowCents ?? 0);
                const left = span > 0 ? 4 + (92 * (row.p.priceCents - stats!.lowCents)) / span : 50;
                const oos = row.p.observation.inStock === false;
                return (
                  <li key={row.key} className={styles.stripRow}>
                    <span className={styles.stripName}>{row.name}</span>
                    <span className={styles.track} aria-hidden="true">
                      <span className={styles.dot} data-oos={oos || undefined} style={{ left: `${left}%` }} />
                    </span>
                    <span className={`num ${styles.stripPrice}`}>
                      {fmt(row.p.priceCents)}
                      {oos && <span className="visually-hidden">, out of stock when checked</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className={styles.legendLine}>
              <span>
                <span className={styles.keyDot} aria-hidden="true" />
                In stock when checked
              </span>
              <span>
                <span className={styles.keyDot} data-oos aria-hidden="true" />
                Out of stock when checked
              </span>
            </p>
          </div>
        ) : (
          <>
            <div className={styles.head}>
              <p className={styles.sub}>
                {groupLabel} · item prices PriceLens recorded at each store. Hollow dots were out of stock.
              </p>
              <div className={styles.ranges} role="group" aria-label="Date range">
                {RANGES.map(r => (
                  <button
                    key={r.key}
                    type="button"
                    className={styles.range}
                    aria-pressed={range === r.key}
                    onClick={() => {
                      setRange(r.key);
                      setFrom(rangeFrom(r.key));
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>

            {stats && (
              <dl className={styles.stats}>
                <div>
                  <dt>Latest recorded</dt>
                  <dd>
                    <span className="num">{fmt(stats.latest.priceCents)}</span>
                    <span className={styles.statNote}>
                      {stats.latest.observation.retailerName} · {formatDateTime(stats.latest.observation.observedAt)}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Low in range</dt>
                  <dd>
                    <span className="num">{fmt(stats.lowCents)}</span>
                    <span className={styles.statNote}>{formatDateTime(stats.lowPoint.observation.observedAt)}</span>
                  </dd>
                </div>
                <div>
                  <dt>High in range</dt>
                  <dd>
                    <span className="num">{fmt(stats.highCents)}</span>
                    <span className={styles.statNote}>{formatDateTime(stats.highPoint.observation.observedAt)}</span>
                  </dd>
                </div>
                <div>
                  <dt>Observations</dt>
                  <dd>
                    <span className="num">{stats.observationCount}</span>
                    <span className={styles.statNote}>
                      {complete && points[0]
                        ? `First in range ${formatDateTime(points[0].observation.observedAt)}`
                        : "Most recent loaded"}
                    </span>
                  </dd>
                </div>
              </dl>
            )}
            {stats && (
              <p className={styles.coverage}>
                {complete
                  ? `Based on all ${plural(stats.observationCount, "observation")} in this range.`
                  : `Based on the ${plural(stats.observationCount, "most recent loaded observation")}; older observations in this range were not loaded, so the low and high may not cover the full range.`}
              </p>
            )}

            <div className={styles.chartWrap} ref={wrapRef}>
              {history.isPending ? (
                <Skeleton style={{ height: H }} />
              ) : history.isError ? (
                <ErrorState error={history.error} onRetry={() => void history.refetch()} compact />
              ) : !points.length ? (
                <div className={styles.empty} style={{ minHeight: H }}>
                  <p>No price observations for this printing and condition in the selected range.</p>
                </div>
              ) : (
                <div
                  className={styles.chart}
                  tabIndex={0}
                  role="application"
                  aria-roledescription="price history chart"
                  aria-label={`Price history for ${groupLabel}. ${plural(points.length, "observation")} from ${plural(series.length, "listing")}. Use the left and right arrow keys to move between observations.`}
                  aria-describedby="history-readout"
                  onKeyDown={onKeyDown}
                  onBlur={() => setActive(null)}
                >
                  <svg
                    width={width}
                    height={H}
                    viewBox={`0 0 ${width} ${H}`}
                    aria-hidden="true"
                    onPointerMove={onPointerMove}
                    onPointerLeave={() => setActive(null)}
                  >
                    {yTicks.map(v => (
                      <g key={v}>
                        <line x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} className={styles.grid} />
                        <text x={PAD.left - 8} y={y(v)} className={styles.yLabel} dy="0.32em">
                          {fmt(v)}
                        </text>
                      </g>
                    ))}
                    {xTicks.map((t, i) => (
                      <text
                        key={t}
                        x={x(t)}
                        y={H - 8}
                        className={styles.xLabel}
                        textAnchor={
                          xTicks.length > 1 && i === 0 ? "start" : xTicks.length > 1 && i === xTicks.length - 1 ? "end" : "middle"
                        }
                      >
                        {formatAxisTime(t, tMax - tMin)}
                      </text>
                    ))}
                    {series.map((s, i) => {
                      const color = COLORS[i % COLORS.length];
                      // Dots only: each is one recorded check. No price is drawn between or beyond checks.
                      // Hollow dots mark checks where the listing was out of stock.
                      return (
                        <g key={s.key}>
                          {s.points.map((p: Point) => {
                            const oos = p.observation.inStock === false;
                            return (
                              <circle
                                key={p.observation.observationId}
                                cx={x(p.t)}
                                cy={y(p.priceCents)}
                                r={5}
                                fill={oos ? "#FFFFFF" : color}
                                stroke={color}
                                strokeWidth={2.25}
                              />
                            );
                          })}
                        </g>
                      );
                    })}
                    {activePoint && (
                      <g>
                        <line
                          x1={x(activePoint.t)}
                          x2={x(activePoint.t)}
                          y1={PAD.top}
                          y2={PAD.top + innerH}
                          className={styles.crosshair}
                        />
                        <circle
                          cx={x(activePoint.t)}
                          cy={y(activePoint.priceCents)}
                          r={6}
                          fill="#fff"
                          stroke={COLORS[activePoint.seriesIndex % COLORS.length]}
                          strokeWidth={2.5}
                        />
                      </g>
                    )}
                  </svg>
                  {activePoint && (
                    <div
                      className={styles.tooltip}
                      style={{
                        left: Math.min(Math.max(x(activePoint.t), 90), width - 90),
                        top: Math.max(0, y(activePoint.priceCents) - 76),
                      }}
                      aria-hidden="true"
                    >
                      <strong className="num">{fmt(activePoint.priceCents)}</strong>
                      <span>{activePoint.retailerName}</span>
                      <span>{formatDateTime(activePoint.observation.observedAt)}</span>
                      <span>
                        {activePoint.observation.inStock === true
                          ? "In stock"
                          : activePoint.observation.inStock === false
                            ? "Out of stock"
                            : "Availability unknown"}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <p id="history-readout" className="visually-hidden" aria-live="polite">
              {activePoint
                ? `${fmt(activePoint.priceCents)} at ${activePoint.retailerName}, ${formatDateTime(activePoint.observation.observedAt)}, ${
                    activePoint.observation.inStock === true
                      ? "in stock"
                      : activePoint.observation.inStock === false
                        ? "out of stock"
                        : "availability unknown"
                  }. Observation ${active! + 1} of ${points.length}.`
                : ""}
            </p>

            {series.length > 0 && (
              <ul role="list" className={styles.legend} aria-label="Listings">
                {series.map((s, i) => (
                  <li key={s.key}>
                    <span className={styles.swatch} style={{ background: COLORS[i % COLORS.length] }} aria-hidden="true" />
                    {s.retailerName}
                    <span className={styles.legendCount}> · {plural(s.points.length, "observation")}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className={styles.caption}>
              Each dot is a real price check. PriceLens never draws estimated prices between checks; ranges fill in as more checks
              are recorded. Only {conditionKeyLabel(compatibility).toLowerCase()} offers for this printing are shown.
            </p>

            {points.length > 0 && (
              <details className={styles.tableToggle}>
                <summary>View observations as a table</summary>
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <caption className="visually-hidden">Price observations for {groupLabel}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Observed</th>
                        <th scope="col">Retailer</th>
                        <th scope="col">Item price</th>
                        <th scope="col">Availability</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...points].reverse().map(p => (
                        <tr key={p.observation.observationId}>
                          <td>{formatDateTime(p.observation.observedAt)}</td>
                          <td>{p.retailerName}</td>
                          <td className="num">{fmt(p.priceCents)}</td>
                          <td>
                            {p.observation.inStock === true
                              ? "In stock"
                              : p.observation.inStock === false
                                ? "Out of stock"
                                : "Unknown"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
}
