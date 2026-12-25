import { createContext, useContext, useState, type ReactNode } from "react";

const storageKey = "stockscope.reading.v1";
const Mode = createContext({expanded:false, select:(_value:boolean)=>{}});

export function ReadingProvider({children}:{children:ReactNode}) {
  const [expanded,setExpanded] = useState(()=>{
    try { return localStorage.getItem(storageKey)==="full"; }
    catch { return false; }
  });
  function select(full:boolean) {
    setExpanded(full);
    try { localStorage.setItem(storageKey, full ? "full" : "compact"); }
    catch { /* In-memory selection still works with storage disabled. */ }
  }
  return <Mode.Provider value={{expanded,select}}>{children}</Mode.Provider>;
}

export function useFullExplanation() {
  return useContext(Mode).expanded;
}

export function ReadingSwitch() {
  const {expanded,select} = useContext(Mode);
  return <div role="group" className="reading-switch" aria-label="설명 표시">
    <button type="button" aria-pressed={!expanded} onClick={()=>select(false)}>핵심만</button>
    <button type="button" aria-pressed={expanded} onClick={()=>select(true)}>자세히</button>
  </div>;
}

// For explanatory text only. Expanding a section must never launch work or reveal forms.
export function MoreInfo({children,className}:{children:ReactNode;className?:string}) {
  const {expanded}=useContext(Mode);
  return <details open={expanded} className={className ?? "explain-more"}>{children}</details>;
}
