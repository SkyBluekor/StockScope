import { useState } from "react";
import type { ExplorationRow } from "../services/api";
import { purchase } from "../services/priceOutlook";
import { won } from "./PriceOutlook";

const key = "stockscope.scanner.seed.v1";
const splits = [1, 2, 3, 5, 10];
type Budget = { amount: string; slots: number };
const empty: Budget = { amount: "", slots: 1 };

function readBudget(): Budget {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof value?.amount === "string" && /^[1-9]\d{0,14}$/.test(value.amount)
      && splits.includes(value.slots) && Number(value.amount) >= value.slots) return value;
  } catch { /* Local storage is optional. */ }
  return empty;
}

export function useSeedBudget() {
  const [budget, setBudget] = useState(readBudget);
  const [storageError, setStorageError] = useState(false);
  const { amount, slots } = budget;
  const cap = amount === "" ? null : Math.floor(Number(amount) / slots);
  const invalid = cap !== null && !(cap > 0 && /^[1-9]\d{0,14}$/.test(amount));

  function update(next: Budget) {
    setBudget(next);
    try {
      if (/^[1-9]\d{0,14}$/.test(next.amount) && Number(next.amount) >= next.slots)
        localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      setStorageError(false);
    } catch { setStorageError(true); }
  }

  function controls(disabled: boolean) {
    return <div className="seed-controls">
      <label>시드머니
        <input type="text" inputMode="numeric" placeholder="금액 제한 없음" aria-label="시드머니 (원)"
          aria-invalid={invalid} disabled={disabled}
          value={amount && /^\d{1,15}$/.test(amount) ? Number(amount).toLocaleString("ko-KR") : amount}
          onChange={event => {
            const raw = event.target.value.trim();
            const value = raw.replace(/,/g, "");
            update({ amount: value.replace(/^0+(?=\d)/, ""), slots });
          }} />원
      </label>
      <label>분산
        <select aria-label="분산 종목 수" disabled={disabled} value={slots}
          onChange={event => update({ amount, slots: Number(event.target.value) })}>
          {splits.map(n => <option key={n} value={n}>{n}종목</option>)}
        </select>
      </label>
      {amount !== "" && <button type="button" disabled={disabled} onClick={() => update(empty)}>해제</button>}
      {invalid ? <small role="alert">종목 수 이상의 정수 금액을 15자리 이내로 입력하세요.</small>
        : cap !== null ? <small role="status">종목당 <b>{won(cap)}</b> · 종가 기준, 비용 제외</small>
        : <small>금액을 입력하면 한 주 이상 살 수 있는 종목만 보여요.</small>}
      {storageError && <small role="alert">이 브라우저에 설정을 저장할 수 없어요.</small>}
    </div>;
  }
  return { cap: invalid ? 0 : cap, invalid, controls };
}

export function ExtraStocks({ rows, cap, onAnalyze }: {
  rows: ExplorationRow[]; cap: number; onAnalyze: (row: ExplorationRow) => void;
}) {
  const [limit, setLimit] = useState(5);
  if (!rows.length) return null;
  return <details className="seed-extra">
    <summary>예산에 맞는 다른 종목 {rows.length}개</summary>
    <p>기본 추천 밖의 1차 분석 종목이에요. 추천 성과에 포함되지 않아요.</p>
    {rows.slice(0, limit).map(row => <button type="button" className="seed-stock" key={row.market + row.code}
      onClick={() => onAnalyze(row)}>
      <strong>{row.name} <small>{row.market}</small></strong>
      <span>{row.strategy_easy_name} · {row.action_label}</span>
      <b>{won(row.current_price!)} · 최대 {purchase(cap, row.current_price)!.shares.toLocaleString("ko-KR")}주</b>
      <span>종목 분석 →</span>
    </button>)}
    {limit < rows.length && <button type="button" onClick={() => setLimit(limit + 10)}>더 보기</button>}
  </details>;
}
