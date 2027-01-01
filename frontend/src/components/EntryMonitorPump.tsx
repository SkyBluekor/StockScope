import {useEffect,useSyncExternalStore} from "react";
import {tickEntryMonitor,entryMonitorStatus,subscribeEntryMonitor,stopEntryMonitor} from "./entryMonitor";

// Native host pulses the same bounded runner while minimized/hidden. Browser
// intervals cover ordinary tab navigation; neither starts provider work if off.
export default function EntryMonitorPump({showStatus}:{showStatus:boolean}){
  const state=useSyncExternalStore(subscribeEntryMonitor,entryMonitorStatus);
  useEffect(()=>{
    const pump=()=>void tickEntryMonitor();
    const bridge=(window as Window & {chrome?:{webview?:EventTarget}}).chrome?.webview;
    const message=(event:Event)=>{if((event as MessageEvent).data==="entry-monitor-tick"){pump();
      (bridge as (EventTarget&{postMessage?:(msg:string)=>void})|undefined)?.postMessage?.("entry-monitor-pulse-ack");
    }};
    bridge?.addEventListener("message",message);
    document.addEventListener("visibilitychange",pump);
    return ()=>{bridge?.removeEventListener("message",message);document.removeEventListener("visibilitychange",pump);};
  },[]);
  useEffect(()=>{if(!state.enabled)return;const id=window.setInterval(()=>void tickEntryMonitor(),5000);return ()=>window.clearInterval(id);},[state.enabled]);
  return showStatus&&state.enabled?<div className="entry-monitor-mini"><small role="status">진입 계획 감시 · {state.message}{state.notices.length?" · 알림 "+state.notices.length+"건":""}</small><button onClick={()=>stopEntryMonitor()}>중지</button></div>:null;
}
