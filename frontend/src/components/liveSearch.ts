// A bounded foreground search of the selected pool (not of the entire exchange).
// Paging is only a transport detail. Never claim an unattempted row was evaluated.
export const MAX_SEARCH_CANDIDATES=600;
export const MAX_SEARCH_MS=300000;
export type SearchStatus="searching"|"found"|"exhausted"|"limit"|"failed"|"stopped";
export type PageOutcome={offset:number;attempted:number;quoted:number;completed:number;eligible:number;reasons?:Record<string,number>};
export type SearchJob={key:string;started:number;budgetStart:number;status:SearchStatus;pages:PageOutcome[]};
export const startSearch=(key:string,now=Date.now()):SearchJob=>({key,started:now,budgetStart:0,status:"searching",pages:[]});
export function searchCounts(job:SearchJob){
  return job.pages.reduce((a,p)=>({attempted:a.attempted+p.attempted,quoted:a.quoted+p.quoted,
    completed:a.completed+p.completed,eligible:a.eligible+p.eligible}),{attempted:0,quoted:0,completed:0,eligible:0});
}
export function searchReasons(job:SearchJob){
  const result=new Map<string,number>();
  for(const page of job.pages)for(const [reason,count] of Object.entries(page.reasons??{}))result.set(reason,(result.get(reason)??0)+count);
  return [...result.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
}
export function resumeSearch(job:SearchJob,now=Date.now()):SearchJob {
  return {...job,started:now,budgetStart:searchCounts(job).attempted,status:"searching"};
}
export function finishPage(job:SearchJob,page:PageOutcome,total:number,now=Date.now()){
  if(job.status!=="searching"||job.pages.some(p=>p.offset===page.offset))return {job,next:null};
  const pages=[...job.pages,page],nextOffset=page.offset+page.attempted;
  const updated={...job,pages};
  const count=searchCounts(updated);
  const status:SearchStatus=page.eligible>0?"found":nextOffset>=total?"exhausted":
    !page.quoted&&pages.length>=2&&!pages[pages.length-2].quoted?"failed":
    count.attempted-job.budgetStart+Math.min(18,total-nextOffset)>MAX_SEARCH_CANDIDATES||now-job.started>=MAX_SEARCH_MS?"limit":"searching";
  return {job:{...updated,status},next:status==="searching"?nextOffset:null};
}
