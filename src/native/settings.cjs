const {WebContentsView,ipcMain,dialog,shell,nativeTheme}=require('electron');
const path=require('node:path'),{pathToFileURL}=require('node:url');
const {importCueFolder}=require('./core/audio-cues.cjs');
const {BUILTINS}=require('./core/presets.cjs');
const {extensions,importMedia,readPresetFile,writePresetFile}=require('./core/media-import.cjs');
const {readQuotaSnapshot}=require('./core/quota.cjs');
const {runUsageTask}=require('./core/usage.cjs');
const contexts=new Map();let registered=false;
const palettes={
 light:{background:'#f9fafb',foreground:'#18181b',muted:'#52525b',border:'#d4d4d8',accent:'#2f71e3'},
 dark:{background:'#141416',foreground:'#f4f4f5',muted:'#a1a1aa',border:'#343438',accent:'#7da8ff'}
};
function settingsAppearance(input){
 const mode=input?.mode==='dark'||input?.mode==='light'?input.mode:nativeTheme.shouldUseDarkColors?'dark':'light';
 const result={mode,...palettes[mode]};
 for(const key of Object.keys(palettes[mode])){
  const value=input?.[key];
  if(typeof value==='string'&&value.length<=90&&/^(?:#[a-f0-9]{3,8}|(?:rgba?|hsla?|oklch|lch|lab|color)\([a-z0-9. ,%/+\x2d]+\))$/i.test(value))result[key]=value;
 }
 if(typeof input?.font==='string'&&/^[\p{L}\p{N} ,"_'\x2d]{1,120}$/u.test(input.font))result.font=input.font;
 return result;
}

function isAllowedSettingsUrl(raw){
 try{
  const expected=pathToFileURL(path.join(__dirname,'renderer/index.html'));
  const parsed=new URL(raw);
  return parsed.protocol==='file:'&&parsed.pathname===expected.pathname&&parsed.hash==='';
 }catch{return false;}
}

function register(){
 if(registered)return;registered=true;
 const methods=['bootstrap','setup','unlock','lock','save','change-password','detect','choose-executable','import-media','import-cues','export-preset','import-preset','get-quota','usage','launch','minimize','open-data','remove-integration','native-status','native-install','native-uninstall','preview-native','end-session','voice-activity'];
 for(const name of methods)ipcMain.handle(`agc-native:manager:${name}`,async(event,arg)=>{
  try{const c=contexts.get(event.sender.id);if(!c||event.senderFrame!==event.sender.mainFrame||!isAllowedSettingsUrl(event.senderFrame.url))throw new Error('Nguồn yêu cầu không hợp lệ.');
   if(!['bootstrap','setup','unlock','lock','voice-activity'].includes(name))c.security.require();return{ok:true,value:await dispatch(c,name,arg)};
  }catch(e){return{ok:false,error:e.message};}
 });
}
function publicState(c){const config=c.getConfig();return{config,settingsAppearance:c.settingsAppearance,builtins:BUILTINS,appVersion:'0.6.6',hostMode:c.embedded?'native-settings-tab':'native',builtinAudioBase:pathToFileURL(path.join(__dirname,'audio')+path.sep).href,musicStatus:c.music.status,nativeStatus:{installed:true,appVersion:c.manifest.appVersion},integration:{state:'native',message:'Tích hợp trong Settings của App.'},assets:{splash:config.splash.mediaId?`agc-asset://local/${config.splash.mediaId}`:'',audio:config.splash.audioId?`agc-asset://local/${config.splash.audioId}`:'',wallpaper:config.wallpaper.mediaId?`agc-asset://local/${config.wallpaper.mediaId}`:'',wallpaperImage:config.wallpaper.imageMediaId?`agc-asset://local/${config.wallpaper.imageMediaId}`:'',wallpaperVideo:config.wallpaper.videoMediaId?`agc-asset://local/${config.wallpaper.videoMediaId}`:''}};}
async function save(c,value){c.security.require();const config=await c.store.save(value);c.setConfig(config);await c.music.update(config).catch(()=>{});await c.updateRuntime().catch(()=>{});return publicState(c);}
async function dispatch(c,name,arg){
 const config=c.getConfig();
 switch(name){
  case'bootstrap':return{...publicState(c),security:await c.security.status(),detectedPath:c.executable};
  case'setup':return c.security.setup(arg);
  case'unlock':return c.security.verify(arg);
  case'lock':c.security.lock();await c.updateRuntime();return c.security.status();
  case'save':return save(c,arg);
  case'change-password':return c.security.change(arg?.current,arg?.next);
  case'launch':c.close();return{started:true,stayInWindow:true,message:'Đã trở lại Antigravity.'};
  case'end-session':setImmediate(()=>c.win.close());return true;
  case'preview-native':c.preview();return true;
  case'voice-activity':c.music.setDuck(c.webContentsId,arg===true);return true;
  case'minimize':c.win.minimize();return true;
  case'open-data':await shell.openPath(c.dataDirectory);return true;
  case'detect':return publicState(c);
  case'choose-executable':throw new Error('Đang cấu hình chính App này; không cần chọn file .exe khác.');
  case'native-status':return{installed:true,appVersion:c.manifest.appVersion};
  case'native-install':case'native-uninstall':throw new Error('Để cài/gỡ tích hợp, đóng App rồi dùng bộ quản lý Antigravity Custom.');
  case'remove-integration':await c.removeRuntime();return publicState(c);
  case'get-quota':{
   if(!config.integration.telemetryEnabled)return{schemaVersion:1,sources:[]};
   if(arg===true)return c.refreshQuota();
   return readQuotaSnapshot(c.dataDirectory);
  }
  case'usage':
   if(!config.integration.telemetryEnabled)throw new Error('Chưa bật theo dõi sử dụng.');
   return runUsageTask('usage',{directory:c.dataDirectory,range:['7d','30d','all'].includes(arg)?arg:'today'});
  case'import-cues':{
   const result=await dialog.showOpenDialog(c.win,{title:'Chọn thư mục Gundam-Startup-Cues',properties:['openDirectory']});
   if(result.canceled)return null;
   c.security.require();
   return importCueFolder(result.filePaths[0],path.join(c.dataDirectory,'assets'),await c.store.load(),next=>save(c,next));
  }
  case'import-media':{
   const accepted=extensions.get(arg);
   if(!accepted)throw new Error('Loại tài nguyên không hợp lệ.');
   const result=await dialog.showOpenDialog(c.win,{title:'Chọn tài nguyên tùy biến',properties:['openFile'],filters:[{name:'Media',extensions:accepted}]});
   if(result.canceled)return null;
   c.security.require();
   return importMedia(result.filePaths[0],path.join(c.dataDirectory,'assets'),arg,await c.store.load(),next=>save(c,next));
  }
  case'export-preset':{
   const result=await dialog.showSaveDialog(c.win,{defaultPath:'antigravity-custom.agc.json',filters:[{name:'Preset',extensions:['json']}]});
   if(result.canceled)return false;
   c.security.require();
   return writePresetFile(result.filePath,await c.store.load());
  }
  case'import-preset':{
   const result=await dialog.showOpenDialog(c.win,{properties:['openFile'],filters:[{name:'Preset',extensions:['json']}]});
   if(result.canceled)return null;
   c.security.require();
   return save(c,await readPresetFile(result.filePaths[0],await c.store.load()));
  }
  default:throw new Error('Thao tác không được hỗ trợ.');
 }
}
function createSettings(context){
 register();let view,embedded=false,requestedBounds;
 let closing=Promise.resolve();
 const hide=()=>{
  if(!view||view.webContents.isDestroyed())return;
  const previous=view,contents=previous.webContents;view=null;
  if(!context.win.isDestroyed())context.win.contentView.removeChildView(previous);
  closing=contents.executeJavaScript('window.__agcFlushSettings?.()').catch(error=>console.warn('[Antigravity Custom] Settings save:',error.message)).finally(()=>{
   if(!contents.isDestroyed())contents.close();
  });
 };
 const close=()=>{context.security.require();hide();if(embedded)void context.hub.executeJavaScript('window.__agcLeaveCustom?.()').catch(()=>{});context.hub.focus();};
 const resize=()=>{if(view&&!view.webContents.isDestroyed()&&!context.win.isDestroyed()){
   const[w,h]=context.win.getContentSize();
   if(embedded&&requestedBounds){const zoom=context.hub.getZoomFactor(),origin=context.getHubBounds?.()||{x:0,y:0};const x=Math.max(0,Math.min(w-1,Math.round(origin.x+requestedBounds.x*zoom))),y=Math.max(0,Math.min(h-1,Math.round(origin.y+requestedBounds.y*zoom)));view.setBounds({x,y,width:Math.max(1,Math.min(w-x,Math.round(requestedBounds.width*zoom))),height:Math.max(1,Math.min(h-y,Math.round(requestedBounds.height*zoom)))});}
   else view.setBounds({x:0,y:0,width:w,height:h});
 }};
 const updateBounds=(bounds,appearance)=>{
  if(!bounds||!['x','y','width','height'].every(key=>typeof bounds[key]==='number'&&Number.isFinite(bounds[key]))||bounds.width<200||bounds.height<120||bounds.width>10000||bounds.height>10000)return;
  requestedBounds=bounds;
  if(embedded&&appearance&&view&&!view.webContents.isDestroyed()){
   const wc=view.webContents,c=contexts.get(wc.id),style=settingsAppearance(appearance);
   if(c&&JSON.stringify(c.settingsAppearance)!==JSON.stringify(style)){
    c.settingsAppearance=style;
    wc.send('agc-native:manager:state',{settingsAppearance:style});
   }
  }
  resize();
 };
 context.win.on('resize',resize);
 return{show:async(options={})=>{
  await closing;
  context.security.require();
  embedded=!!options.embedded;if(options.bounds)updateBounds(options.bounds,options.appearance);
  if(view&&!view.webContents.isDestroyed()){resize();view.webContents.focus();return;}
  view=new WebContentsView({webPreferences:{preload:path.join(__dirname,'settings-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false}});
  const appearance=settingsAppearance(options.appearance);
  view.setBackgroundColor(embedded ? '#00000000' : palettes[appearance.mode].background);
  const wc=view.webContents,id=wc.id;contexts.set(id,{...context,close,embedded,settingsAppearance:appearance,webContentsId:id});wc.once('destroyed',()=>{contexts.delete(id);context.music.setDuck(id,false);});
  wc.setWindowOpenHandler(()=>({action:'deny'}));wc.on('will-navigate',(event,url)=>{if(!isAllowedSettingsUrl(url))event.preventDefault();});
  context.win.contentView.addChildView(view);resize();await wc.loadFile(path.join(__dirname,'renderer/index.html'),{query:{native:'1',embedded:embedded?'1':'0',tone:appearance.mode}});wc.focus();
 },hide,updateBounds,focus:()=>{if(view&&!view.webContents.isDestroyed())view.webContents.focus();},dispose:()=>{context.win.off('resize',resize);if(view&&!view.webContents.isDestroyed())view.webContents.close();view=null;}};
}
module.exports={createSettings};
