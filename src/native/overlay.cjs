const {app,WebContentsView,ipcMain,protocol,net}=require('electron');
const path=require('node:path'),fs=require('node:fs/promises'),fsSync=require('node:fs'),{pathToFileURL}=require('node:url');
const {Security}=require('./core/security.cjs');const {ConfigStore}=require('./core/store.cjs');const {normalizeConfig,mediaId}=require('./core/config.cjs');const {readQuotaSnapshot,normalizeAppQuota,saveQuotaSource,refreshCodexQuota,createCodexQuotaMonitor}=require('./core/quota.cjs');
const {createSettings}=require('./settings.cjs');
const {runUsageTask}=require('./core/usage.cjs');
const {createMusic}=require('./music.cjs');
const {themeAudio}=require('./core/theme-audio.cjs');
const {attachSessionClose}=require('./core/shutdown.cjs');
const {probeHubReady,canRevealApp}=require('./core/readiness.cjs');
if(!app.isReady())protocol.registerSchemesAsPrivileged([{scheme:'agc-asset',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,bypassCSP:true}}]);
const shutdownWindows=new WeakSet();
const screens=new Map();let servicePromise,registered=false;
async function service(){
 if(!servicePromise)servicePromise=(async()=>{
  const manifest=JSON.parse(await fs.readFile(path.join(__dirname,'install.json'),'utf8'));if(manifest.product!=='antigravity-custom-native'||!path.isAbsolute(manifest.dataDirectory))throw new Error('Manifest tùy biến không hợp lệ.');
  const store=new ConfigStore(manifest.dataDirectory,normalizeConfig),config=await store.load(),security=new Security(manifest.dataDirectory);
  const assetUrl=id=>mediaId(id)?pathToFileURL(path.join(manifest.dataDirectory,'assets',id)).href:'';
  const existingAssetUrl=id=>mediaId(id)&&fsSync.existsSync(path.join(manifest.dataDirectory,'assets',id))?assetUrl(id):'';
  const resolveBundled=async id=>{const list=id==='bundled-sao.mp4'?[path.join(__dirname,'renderer','sao.mp4'),path.join(__dirname,'sao.mp4')]:[path.join(__dirname,'white-gundam.mp4'),path.join(__dirname,'renderer','white-gundam.mp4')];for(const p of list){try{if((await fs.stat(p)).isFile())return pathToFileURL(p).href;}catch{}}return'';};
  protocol.handle('agc-asset',async request=>{try{const url=new URL(request.url),id=url.pathname.slice(1),file=(id==='bundled-gundam.mp4'||id==='bundled-sao.mp4')?await resolveBundled(id):assetUrl(id);if(url.hostname!=='local'||!file)return new Response(null,{status:403});return net.fetch(file,{headers:request.headers});}catch{return new Response(null,{status:404});}});
  const resolveAudio=value=>themeAudio(value,{assetUrl:existingAssetUrl,bundledUrl:name=>pathToFileURL(path.join(__dirname,'renderer','audio',name)).href});
  return {manifest,store,config,security,assetUrl,resolveAudio,dataDirectory:manifest.dataDirectory,music:createMusic(value=>resolveAudio(value).audioUrl),windows:new Set()};
 })();return servicePromise;
}
function register(){
 if(registered)return;registered=true;
 for(const method of ['bootstrap','authenticate','readiness','finish','dismiss-preview','mute-sound','voice-activity'])ipcMain.handle(`agc-native:splash:${method}`,async(event,arg)=>{
  try{
   const state=screens.get(event.sender.id);if(!state||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==pathToFileURL(path.join(__dirname,'splash.html')).href)throw new Error('Nguồn xác thực không hợp lệ.');
   const s=await service();
   if(method==='mute-sound'){s.music.setMuted(event.sender.id,arg===true);return{ok:true,value:true};}
   if(method==='voice-activity'){s.music.setDuck(event.sender.id,arg===true);return{ok:true,value:true};}
   if(method==='readiness'){await state.checkReady?.();return{ok:true,value:{ready:state.ready,readinessError:state.readinessError||''}};}
   if(method==='bootstrap')return{ok:true,value:{config:s.config,quota:s.config.integration.telemetryEnabled&&(state.authenticated||state.reusedSession)?await readQuotaSnapshot(s.dataDirectory):null,...s.resolveAudio(s.config),startupAudioUrl:s.assetUrl(s.config.rg.startupAudioId),closing:!!state.closing,configured:(await s.security.status()).configured,authenticated:state.authenticated||state.reusedSession,ready:state.ready,preview:!!state.preview,readinessError:state.readinessError||'',version:'0.6.6'}};
   if(method==='dismiss-preview'){
    if(!state.preview)throw new Error('Thao tác chỉ dùng trong màn xem trước.');
    setImmediate(()=>state.release());return{ok:true,value:true};
   }
   if(method==='authenticate'){
    const status=await s.security.status();
    if(status.configured)await s.security.verify(arg?.password);
    else{if(arg?.password!==arg?.confirmation)throw new Error('Hai mật khẩu chưa khớp.');await s.security.setup(arg?.password);}
    state.authenticated=true;return{ok:true,value:{authenticated:true,ready:state.ready,quota:s.config.integration.telemetryEnabled?await readQuotaSnapshot(s.dataDirectory):null}};
   }
   s.security.require();if(!canRevealApp(state,arg))return{ok:true,value:{finished:false,waiting:true}};
   setImmediate(()=>state.release(arg?.openSettings===true));return{ok:true,value:{finished:true}};
  }catch(e){return{ok:false,error:e.message};}
 });
}
function create({getHubWebContents,getHubView}){
 register();
 function attachLoadingOverlay(win,foregroundColor,backgroundColor,afterUnlock,options={}){
  const hub=getHubWebContents(win)??win.webContents;
  const view=new WebContentsView({webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,autoplayPolicy:'no-user-gesture-required'}});
  view.setBackgroundColor('#00000000');
  const state={win,view,hub,ready:!!options.preview,preview:!!options.preview,authenticated:false,reusedSession:false,disposed:false,closing:!!options.closing},screenId=view.webContents.id;screens.set(screenId,state);
  let poll,manager,ownedDebugger=false,debugListener,frameId,boundOrigin,debugSetup,lastQuotaRefresh=0,codexMonitor,codexRefreshPending=false,lastCodexSampleAt=0,lastQuotaPayload;
  const mainContexts = new Set();
  let pendingMetrics=false,lastSessionId='',lastMetricsAt=0;
  const telemetryEnabled=s=>s.config.integration.telemetryEnabled&&s.security.isUnlocked();
  const isBoundHub=()=>{
   if(hub.isDestroyed()||!boundOrigin)return false;
   try{return new URL(hub.getURL()).origin===boundOrigin;}catch{return false;}
  };
  const currentSession=()=>isBoundHub()?new URL(hub.getURL()).pathname.match(/^\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\/|$)/i)?.[1]:null;
  const publishQuota=async(s,snapshot)=>{
   if(!telemetryEnabled(s)||!isBoundHub())return;
   const payload=JSON.stringify(snapshot);
   if(payload===lastQuotaPayload)return;
   await hub.executeJavaScript('window.__agcSettingsBridge?.setQuota('+payload+')');
   lastQuotaPayload=payload;
  };
  const refreshQuotaForSettings=async()=>{
   const s=await service();
   if(!telemetryEnabled(s))return{schemaVersion:1,sources:[]};
   const initial=await refreshCodexQuota(s.dataDirectory,()=>telemetryEnabled(s));
   if(!isBoundHub())return initial;
   const groups=await hub.executeJavaScript('window.__agcSettingsBridge?.refreshQuota()').catch(()=>null);
   if(!telemetryEnabled(s)||!isBoundHub())return{schemaVersion:1,sources:[]};
   const sample=normalizeAppQuota(groups);
   if(sample)await saveQuotaSource(s.dataDirectory,sample,()=>telemetryEnabled(s)&&isBoundHub());
   const snapshot=await readQuotaSnapshot(s.dataDirectory);
   await publishQuota(s,snapshot).catch(()=>{});
   return snapshot;
  };
  const resize=()=>{if(!win.isDestroyed()&&!view.webContents.isDestroyed()){const[w,h]=win.getContentSize();view.setBounds({x:0,y:0,width:w,height:h});}};
  win.contentView.addChildView(view);resize();win.on('resize',resize);
  const allowed=pathToFileURL(path.join(__dirname,'splash.html')).href;
  view.webContents.on('will-navigate',(event,url)=>{if(url!==allowed)event.preventDefault();});view.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  view.webContents.once('destroyed',()=>{screens.delete(screenId);void service().then(s=>{s.music.setDuck(screenId,false);s.music.setMuted(screenId,false);});});
  async function removeRuntime(){
   if(debugListener)hub.debugger.off('message',debugListener);
   debugListener=null;mainContexts.clear();codexMonitor?.close();codexMonitor=null;
   if(!hub.isDestroyed()){
    if(isBoundHub())await hub.executeJavaScript('window.__agcCleanup?.()').catch(()=>{});
    if(ownedDebugger&&hub.debugger.isAttached())hub.debugger.detach();
   }
   ownedDebugger=false;boundOrigin=null;
  }
  async function updateRuntime(){
   const s=await service();
   if(!telemetryEnabled(s)){codexMonitor?.close();codexMonitor=null;}
   if(hub.isDestroyed())return;
   const url=new URL(hub.getURL());
   if(!['https:','http:'].includes(url.protocol)||!['127.0.0.1','localhost'].includes(url.hostname))return;
   if(ownedDebugger&&boundOrigin!==url.origin)return;
   if(ownedDebugger&&!hub.debugger.isAttached()){
    if(debugListener)hub.debugger.off('message',debugListener);
    ownedDebugger=false;mainContexts.clear();
   }
   if(!ownedDebugger){
    if(hub.debugger.isAttached())return;
    hub.debugger.attach('1.3');ownedDebugger=true;boundOrigin=url.origin;
    debugListener=(_event,method,params)=>{
     if(method==='Runtime.executionContextCreated'){
      const ctx=params.context;
      if(ctx.auxData?.isDefault&&ctx.auxData?.frameId===frameId&&ctx.origin===url.origin)mainContexts.add(ctx.id);
      return;
     }
     if(method==='Runtime.executionContextDestroyed'){mainContexts.delete(params.executionContextId);return;}
     if(method==='Runtime.executionContextsCleared'){mainContexts.clear();return;}
     if(method!=='Runtime.bindingCalled'||params.name!=='__agcCommand'||!mainContexts.has(params.executionContextId)||!isBoundHub()||params.payload.length>32*1024)return;
     void(async()=>{
      let command;
      try{
       command=JSON.parse(params.payload);
       if(command.type==='settings-tab-close'){manager?.hide();return;}
       if(command.type==='settings-tab-bounds'){manager?.updateBounds(command.bounds,command.appearance);return;}
       if(command.type==='session-metrics'){
        if(!telemetryEnabled(s)||pendingMetrics||!command.id||command.id!==currentSession()||(command.id===lastSessionId&&Date.now()-lastMetricsAt<15_000))return;
        lastSessionId=command.id;lastMetricsAt=Date.now();pendingMetrics=true;
        try{
         const value=await runUsageTask('session',{directory:s.dataDirectory,conversationId:command.id});
         if(!hub.isDestroyed()&&telemetryEnabled(s)&&command.id===currentSession()){
          await hub.executeJavaScript('window.__agcSettingsBridge?.setSessionMetrics('+JSON.stringify(command.id)+','+JSON.stringify(value)+')');
         }
        }finally{pendingMetrics=false;}
        return;
       }
       if(command.type==='quota-refresh'||command.type==='quota-update'){
        if(!telemetryEnabled(s)){codexMonitor?.close();codexMonitor=null;return;}
        if(command.type==='quota-refresh'){
         if(codexRefreshPending||Date.now()-lastQuotaRefresh<900)return;
         lastQuotaRefresh=Date.now();codexRefreshPending=true;
         try{
          codexMonitor??=createCodexQuotaMonitor();
          const sample=await codexMonitor.sample();
          if(sample&&sample.observedAt>lastCodexSampleAt&&telemetryEnabled(s)&&isBoundHub()){
           await saveQuotaSource(s.dataDirectory,sample,()=>telemetryEnabled(s)&&isBoundHub());
           lastCodexSampleAt=sample.observedAt;
          }
         }finally{codexRefreshPending=false;}
        }else{
         const sample=normalizeAppQuota(command.groups);
         if(!sample)return;
         await saveQuotaSource(s.dataDirectory,sample,()=>telemetryEnabled(s)&&isBoundHub());
        }
        await publishQuota(s,await readQuotaSnapshot(s.dataDirectory));
        return;
       }
       s.security.require();
       if(command.type==='settings-tab-open')await manager?.show({embedded:true,bounds:command.bounds,appearance:command.appearance});
       else if(command.type==='settings')await manager?.show();
       else if(command.type==='remove')await removeRuntime();
       else if(command.type==='select'&&s.config.presets.some(p=>p.id===command.id)){s.config=await s.store.save({...s.config,selectedPreset:command.id});await updateRuntime();}
      }catch(e){
       if(e.message?.includes('Phiên đã khóa')&&command?.type?.startsWith('settings'))attachLoadingOverlay(win,foregroundColor,backgroundColor,()=>manager?.show({embedded:command.type==='settings-tab-open',bounds:command.bounds,appearance:command.appearance}));
      }
     })();
    };
    hub.debugger.on('message',debugListener);
    debugSetup=(async()=>{
     frameId=(await hub.debugger.sendCommand('Page.getFrameTree')).frameTree.frame.id;
     await hub.debugger.sendCommand('Runtime.addBinding',{name:'__agcCommand'});
     await hub.debugger.sendCommand('Runtime.enable');
    })().catch(async error=>{await removeRuntime();throw error;});
   }
   await debugSetup;
   if(!isBoundHub())return;
   const w = s.config.wallpaper || {};
   const isVideoMode = w.mode === 'video';
   const sao = s.config.presets.find(p => p.id === s.config.selectedPreset)?.family === 'sao';
   let wallpaperIsVideo = isVideoMode;
   let wallpaperVideoUrl = '';
   let wallpaperData = '';
   if (isVideoMode) {
     const vidId = w.videoMediaId || (/\.(mp4|webm)$/i.test(w.mediaId) ? w.mediaId : '');
     if (mediaId(vidId)) {
       try {
         const file = path.join(s.dataDirectory, 'assets', vidId);
         const stat = await fs.stat(file);
         if (stat.isFile()) wallpaperVideoUrl = `agc-asset://local/${vidId}`;
       } catch {}
     }
     if (!wallpaperVideoUrl) {
       wallpaperVideoUrl = `agc-asset://local/${sao ? 'bundled-sao.mp4' : 'bundled-gundam.mp4'}`;
     }
   }
   const imgId = w.imageMediaId || (!/\.(mp4|webm)$/i.test(w.mediaId) ? w.mediaId : '');
   if (mediaId(imgId) && /\.(png|jpe?g|webp|gif)$/i.test(imgId)) {
     try {
       const file = path.join(s.dataDirectory, 'assets', imgId);
       const stat = await fs.stat(file);
       if (stat.size <= 25 * 1024 * 1024) {
         const ext = path.extname(imgId).slice(1);
         wallpaperData = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${(await fs.readFile(file)).toString('base64')}`;
       }
     } catch {}
   }
   if (!wallpaperData) {
     try {
       const file = path.join(__dirname, sao ? 'renderer/sao-poster.jpg' : 'white-gundam.png');
       const stat = await fs.stat(file);
       if (stat.size <= 8 * 1024 * 1024) wallpaperData = `data:image/${sao ? 'jpeg' : 'png'};base64,${(await fs.readFile(file)).toString('base64')}`;
     } catch {}
   }
   const data = {
     native: true,
     origin: url.origin,
     preset: s.config.presets.find(p => p.id === s.config.selectedPreset),
     presets: s.config.presets,
     wallpaper: s.config.wallpaper,
     wallpaperIsVideo,
     wallpaperVideoUrl,
     wallpaperData,
     reducedMotion: s.config.accessibility.reducedMotion,
     telemetryEnabled: s.config.integration.telemetryEnabled && s.security.isUnlocked(),
     quota: s.config.integration.telemetryEnabled && s.security.isUnlocked() ? await readQuotaSnapshot(s.dataDirectory) : null
   };
   if (w.mode === 'ascii') {
     try {
       const asciiSrc = await fs.readFile(path.join(__dirname, 'renderer', 'ascii-scenes.js'), 'utf8');
       if (!isBoundHub()) return;
       await hub.executeJavaScript(`if(!globalThis.__agcAsciiEngine){${asciiSrc}}`);
     } catch {}
   }
   const source=await fs.readFile(path.join(__dirname,'runtime.js'),'utf8');if(!isBoundHub())return;await hub.executeJavaScript(`(${source})(${JSON.stringify(data)})`);
  }
  const restoreRuntime=()=>{void updateRuntime().catch(()=>{});};
  const dispose=()=>{if(state.disposed)return;state.disposed=true;clearInterval(poll);win.off('resize',resize);hub.off('did-finish-load',checkReady);if(!win.isDestroyed()){try{win.contentView.removeChildView(view);}catch{}}if(!view.webContents.isDestroyed())view.webContents.close();};
  state.release=async(openSettings=false)=>{
   if(state.disposed)return;
   const s=await service();s.music.stop();dispose();
   if(options.preview){options.onReturn?.();return;}
   hub.focus();
   if(openSettings&&!afterUnlock&&!options.closing){
    try{await managerReady;await manager?.show();}
    catch(error){console.warn('[Antigravity Custom] Settings:',error.message);}
   }
   try{await updateRuntime();if(!afterUnlock)hub.on('did-finish-load',restoreRuntime);if(afterUnlock)await afterUnlock();}
   catch{/* Keep the authenticated App usable if its custom panel fails. */}
  };
  let checking=false;
  async function checkReady(){if(checking||state.disposed||hub.isDestroyed())return;checking=true;try{
   const ready=await probeHubReady(hub);state.readinessError='';
   if(ready){state.ready=true;clearInterval(poll);if(!view.webContents.isDestroyed())view.webContents.send('agc-native:splash:ready',true);}
  }catch(e){state.readinessError=e.message;}finally{checking=false;}}
  state.checkReady=checkReady;
  if(!options.preview&&!options.closing){hub.on('did-finish-load',checkReady);poll=setInterval(checkReady,750);void checkReady();}
  const managerReady=(async()=>{const s=await service();state.reusedSession=s.security.isUnlocked();if(!options.preview&&!options.closing){
   if(!shutdownWindows.has(win)){shutdownWindows.add(win);attachSessionClose({win,getConfig:()=>s.config,stopAudio:()=>s.music.stop(),createEnding:()=>{dispose();manager?.hide();return attachLoadingOverlay(win,foregroundColor,backgroundColor,undefined,{closing:true});}});}
   s.windows.add(win);await s.music.update(s.config);manager=createSettings({win,hub,manifest:s.manifest,security:s.security,store:s.store,dataDirectory:s.dataDirectory,executable:process.execPath,getConfig:()=>s.config,setConfig:value=>s.config=value,updateRuntime,removeRuntime,refreshQuota:refreshQuotaForSettings,music:s.music,getHubBounds:()=>getHubView?.(win)?.getBounds?.()||{x:0,y:0},preview:()=>attachLoadingOverlay(win,foregroundColor,backgroundColor,undefined,{preview:true,onReturn:()=>manager.focus()})});}})();
  void view.webContents.loadFile(path.join(__dirname,'splash.html')).then(()=>view.webContents.focus());
  win.once('closed',()=>{hub.off('did-finish-load',restoreRuntime);dispose();manager?.dispose();void removeRuntime();if(!options.preview)void service().then(s=>{s.windows.delete(win);if(!s.windows.size)s.music.stop();});});
  return view;
 }
 return{attachLoadingOverlay};
}
module.exports={create};
