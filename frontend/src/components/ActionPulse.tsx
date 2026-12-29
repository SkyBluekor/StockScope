import { useEffect,useState } from "react";
import {sample,won,type Sample} from "./targetFlow";
import {useTargetFlow} from "./TargetReview";
import type {AlertFeed} from "./PriceAlerts";
import "./actionPulse.css";

type Open = (target:{name:string;market:"KOSPI"|"KOSDAQ";ticker:string;perspective:"held"|"watch";openPlan:boolean})=>void;

// Runs outside the holdings workspace. Only opted-in live subscriptions have samples.
export default function ActionPulse({feed,visible,open}:{feed:AlertFeed;visible:boolean;open:Open}){
  const [,expire]=useState(0);
  const now=Date.now();
  const entries=feed.rules.flatMap(rule=>{
    const stamp=Date.parse(rule.trade_at??rule.observed??""), expires=stamp+15000;
    if(!["LIVE","SNAPSHOT"].includes(rule.status) || rule.environment!=="real" || !Number.isFinite(stamp) ||
      stamp>now+2000 || now>=expires || !(Number(rule.price)>0)) return [];
    const [plan_id,v]=rule.revision?.split(":")??[];
    const item=rule.status==="LIVE" && rule.mode==="held" && rule.position_id && plan_id && Number(v)>0 && rule.stop ?
      sample(rule.stock_id,rule.market,rule.ticker,feed.phase??"",stamp,expires,{
        position_id:rule.position_id,plan_id,version:Number(v),stop_price:rule.stop,
        target1_price:rule.target1??null,target2_price:rule.target2??null
      },Number(rule.price),Number(rule.average),Number(rule.quantity)):undefined;
    return [{item,rule,expires}];
  });
  const expiry=Math.min(...entries.map(e=>e.expires));
  useEffect(()=>{
    if(!Number.isFinite(expiry)) return;
    const id=setTimeout(()=>expire(v=>v+1),Math.max(0,expiry-Date.now()));
    return ()=>clearTimeout(id);
  },[expiry]);
  const flow=useTargetFlow(entries.map(e=>e.item).filter((s):s is Sample=>!!s),feed.events);
  if(!visible)return null;
  const rows=entries.map(({rule,item})=>{
    const price=Number(rule.price), stop=Number(rule.stop);
    const assessed=flow.inspect(item);
    const action=rule.status==="SNAPSHOT" ?
      {priority:rule.mode==="held" && price<=stop ? 0:2,title:rule.mode==="held" && price<=stop?"손절선 이하 · 체결가 확인":"조회 시세 · 실시간 연결 확인"}
      : rule.mode==="held" && price<=stop ? {priority:0,title:"손절선 이탈 · 매도 조건 확인"}
      : assessed ? {priority:1,title:assessed.title}
      : rule.mode==="held" && (price-stop)/price<=.01 ? {priority:1,title:"손절 근접 · 추가 매수 보류"}
      : rule.mode==="watch" && rule.zone==="REVIEW" ? {priority:2,title:"관심 가격 도달 · 진입 검토"}
      : rule.mode==="held" && item ? {priority:3,title:"보유 중 · 평가손익 "+won((price-item.avg)*item.qty)} : null;
    return {rule,action};
  }).filter(r=>r.action).sort((a,b)=>a.action!.priority-b.action!.priority);
  if(!rows.length)return null;
  return <section className="action-pulse" aria-label="실시간 대응">
    {rows.map(({rule,action})=><button key={rule.position_id??rule.setting} data-priority={action!.priority}
      onClick={()=>open({name:rule.name,ticker:rule.ticker,market:rule.market,perspective:rule.mode,openPlan:rule.mode==="held"})}>
      <strong>{rule.name}</strong><span>{won(Number(rule.price))}</span>
      <b>{action!.title}</b><small>{new Date(rule.trade_at??rule.observed??"").toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})} ›</small>
    </button>)}
  </section>;
}
