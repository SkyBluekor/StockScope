import {useEffect,useRef,useState,type ReactNode} from "react";
import type {ExplorationRow} from "../services/api";
import {getHoldingWorkspaceContext,type HoldingStock} from "../services/holdingsApi";
import type {Reading} from "./liveScreen";

export function useHeldLevels(readings:Reading[],managed:Map<string,HoldingStock>) {
  const current=useRef(readings);current.current=readings;
  const keys=readings.map(r=>r.source.stock.market+"-"+r.source.stock.code)
    .filter(k=>managed.get(k)?.is_held).sort().join("|");
  const receipt=readings.filter(r=>managed.get(r.source.stock.market+"-"+r.source.stock.code)?.is_held).map(r=>r.quote?.received_at??r.close?.date).join("|");
  const [levels,setLevels]=useState<{source:Map<string,HoldingStock>;keys:string;plans:Map<string,{stop:number;target:number}>;at:number}>();
  useEffect(()=>{
    if(!keys)return;
    const ctrl=new AbortController();
    const signal=ctrl.signal;
    let running=false;
    async function read(){
      if(running||document.hidden)return;
      running=true;
      const plans=new Map<string,{stop:number;target:number}>();
      try{
        for(const k of keys.split("|")){
          const stock=managed.get(k);
          if(!stock || signal.aborted)continue;
          try{
            const actual=stock.positions.filter(p=>p.status==="OPEN" && ["BROKER","MANUAL"].includes(p.account_kind)
              && p.broker_environment?.toUpperCase()!=="VIRTUAL");
            if(actual.length!==1)continue;
            const p=actual[0], c=await getHoldingWorkspaceContext(stock.stock_id,{signal});
            const identity=c.context_identity.positions.find(v=>v.position_id===p.position_id);
            const row=c.positions.find(v=>v.position.position_id===p.position_id);
            const plan=row?.management?.active_plan;
            if(c.stock.stock_id!==stock.stock_id || c.stock.market!==stock.market || c.stock.ticker!==stock.ticker ||
              c.context_identity.stock_id!==stock.stock_id || c.source_status.ledger?.status!=="VALID" ||
              c.source_status.management?.status!=="AVAILABLE" || !row || !plan ||
              row.position.account_id!==p.account_id || row.position.quantity!==p.quantity ||
              row.position.average_price!==p.average_price || plan.status!=="ACTIVE" ||
              plan.position_id!==p.position_id || plan.plan_id!==identity?.active_plan_id || plan.version!==identity.active_plan_version)continue;
            const stop=Number(plan.stop_price),target=Number(plan.target1_price);
            if(Number.isFinite(stop)&&stop>0)plans.set(stock.ticker,{stop,target});
          }catch{/* Missing plans cannot yield trading guidance. */}
        }
        if(!signal.aborted)setLevels({source:managed,keys,plans,at:Date.now()});
      }finally{running=false;}
    }
    void read();
    return ()=>ctrl.abort();
  },[keys,managed,receipt]);
  if(levels?.source!==managed||levels.keys!==keys||Date.now()-levels.at>20000)return null;
  const labels=new Map<string,string>();
  for(const {source,quote,close} of current.current){
    const code=source.stock.code,plan=levels.plans.get(code),price=close?.price??Number(quote?.current_price);
    if(!plan||!Number.isFinite(price))continue;
    const gap=plan.stop-price;
    if(gap>=0)labels.set(code,gap===0?"손절가 일치":"손절가보다 "+Math.round(gap).toLocaleString("ko-KR")+"원 낮음");
    else if(plan.target>plan.stop&&price>=plan.target)labels.set(code,"목표가 도달 · 잔여 수량 확인");
  }
  return labels;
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
