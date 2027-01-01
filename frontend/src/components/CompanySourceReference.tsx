import type { FinancialReferenceEvidence, StockContext } from "../services/api";

function receiptLink(receipt: string | null) {
  return receipt && /^\d{14}$/.test(receipt)
    ? "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=" + receipt : null;
}
function dateLabel(value: string | null | undefined) {
  const raw = value ?? "";
  return /^\d{8}$/.test(raw) ? raw.slice(0,4)+"-"+raw.slice(4,6)+"-"+raw.slice(6) : raw || "미확인";
}

export function FinancialSourceReference({ evidence }: { evidence?: FinancialReferenceEvidence }) {
  if (!evidence) return <small>재무 원천 판본 및 접수 시점이 기록되지 않은 결과입니다.</small>;
  if (evidence.status !== "AVAILABLE_REFERENCE") return <p role="status">{evidence.reason ?? "재무 출처 확인 불가"}</p>;
  const latest = evidence.latest_statement;
  return <div aria-label="재무 출처와 판본">
    <p><strong>OpenDART · 현재 조회 참고</strong></p>
    {latest && <p>{latest.business_year}년 · {latest.fs_div === "CFS" ? "연결" : "별도"} · 접수번호 날짜 {latest.receipt_date}
      {" · "}<a href={receiptLink(latest.receipt_no) ?? undefined} target="_blank" rel="noreferrer">공시 원문</a></p>}
    <small>조회 {evidence.observed_at} · 같은 재무 기준만 비교 · 과거 당시 판본과 게시 시각은 미검증.</small>
    <details><summary>사용된 재무제표 {evidence.statements.length}건</summary>
      <ul>{evidence.statements.map(s => <li key={s.business_year+":"+s.report_code+":"+s.fs_div}>
        <a href={receiptLink(s.receipt_no) ?? undefined} target="_blank" rel="noreferrer">{s.business_year} · {s.report_code} · {s.fs_div} · {s.receipt_no}</a>
        {" · 판본 해시 " + s.content_hash.slice(0,12)}
      </li>)}</ul>
      <small>조회 불가 또는 검증 제외 {evidence.rejected_statement_count}건. 정정 이력 전체를 확보한 것은 아닙니다.</small>
    </details>
  </div>;
}

export function CompanySourceReference({ stock }: { stock: StockContext }) {
  const ref = stock.company_reference;
  const disclosures = stock.disclosures;
  return <section className="stock-analysis-company-summary" aria-label="기업 및 공시 출처">
    <div className="stock-analysis-section-heading"><span>OPENDART</span><h3>기업·공시 확인</h3></div>
    {ref?.identity_status === "CURRENT_IDENTITY_MATCHED" ?
      <p>{stock.company.corp_name} · 종목 {stock.code} · 기업코드 {stock.company.corp_code} · {stock.market}</p> :
      <p role="status">기업 식별 {ref ? "확인 불가" : "근거 미기록"} · KRX 가격 분석은 별도로 이용할 수 있습니다.</p>}
    <small>현재 조회 참고 · 과거 종목/기업 매핑과 공시 게시 시각은 검증되지 않았습니다.</small>
    {ref?.observed_at && <p><small>기업 확인 {ref.observed_at}</small></p>}
    {ref?.disclosure_status === "UNAVAILABLE" || ref?.disclosure_status === "NOT_CHECKED" ?
      <p role="status">공시 확인 불가 · 공시가 없다는 뜻이 아닙니다.</p> :
      ref && <details open>
        <summary>최근 공시 {disclosures.count}건{disclosures.truncated ? " (일부 페이지)" : ""}</summary>
        <small>접수일 {dateLabel(disclosures.begin_date)} ~ {dateLabel(disclosures.end_date)} · 조회 {ref.disclosures_observed_at ?? "미확인"}</small>
        {disclosures.rows.length === 0 ? <p>조회 범위 내 공시 없음</p> : <ul>
          {disclosures.rows.map((row,i) => {
            const href = receiptLink(row.receipt_no);
            return <li key={row.receipt_no ?? i}>{dateLabel(row.receipt_date)} · {href ?
              <a href={href} target="_blank" rel="noreferrer">{row.report_name ?? "공시 원문"}</a> :
              row.report_name ?? "공시 제목 없음"}
              {row.revision_status === "CORRECTION_MARKED" && <strong> · 정정 표기</strong>}
            </li>;
          })}
        </ul>}
        <small>정정 표기는 제목에서 확인한 값입니다. 원본·정정판 연결 또는 당시 판본의 가용성은 증명하지 않습니다.</small>
      </details>}
  </section>;
}
