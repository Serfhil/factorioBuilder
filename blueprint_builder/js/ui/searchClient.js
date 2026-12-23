"use strict";

function searchWorkerMain() {
  let search;
  self.onmessage=({data:{id,settings,options,stream}})=>{
    try {
      if (!search) {
        const {raw,widgets,research}=settings;
        const core=createBuilderCore(),plan=core.parsePlan(raw,{...settings.policy,eda:settings.eda});
        plan.widgets=widgets;
        if (Object.hasOwn(settings,"research")) plan.inserterResearchLevel=research;
        search=core.createScenarioSearch(plan);
      }
      const result=search.run(options,(step,total)=>self.postMessage({id,type:"progress",step,total}),
        stream?layout=>self.postMessage({id,type:"layout",layout}):undefined);
      if (stream) delete result.accepted;
      self.postMessage({id,type:"result",result});
    } catch (error) {
      self.postMessage({id,type:"failure",name:error?.name,message:error?.message || String(error),fatal:!search});
    }
  };
}

function createSearchClient(config,finalStep) {
  const {raw,widgets,research}=config;
  let settings={raw,widgets,eda:config.eda===true};
  if (config.policy) settings.policy=config.policy;
  if (Object.hasOwn(config,"research")) settings.research=research;
  let worker,pending,disposed=false,sequence=0;

  function stop(error) {
    const previous=worker,request=pending;
    worker=undefined;
    pending=undefined;
    previous?.terminate();
    request?.reject(error);
  }

  function cancel() {
    const error=new Error("Поиск отменён.");
    error.name="AbortError";
    stop(error);
  }

  function startWorker() {
    if (typeof Worker!=="function") throw new Error("Браузер не поддерживает фоновый поиск в Worker.");
    let url,instance;
    try {
      const source='"use strict";\nconst createBuilderCore=('+createBuilderCore.toString()+
        ');\n('+searchWorkerMain.toString()+')();';
      url=URL.createObjectURL(new Blob([source],{type:"text/javascript"}));
      instance=new Worker(url);
    } catch (error) {
      throw new Error("Не удалось запустить фоновый поиск. "+(error?.message || String(error)));
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
    instance.onmessage=({data})=>{
      if (worker!==instance || !pending || pending.id!==data.id) return;
      const request=pending;
      if (data.type==="progress" || data.type==="layout") {
        try {
          if (data.type==="layout") {
            request.accepted.push(data.layout);
            request.onLayout(data.layout);
          } else request.onProgress?.(data.step,data.total);
        } catch (error) {
          if (pending===request) stop(error);
        }
        return;
      }
      if (data.type==="result") {
        pending=undefined;
        if (request.onLayout) data.result.accepted=request.accepted;
        request.resolve(data.result);
      } else if (data.type==="failure") {
        const error=new Error(data.message);
        if (data.name) error.name=data.name;
        if (data.fatal) stop(error);
        else {
          pending=undefined;
          request.reject(error);
        }
      }
    };
    instance.onerror=event=>{
      if (worker!==instance) return;
      event.preventDefault();
      stop(new Error("Сбой фонового поиска. "+(event.message || "Worker завершился с ошибкой.")));
    };
    instance.onmessageerror=()=>{
      if (worker===instance) stop(new Error("Не удалось прочитать ответ фонового поиска."));
    };
    return instance;
  }

  function run(options,onProgress,onLayout) {
    return new Promise((resolve,reject)=>{
      if (disposed) throw new Error("Клиент фонового поиска закрыт.");
      if (pending) cancel();
      const id=++sequence,initialize=!worker;
      worker ??= startWorker();
      pending={id,resolve,reject,onProgress,onLayout,accepted:[]};
      try {
        worker.postMessage({id,options,stream:!!onLayout,settings:initialize?settings:undefined});
      } catch (error) {
        stop(error);
      }
    });
  }

  function dispose() {
    disposed=true;
    settings=undefined;
    cancel();
  }

  return {finalStep,run,cancel,dispose};
}
