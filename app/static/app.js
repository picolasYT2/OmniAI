'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = {token:'',adminToken:'',session:null,accountToken:'',authMode:'login',models:[],reports:[],messages:[],controller:null,busy:false,newKey:'',code:'curl',epoch:0};
const names={overview:'Vista general',playground:'Playground',models:'Modelos',keys:'Claves API',docs:'Documentación',providers:'Proveedores'};
const info={gemini:{logo:'✧',tag:'Google',text:'Creatividad, escritura y conversaciones con los modelos de tu cuenta de Gemini.'},qwen:{logo:'✳',tag:'Alibaba',text:'Modelos de Qwen para explorar ideas, resolver problemas y escribir código.'},deepseek:{logo:'≈',tag:'DeepSeek',text:'Respuestas rápidas o modo experto para tus consultas y proyectos.'}};
const create=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').hidden=true,4000);}
async function copy(text){try{await navigator.clipboard.writeText(text);toast('Copiado al portapapeles');}catch{toast('No se pudo copiar. Seleccioná el texto manualmente.');}}
async function api(path,options={}){const token=options.admin?state.adminToken:state.token;const {admin,...rest}=options;const response=await fetch(path,{...rest,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...rest.headers}});let data;try{data=await response.json();}catch{throw Error('El servidor devolvió una respuesta inválida.');}if(!response.ok)throw Error(data.error?.message||'No se pudo completar la solicitud.');return data;}
function go(view){if(!names[view])view='overview';$$('.view').forEach(el=>el.hidden=el.id!==view);$$('.nav').forEach(el=>el.classList.toggle('active',el.dataset.view===view));$('#page-label').textContent=names[view];document.body.classList.remove('menu-open');if(location.hash!=='#'+view)history.replaceState(null,'','#'+view);if(view==='keys'&&(state.adminToken||state.accountToken))loadKeys();renderCode();window.scrollTo({top:0});}
$$('[data-view]').forEach(button=>button.addEventListener('click',()=>go(button.dataset.view)));
$$('[data-go]').forEach(button=>button.addEventListener('click',()=>go(button.dataset.go)));
$('#menu').addEventListener('click',()=>document.body.classList.toggle('menu-open'));
window.addEventListener('hashchange',()=>go(location.hash.slice(1)));
function resetChat(){state.messages=[];$('#messages').replaceChildren();const box=create('div','chat-empty');box.append(create('span','empty-symbol','✳'),create('h3','','¿Qué vamos a construir?'),create('p','',state.token?'Elegí un modelo y enviá tu primer mensaje.':'Conectá tu clave y elegí un modelo para comenzar.'));$('#messages').append(box);}
function disconnect(){state.epoch++;state.controller?.abort();busy(false);const accountToken=state.accountToken;state.accountToken='';state.token='';state.adminToken='';state.session=null;if(accountToken)fetch('/api/accounts/session',{method:'DELETE',headers:{Authorization:'Bearer '+accountToken}}).catch(()=>{});state.models=[];state.reports=[];state.newKey='';$('#new-key-value').textContent='';$('#new-key').hidden=true;$('#keys-content').hidden=true;$('#keys-gate').hidden=false;$('#connect span').textContent='Ingresar';$('#stat-requests').textContent='—';$('#stat-success').textContent='—';renderProviders();renderModels();resetChat();toast('Consola desconectada');}
function authMode(mode) {
  state.authMode=mode;
  $('#auth-error').textContent='';
  $('#auth-form').hidden=mode!=='key';$('#account-form').hidden=mode==='key';
  $('#account-password').value='';
  $('#account-password').autocomplete=mode==='register'?'new-password':'current-password';
  $('#auth-heading').textContent=mode==='register'?'Creá tu cuenta gratis':mode==='key'?'Conectá tu clave':'Ingresá a OmniAI';
  $('#auth-description').textContent=mode==='register'?'Incluye 5 solicitudes por minuto, 50 por día y hasta 5 claves activas.':mode==='key'?'Usá una clave de proyecto o la clave de administración.':'Entrá a tu espacio para chatear y gestionar tus claves.';
  $('#account-submit').textContent=mode==='register'?'Crear cuenta →':'Ingresar →';
  $$('[data-auth-mode]').forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.authMode===mode)));
}
function openAuth(mode='login') {
  authMode(mode);
  if(!$('#auth-dialog').open)$('#auth-dialog').showModal();
  $(mode==='key'?'#auth-key':'#account-name').focus();
}
async function connect(token) {
  const response=await fetch('/api/session',{headers:{Authorization:'Bearer '+token}});
  const session=await response.json();
  if(!response.ok)throw Error(session.error?.message||'No se pudo conectar.');
  state.epoch++;
  state.token=token;state.session=session;
  state.adminToken=session.is_admin?token:'';
  state.accountToken=session.account_session?token:'';
  $('#auth-key').value='';$('#account-password').value='';$('#auth-dialog').close();
  $('#connect span').textContent=session.is_admin?'Admin · Salir':session.name+' · Salir';
  $('#keys-content').hidden=!(session.is_admin||session.account_session);
  $('#keys-gate').hidden=!$('#keys-content').hidden;
  for(const [id,limit,fallback] of [['#key-rpm',session.rpm,20],['#key-daily',session.daily,500]]) {
    const input=$(id);input.max=session.account_session?limit:(id==='#key-rpm'?120:100000);
    input.value=session.account_session?limit:fallback;
  }
  toast('Consola conectada');
  await Promise.all([refreshModels(),loadUsage()]);
  if(session.is_admin||session.account_session)loadKeys();
}
$('#connect').addEventListener('click',()=>state.token?disconnect():openAuth());
$('#close-dialog').addEventListener('click',()=>$('#auth-dialog').close());
$$('[data-auth-mode]').forEach(x=>x.addEventListener('click',()=>authMode(x.dataset.authMode)));
$$('[data-account-open]').forEach(x=>x.addEventListener('click',()=>state.accountToken?go('keys'):state.token?toast('Salí de tu sesión actual para crear una cuenta.'):openAuth(x.dataset.accountOpen)));
$('#auth-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=$('#auth-submit');button.disabled=true;
  try{await connect($('#auth-key').value.trim());}catch(error){$('#auth-error').textContent=error.message;}
  finally{button.disabled=false;}
});
$('#account-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=$('#account-submit');button.disabled=true;
  try{
    const data=await api('/api/accounts/'+(state.authMode==='register'?'register':'login'),{method:'POST',body:JSON.stringify({username:$('#account-name').value.trim(),password:$('#account-password').value})});
    await connect(data.token);
  }catch(error){$('#auth-error').textContent=error.message;}
  finally{button.disabled=false;}
});
authMode('login');
Object.assign(info, {
  chatgpt:{logo:'◎',tag:'ChatGPT',text:'Proxy comunitario'},
  nvidia:{logo:'◈',tag:'Kilo Gateway',text:'Nemotron Lightning'},
  claude:{logo:'✦',tag:'OpenAPIs',text:'Claude Haiku 4.5'},
  omni:{logo:'↻',tag:'OmniAI Hub',text:'Selección automática'}
});
async function probeProvider(model, button, description) {
  if (!state.token) { openAuth(); return; }
  button.disabled=true;
  const epoch=state.epoch;
  description.textContent='Probando una consulta…';
  try {
    await api('/v1/chat/completions',{method:'POST',body:JSON.stringify({model,messages:[{role:'user',content:'Respondé solo OK.'}]})});
    await refreshModels();
  } catch (error) {
    if(epoch===state.epoch){description.textContent=error.message;await refreshModels();}
  } finally {button.disabled=false;}
}
function renderProviders(){const initial=[{id:'gemini',name:'Gemini',source:'HanaokaYuzu/Gemini-API'},{id:'qwen',name:'Qwen',source:'YuJunZhiXue/qwen2API'},{id:'deepseek',name:'DeepSeek',source:'sums001/Deepseek-API'}];for(const selector of ['#overview-providers','#providers-detail']){const container=$(selector);container.replaceChildren();for(const p of state.reports.length?state.reports:initial){const card=create('article','provider-card');const title=create('div','provider-title');const text=create('div');text.append(create('h3','',p.name),create('small','',(info[p.id]||info.omni).tag));title.append(create('span','provider-logo '+p.id,(info[p.id]||info.omni).logo),text);const detail=create('p','',selector==='#providers-detail'?(p.detail||'Conectá tu consola para consultar esta integración.'):(info[p.id]||info.omni).text);card.append(title,detail);const bottom=create('div','provider-bottom');let label=!state.token?'Sin consultar':p.state==='reachable'?'Conexión consultada':p.state==='configured'?'Sesión configurada':['error','unavailable'].includes(p.state)?'No disponible':p.state==='unknown'?'Sin probar':'Sin configurar';const status=create('span','status '+(p.state||''));const dot=create('i','dot'+(['configured','reachable'].includes(p.state)?'':' neutral'));status.append(dot,document.createTextNode(label));const button=create('button','icon-button','↗');button.setAttribute('aria-label','Ver configuración de '+p.name);button.addEventListener('click',()=>{go('providers');$$('details').forEach((detail,index)=>detail.open=index===initial.findIndex(x=>x.id===p.id));});bottom.append(status,button);if(selector==='#providers-detail'&&p.model_id){const probe=create('button','button secondary','Volver a probar');probe.addEventListener('click',()=>probeProvider(p.model_id,probe,detail));bottom.append(probe);}card.append(bottom);container.append(card);}}}
async function refreshModels(){if(!state.token){toast('Conectá tu consola para consultar los modelos');return;}const epoch=state.epoch;$$('#refresh-models,#reload-models,#check-providers').forEach(x=>x.disabled=true);try{const data=await api('/v1/models');if(epoch!==state.epoch)return;state.models=data.data;state.reports=data.providers;renderProviders();renderModels();if(!data.data.length)toast('Todavía no hay modelos disponibles. Revisá Proveedores.');}catch(error){if(epoch===state.epoch)toast(error.message);}finally{$$('#refresh-models,#reload-models,#check-providers').forEach(x=>x.disabled=false);}}
function renderModels(){const selected=$('#model-select').value;$('#model-select').replaceChildren();if(!state.models.length){const option=create('option','',state.token?'No hay modelos: configurá un proveedor':'Conectá tu consola');option.value='';$('#model-select').append(option);}else{for(const model of state.models){const option=create('option','',model.name+' · '+model.owned_by);option.value=model.id;$('#model-select').append(option);}if(state.models.some(x=>x.id===selected))$('#model-select').value=selected;}$('#stat-models').textContent=state.token?String(state.models.length):'—';const search=$('#model-search').value.toLowerCase();const provider=$('#provider-filter').value;const filtered=state.models.filter(x=>(!provider||x.owned_by===provider)&&(x.id+' '+x.name).toLowerCase().includes(search));const grid=$('#model-grid');grid.replaceChildren();for(const model of filtered){const card=create('article','provider-card model-card');const title=create('div','provider-title');const pid=model.owned_by;title.append(create('span','provider-logo '+pid,info[pid]?.logo||'◈'),create('h3','',model.name));card.append(title,create('p','model-id',model.id));const button=create('button','button secondary','Probar en Playground ↗');button.addEventListener('click',()=>{if(state.busy)return toast('Detené la respuesta antes de cambiar de modelo');if($('#model-select').value!==model.id)resetChat();$('#model-select').value=model.id;go('playground');$('#prompt').focus();renderCode();});card.append(button);grid.append(card);}if(!filtered.length)grid.append(create('div','empty-state',state.token?'No hay modelos para mostrar. Configurá tus proveedores o ajustá la búsqueda.':'Conectá tu consola para consultar los modelos disponibles.'));renderCode();}
$('#model-search').addEventListener('input',renderModels);$('#provider-filter').addEventListener('change',renderModels);
for(const id of ['#refresh-models','#reload-models','#check-providers'])$(id).addEventListener('click',refreshModels);
$('#model-select').addEventListener('change',()=>{resetChat();renderCode();});$('#system-prompt').addEventListener('change',()=>{if(state.messages.length){resetChat();toast('Instrucciones actualizadas. Se inició una conversación nueva.');}});
async function loadUsage(){if(!state.token)return;const epoch=state.epoch;try{const stats=await api('/api/usage');if(epoch!==state.epoch)return;$('#stat-requests').textContent=Number(stats.requests).toLocaleString('es-AR');$('#stat-success').textContent=stats.requests?Math.round(stats.successful/stats.requests*100)+'%':'—';}catch(error){if(epoch===state.epoch)toast(error.message);}}
const keysPath=()=>state.adminToken?'/api/admin/keys':'/api/account/keys';
const keyAccess=()=>({admin:!!state.adminToken,headers:state.accountToken?{Authorization:'Bearer '+state.accountToken}:{}});
async function loadKeys(){const epoch=state.epoch;try{const data=await api(keysPath(),keyAccess());if(epoch!==state.epoch)return;const list=$('#key-list');list.replaceChildren();for(const key of data.data){const row=create('tr');const name=create('td','',key.name);const prefix=create('td');prefix.append(create('code','',key.prefix+'…'));const limits=create('td','',key.rpm+'/min · '+key.daily+'/día');const status=create('td','',key.active?'Activa':'Revocada');const action=create('td');if(key.active){const revoke=create('button','','Revocar');revoke.addEventListener('click',async()=>{revoke.disabled=true;try{await api(keysPath()+'/'+encodeURIComponent(key.id),{method:'DELETE',...keyAccess()});await loadKeys();toast('Clave revocada');}catch(error){toast(error.message);revoke.disabled=false;}});action.append(revoke);}row.append(name,prefix,limits,status,action);list.append(row);}if(!data.data.length){const row=create('tr');const td=create('td','','Todavía no creaste claves para tus proyectos.');td.colSpan=5;row.append(td);list.append(row);}}catch(error){if(epoch===state.epoch)toast(error.message);}}
$('#key-form').addEventListener('submit',async event=>{event.preventDefault();const button=$('#key-form button');button.disabled=true;const epoch=state.epoch;try{const data=await api(keysPath(),{method:'POST',...keyAccess(),body:JSON.stringify({name:$('#key-name').value.trim(),rpm:Number($('#key-rpm').value),daily:Number($('#key-daily').value)})});if(epoch!==state.epoch)return;state.newKey=data.key;$('#new-key-value').textContent=data.key;$('#new-key').hidden=false;$('#key-name').value='';await loadKeys();toast('Clave creada. Copiala antes de salir.');}catch(error){if(epoch===state.epoch)toast(error.message);}finally{button.disabled=false;}});
$('#copy-key').addEventListener('click',()=>copy(state.newKey));$('#use-key').addEventListener('click',()=>{if(state.busy)return toast('Detené la respuesta antes de cambiar de clave');state.token=state.newKey;resetChat();go('playground');toast('Playground listo con la clave del proyecto');});
$('#copy-url').addEventListener('click',()=>copy(location.origin+'/v1/chat/completions'));
function renderCode(){const base=location.origin+'/v1';$('#base-url').textContent=base;const model=$('#model-select').value||state.models[0]?.id||'proveedor/modelo';const examples={curl:`curl "${base}/chat/completions" \\\n  -H "Authorization: Bearer TU_CLAVE" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({model,messages:[{role:'user',content:'Hola, ¿qué podés hacer?'}]},null,2)}'`,javascript:`import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${base}",\n  apiKey: process.env.OMNI_API_KEY\n});\n\nconst response = await client.chat.completions.create({\n  model: "${model}",\n  messages: [{\n    role: "user",\n    content: "Hola, ¿qué podés hacer?"\n  }]\n});\n\nconsole.log(response.choices[0].message.content);`,python:`import os\nfrom openai import OpenAI\n\nclient = OpenAI(\n    base_url="${base}",\n    api_key=os.environ["OMNI_API_KEY"],\n)\n\nresponse = client.chat.completions.create(\n    model="${model}",\n    messages=[{\n        "role": "user",\n        "content": "Hola, ¿qué podés hacer?"\n    }],\n)\n\nprint(response.choices[0].message.content)`};$('#example-code').textContent=examples[state.code];}
$$('[data-code]').forEach(button=>button.addEventListener('click',()=>{state.code=button.dataset.code;$$('[data-code]').forEach(x=>x.classList.toggle('active',x===button));renderCode();}));$('#copy-code').addEventListener('click',()=>copy($('#example-code').textContent));
function message(role,text){const item=create('article','message '+role);const head=create('div','message-head',role==='user'?'VOS':role==='error'?'NO SE PUDO COMPLETAR':'OMNIAI');const body=create('div','message-body',text);item.append(head,body);$('#messages').append(item);$('#messages').scrollTop=$('#messages').scrollHeight;return body;}
function busy(value){state.busy=value;$('#send').disabled=value;$('#stop').hidden=!value;$('#clear-chat').disabled=value;$('#model-select').disabled=value;$('#system-prompt').disabled=value;$('#chat-state').textContent=value?'Generando respuesta…':'Listo para empezar';}
async function send(event){event.preventDefault();if(state.busy)return;if(!state.token){openAuth();return;}const model=$('#model-select').value;if(!model){toast('Configurá un proveedor y elegí un modelo');return;}const prompt=$('#prompt').value.trim();if(!prompt)return;const epoch=state.epoch;$('#messages .chat-empty')?.remove();message('user',prompt);$('#prompt').value='';busy(true);const output=message('assistant','Esperando respuesta…');let answer='';let completed=false;state.controller=new AbortController();const snapshot=state.messages.slice();const system=$('#system-prompt').value.trim();const requestMessages=[...(system?[{role:'system',content:system}]:[]),...snapshot,{role:'user',content:prompt}];let reader;try{const response=await fetch('/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+state.token},body:JSON.stringify({model,messages:requestMessages,stream:true}),signal:state.controller.signal});if(!response.ok){const data=await response.json();throw Error(data.error?.message||'La solicitud fue rechazada');}if(!response.headers.get('content-type')?.includes('text/event-stream'))throw Error('El servidor no devolvió un stream válido');reader=response.body.getReader();const decoder=new TextDecoder();let buffer='';let sawDone=false;let finished=false;while(true){const {value,done}=await reader.read();if(done)break;if(epoch!==state.epoch)throw new DOMException('Sesión cerrada','AbortError');buffer+=decoder.decode(value,{stream:true}).replace(/\r\n/g,'\n');let index;while((index=buffer.indexOf('\n\n'))!==-1){const frame=buffer.slice(0,index);buffer=buffer.slice(index+2);for(const line of frame.split('\n')){if(!line.startsWith('data:'))continue;const data=line.slice(5).trim();if(data==='[DONE]'){sawDone=true;continue;}const parsed=JSON.parse(data);if(parsed.error)throw Error(parsed.error.message||'El proveedor interrumpió la respuesta');if(parsed.model&&parsed.provider){const resolved=state.models.find(x=>x.id===parsed.model);$('#chat-state').textContent='Respondió: '+(resolved?.name||parsed.model);output.closest('.message').querySelector('.message-head').textContent=resolved?.name||parsed.model;}for(const choice of parsed.choices||[]){if(choice.delta?.content){answer+=choice.delta.content;output.textContent=answer;$('#messages').scrollTop=$('#messages').scrollHeight;}if(choice.finish_reason)finished=true;}}}}if(!sawDone||!finished||!answer)throw Error('La conexión terminó antes de completar la respuesta. Podés reintentar.');completed=true;state.messages=[...snapshot,{role:'user',content:prompt},{role:'assistant',content:answer}];}catch(error){if(epoch!==state.epoch)return;const text=error.name==='AbortError'?'Generación detenida.':error.message;if(!answer)output.textContent=text;else message('error',text);output.closest('.message').classList.toggle('error',!answer);if(!completed&&!$('#prompt').value)$('#prompt').value=prompt;}finally{try{await reader?.cancel();}catch{}if(epoch===state.epoch){busy(false);state.controller=null;loadUsage();}}}
$('#chat-form').addEventListener('submit',send);$('#prompt').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('#chat-form').requestSubmit();}});$('#stop').addEventListener('click',()=>state.controller?.abort());$('#clear-chat').addEventListener('click',resetChat);$$('[data-prompt]').forEach(button=>button.addEventListener('click',()=>{$('#prompt').value=button.dataset.prompt;$('#prompt').focus();}));
renderProviders();renderModels();go(location.hash.slice(1)||'overview');

$('#image-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.token) { openAuth(); return; }
  const button=$('#image-submit'), status=$('#image-status'), output=$('#image-result');
  if(button.disabled)return;
  button.disabled=true;
  const epoch=state.epoch, token=state.token;
  const signal=AbortSignal.timeout(15*60*1000);
  if(output.dataset.url)URL.revokeObjectURL(output.dataset.url);
  output.replaceChildren();
  status.textContent='Enviando a AI Horde…';
  try {
    const job=await api('/api/images',{method:'POST',body:JSON.stringify({prompt:$('#image-prompt').value.trim()}),signal});
    while(epoch===state.epoch&&!signal.aborted) {
      const data=await api('/api/images/'+job.id,{signal});
      if(epoch!==state.epoch)return;
      if(data.error)throw Error(data.error);
      if(data.done&&data.image_url) {
        const response=await fetch(data.image_url,{headers:{Authorization:'Bearer '+token},signal});
        if(!response.ok)throw Error('No se pudo descargar la imagen.');
        const blob=await response.blob();
        if(epoch!==state.epoch)return;
        const url=URL.createObjectURL(blob);
        const img=create('img');img.src=url;img.alt='Imagen generada por AI Horde';
        const link=create('a','button secondary','Descargar imagen');
        link.href=url;link.download='omni-imagen.'+({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[blob.type]||'img');
        output.dataset.url=url;output.append(img,link);status.textContent='Imagen lista.';
        return;
      }
      status.textContent=data.processing?'Generando imagen…':
        'En cola'+(Number.isFinite(data.queue_position)?' · posición '+data.queue_position:'')+
        (data.wait_time>0?' · espera estimada '+data.wait_time+' s':'')+
        (data.is_possible===false?' · sin trabajadores compatibles por ahora':'');
      await new Promise(resolve=>setTimeout(resolve,5000));
    }
    if(epoch===state.epoch)status.textContent='Venció el tiempo de espera.';
  } catch(error) { if(epoch===state.epoch)status.textContent=error.message; }
  finally{button.disabled=false;}
});

if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const reveal=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){entry.target.classList.add('revealed');reveal.unobserve(entry.target);}
  },{threshold:0.08});
  $$('.reveal,.stats,.section-heading,.bottom-grid').forEach(node=>reveal.observe(node));
}
