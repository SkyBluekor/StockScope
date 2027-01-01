import React, {useCallback, useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import HoldingDecisionPanel from "../src/components/HoldingDecisionPanel";
import StockTrackingActions from "../src/components/StockTrackingActions";
import FeedbackPanel from "../src/components/FeedbackPanel";
import ResearchWalkForwardPanel from "../src/components/ResearchWalkForwardPanel";
import ProspectiveEvaluationPanel from "../src/components/ProspectiveEvaluationPanel";
import {getHoldingDecisionSupport, getHoldingManagement} from "../src/services/holdingsApi";
// Load the production component styles and global theme tokens, as the real App does.
import "../src/holdings.css";
import "../src/simulation.css";
import "../src/styles.css";

// A test-only React mount of the genuine production component.
// The browser suite intercepts ALL /api requests. No provider is reachable.
function Fixture() {
  const [data, setData] = useState(null);
  const [management, setManagement] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(async () => {
    const [decision, plan] = await Promise.all([
      getHoldingDecisionSupport("stock-p004"),
      getHoldingManagement("stock-p004"),
    ]);
    setData(decision);
    setManagement(plan);
  }, []);

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));
  }, [refresh]);

  return (
    <main>
      <h1>P0-04 Synthetic Holdings UAT</h1>
      <button type="button" onClick={() => refresh().catch((e) => setError(String(e)))}>
        테스트 데이터 재조회
      </button>
      {error && <p role="alert">{error}</p>}
      {data && management && (
        <HoldingDecisionPanel
          positions={[{
            position_id: "position-p004",
            account_name: "합성 수동 계좌",
            provider: "MANUAL",
          }]}
          data={data}
          management={management}
          status={{status: "AVAILABLE", reason_code: null}}
          onContextChanged={refresh}
          onPlanChanged={refresh}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById("root")).render(
  new URLSearchParams(window.location.search).get("ux05")==="1"
    ? <ResearchWalkForwardPanel id="research-test" hash="manifest-test" />
    : new URLSearchParams(window.location.search).get("ux04")==="feedback"
    ? <FeedbackPanel />
    : new URLSearchParams(window.location.search).get("ux04")==="prospective"
    ? <ProspectiveEvaluationPanel />
    : new URLSearchParams(window.location.search).get("ux03")==="1"
    ? <StockTrackingActions code="000001" market="KOSPI" name="합성 종목" referencePrice={52500} onOpenHoldings={()=>{}} />
    : <Fixture />
);
