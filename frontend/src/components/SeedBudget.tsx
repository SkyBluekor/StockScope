import { useFullExplanation } from "./ReadingMode";
import { useState } from "react";
import type { ExplorationRow } from "../services/api";
import { purchase } from "../services/priceOutlook";
import { won } from "./PriceOutlook";

import {allocate, costRates, empty, readBudget, reserves, seedKey, seedPlan, splits, type Budget} from "../services/seedPlan";
import type {ScannerCandidate} from "../services/api";

export function useSeedBudget() {
  const full = useFullExplanation();
  const [budget, setBudget] = useState(readBudget);
  const [storageError, setStorageError] = useState(false);
  const { amount, slots } = budget;
  const settings = seedPlan(budget);
  const cap = settings?.cap ?? null;
  const invalid = amount !== "" && !settings;

  function update(next: Budget) {
    setBudget(next);
    try {
      if (seedPlan(next))
        localStorage.setItem(seedKey, JSON.stringify(next));
      else localStorage.removeItem(seedKey);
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
            update({ ...budget, amount: value.replace(/^0+(?=\d)/, ""), slots });
          }} />원
      </label>
      <label>분산
        <select aria-label="분산 종목 수" disabled={disabled} value={slots}
          onChange={event => update({ ...budget, slots: Number(event.target.value) })}>
          {splits.map(n => <option key={n} value={n}>{n}종목</option>)}
        </select>
      </label>
      <div role="group" aria-label="시드머니 빠른 선택" className="seed-quick">
        {[10, 50, 100, 300, 500].map(n=><button type="button" key={n}
          disabled={disabled} aria-pressed={amount === String(n * 10000)}
          onClick={()=>update({...budget,amount:String(n * 10000)})}>{n}만</button>)}
      </div>
      {amount !== "" && <details className="seed-options">
        <summary>현금 {budget.reserve}% · 비용 {budget.fee}%</summary>
        <label>현금으로 유지<select disabled={disabled} value={budget.reserve} onChange={e=>update({...budget,reserve:Number(e.target.value)})}>
          {reserves.map(n=><option key={n} value={n}>{n}%</option>)}</select></label>
        <label>왕복 비용 가정<select disabled={disabled} value={budget.fee} onChange={e=>update({...budget,fee:Number(e.target.value)})}>
          {costRates.map(n=><option key={n} value={n}>{n}%</option>)}</select></label>
      </details>}
      {amount !== "" && <button type="button" disabled={disabled} onClick={() => update(empty)}>해제</button>}
      {invalid ? <small role="alert">15자리 이내의 원 단위 금액을 입력하고 종목당 1원 이상 남겨 주세요.</small>
        : cap !== null ? <small role="status">종목당 <b>{won(cap)}</b> · 종가 기준, 왕복 비용 포함</small>
        : full && <small>금액을 입력하면 한 주 이상 살 수 있는 종목만 보여요.</small>}
      {settings && settings.capital > 100000000 && <small role="status">투자금 1억 원 초과 시 성과 분석에 자동 적용되지 않아요.</small>}
      {storageError && <small role="alert">이 브라우저에 설정을 저장할 수 없어요.</small>}
    </div>;
  }
  return { budget, cap: invalid ? 0 : cap, invalid, controls };
}

export function ExtraStocks({ rows, cap, fee, onAnalyze }: {
  rows: ExplorationRow[]; cap: number; fee: number; onAnalyze: (row: ExplorationRow) => void;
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
      <b>{won(row.current_price!)} · 최대 {purchase(cap, row.current_price, fee)!.shares.toLocaleString("ko-KR")}주</b>
      <span>종목 분석 →</span>
    </button>)}
    {limit < rows.length && <button type="button" onClick={() => setLimit(limit + 10)}>더 보기</button>}
  </details>;
}

function signed(value: number) {
  return (value > 0 ? "+" : "") + won(value);
}

export function SeedPortfolio({ rows, budget, held, date, onSelect }: {
  rows: ScannerCandidate[]; budget: Budget; held: Set<string> | null; date: string | null;
  onSelect: (candidate: ScannerCandidate) => void;
}) {
  const [riskPct, setRiskPct] = useState(0);
  if (!held || !date) return <p className="seed-note">보유 목록과 시장 기준일이 확인되면 가상 배분을 표시해요.</p>;
  const limit = riskPct ? Math.floor(Number(budget.amount) * riskPct / 100) : undefined;
  const plan = allocate(rows, budget, held, date, limit);
  if (!plan) return null;
  return <details className="seed-extra seed-portfolio">
    <summary>가상 배분 {plan.positions.length} / {budget.slots}종목 · 투자 {won(plan.cost)} · 현금 {won(plan.cash)}{riskPct > 0 && " · 손실 한도 " + riskPct + "%"}</summary>
    <div className="outlook-head seed-risk">
      <strong>종목당 손실 한도{limit !== undefined && " · " + won(limit)}</strong>
      <div role="group" aria-label="종목당 손실 한도">
        {[0, .5, 1, 2].map(pct => <button key={pct} type="button" aria-pressed={riskPct===pct}
          onClick={()=>setRiskPct(pct)}>{pct ? pct+"%" : "기본"}</button>)}
      </div>
    </div>
    {riskPct>0 && <p>시드머니 대비 손절 손실과 비용을 기준으로 가상 수량만 줄여요. 1주도 한도를 넘으면 건너뛰어요. 급락 시 손실은 더 커질 수 있어요.</p>}
    <p>{date} 종가 기준 · 기본 추천 순서대로 보유 종목과 관망, 위험 경고, 유효한 손절·목표가가 없는 후보는 제외해요. 남은 한도는 현금으로 둬요.</p>
    {!plan.positions.length ? <strong>현재 배분 조건을 충족하는 후보가 없어요.</strong> : <>
      <div className="seed-plan"><strong>모두 1차 목표 도달 {signed(plan.gain)}</strong>
        <strong>모두 손절 기준 도달 {signed(plan.loss)}</strong><span>왕복 비용 {won(plan.fees)} 반영</span></div>
      <div className="seed-table" role="region" aria-label="종목별 가상 배분" tabIndex={0}>
        <table><thead><tr><th>종목</th><th>가정 진입가</th><th>수량</th><th>투자금 · 비중</th><th>손절 · 손익</th><th>1차 목표 · 손익</th><th>2차 목표 · 손익</th></tr></thead>
        <tbody>{plan.positions.map(p=><tr key={p.row.code}>
          <th><button type="button" onClick={()=>onSelect(p.row)}>{p.row.name}</button></th>
          <td>{won(p.price)}</td><td>{p.shares.toLocaleString("ko-KR")}주</td>
          <td>{won(p.cost)}<small>{(100*p.cost/Number(budget.amount)).toFixed(1)}%</small></td>
          <td>{won(p.stop)}<small>{signed(p.loss)}</small></td>
          <td>{won(p.target)}<small>{signed(p.gain)}</small></td>
          <td>{p.target2 && p.gain2 !== null ? <>{won(p.target2)}<small>{signed(p.gain2)}</small></> : "—"}</td>
        </tr>)}</tbody></table>
      </div>
      <p>각 가격에 전량 체결된다고 가정한 독립 시나리오예요. 실제 체결가와 비용에 따라 손실이 더 커질 수 있어요.</p>
    </>}
  </details>;
}
