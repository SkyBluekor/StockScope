import type { HoldingManagementPlan } from "../services/holdingsApi";

export type Bar = {size:number;status:string;end?:string;volume:number;open:number;high:number;low:number;close:number;change:number};
export type Evidence = {
  status:string;stock_id:string;market:string;ticker:string;phase:string;end:string;
  bars:Bar[];prior_volume:number|null;
  daily?:{date_to:string;ma20:number;ma20_slope_pct:number;atr14:number;rsi14:number}|null;
  breadth?:{change:number;up:number;down:number}|null;
};
export type Sample = {
  key:string;revision:string;position:string; stock:string;market:string;code:string;phase:string;stamp:number;expires:number;
  price:number;avg:number;qty:number;stop:number;first:number;second:number;
};
export type Touch = {level:number;at:number};
export type Review = {
  kind:"WAIT"|"RUN"|"FADE"|"RETEST"|"FIRST"|"SECOND"|"PROTECT";
  title:string;reason:string;priority:number;next:string;line?:number;
  evidence?:Evidence;touch:Touch;
};
export const won=(n:number)=>n.toLocaleString("ko-KR",{maximumFractionDigits:2})+"원";
// Ordinary domestic shares. Keep the actual strategy thresholds unrounded.
function tickSize(n:number) {
  return n<2000?1:n<5000?5:n<20000?10:n<50000?50:n<200000?100:n<500000?500:1000;
}
export function targetTick(n:number) {
  const step=tickSize(n);
  return Math.ceil(n/step)*step;
}
export const tradingDay=(ms:number)=>new Date(ms+9*3600000).toISOString().slice(0,10).replace(/-/g,"");
export const windowMs=300000;

export function sample(stock:string,market:string,code:string,phase:string,stamp:number,expires:number,
    plan:Pick<HoldingManagementPlan,"position_id"|"plan_id"|"version"|"stop_price"|"target1_price"|"target2_price">,price:number,avg:number,qty:number): Sample | undefined {
  const stop=Number(plan.stop_price),first=Number(plan.target1_price),second=Number(plan.target2_price);
  if (!["REGULAR","PRE_MARKET","AFTER_MARKET"].includes(phase) || !Number.isFinite(stamp) ||
      !Number.isFinite(expires) || expires<=stamp || !Number.isSafeInteger(qty) || qty<1 ||
      ![price,avg,first,stop].every(x=>Number.isFinite(x)&&x>0) || first<=stop ||
      (plan.target2_price!=null && !(Number.isFinite(second)&&second>first))) return;
  const key=JSON.stringify([stock,market,code,plan.position_id,plan.plan_id,plan.version,qty,avg,stop,first,second,tradingDay(stamp),phase]);
  return {key,revision:plan.plan_id+":"+plan.version,position:plan.position_id,stock,market,code,phase,stamp,expires,price,avg,qty,stop,first,second};
}

export function advance(s:Sample, prior?:Touch):Touch|undefined {
  if(s.price<=s.stop) return;
  const level=s.second && s.price>=s.second ? 2 : s.price>=s.first ? 1 : 0;
  return level>(prior?.level??0) ? {level,at:s.stamp} : prior;
}

// Restore a brief crossing between quote polls only for this open plan.
// The event never replaces the current price. An intervening stop cancels it.
type Hit = {transport?:string;stock_id:string;market:string;ticker:string;position_id?:string;revision?:string;
  phase?:string;observed?:string;zone:string;price?:string;environment?:string;mode:string};
export function observedTouch(s:Sample, events:Hit[]=[], prior?:Touch, cleared=0) {
  if(s.price<=s.stop) return;
  let touch=prior;
  for(let i=events.length-1;i>=0;i--){
    const e=events[i];
    if(e.mode!=="held" || e.environment!=="real" || e.stock_id!==s.stock || e.market!==s.market ||
        e.ticker!==s.code || e.position_id!==s.position || e.revision!==s.revision) continue;
    const at=Date.parse(e.observed??""), price=Number(e.price);
    if(!Number.isFinite(at) || at<=cleared || at>s.stamp || at<=(touch?.at??0) ||
       !Number.isFinite(price) || price<=0)continue;
    if(e.zone==="STOP" && price<=s.stop)touch=undefined;
    if((e.zone==="TARGET1" && price>=s.first) || (e.zone==="TARGET2" && s.second && price>=s.second))
      touch=advance({...s,price,stamp:at},touch);
  }
  return advance(s,touch);
}

function validBar(b:Bar|undefined):b is Bar {
  return !!b && b.status==="CLOSED" && [b.open,b.high,b.low,b.close,b.volume].every(n=>Number.isFinite(n)&&n>0)
    && b.low<=Math.min(b.open,b.close) && b.high>=Math.max(b.open,b.close);
}
export function validFlow(s:Sample,e:Evidence|undefined,now:number):e is Evidence {
  if(!e || e.status!=="READY" || s.stock!==e.stock_id || s.code!==e.ticker || s.market!==e.market ||
      s.phase!==e.phase || !Array.isArray(e.bars) || e.bars[0]?.size!==5 ||
      e.bars.length<2 || e.bars.length>3 || e.bars.some((b,i)=>b?.size!==[5,15,60][i]))return false;
  const end=Date.parse(e.end);
  return end%windowMs===0 && end<=s.stamp && now<end+windowMs && end<=now && tradingDay(end)===tradingDay(s.stamp);
}

// Conditional observations only. No authority to loosen stops or replace a confirmed decision.
export function reassess(s:Sample, touch:Touch|undefined, data:Evidence|undefined,
                         now:number, guard?:number):Review|undefined {
  if (!touch || !Number.isFinite(s.price) || s.price<=s.stop || s.expires<=now || s.stamp>now+2000 || touch.at>s.stamp) return;
  const last=touch.level===2;
  const goal=last?s.second:s.first;
  const tag=touch.level+"차 목표";
  const exit=s.qty===1?"1주 매도 검토":last?"잔여분 매도 검토":"분할 매도 검토";
  const e=validFlow(s,data,now)?data:undefined;
  const five=e?.bars.find(b=>b.size===5), fifteen=e?.bars.find(b=>b.size===15), hour=e?.bars.find(b=>b.size===60);
  const risk={priority:1,touch,evidence:e};
  const expected=(Math.floor(touch.at/windowMs)+1)*windowMs;
  const hhmm=new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",hourCycle:"h23",hour:"2-digit",minute:"2-digit"}).format(expected);
  const next=now<expected?hhmm+" 마감 후 재평가":!e||Date.parse(e.end)<expected?hhmm+" 마감 자료 확인 중":"다음 조건 · "+won(targetTick(goal))+" 재확인";
  if(guard && guard>s.stop && s.price<=guard)
    return {...risk,kind:"PROTECT",title:"보호선 도달 · "+exit,
      reason:won(guard)+" 이하 · 적용 손절가는 그대로",next:"보유 수량과 현재 호가 확인"};
  const closedAfterTouch=e && Date.parse(e.end)>touch.at;
  if(s.price<=s.avg && s.price>=goal)
    return {...risk,kind:"WAIT",title:tag+" 도달 · 평단 확인",reason:"현재가가 평단 이하예요. 익절 구간이 아니에요.",next};
  if(s.price<goal) {
    if(closedAfterTouch && validBar(five) && five.close<goal)
      return {...risk,kind:"FADE",title:tag+" 이탈 · "+exit,reason:"목표가 아래에서 5분봉 마감",next};
    return {...risk,kind:"RETEST",title:tag+" 이탈 · 관망",reason:"목표가를 찍고 다시 밀렸어요",next};
  }
  if(!validBar(five) || !closedAfterTouch)
    return {...risk,priority:2,kind:"WAIT",title:tag+" 도달 · "+(now>=expected?"평가 자료 대기":"마감 대기"),
      reason:!e ? "분봉 확인 전 · 기존 계획 유지" : "도달 이후 첫 5분봉 확인 중",next};
  if(five.close<five.open && s.price<=five.close && (s.price<five.low ||
      (validBar(fifteen)&&fifteen.close<fifteen.open)))
    return {...risk,kind:"FADE",title:tag+" 도달 · "+exit,
      reason:s.price<five.low?"하락한 5분봉의 저점 이탈":"5분·15분봉 동반 하락",next};
  const line=five.low>s.avg && five.low>s.stop && five.low<s.price ? five.low : undefined;
  const market=e.breadth, daily=e.daily;
  const sustained=validBar(fifteen) && fifteen.close>fifteen.open && five.close>=goal &&
    five.close>five.open && s.price>=five.close && e.prior_volume!=null && e.prior_volume>0 &&
    five.volume>e.prior_volume && (!validBar(hour)||hour.close>=hour.open) &&
    market && [market.up,market.down,market.change].every(Number.isFinite) &&
    market.up>0 && market.down>=0 && market.up>=market.down && market.change>=0 &&
    daily && Number.isFinite(daily.ma20_slope_pct) && Number.isFinite(daily.ma20) && daily.ma20>0 && s.price>daily.ma20 && daily.ma20_slope_pct>0;
  if(sustained && line && (!guard || line>=guard) && !last && s.second>s.price)
    return {...risk,kind:"RUN",title:"1차 목표 돌파 · 보유 유지 검토",
      reason:"5분·15분봉 상승 · 직전 5분보다 거래량 증가",line,
      next:won(line)+" 이하 또는 2차 "+won(targetTick(s.second))+" 도달 시 재검토"};
  // After a post-contact close, distinguish a confirmed target observation
  // from an unproven continuation. Do not require bullish evidence to acknowledge
  // the already applied target, and never manufacture a third target.
  const completeTrend=validBar(fifteen) && !!daily && Number.isFinite(daily.ma20) &&
    Number.isFinite(daily.ma20_slope_pct) && !!market &&
    [market.up,market.down,market.change].every(Number.isFinite) && market.up+market.down>0 &&
    e.prior_volume!=null && e.prior_volume>0;
  if(last) return {...risk,kind:"SECOND",title:tag+" 도달 · "+exit,
    reason:"마지막 목표 도달 · 새 목표 미설정",line,next:"확정 종가와 잔여 수량 확인"};
  return {...risk,kind:completeTrend?"FIRST":"WAIT",title:tag+" 도달 · "+exit,
    reason:!completeTrend?"상승 지속 자료 부족 · 기존 목표 기준":
      market.down>market.up?"시장 하락 종목 우세 · 기존 목표 기준":"추가 상승 근거 부족 · 기존 목표 기준",
    line,next:"확정 종가 확인 · "+won(targetTick(goal))+" 이탈 또는 2차 목표 도달 시 재평가"};
}

// Explicit user scenario only. Use the lower whole tick at the stop. Gaps and
// fills below that tick can lose more, so this is not a guaranteed maximum.
export function addScenario(s:Sample, count:number, cash:number, risk:number, fee:number) {
  if(![count,cash,risk].every(v=>Number.isSafeInteger(v)&&v>0) ||
     s.price<=s.stop || !(fee>=0 && fee<=5))return null;
  const step=tickSize(s.stop);
  const exit=Math.floor(s.stop/step)*step;
  const buy=count*s.price, total=s.qty*s.avg+buy;
  if(!Number.isSafeInteger(buy) || total>Number.MAX_SAFE_INTEGER || exit<=0)return null;
  const bp=Math.round(fee*100);
  const need=buy+Math.ceil(buy*bp/10000);
  const loss=Math.max(0,Math.ceil(total-(s.qty+count)*exit+total*bp/10000));
  return {need,loss,average:total/(s.qty+count),cashExceeded:need>cash,riskExceeded:loss>risk};
}
