'use strict';
const START=new URL('./',self.registration.scope);
const MASTER=new URL('../',START);
const APP_CACHE='cg-separate-start-full-v1';
const START_CACHE='cg-separate-start-shell-v1';
const APP_KEY=START.href;
let download=null,updateDownload=null;
const ports=new Set();
function announce(data){for(const port of ports){try{port.postMessage(data);}catch(_){ports.delete(port);}}}
function html(response){return response&&response.ok&&(response.headers.get('content-type')||'').toLowerCase().includes('text/html');}
function cleanHeaders(response){const headers=new Headers(response.headers);for(const name of ['content-encoding','content-length','transfer-encoding'])headers.delete(name);return headers;}
function safe(response){return new Response(response.body,{status:response.status,statusText:response.statusText,headers:cleanHeaders(response)});}
async function stored(){const cache=await caches.open(APP_CACHE);const response=await cache.match(APP_KEY);return html(response)&&response.headers.get('X-CG-App-Build')?response:null;}
async function metadata(){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
 try{
  const url=new URL('version.json',MASTER);url.searchParams.set('cg_version_check',String(Date.now()));
  const response=await fetch(url,{cache:'no-store',signal:controller.signal});if(!response.ok)throw Error('The app version could not be checked. Please retry.');
  const data=await response.json();
  if(typeof data.build!=='string'||!data.build||!Number.isSafeInteger(Number(data.downloadBytes))||Number(data.downloadBytes)<1000)throw Error('The site supplied invalid app version information.');
  return{build:data.build,downloadBytes:Number(data.downloadBytes)};
 }finally{clearTimeout(timer);}
}
async function saveOriginal(response,expectedBuild='',expectedBytes=0,progress=()=>{}){
 if(!html(response)||!response.body)throw Error('The full app could not be downloaded.');
 const reader=response.body.getReader(),prefix=new Uint8Array(12000),buffered=[];let prefixLength=0,received=0,match;
 try{
  while(!match&&prefixLength<prefix.length){
   const part=await reader.read();if(part.done)break;buffered.push(part.value);received+=part.value.byteLength;
   const take=Math.min(prefix.length-prefixLength,part.value.byteLength);prefix.set(part.value.subarray(0,take),prefixLength);prefixLength+=take;
   match=new TextDecoder().decode(prefix.subarray(0,prefixLength)).match(/<meta\s+content=["']([^"']+)["']\s+name=["']cg-build-id["']/i);
  }
  if(!match||(expectedBuild&&match[1]!==expectedBuild))throw Error('The full app changed or could not be verified. Please retry.');
  const build=match[1],headers=cleanHeaders(response);headers.set('X-CG-App-Build',build);if(expectedBytes)headers.set('X-CG-App-Bytes',String(expectedBytes));
  let last=0;
  const stream=new ReadableStream({
   async pull(controller){
    try{
     if(buffered.length){controller.enqueue(buffered.shift());progress(received,expectedBytes);return;}
     const part=await reader.read();
     if(part.done){if(received<1000||(expectedBytes&&received!==expectedBytes))throw Error('The download was incomplete. Please retry.');controller.close();return;}
     received+=part.value.byteLength;controller.enqueue(part.value);
     if(Date.now()-last>120){last=Date.now();progress(received,expectedBytes);}
    }catch(error){controller.error(error);}
   },cancel(reason){return reader.cancel(reason);}
  });
  const cache=await caches.open(APP_CACHE);
  await cache.put(APP_KEY,new Response(stream,{status:200,headers}));
  return{build,bytes:received};
 }catch(error){try{await reader.cancel();}catch(_){}throw error;}
}
async function downloadFull(){
 const info=await metadata();announce({type:'metadata',...info});
 const existing=await stored();
 if(existing?.headers.get('X-CG-App-Build')===info.build){announce({type:'ready',...info});return;}
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),180000);
 try{
  const url=new URL(MASTER);url.searchParams.set('cg_build',info.build);url.searchParams.set('cg_cb',String(Date.now()));
  const response=await fetch(url,{cache:'no-store',redirect:'follow',signal:controller.signal});
  const saved=await saveOriginal(response,info.build,info.downloadBytes,(received,total)=>announce({type:'progress',received,total}));
  announce({type:'ready',build:saved.build,downloadBytes:saved.bytes});
 }finally{clearTimeout(timer);}
}
const OPEN_BRIDGE="<script>(function(){try{const u=new URL(location.href);u.searchParams.delete('cg_start_open');history.replaceState(null,'',u.href);}catch(_){}document.addEventListener('DOMContentLoaded',function(){document.getElementById('cg-boot-screen')?.click();},{once:true});})();</script>";
function openResponse(response,advance){
 if(!advance)return safe(response);
 const reader=response.body.getReader();let first=true;
 const stream=new ReadableStream({async pull(controller){
  try{
   if(first){
    first=false;const pieces=[],prefix=new Uint8Array(8192);let count=0,head,text;
    while(!head&&count<prefix.length){const part=await reader.read();if(part.done)break;pieces.push(part.value);const take=Math.min(prefix.length-count,part.value.byteLength);prefix.set(part.value.subarray(0,take),count);count+=take;text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(prefix.subarray(0,count));head=/<head\b[^>]*>/i.exec(text);}
    if(!head)throw Error('The saved app could not be opened.');
    let offset=new TextEncoder().encode(text.slice(0,head.index+head[0].length)).length,inserted=false;
    for(const piece of pieces){if(!inserted&&offset<=piece.byteLength){controller.enqueue(piece.subarray(0,offset));controller.enqueue(new TextEncoder().encode(OPEN_BRIDGE));controller.enqueue(piece.subarray(offset));inserted=true;}else{controller.enqueue(piece);if(!inserted)offset-=piece.byteLength;}}
   }else{const part=await reader.read();if(part.done)controller.close();else controller.enqueue(part.value);}
  }catch(error){controller.error(error);}
 },cancel(reason){return reader.cancel(reason);}});
 return new Response(stream,{status:200,headers:cleanHeaders(response)});
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(START_CACHE);
 for(const name of ['index.html','manifest.webmanifest']){const response=await fetch(new URL(name,START),{cache:'reload'});if(!response.ok)throw Error('Startup files are missing.');await cache.put(new URL(name,START).href,response);}
 await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('message',event=>{
 let client;try{client=new URL(event.source.url);}catch(_){return;}
 if(client.origin!==START.origin||!client.pathname.startsWith(START.pathname))return;
 const type=event.data?.type,port=event.ports?.[0];
 if(type==='CG_STARTUP_STATUS'&&port){event.waitUntil((async()=>{const cached=await stored();port.postMessage({cached:!!cached,build:cached?.headers.get('X-CG-App-Build'),redirectSafe:true});})());return;}
 if(type==='CG_START_DOWNLOAD'&&port){
  ports.add(port);
  if(!download)download=downloadFull().catch(error=>announce({type:'error',message:error?.name==='AbortError'?'The download timed out. Please retry.':error?.name==='QuotaExceededError'?'The app could not be saved. Check available device storage and retry.':error?.message||'Download failed. Please retry.'})).finally(()=>{download=null;for(const item of ports){try{item.close();}catch(_){}}ports.clear();});
  event.waitUntil(download);
 }
 if(type==='SKIP_WAITING')event.waitUntil(self.skipWaiting());
});
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==START.origin||!url.pathname.startsWith(START.pathname))return;
 const name=url.pathname.slice(START.pathname.length);
 if(name==='version.json'){const target=new URL('version.json',MASTER);target.search=url.search;event.respondWith(fetch(target,{cache:'no-store'}));return;}
 if(name==='sw.js'){event.respondWith(fetch(req,{cache:'no-store'}));return;}
 if(name==='manifest.webmanifest'){event.respondWith((async()=>{const cache=await caches.open(START_CACHE);return await cache.match(new URL(name,START).href)||fetch(req);})());return;}
 if(name===''||name.toLowerCase()==='index.html'){
  event.respondWith((async()=>{
   const forced=['cg_build','cg_cb','cg_recovered'].some(key=>url.searchParams.has(key)),requested=url.searchParams.get('cg_build')||'';
   if(forced&&req.mode==='navigate'&&updateDownload?.url===url.href){const pending=updateDownload;updateDownload=null;try{await pending.ready;}catch(_){}}
   const cached=await stored();
   if(cached&&(!forced||(req.mode==='navigate'&&requested&&cached.headers.get('X-CG-App-Build')===requested&&!url.searchParams.has('cg_recovered'))))return openResponse(cached,url.searchParams.get('cg_start_open')==='1');
   if(forced&&cached){
    try{
     const target=new URL(MASTER);target.search=url.search;target.searchParams.delete('cg_start_open');
     const response=await fetch(target,{cache:'no-store',redirect:'follow'});if(!html(response))throw Error('App update unavailable.');
     const ready=saveOriginal(response.clone(),requested);event.waitUntil(ready.catch(()=>{}));
     if(req.mode!=='navigate')updateDownload={url:url.href,ready};
     return safe(response);
    }catch(error){if(cached)return safe(cached);throw error;}
   }
   try{return await fetch(req,{cache:'no-store'});}catch(_){const cache=await caches.open(START_CACHE);return await cache.match(new URL('index.html',START).href)||new Response('Connect to the internet for the first download.',{status:503});}
  })());return;
 }
 // Preserve the full app's relative icons and other support-file requests.
 const target=new URL(name,MASTER);target.search=url.search;event.respondWith(fetch(target));
});
