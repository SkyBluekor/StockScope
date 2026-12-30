import {watchSuggestion,type WatchSuggestion} from "../services/holdingsApi";
import {nativeWindow} from "./DesktopSettings";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./priceAlerts.css";

type Mode = "held" | "watch";
type Stock = { market: "KOSPI" | "KOSDAQ"; ticker: string; name: string };
export type AlertTarget = {
  stock_id: string;
  name: string;
  is_held: boolean;
  watch_enabled: boolean;
  reference?: string | null;
  mode: Mode;
};
type Rule = Stock & {
  stock_id: string;
  mode: Mode;
  setting: string;
  revision?:string; quantity?:string; average?:string;
  position_id?: string;
  account?: string;
  stop?: string;
  target1?: string;
  target2?: string;
  low?: number;
  high?: number;
  analysis_day?: string;
  decision?: string; advice?:string;
  environment?: string;
  status: string;
  zone?: string;
  price?: string;
  trade_at?: string|null; observed?:string; transport?:string;
};
export type WatchBand = Pick<Rule,"stock_id"|"low"|"high">;
export type Entry = Rule & { phase?: string; revision?: string; observed?: string; seq: number; seen: boolean; zone: string; trade_at: string|null };
export type AlertFeed = Data;
type Timing={n:number;mean_ms:number;p95_ms:number};
type Diagnostic={counts:Record<string,number>;queue_dropped:number;queue_drop_pct:number|null;
  states:Record<string,number>;latency:Record<string,Timing>};
type Data = {
  diagnostics?:Diagnostic;
  phase?:string;
  version: string;
  rules: Rule[];
  events: Entry[];
  unread: number;
  error: boolean;
  dropped: number;
};
type Props = {
  onFeed?:(feed:Data|undefined)=>void;
  onEvents?: (events: Entry[])=>void;
  onBands?: (bands: WatchBand[])=>void;
  target: AlertTarget | null;
  onClose: () => void;
  onSelect: (s: Stock & { perspective: Mode }) => void;
};

const api = "/api/watch/price-alerts";
const labels: Record<string, string> = {
  ADVICE: "보유 재평가",
  STOP: "손절가 도달",
  TARGET1: "1차 목표 도달",
  TARGET2: "2차 목표 도달",
  LOST_TARGET1: "1차 목표 재이탈",
  LOST_TARGET2: "2차 목표 재이탈",
  BETWEEN: "계획 범위 안",
  REVIEW: "관심가 도달 · 재평가 필요",
  HOLD: "진입가 도달 · 진입 보류",
  ABOVE: "상단 돌파 · 추격 보류",
  OVER_TARGET: "1차 목표 이상 · 추격 보류",
  BELOW: "하단 이탈 · 조건 재확인",
  INVALIDATED: "무효화 기준 도달 · 진입 보류",
};
const status: Record<string, string> = {
  LIVE: "감시 중",
  SNAPSHOT: "REST 조회 · 체결 시각 미확인",
  NO_PLAN: "관리 계획 필요",
  DISABLED: "KIS 실시간 꺼짐",
  NO_KEY: "KIS 설정 필요",
  LIMIT: "구독 한도 초과",
  DISCONNECTED: "시세 연결 대기",
  SESSION: "장외 또는 장 상태 미확인",
  WAITING: "첫 체결 대기",
  INVALID: "시세 오류",
  STALE: "시세 지연",
  ERROR: "감시 중단",
};
function guidance(r: Rule) {
  switch (r.zone) {
    case "ADVICE": return r.advice??"관리 계획 확인";
    case "STOP":
      return "손절 기준과 보유 수량 확인";
    case "LOST_TARGET1":
    case "LOST_TARGET2":
      return "목표가 아래로 하락 · 수익 보호선 확인";
    case "TARGET1":
      return "추가 상승 근거 확인 · 보유 관리에서 재평가";
    case "TARGET2":
      return "남은 보유 계획 재검토";
    case "OVER_TARGET":
      return "저장된 1차 목표 " + money(r.target1) + " · 진입 범위 재검토";
    case "INVALIDATED":
      return "저장된 무효화 기준 " + money(r.stop) + " · 분석 새로고침 필요";
    case "REVIEW":
      return "저장 분석상 진입 후보 · 최신 조건 확인";
    case "HOLD":
      return r.decision === "STALE" || r.decision === "UNKNOWN"
        ? "분석 새로고침 필요"
        : r.decision === "BLOCKED"
          ? "위험 조건 확인 필요"
          : "진입 조건 미충족";
    default:
      return "";
  }
}
const money = (n?: number | string | null) => (n ? Number(n).toLocaleString("ko-KR") + "원" : "—");
const stamp = (s: string) =>
  new Date(s).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
function summary(r: Rule) {
  return r.mode === "held"
    ? [
        `손절 ${money(r.stop)}`,
        r.target1 && `1차 ${money(r.target1)}`,
        r.target2 && `2차 ${money(r.target2)}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : `${money(r.low)} ~ ${money(r.high)}${r.analysis_day ? " · 분석 " + r.analysis_day : ""}`;
}
const eventTime = (r: Rule) => r.trade_at ?? r.observed ?? "";
const eventLabel = (r:Rule) => eventTime(r) ? (r.trade_at?"":"조회 ")+stamp(eventTime(r)) : "시각 미확인";
const headline = (r: Entry) =>
  (r.environment === "virtual" ? "[모의] " : "") + r.name + " · " + labels[r.zone];
function pref(k: string, value?: boolean) {
  try {
    if (value !== undefined) localStorage.setItem("stockscope.alerts." + k, String(value));
    return localStorage.getItem("stockscope.alerts." + k) === "true";
  } catch {
    return false;
  }
}
export function AlertBell() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 21q2 2 4 0M12 2v1" />
    </svg>
  );
}

function Setup({
  target,
  data,
  save,
  busy,
}: {
  target: AlertTarget;
  data: Data;
  save: (v: object) => void;
  busy: boolean;
}) {
  const [mode, setMode] = useState(target.mode);
  const rules = data.rules.filter((r) => r.stock_id === target.stock_id && r.mode === mode);
  const [low, setLow] = useState(() =>
    String(data.rules.find((r) => r.stock_id === target.stock_id && r.mode === "watch")?.low ?? ""),
  );
  const [high, setHigh] = useState(() =>
    String(data.rules.find((r) => r.stock_id === target.stock_id && r.mode === "watch")?.high ?? ""),
  );
  const [suggestion,setSuggestion]=useState<WatchSuggestion>();
  const edited=useRef(false);
  useEffect(()=>{
    if(mode!=="watch")return;
    const ctrl=new AbortController();
    void watchSuggestion(target.stock_id,ctrl.signal).then(v=>{
      if(!ctrl.signal.aborted){
        setSuggestion(v);
        if(v.status==="READY" && v.alert_low && v.alert_high && !edited.current && !low && !high){
          setLow(String(v.alert_low));setHigh(String(v.alert_high));
        }
      }
    }).catch(()=>{if(!ctrl.signal.aborted)setSuggestion({status:"DATA_REQUIRED"});});
    return ()=>ctrl.abort();
  },[target.stock_id,mode]);
  const selection = { stock_id: target.stock_id, mode };
  const enabled = rules.length > 0;
  return (
    <form
      className="pa-panel"
      onSubmit={(e) => {
        e.preventDefault();
        save({
          ...selection,
          enabled: true,
          ...(mode === "watch" ? { low: Number(low), high: Number(high) } : {}),
        });
      }}
    >
      <div className="pa-row">
        <strong>{target.name}</strong>
        {target.is_held && target.watch_enabled ? (
          <div className="pa-row">
            {(["held", "watch"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m === "held" ? "보유" : "관심"}
              </button>
            ))}
          </div>
        ) : (
          <small>{mode === "held" ? "보유" : "관심"}</small>
        )}
      </div>
      {mode === "watch" ? (
        <>
          {suggestion?.alert_low&&suggestion?.alert_high?<small>자동 제안 · {suggestion.date} 전략 관찰 구간 (매수 확정 아님)</small>:
            <small>{suggestion?"유효한 관찰 구간 없음 · 직접 설정 가능":"관찰 구간 확인 중…"}</small>}
          <div className="pa-band">
            <label>
              관심 하한가 (원)
              <input
                type="number"
                min="1"
                required
                inputMode="numeric"
                value={low}
                onChange={(e) => {edited.current=true;setLow(e.target.value);}}
              />
            </label>
            <label>
              관심 상한가 (원)
              <input
                type="number"
                min={Number(low) || 1}
                required
                inputMode="numeric"
                value={high}
                onChange={(e) => {edited.current=true;setHigh(e.target.value);}}
              />
            </label>
          </div>
          <small>
            {target.reference ? "분석 기준가 " + money(target.reference) + " · " : ""}구간 진입·이탈 알림 (직접 활성화)
          </small>
        </>
      ) : (
        <small>손절·목표 최초 도달과 주요 판단 변화를 알려요.</small>
      )}
      {rules.map((r) => (
        <Monitor key={r.position_id ?? r.setting} rule={r} />
      ))}
      <div className="pa-row">
        {(!enabled || mode === "watch") && (
          <button className="pa-main" type="submit" disabled={busy}>
            {enabled ? "가격대 저장" : "가격 알림 켜기"}
          </button>
        )}
        {enabled && (
          <button type="button" disabled={busy} onClick={() => save({ ...selection, enabled: false })}>
            알림 끄기
          </button>
        )}
      </div>
    </form>
  );
}

function Monitor({ rule: r }: { rule: Rule }) {
  return (
    <div className="pa-monitor">
      <div className="pa-row">
        <b>
          {r.name} · {r.mode === "watch" ? "관심" : "보유"} {r.account}
        </b>
        <span className={r.status === "LIVE" ? "pa-live" : "pa-warn"}>
          {r.environment === "virtual" ? "모의 · " : ""}
          {status[r.status]}
        </span>
      </div>
      <small>{summary(r)}</small>
      {r.price && r.zone && (
        <span>
          {money(r.price)} · {labels[r.zone]} <small>{eventLabel(r)}</small>
        </span>
      )}
      {guidance(r) && <small>{guidance(r)}</small>}
    </div>
  );
}

export function PriceAlerts({ target, onClose, onSelect, onBands, onEvents, onFeed }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [inbox, setInbox] = useState(false);
  const open = !!target || inbox;
  const [data, setData] = useState<Data>();
  const [toast, setToast] = useState<Entry>();
  const [failure, setFailure] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [desktop, setDesktop] = useState(
    () => pref("desktop") && "Notification" in window && Notification.permission === "granted",
  );
  const [active, setActive] = useState(() => pref("active"));
  const [refresh, setRefresh] = useState(0);
  const newest = useRef<number | undefined>(undefined);
  const epoch = useRef(0);
  const select = useRef(onSelect);
  select.current = onSelect;
  function close() {
    setInbox(false);
    onClose();
    setFailure("");
  }
  function visit(r: Rule) {
    close();
    setToast(undefined);
    select.current({ market: r.market, ticker: r.ticker, name: r.name, perspective: r.mode });
  }
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(undefined), 15000);
    return () => clearTimeout(id);
  }, [toast]);

  useEffect(()=>{
    if(!toast || document.visibilityState!=="visible")return;
    // Measure after React has committed the visible alert. Native OS delivery is separate.
    const id=requestAnimationFrame(()=>void fetch(api+"/visible",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({seqs:[toast.seq]})
    }).catch(()=>{}));
    return ()=>cancelAnimationFrame(id);
  },[toast?.seq]);
  function receive(next: Data) {
    setOffline(false);
    setData(next);
    onFeed?.(next.error?undefined:next);
    onEvents?.(next.error ? [] : next.events.filter(e=>e.mode==="held" && e.environment==="real" &&
      next.rules.some(r=>r.setting===e.setting && r.position_id===e.position_id && r.environment==="real")));
    onBands?.(next.error ? [] : next.rules.filter(rule=>rule.mode==="watch"));
    if (!next.error) {
      setActive(next.rules.length > 0);
      pref("active", next.rules.length > 0);
    }
    setToast((current) =>
      current && next.events.some((e) => e.seq === current.seq && !e.seen) ? current : undefined,
    );
    const last = newest.current;
    newest.current = next.events[0]?.seq ?? 0;
    if (last === undefined) return;
    const fresh = next.events.filter(
      (e) => !e.seen && e.seq > last && Math.abs(Date.now() - Date.parse(eventTime(e))) < 60000,
    );
    if (!fresh.length) return;
    setToast(fresh.find((e) => e.zone === "STOP") ?? fresh[0]);
    if (nativeWindow) return;
    if (!desktop) return;
    for (const e of fresh) {
      try {
        const notice = new Notification(headline(e), {
          body: money(e.price) + " · " + guidance(e) + " · " + eventLabel(e),
          tag: "stockscope-" + e.seq,
        });
        notice.onclick = () => {
          window.focus();
          openEntry.current(e);
          notice.close();
        };
      } catch {
        setDesktop(false);
        pref("desktop", false);
        setFailure("브라우저 알림을 사용할 수 없어 앱에서만 표시해요.");
        break;
      }
    }
  }
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === "stockscope.alerts.active" && event.newValue === "true") setActive(true);
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const polling = active || open || !!nativeWindow;
  useEffect(() => {
    if (!polling || busy) return;
    let stopped = false,
      after = "",
      retry = 1000;
    let timer: number | undefined, request: AbortController;
    async function poll() {
      request = new AbortController();
      const current = epoch.current;
      const timeout = setTimeout(() => request.abort(), 14000);
      try {
        const res = await fetch(api + "?after=" + after, { signal: request.signal, cache: "no-store" });
        if (!res.ok) throw Error();
        const next: Data = await res.json();
        if (!next.version || !Array.isArray(next.events) || !Array.isArray(next.rules)) throw Error();
        if (stopped || current !== epoch.current) return;
        receive(next);
        after = next.version;
        retry = 1000;
        timer = window.setTimeout(poll, 100);
      } catch {
        if (stopped || current !== epoch.current) return;
        setOffline(true);
        onFeed?.(undefined);
        onBands?.([]);
        onEvents?.([]);
        timer = window.setTimeout(poll, retry);
        retry = Math.min(retry * 2, 10000);
      } finally {
        clearTimeout(timeout);
      }
    }
    void poll();
    return () => {
      stopped = true;
      request.abort();
      clearTimeout(timer);
    };
  }, [polling, busy, refresh, desktop]);

  async function write(value: object | null, read = "") {
    if (busy) return;
    epoch.current++;
    setBusy(true);
    setFailure("");
    try {
      const response = await fetch(api + read, {
        method: value ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: value ? JSON.stringify(value) : undefined,
        signal: AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (!response.ok)
        throw Error(typeof result.detail === "string" ? result.detail : "알림 조건을 확인하세요.");
      receive(result);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "저장 실패");
    } finally {
      setBusy(false);
      setRefresh((v) => v + 1);
    }
  }
  const openEntry = useRef<(e: Entry) => void>(() => {});
  openEntry.current = (e: Entry) => {
    visit(e);
    if (!e.seen) void write(null, "/" + e.seq + "/read");
  };
  async function toggleDesktop() {
    setFailure("");
    if (!desktop) {
      try {
        if (!("Notification" in window) || (await Notification.requestPermission()) !== "granted")
          throw Error();
      } catch {
        setFailure("브라우저의 사이트 알림 권한을 확인하세요. 앱 알림은 계속 표시돼요.");
        return;
      }
    }
    pref("desktop", !desktop);
    setDesktop(!desktop);
  }
  const unread = data?.unread ?? 0;
  const warning =
    offline ||
    data?.error ||
    !!data?.dropped ||
    data?.rules.some((r) => !["LIVE", "SESSION", "WAITING"].includes(r.status));
  const popup = toast && (
    <div role="alert" className="pa-toast" data-zone={toast.zone}>
      <button onClick={() => openEntry.current(toast)}>
        <strong>{headline(toast)}</strong>
        <span>
          {money(toast.price)} · {eventLabel(toast)}
        </span>
        <small>{guidance(toast)} › 종목 보기</small>
      </button>
      <button aria-label="알림 숨기기" onClick={() => setToast(undefined)}>
        ×
      </button>
    </div>
  );
  return (
    <>
      <button
        type="button"
        className="theme-toggle pa-bell"
        title="가격 알림함"
        aria-label={`가격 알림함 · 미확인 ${unread}건`}
        onClick={() => setInbox(true)}
      >
        <AlertBell />
        {unread > 0 ? <span>{unread > 99 ? "99+" : unread}</span> : warning ? <span>!</span> : null}
      </button>
      {!open && popup && createPortal(popup, document.body)}
      <dialog className="pa-dialog" ref={dialog} onCancel={close} aria-label="가격 알림">
        <div className="pa-row pa-title">
          <strong>
            <AlertBell /> 가격 알림
          </strong>
          <button onClick={close} aria-label="가격 알림 닫기">
            닫기
          </button>
        </div>
        {open && (
          <div className="pa-content">
            {offline || data?.error ? (
              <div className="pa-warn" role="alert">
                서버 연결 또는 감시 중단 · 시세 확인 필요
              </div>
            ) : !data ? (
              <small>불러오는 중…</small>
            ) : null}
            {!!data?.dropped && (
              <small className="pa-warn">시세 누락 {data.dropped}건 · 가격 이력을 확인하세요.</small>
            )}
            {failure && (
              <div className="pa-warn" role="alert">
                {failure}
              </div>
            )}
            {toast && (
              <button onClick={() => openEntry.current(toast)}>
                {headline(toast)} · {money(toast.price)} ›
              </button>
            )}
            {target && data && !offline && (
              <Setup
                key={target.stock_id}
                target={target}
                data={data}
                save={(v) => void write(v)}
                busy={busy}
              />
            )}
            <div className="pa-row">
              <b>브라우저 알림</b>
              <button aria-pressed={desktop} onClick={toggleDesktop}>
                {desktop ? "켜짐" : "꺼짐"}
              </button>
            </div>
            <small>서버 실행 중 KIS 체결가로 기록 · 팝업은 탭이 열려 있을 때만</small>
            <details>
              <summary>알림 기준 보기</summary>
              <small>
                관심 가격대는 양 끝을 포함해요. 유효한 저장 분석에서 진입 후보이고 위험 경고가 없을 때만
                진입 검토로 표시해요. 첫 체결이 범위 밖이면 상태만 표시하고 이후 이탈과 재진입을 알려요.
                보유 목표를 한 번에 넘으면 높은 단계만 알려요. 시세 공백 중 가격은 놓칠 수 있어요. 자동
                주문이나 계획 변경은 없어요.
              </small>
            </details>
            {data?.diagnostics && <details>
              <summary>실시간 연결 진단</summary>
              <small>{Object.entries(data.diagnostics.states).map(([k,n])=>(status[k]??k)+" "+n).join(" · ") || "감시 대상 없음"}</small>
              <p>체결 {data.diagnostics.counts.accepted_ws??0}건 · REST {data.diagnostics.counts.accepted_rest??0}건 · 중복/역순 {data.diagnostics.counts.duplicate_or_reordered??0}건</p>
              <p>처리 대기열 누락 {data.diagnostics.queue_dropped}건 ({data.diagnostics.queue_drop_pct?.toFixed(2)??"—"}%) · 알림 저장 {data.diagnostics.counts.events_saved??0}건</p>
              {Object.entries(data.diagnostics.latency).map(([k,t])=><small key={k} style={{display:"block"}}>
                {({trade_to_receipt:"체결→수신",receipt_to_evaluation:"수신→판단",receipt_to_saved_ws:"수신→알림 저장",receipt_to_saved_rest:"REST→알림 저장",receipt_to_saved_review:"수신→분봉 재평가 저장",receipt_to_visible:"수신→화면 표시 확인"} as Record<string,string>)[k]??k} · 평균 {t.mean_ms}ms / p95 {t.p95_ms}ms ({t.n}건)
              </small>)}
              <small>현재 실행부터 집계 · 제공처 자체 누락 및 OS 알림 실제 표시 여부는 확인할 수 없어요.</small>
              <button onClick={()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(data.diagnostics,null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="StockScope-live-diagnostic.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>진단 결과 저장</button>
            </details>}
            {data && !target && !offline && (
              <details open={!data.events.length}>
                <summary>알림 설정 · {new Set(data.rules.map((r) => r.setting)).size}개</summary>
                {!data.rules.length && <small>내 종목 → 종목 선택 → 가격 알림에서 켜세요.</small>}
                {data.rules.map((r) => (
                  <div key={r.position_id ?? r.setting} className="pa-panel">
                    <Monitor rule={r} />
                    <div className="pa-row">
                      <button onClick={() => visit(r)}>종목 보기</button>
                      <button
                        disabled={busy}
                        onClick={() => void write({ stock_id: r.stock_id, mode: r.mode, enabled: false })}
                      >
                        {r.mode === "held" ? "이 종목 보유 알림 끄기" : "관심 알림 끄기"}
                      </button>
                    </div>
                  </div>
                ))}
              </details>
            )}
            {data && (
              <>
                <div className="pa-row">
                  <b>최근 알림 · 미확인 {unread}</b>
                  {unread > 0 && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setToast(undefined);
                        void write(null, "/" + data.events[0].seq + "/read?through=true");
                      }}
                    >
                      모두 읽음
                    </button>
                  )}
                </div>
                {!data.events.length && <small>도달한 가격 알림이 없어요.</small>}
                {data.events.map((e) => (
                  <article className="pa-event" key={e.seq} data-zone={e.zone} data-seen={e.seen}>
                    <strong>{headline(e)}</strong>
                    <span>
                      {money(e.price)} · {eventLabel(e)}
                    </span>
                    <small>
                      {e.account} {summary(e)}
                    </small>
                    {guidance(e) && <small>{guidance(e)}</small>}
                    <div className="pa-row">
                      <button onClick={() => openEntry.current(e)}>
                        {e.mode === "held" ? "보유 관리" : "관심 분석"} ›
                      </button>
                      {!e.seen && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            if (toast?.seq === e.seq) setToast(undefined);
                            void write(null, "/" + e.seq + "/read");
                          }}
                        >
                          읽음
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
