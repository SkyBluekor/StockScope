import {useEffect,useRef,useState,type ReactNode} from "react";
import type {ExplorationRow} from "../services/api";
import {getHoldingWorkspaceContext,type HoldingStock} from "../services/holdingsApi";
import type {Reading} from "./liveScreen";

export function useHeldLevels(readings:Reading[],managed:Map<string,HoldingStock>) {
  const [levels,setLevels]=useState<{batch:Reading[];source:Map<string,HoldingStock>;labels:Map<string,string>}>();
  useEffect(()=>{
    const ctrl=new AbortController();
    const labels=new Map<string,string>();
    const signal=ctrl.signal;
    async function read(){
      for(const {source,quote} of readings){
        const {code,market}=source.stock;
        const stock=managed.get(market+"-"+code);
        if(!stock?.is_held || signal.aborted) continue;
        try{
          const actual=stock.positions.filter(p=>p.status==="OPEN" && ["BROKER","MANUAL"].includes(p.account_kind)
            && p.broker_environment?.toUpperCase()!=="VIRTUAL");
          if(actual.length!==1) continue;
          const p=actual[0];
          const c=await getHoldingWorkspaceContext(stock.stock_id,{signal});
          const identity=c.context_identity.positions.find(v=>v.position_id===p.position_id);
          const row=c.positions.find(v=>v.position.position_id===p.position_id);
          const plan=row?.management?.active_plan;
          if(c.stock.stock_id!==stock.stock_id || c.stock.market!==market || c.stock.ticker!==code ||
            c.context_identity.stock_id!==stock.stock_id || c.source_status.ledger?.status!=="VALID" ||
            c.source_status.management?.status!=="AVAILABLE" || !row || !plan ||
            row.position.account_id!==p.account_id || row.position.quantity!==p.quantity ||
            row.position.average_price!==p.average_price || plan.status!=="ACTIVE" ||
            plan.position_id!==p.position_id || plan.plan_id!==identity?.active_plan_id || plan.version!==identity.active_plan_version) continue;
          const gap=Number(plan.stop_price)-Number(quote.current_price);
          if(gap>=0 && Number.isFinite(gap)) labels.set(code,gap===0?"손절가 일치":"손절가보다 "+Math.round(gap).toLocaleString("ko-KR")+"원 낮음");
          else if(Number(plan.target1_price)>Number(plan.stop_price) && Number(quote.current_price)>=Number(plan.target1_price))
            labels.set(code,"목표가 도달 · 잔여 수량 확인");
        }catch{ /* Never substitute the scanner's stop for a holding's active plan. */ }
      }
      if(!signal.aborted)setLevels({batch:readings,source:managed,labels});
    }
    void read();
    return ()=>ctrl.abort();
  },[readings,managed]);
  return levels?.batch===readings && levels.source===managed?levels.labels:null;
}

export function Selection({stock,close,children}:{stock:ExplorationRow;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    const overflow=document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow="hidden";
    return ()=>{dialog.close(); document.body.style.overflow=overflow;};
  },[]);
  return <dialog ref={ref} className="selection-drawer" aria-label={stock.name+" 상세"}
    onCancel={close} onClick={e=>{if(e.target===ref.current)close();}}>
    <div className="drawer-body">
      <div className="drawer-head"><strong>{stock.name}</strong><button onClick={close}>닫기 ×</button></div>
      {children}
    </div>
  </dialog>;
}
