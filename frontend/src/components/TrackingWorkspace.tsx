import { useState } from "react";
import RecommendationTracking from "./RecommendationTracking";
import CaptureObservationJournal from "./CaptureObservationJournal";
import SimulationWorkspace from "./SimulationWorkspace";
import "../tracking.css";
import { readTrackingMode, writeTrackingMode, type TrackingMode } from "../services/uiSession";

export default function TrackingWorkspace() {
  const [mode, setModeState] = useState<TrackingMode>(readTrackingMode);

  function setMode(next: TrackingMode) {
    setModeState(next);
    writeTrackingMode(next);
  }
  return (
    <div className="tracking-shell">
      <div className="tracking-mode-switch" role="tablist" aria-label="추천 이력, 개별 종목 추적, 전략 성과 검증">
        <button role="tab" aria-selected={mode === "recommendations"} className={mode === "recommendations" ? "active" : ""} onClick={() => setMode("recommendations")}>추천 이력</button>
        <button role="tab" aria-selected={mode === "tracking"} className={mode === "tracking" ? "active" : ""} onClick={() => setMode("tracking")}>개별 종목 추적</button>
        <button role="tab" aria-selected={mode === "historical"} className={mode === "historical" ? "active" : ""} onClick={() => setMode("historical")}>전략 성과 검증</button>
      </div>
      {mode === "recommendations" ? (
        <CaptureObservationJournal currentCaptureId={null} active={mode === "recommendations"} />
      ) : mode === "tracking" ? (
        <RecommendationTracking />
      ) : (
        <SimulationWorkspace />
      )}
    </div>
  );
}
