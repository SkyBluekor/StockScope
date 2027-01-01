import {useRef,useState} from "react";
import {readBudget,seedPlan,seedKey} from "../services/seedPlan";
import TabIcon from "./TabIcon";

export const nativeWindow=(window as Window & {chrome?:{webview?:{postMessage:(s:string)=>void}}}).chrome?.webview;

export function DesktopSettings(){
  const dialog=useRef<HTMLDialogElement>(null);
  const [status,setStatus]=useState("");
  const reading="stockscope.reading.v1";
  function save(){
    const {amount,slots,reserve,fee}=readBudget();
    const data={version:1,theme:localStorage.getItem("stockscope-theme"),
      reading:localStorage.getItem(reading),budget:{amount,slots,reserve,fee}};
    const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:"application/json"}));
    const a=document.createElement("a");
    a.href=url; a.download="StockScope-settings.json"; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
  }
  async function restore(file?:File){
    if(!file)return;
    try{
      if(file.size>4096)throw Error();
      const {version,theme,reading:mode,budget}=JSON.parse(await file.text());
      if(version!==1 || !budget || (budget.amount!=="" && !seedPlan(budget)) ||
         (theme!=null && !["dark","light"].includes(theme)) || (mode!=null && !["full","compact"].includes(mode)))throw Error();
      if(!confirm("테마·설명 방식·시드머니 설정을 가져올까요?"))return;
      if(theme)localStorage.setItem("stockscope-theme",theme);
      if(mode)localStorage.setItem(reading,mode);
      const {amount,slots,reserve,fee}=budget;
      if(amount)localStorage.setItem(seedKey,JSON.stringify({amount,slots,reserve,fee}));
      window.location.replace("/");
    }catch{setStatus("설정 파일을 읽지 못했어요.");}
  }
  return <>
    <button type="button" className="theme-toggle" aria-label="앱 설정" title="앱 설정" onClick={()=>dialog.current?.showModal()}><TabIcon name="strategy"/></button>
    <dialog className="pa-dialog" aria-label="앱 설정" ref={dialog}>
      <div className="pa-row pa-title"><strong>StockScope · 설정</strong><button onClick={()=>dialog.current?.close()}>닫기</button></div>
      <div className="pa-content">
        {nativeWindow && <button className="pa-main" onClick={()=>{dialog.current?.close();nativeWindow.postMessage("settings");}}>API 키 관리</button>}
        <small>테마 · 설명 방식 · 시드머니만 옮겨요. 키와 계좌 기록은 제외해요.</small>
        <button onClick={save}>설정 내보내기</button>
        <label>설정 가져오기 <input type="file" accept=".json" onChange={e=>void restore(e.currentTarget.files?.[0])}/></label>
        {status && <small>{status}</small>}
      </div>
    </dialog>
  </>;
}
