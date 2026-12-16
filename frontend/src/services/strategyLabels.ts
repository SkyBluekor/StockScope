// Display only: retain the original key in API requests, hashes and records.
const names:Record<string,string> = {
  trend_following:"추세 추종",pullback:"눌림목 매수",breakout:"돌파 매매",
  support_bounce:"지지선 반등",oversold_bounce:"과매도 반등",range_trading:"박스권 매매",
  momentum_continuation:"상승 탄력 지속",volatility_squeeze:"변동성 수축 돌파",
  ma20_rebound:"20일 이동평균선 반등",trend_recovery:"추세 회복",no_trade:"매매 보류",
};
export function strategyLabel(key?:string|null):string {
  if(!key)return "전략 미확인";
  return names[key.trim().toLowerCase()]??"미등록 전략";
}
export function strategySearch(key?:string|null):string {
  return (key??"")+" "+strategyLabel(key);
}
