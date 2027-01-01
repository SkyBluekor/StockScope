// Concurrent reads share transport, but each caller owns its cancellation.
// No completed-response cache: mutations and explicit refreshes see the server.
export function shareRead<T>(load:(key:string,signal:AbortSignal)=>Promise<T>) {
  type Flight={controller:AbortController;promise:Promise<T>;users:number;settled:boolean};
  const flights=new Map<string,Flight>();
  return (key:string,signal?:AbortSignal):Promise<T>=>{
    if(signal?.aborted)return Promise.reject(signal.reason);
    let flight=flights.get(key);
    if(!flight){
      const controller=new AbortController();
      const entry:Flight={controller,promise:Promise.resolve().then(()=>load(key,controller.signal)),users:0,settled:false};
      flight=entry;flights.set(key,entry);
      const finish=()=>{entry.settled=true;if(flights.get(key)===entry)flights.delete(key);};
      void entry.promise.then(finish,finish);
    }
    const entry=flight;
    entry.users++;
    return new Promise<T>((resolve,reject)=>{
      let done=false;
      function release(){
        if(done)return false;
        done=true;signal?.removeEventListener("abort",abort);
        if(--entry.users===0&&!entry.settled){
          if(flights.get(key)===entry)flights.delete(key);
          entry.controller.abort();
        }
        return true;
      }
      function abort(){if(release())reject(signal?.reason);}
      signal?.addEventListener("abort",abort,{once:true});
      entry.promise.then(v=>{if(release())resolve(v);},e=>{if(release())reject(e);});
    });
  };
}
