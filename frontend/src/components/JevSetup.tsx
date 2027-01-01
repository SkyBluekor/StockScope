import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { jevProblem, jevSetup, verifyJevStockChoiceModels, type JevSetup } from "../services/jevApi";
import TabIcon from "./TabIcon";

const Context = createContext<{
  state: JevSetup | null;
  open: () => void;
  refresh: () => Promise<void>;
  revision: number;
}>({state:null, open:()=>{}, refresh:async()=>{},revision:0});

export function useJevSetup() { return useContext(Context); }

export function JevSetupProvider({children}:{children:ReactNode}) {
  const [state,setState] = useState<JevSetup|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [revision,setRevision] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const generation = useRef(0);

  async function refresh() {
    const current = ++generation.current;
    try {
      const info = await jevSetup();
      if (generation.current === current) setState(info);
    } catch {
      if (generation.current === current) setState(null);
    }
  }
  useEffect(()=>{void refresh(); return ()=>{generation.current++;};},[]);
  useEffect(()=>{
    if (!state?.model) return;
    const deadline = Date.parse(state.model_expires_at ?? "");
    const alarm = Number.isFinite(deadline) ? window.setTimeout(()=>void refresh(),
      Math.max(1000,deadline-Date.now()+100)) : undefined;
    const timer = window.setInterval(()=>void refresh(),60000);
    return ()=>{window.clearInterval(timer);window.clearTimeout(alarm);};
  },[state?.model, state?.model_expires_at]);

  function open() {
    if (!busy) { setError(""); void refresh(); }
    dialog.current?.showModal();
  }
  const expired = !!state?.model_expires_at && !state.model;
  const localReady = state?.storage === "READY" && state.enabled;
  async function connect(enable:boolean) {
    if (busy || !state) return;
    setBusy(true);
    setError("");
    try {
      if (!localReady || !enable) await jevSetup(enable);
      if (enable) {
        const check = await verifyJevStockChoiceModels();
        if (check.status !== "VERIFIED" || !check.model || check.paid_model_calls !== 0)
          throw new Error("JEV_MODEL_UNVERIFIED");
      }
    } catch (err) {setError(jevProblem(err));}
    finally {
      await refresh();
      setRevision(value=>value+1);
      setBusy(false);
    }
  }
  const activity = state?.activity;
  const at = (time:string|null) => time ? new Date(time).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : "없음";
  const needsStorage = ["CHOICE_MIGRATION_REQUIRED","CHOICE_B4_MIGRATION_REQUIRED"].includes(state?.storage ?? "");
  const storageMissing = state?.storage === "CHOICE_DB_NOT_FOUND" || state?.storage === "CHOICE_PROSPECTIVE_SCHEMA_REQUIRED";
  const blocked = !state || !state.key_configured || (state.managed && !state.enabled)
    || (!needsStorage && state.storage !== "READY");
  return <Context.Provider value={{state,open,refresh,revision}}>
    {children}
    <dialog ref={dialog} className="jev-setup" aria-labelledby="jev-setup-title">
      <header><h2 id="jev-setup-title"><TabIcon name="ai"/>Jev AI 연결</h2>
        <button type="button" aria-label="닫기" onClick={()=>dialog.current?.close()}>×</button>
      </header>
      <p>수동 검토 전용 · 탐색과 시세 갱신은 AI를 호출하지 않아요.</p>
      <dl>
        <div><dt>API 키</dt><dd>{!state ? "확인 실패" : state.key_configured ? "설정됨" : "없음"}</dd></div>
        <div><dt>의견 저장소</dt><dd>{!state ? "확인 실패" : needsStorage ? "초기 설정 필요" : state.storage==="READY" ? "준비됨" : "확인 필요"}</dd></div>
        <div><dt>TypeSafe 모델</dt><dd>{state?.model ?? (expired ? "확인 만료" : "연결 전")}</dd></div>
        <div><dt>이 PC의 의견 검토</dt><dd>{activity ? "요청 기록 "+activity.requests+"건 · 응답 확인 "+activity.successes+"건" : "기록 확인 불가"}</dd></div>
        {state?.local_triage && <div><dt>이번 실행 자동 검토 지점</dt><dd>가격 {state.local_triage.price_events} · 재평가 {state.local_triage.context_events}건 · 외부 전송 보류</dd></div>}
        {activity?.today!=null && <div><dt>오늘 요청 · 한국 시간</dt><dd>{activity.today} / {activity.daily_limit}건</dd></div>}
        {activity?.token_limit!=null && <div><dt>오늘 토큰 예약 한도</dt><dd>{activity.token_reserved?.toLocaleString()} / {activity.token_limit.toLocaleString()}</dd></div>}
        {activity?.tokens!=null && <div><dt>확인된 누적 사용량</dt><dd>{activity.tokens.toLocaleString()} 토큰</dd></div>}
        {activity?.last_error && <div><dt>최근 요청 오류</dt><dd>{jevProblem(activity.last_error)}</dd></div>}
        {activity && <><div><dt>마지막 요청 기록</dt><dd>{at(activity.last_request)}</dd></div>
          <div><dt>마지막 응답 확인</dt><dd>{at(activity.last_success)}</dd></div></>}
      </dl>
      {activity?.last_status==="UNKNOWN_BILLING" && <p role="alert">최근 요청은 결과·과금 여부를 확인할 수 없습니다. 중복 전송 전 제공처에서 확인하세요.</p>}
      {activity?.last_status==="RESERVED" && <p>최근 요청은 응답이 확인되지 않았습니다.</p>}
      <small>보유·시장 이벤트의 자료 전송 권한 확인 전에는 자동 요청하지 않아요. 한도는 요청당 12,000토큰을 보수적으로 예약하고 실제 확인된 사용량이 더 크면 반영해요. 모델 연결 확인과 저장 결과 재사용은 새 검토에 포함되지 않아요. 이 기록으로 제공처 청구액은 확인할 수 없어요.</small>
      {error && <p role="alert">{error}</p>}
      {!state ? <p>백엔드를 업데이트한 뒤 다시 실행하세요.</p>
        : !state.key_configured ? <p>{jevProblem("JEV_API_KEY_MISSING")} 키는 브라우저에 입력하지 마세요.</p>
        : state.managed && !state.enabled ? <p>서버 설정 STOCKSCOPE_JEV_B4_LOCAL_AUTHORED가 꺼져 있어요. 설정을 제거하거나 1로 변경하세요.</p>
        : storageMissing ? <p>추천 저장소가 없어요. 종목 찾기를 실행해 저장된 후보를 먼저 만드세요.</p>
        : blocked ? <p>저장소 버전과 파일 접근 권한을 확인하세요.</p>
        : expired ? <p role="status">모델 확인 후 1시간이 지났어요. 키는 설정돼 있어요. 모델만 다시 확인하면 됩니다.</p>
        : state.model ? <p role="status">연결 확인 완료. {state.model_expires_at && <>모델 확인은 {new Date(state.model_expires_at).toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour:"2-digit",minute:"2-digit"})} (한국 시간)까지 유효해요. </>}종목 찾기 → 기간 선택 → 기존 후보의 AI 검토 → 의견 작성 후 전송 승인</p>
        : <p>{needsStorage && "먼저 로컬 DB를 백업하고 의견 저장소를 준비해요. "}키로 모델 목록만 확인해요. 유료 검토는 전송 내용을 보고 한 건씩 승인해요.</p>}
      <footer>
        {state?.enabled && !state.managed && state.storage==="READY" &&
          <button type="button" disabled={busy} onClick={()=>void connect(false)}>사용 끄기</button>}
        {blocked ? <button className="jev-primary" type="button" onClick={()=>void refresh()}>다시 확인</button>
          : <button className="jev-primary" type="button" disabled={busy} onClick={()=>void connect(true)}>
            {busy ? "확인 중…" : needsStorage ? "저장소 준비 및 모델 확인" : !localReady ? "사용 설정 및 모델 확인" : "모델 다시 확인"}
          </button>}
      </footer>
    </dialog>
  </Context.Provider>;
}

export function JevSetupButton({fallback}:{fallback:ReactNode}) {
  const {state,open}=useJevSetup();
  if (!state) return fallback;
  return <button type="button" className={"jev-mode-toggle jev-connect"+(state.model ? " on":"")}
    aria-haspopup="dialog" aria-label="Jev AI 연결 설정" onClick={open}>
    <TabIcon name="ai"/><span>Jev AI</span>
    <b className="jev-mode-state">{state.model ? "연결됨 · 수동" : state.model_expires_at ? "재확인" : state.key_configured ? "연결" : "설정"}</b>
  </button>;
}
