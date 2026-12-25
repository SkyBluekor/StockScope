import { ReadingSwitch } from "./ReadingMode";
import TabIcon from "./TabIcon";
import {useState} from "react";
import RecommendationTracking from "./RecommendationTracking";
import RecommendationPerformanceReview from "./RecommendationPerformanceReview";
import SimulationWorkspace from "./SimulationWorkspace";
import "../tracking.css";
import type { PerformanceView } from "../services/uiSession";

const sections = [
  ["series", "추천별 성과"], ["portfolio", "가상 계좌"], ["loss", "손실 분석"],
] as const;
const advanced = [
  ["single", "추천 기록"], ["improvement", "전략 비교"], ["historical", "전략 검증"],
] as const;

type Props = {
  view: PerformanceView;
  onView: (view:PerformanceView) => void;
  target: {market:string; code:string; date:string} | null;
  onHoldings: () => void;
  onScanner: () => void;
};

export default function TrackingWorkspace({view,onView,target,onHoldings,onScanner}:Props) {
  const [more,setMore]=useState(false);
  const advancedActive=advanced.some(([key])=>key===view);
  if (view === "tracking") return (
    <div className="tracking-shell">
      <div className="reading-toolbar">
        <nav className="flow-switch" aria-label="내 종목 메뉴">
          <button onClick={onHoldings}><TabIcon name="holdings"/><span>보유·관심</span></button>
          <button aria-current="page" onClick={() => onView("tracking")}><TabIcon name="tracking"/><span>직접 추적</span></button>
          {target && <button onClick={onScanner}>후보 목록으로 돌아가기</button>}
        </nav>
      </div>
      <RecommendationTracking target={target}/>
    </div>
  );

  return (
    <div className="tracking-shell">
      <div className="reading-toolbar">
        <nav className="flow-switch" aria-label="성과·검증 메뉴">
          {sections.map(([key,label]) => (
            <button key={key} aria-pressed={view===key} onClick={()=>onView(key)}><TabIcon name={key}/><span>{label}</span></button>
          ))}
          <button className="performance-more" aria-expanded={more||advancedActive} onClick={()=>setMore(v=>!v)} disabled={advancedActive}><TabIcon name="more"/><span>상세 도구</span></button>
        </nav>
        {view !== "historical" && <ReadingSwitch/>}
      </div>
      {(more||advancedActive)&&<nav className="flow-switch performance-secondary" aria-label="성과 상세 도구">
        {advanced.map(([key,label])=><button key={key} aria-pressed={view===key} onClick={()=>onView(key)}><TabIcon name={key}/><span>{label}</span></button>)}
      </nav>}
      {view === "historical" ? <SimulationWorkspace/> : <RecommendationPerformanceReview mode={view}/>}
    </div>
  );
}
