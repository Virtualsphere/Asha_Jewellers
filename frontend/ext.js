// v3 website features: Reader Bridge (USB reads, Free Tag), stock-check reports, security gate, workers.
// Uses helpers from app.js: $, api, esc, g3, load, items, scans, setStatus, showTab.

// ---------- Reader Bridge (local program on this PC) ----------
const bridge={
 url(){return (localStorage.getItem('asha_bridge_url')||'http://127.0.0.1:8765').trim().replace(/\/+$/,'')},
 async call(path,method='GET',body){
  let r;
  try{r=await fetch(this.url()+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined})}
  catch{throw Error('The Reader Bridge is not running on this PC. Start reader-bridge\\run.bat (and check its address in Workers & Devices).')}
  let d={};try{d=await r.json()}catch{}
  if(!r.ok)throw Error(d.error||`Reader Bridge error ${r.status}`);
  return d;
 }
};
// USB reader status, shown on Workers & Devices.
let usbState=null;
async function checkUsbStatus(){
 const el=$('usbStatus');
 try{const s=await bridge.call('/status');usbState=s;
  const ok=s.usb.connected||s.usb.attached;
  setStatus('usbStatus',s.usb.connected?`<b>Connected</b> — ${esc(s.usb.name||'UDR-105')} is ready. Tags placed on it are read automatically.`:s.usb.attached?'<b>Connected</b> — the USB reader is plugged in and will be opened on the first read.':'<b>Not connected</b> — the Reader Bridge is running, but no UDR-105 reader is plugged in (or another program, such as the UDR-105 app, is using it).',!ok);
  return s;
 }catch{usbState=null;setStatus('usbStatus','<b>Not connected</b> — this page cannot reach the Reader Bridge. Start <code>reader-bridge\\run.bat</code> on this PC. If it is running, Chrome is blocking the website from reaching it: follow the Chrome setup steps (chrome://flags → "Insecure origins treated as secure").',true);return null}
}
async function readOneTag(){
 const r=await bridge.call('/usb/scan','POST',{ms:800});
 if(!r.epcs.length)throw Error('No tag read. Put the tag on the USB reader and try again.');
 if(r.epcs.length>1)throw Error(`More than one tag on the reader (${r.epcs.join(', ')}). Keep only one tag on it.`);
 return r.epcs[0];
}

// ---------- automatic USB reading ----------
// While a tab with a tag field is open, the reader is polled; a tag newly placed on it is put in the field.
// A tag counts as removed only after it has been missing from two reads in a row, so it is not taken twice.
const USB_TARGETS={
 add:{field:'epc',single:true,after:()=>$('code').focus()},
 sales:{field:'saleCode',single:true,enter:true},
 calculator:{field:'calcLookup',single:true,enter:true},
 freetag:{field:'ftOld',single:true,after:v=>describeOldTag(v).catch(e=>setStatus('ftStatus',esc(e.message),true))},
 audit:{field:'scanInput',single:false,enter:true,ready:()=>audit.started&&!audit.finished}
};
const usbAuto={present:new Map(),paused:0,tab:null,
 seen(epc){this.present.set(epc,0)},
 note(field,html,bad){let n=$('usbNote_'+field);if(!n){n=document.createElement('div');n.id='usbNote_'+field;n.className='hint';$(field).closest('.scanrow').after(n)}n.innerHTML=html;n.style.color=bad?'var(--red)':''}
};
const activeTab=()=>Object.keys(USB_TARGETS).find(t=>!$(t).classList.contains('hidden'));
function fillField(t,epc){
 const f=$(t.field);f.value=epc;f.dispatchEvent(new Event('input'));
 if(t.enter)f.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
 if(t.after)t.after(epc);
}
async function usbPoll(){
 const tab=activeTab();
 if(!tab||document.visibilityState!=='visible'||usbAuto.paused){setTimeout(usbPoll,600);return}
 const t=USB_TARGETS[tab];let wait=250;
 // a new tab takes the tag that is already on the reader
 if(usbAuto.tab!==tab){usbAuto.tab=tab;usbAuto.present.clear()}
 if(t.ready&&!t.ready()){usbAuto.present.clear();setTimeout(usbPoll,600);return}
 try{
  const epcs=(await bridge.call('/usb/scan','POST',{ms:500})).epcs;
  if(activeTab()===tab&&usbAuto.tab===tab&&!usbAuto.paused){
   const fresh=epcs.filter(e=>!usbAuto.present.has(e));
   for(const [e,miss] of usbAuto.present){if(epcs.includes(e))usbAuto.present.set(e,0);else if(miss>=1)usbAuto.present.delete(e);else usbAuto.present.set(e,miss+1)}
   if(t.single&&epcs.length>1){if(fresh.length)usbAuto.note(t.field,`${epcs.length} tags are on the reader. Keep only one tag on it.`,true)}
   else if(fresh.length){
    fresh.forEach(e=>usbAuto.seen(e));
    for(const e of fresh)fillField(t,e);
    usbAuto.note(t.field,`Read from the USB reader: ${esc(fresh.join(', '))}`);
   }
  }
 }catch{wait=3000} // bridge or reader not available: status is on Workers & Devices
 setTimeout(usbPoll,wait);
}
usbPoll();

// ---------- after every data load: free tags offered in Add / Edit Stock ----------
window.afterLoad=async()=>{
 try{const free=await api('/tags/free');
  $('freeTagList').innerHTML=free.map(t=>`<option value="${esc(t.new_epc)}">Free tag${t.old_item_code?' (was on '+esc(t.old_item_code)+')':''}</option>`).join('');
  $('freeTagCount').textContent=free.length;
 }catch{}
};

// ---------- RFID Stock Audit → save as report ----------
$('saveAuditReport').onclick=async()=>{
 if(!scans.size){alert('Scan some tags first.');return}
 const notes=prompt('Notes for this report (optional):','');if(notes===null)return;
 try{
  const r=await api('/audit-reports','POST',{scanned_epcs:[...scans],performed_by:'Website',notes});
  alert(`Saved as report No. ${r.id}: found ${r.found_count}, missing ${r.missing_count}, sold ${r.sold_count}, unknown ${r.unknown_count}.\nSee Reports & Backup → Stock check reports.`);
 }catch(e){alert(e.message)}
};

// ---------- Stock check reports ----------
const RESULT_PILL={FOUND:['FOUND','ok-pill'],MISSING:['MISSING','bad-pill'],SOLD:['SOLD ITEM','bad-pill'],UNKNOWN:['UNKNOWN','']};
async function loadReports(){
 const qs=new URLSearchParams();
 if($('repFrom').value)qs.set('from',$('repFrom').value);
 if($('repTo').value)qs.set('to',$('repTo').value);
 if($('repSource').value)qs.set('source',$('repSource').value);
 try{
  const r=await api('/audit-reports?'+qs);
  $('repRows').innerHTML=r.map(x=>`<tr><td>${x.id}</td><td>${esc(x.scanned_at)}</td><td>${esc(x.performed_by)}</td><td>${x.source==='MOBILE'?'Mobile app':'Website'}${x.device_id&&x.device_id!=='Website'?' · '+esc(x.device_id):''}</td><td>${x.expected_count}</td><td>${x.scanned_count}</td><td>${x.found_count}</td><td>${x.missing_count?`<b style="color:var(--red)">${x.missing_count}</b>`:0}</td><td>${x.sold_count}</td><td>${x.unknown_count}</td><td class="nowrap"><button class="secondary small" onclick="viewReport(${x.id})">View</button> <a class="btn small gold" href="/api/audit-reports/${x.id}/excel">Excel</a> <button class="danger small" onclick="deleteReport(${x.id})">Delete</button></td></tr>`).join('')||'<tr><td colspan="11">No reports yet.</td></tr>';
 }catch(e){$('repRows').innerHTML=`<tr><td colspan="11">${esc(e.message)}</td></tr>`}
}
$('repSearch').onclick=loadReports;
window.viewReport=async id=>{
 try{
  const r=await api('/audit-reports/'+id),el=$('repDetail');
  el.innerHTML=`<div class="panel" style="background:#f8fafc"><h2>Report No. ${r.id} — ${esc(r.performed_by)} · ${esc(r.scanned_at)}</h2>
<p class="hint">${r.source==='MOBILE'?'Mobile app':'Website'}${r.device_id?' · device '+esc(r.device_id):''}${r.duration_seconds!=null?' · took '+r.duration_seconds+' s':''}${r.notes?' · '+esc(r.notes):''}</p>
<div class="stats"><div class="stat"><span>Expected in stock</span><b>${r.expected_count}</b></div><div class="stat"><span>Found</span><b>${r.found_count}</b></div><div class="stat"><span>Missing</span><b style="color:${r.missing_count?'var(--red)':'inherit'}">${r.missing_count}</b></div><div class="stat"><span>Sold / unknown tags</span><b>${r.sold_count} / ${r.unknown_count}</b></div></div>
<div class="actions" style="margin-top:0;margin-bottom:10px"><a class="btn gold" href="/api/audit-reports/${r.id}/excel">Download Excel</a><button class="secondary" onclick="$('repDetail').classList.add('hidden')">Close</button></div>
<div class="tablewrap"><table><thead><tr><th>Result</th><th>RFID EPC</th><th>Item Code</th><th>Category</th><th>Purity</th><th>Weight (g)</th><th>PC</th></tr></thead><tbody>${r.items.map(i=>{const [t,c]=RESULT_PILL[i.result]||[i.result,''];return `<tr><td><span class="pill ${c}">${t}</span></td><td>${esc(i.epc)}</td><td>${esc(i.item_code||'—')}</td><td>${esc(i.category||'—')}</td><td>${esc(i.purity||'—')}</td><td>${i.weight_g==null?'—':g3(i.weight_g)}</td><td>${i.pcs??'—'}</td></tr>`}).join('')||'<tr><td colspan="7">No tags.</td></tr>'}</tbody></table></div></div>`;
  el.classList.remove('hidden');el.scrollIntoView({behavior:'smooth'});
 }catch(e){alert(e.message)}
};
window.deleteReport=async id=>{if(!confirm(`Delete report No. ${id}?`))return;try{await api('/audit-reports/'+id,'DELETE');$('repDetail').classList.add('hidden');loadReports()}catch(e){alert(e.message)}};

// ---------- Free Tag ----------
const HEX8=/^[0-9A-Fa-f]{8}$/;
async function describeOldTag(epc){
 const t=await api('/tags/inspect/'+encodeURIComponent(epc));
 if(t.state==='IN_STOCK'){setStatus('ftStatus',`This tag is on <b>${esc(t.item.item_code)}</b>, which is still <b>in stock</b>. Sell or delete that item before freeing its tag.`,true);return false}
 if(t.state==='SOLD')setStatus('ftStatus',`Tag of sold item <b>${esc(t.item.item_code)}</b> (${esc(t.item.category)}, ${g3(t.item.weight_g)} g). OK to free — generate a new EPC and write.`);
 else if(t.state==='FREE')setStatus('ftStatus','This tag was already freed and is not on an item yet. You can still write another EPC to it.');
 else setStatus('ftStatus','This EPC is not in the system (new or blank tag). OK to write.');
 return true;
}
$('ftOld').addEventListener('change',()=>{if($('ftOld').value.trim())describeOldTag($('ftOld').value.trim()).catch(e=>setStatus('ftStatus',esc(e.message),true))});
$('ftGen').onclick=async()=>{try{$('ftNew').value=(await api('/tags/next-epc')).epc}catch(e){setStatus('ftStatus',esc(e.message),true)}};
$('ftClear').onclick=()=>{['ftOld','ftNew','ftPwd','ftNotes'].forEach(id=>$(id).value='');setStatus('ftStatus','Step 1: put the sold item\'s tag on the USB reader and click Read. Step 2: Generate a new EPC. Step 3: Write.')};
$('ftWrite').onclick=async()=>{
 const oldEpc=$('ftOld').value.trim(),newEpc=$('ftNew').value.trim(),pwd=$('ftPwd').value.trim();
 if(!oldEpc){setStatus('ftStatus','Put the tag on the USB reader first.',true);return}
 if(!newEpc){setStatus('ftStatus','Generate or type the new EPC.',true);return}
 if(pwd&&!HEX8.test(pwd)){setStatus('ftStatus','Access password must be 8 hex characters (or blank).',true);return}
 const b=$('ftWrite');b.disabled=true;
 try{
  const chk=await api('/tags/check','POST',{old_epc:oldEpc,new_epc:newEpc});
  if(!confirm(`Write new EPC\n${chk.new_epc}\nto the tag that now reads\n${chk.old_epc}?`))return;
  setStatus('ftStatus','Writing… keep the tag still on the reader.');
  usbAuto.paused++;let w;
  try{w=await bridge.call('/usb/write-epc','POST',{old_epc:chk.old_epc,new_epc:chk.new_epc,access_password:pwd||undefined});usbAuto.seen(chk.new_epc)}finally{usbAuto.paused--}
  try{
   await api('/tags/rewrites','POST',{old_epc:chk.old_epc,new_epc:chk.new_epc,notes:$('ftNotes').value.trim()});
  }catch(e){
   setStatus('ftStatus',`The tag was written with <b>${esc(chk.new_epc)}</b>, but saving the record failed: ${esc(e.message)}. Note the new EPC; the tag can still be used in Add / Edit Stock.`,true);return;
  }
  setStatus('ftStatus',`Done. The tag now has EPC <b>${esc(chk.new_epc)}</b>${w.verified?' (read back and verified)':' (written, but it was not read back)'}. It is listed below as FREE and offered in Add / Edit Stock.`);
  $('ftOld').value='';$('ftNew').value='';$('ftPwd').value='';$('ftNotes').value='';
  loadRewrites();load();
 }catch(e){setStatus('ftStatus',esc(e.message),true)}finally{b.disabled=false}
};
async function loadRewrites(){
 try{
  const r=await api('/tags/rewrites');
  $('ftRows').innerHTML=r.map(t=>`<tr><td>${esc(String(t.written_at).replace('T',' ').slice(0,19))}</td><td><span class="code">${esc(t.new_epc)}</span></td><td><span class="code">${esc(t.old_epc)}</span></td><td>${esc(t.old_item_code||'—')}</td><td>${t.assigned_item_code?`<span class="pill">ASSIGNED · ${esc(t.assigned_item_code)}</span>`:'<span class="pill ok-pill">FREE</span>'}</td><td>${esc(t.notes||'')}</td></tr>`).join('')||'<tr><td colspan="6">No tags freed yet.</td></tr>';
 }catch(e){$('ftRows').innerHTML=`<tr><td colspan="6">${esc(e.message)}</td></tr>`}
}

// ---------- Security gate ----------
let gateLastId=null,gateOpen=0,audioCtx=null,soundOn=localStorage.getItem('asha_gate_sound')==='1',lastSiren=0;
function siren(){
 if(!soundOn||!audioCtx)return;
 if(audioCtx.state==='suspended')audioCtx.resume();
 const t0=audioCtx.currentTime;
 for(let i=0;i<6;i++){
  const o=audioCtx.createOscillator(),g=audioCtx.createGain();
  o.type='square';o.frequency.value=i%2?660:990;
  g.gain.setValueAtTime(0.25,t0+i*0.25);g.gain.setValueAtTime(0,t0+i*0.25+0.22);
  o.connect(g).connect(audioCtx.destination);o.start(t0+i*0.25);o.stop(t0+i*0.25+0.24);
 }
}
// The website siren stays on or off (per browser) until someone changes it.
function soundUi(){
 $('gateSound').textContent=soundOn?(audioCtx?'Alarm sound ON (click to test)':'Alarm sound ON (click anywhere once to arm)'):'Turn alarm sound on';
 $('gateSoundOff').classList.toggle('hidden',!soundOn);
 $('gateBannerMute').classList.toggle('hidden',!soundOn);
}
function enableSound(){
 audioCtx=audioCtx||new (window.AudioContext||window.webkitAudioContext)();
 audioCtx.resume();soundOn=true;localStorage.setItem('asha_gate_sound','1');soundUi();
}
function disableSound(){
 soundOn=false;localStorage.setItem('asha_gate_sound','0');
 if(audioCtx)audioCtx.suspend(); // also cuts a siren that is playing now
 soundUi();
}
$('gateSound').onclick=()=>{if(soundOn&&audioCtx){siren();return}enableSound();siren()};
$('gateSoundOff').onclick=$('gateBannerMute').onclick=disableSound;
// Browsers only allow sound after a click on the page: re-arm it on the first click.
document.addEventListener('click',()=>{if(soundOn&&!audioCtx)enableSound()},{once:true});
soundUi();

async function pollGate(){
 try{
  const r=await api(`/gate/events?${gateLastId==null?'limit=1':'after_id='+gateLastId+'&limit=100'}`);
  const fresh=gateLastId==null?[]:r.events;
  if(r.events.length)gateLastId=Math.max(gateLastId||0,...r.events.map(e=>e.id));
  else if(gateLastId==null)gateLastId=0;
  gateOpen=r.open_alerts;
  const newAlerts=fresh.filter(e=>e.result==='ALERT');
  if(gateOpen>0){
   const text=newAlerts.length?newAlerts.map(e=>`${esc(e.item_code||e.epc)} (${esc(e.category||'')}, ${e.weight_g==null?'':g3(e.weight_g)+' g'}) at ${esc(e.reader_name||'door')}`).join(' · '):`${gateOpen} unacknowledged alert(s)`;
   if(newAlerts.length||!$('gateBannerText').textContent)$('gateBannerText').innerHTML=text;
   $('gateBanner').classList.remove('hidden');
   if(newAlerts.length||Date.now()-lastSiren>4000){siren();lastSiren=Date.now()}
  }else{$('gateBanner').classList.add('hidden');$('gateBannerText').textContent=''}
  if(fresh.length&&!$('gate').classList.contains('hidden'))refreshGateEvents();
 }catch{}
}
setInterval(pollGate,2000);pollGate();
async function ackAll(){try{await api('/gate/events/ack-all','POST',{by:'Website'});gateOpen=0;$('gateBanner').classList.add('hidden');refreshGateEvents()}catch(e){alert(e.message)}}
$('gateBannerAck').onclick=ackAll;$('gateAckAll').onclick=ackAll;
$('gateBannerView').onclick=()=>showTab('gate');
window.ackGate=async id=>{try{await api(`/gate/events/${id}/ack`,'POST',{by:'Website'});refreshGateEvents();pollGate()}catch(e){alert(e.message)}};
const GATE_PILL={ALERT:['ALERT — NOT SOLD','bad-pill'],SOLD:['SOLD — TAG NOT REMOVED',''],UNKNOWN:['UNKNOWN TAG','']};
async function refreshGateEvents(){
 try{
  const f=$('gateFilter').value,r=await api('/gate/events?limit=200'+(f?'&result='+f:''));
  setStatus('gateState',r.open_alerts?`<b>${r.open_alerts} alert(s) waiting to be acknowledged.</b>`:'No open alerts.',r.open_alerts>0);
  $('gateRows').innerHTML=r.events.map(e=>{const [t,c]=GATE_PILL[e.result];return `<tr class="${e.result==='ALERT'&&!e.acknowledged_at?'alert':''}"><td>${esc(e.created_at)}</td><td>${esc(e.reader_name||'—')}</td><td><span class="pill ${c}">${t}</span></td><td>${esc(e.epc)}</td><td>${esc(e.item_code||'—')}${e.category?' · '+esc(e.category):''}</td><td>${e.weight_g==null?'—':g3(e.weight_g)}</td><td>${e.acknowledged_at?esc(e.acknowledged_at)+' · '+esc(e.acknowledged_by||''):'—'}</td><td>${e.result==='ALERT'&&!e.acknowledged_at?`<button class="small" onclick="ackGate(${e.id})">Acknowledge</button>`:''}</td></tr>`}).join('')||'<tr><td colspan="8">No door events yet.</td></tr>';
 }catch(e){setStatus('gateState',esc(e.message),true)}
}
// Unknown tags: hidden (and not logged) unless the admin ticks "Show unknown tags".
function showUnknownUi(on){
 $('gateShowUnknown').checked=on;
 const opt=$('gateFilter').querySelector('option[value="UNKNOWN"]');opt.hidden=!on;
 if(!on&&$('gateFilter').value==='UNKNOWN')$('gateFilter').value='';
}
async function loadGateSettings(){try{showUnknownUi((await api('/gate/settings')).show_unknown)}catch{}}
$('gateShowUnknown').onchange=async()=>{
 const on=$('gateShowUnknown').checked;
 try{showUnknownUi((await api('/gate/settings','PUT',{show_unknown:on})).show_unknown);refreshGateEvents()}
 catch(e){alert(e.message);showUnknownUi(!on)}
};
$('gateFilter').onchange=refreshGateEvents;$('gateRefresh').onclick=()=>{refreshGateEvents();loadGateReaders()};
$('gateFrom').value=today();$('gateTo').value=today();
$('gateExcel').onclick=()=>{location.href=`/api/gate/events/excel?from=${$('gateFrom').value}&to=${$('gateTo').value}`};

let sysInfo=null;
async function getSysInfo(){if(!sysInfo)sysInfo=await api('/system/info');return sysInfo}
// ----- doors (one per door reader; the door reader POSTs its tags to the door's upload address) -----
const gateUploadUrl=g=>`${location.origin}/api/gate/${g.reader_key}/upload`;
async function loadGateReaders(){
 try{
  const list=await api('/gate/readers');
  window._gates=list;
  $('grList').innerHTML=list.map(g=>{const u=g.last_upload;return `<div class="panel" style="background:#f8fafc;margin-bottom:10px">
<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><b>${esc(g.name)}</b> ${g.active?'<span class="pill ok-pill">ON</span>':'<span class="pill bad-pill">OFF</span>'} <span class="hint">· repeat cooldown ${g.cooldown_seconds} s · last data from reader ${esc(g.last_seen_at||'never')}</span></div>
<div class="actions" style="margin:0"><button class="secondary small" onclick="simulateGate(${g.id})">Simulate tag</button><button class="secondary small" onclick="toggleGate(${g.id})">${g.active?'Switch off':'Switch on'}</button><button class="secondary small" onclick="newGateKey(${g.id})">New address</button><button class="danger small" onclick="deleteGate(${g.id})">Delete</button></div></div>
<div style="margin-top:8px"><label>HTTP upload address — enter this in the door reader</label><div style="display:flex;gap:8px;flex-wrap:wrap"><span class="code" style="word-break:break-all">${esc(gateUploadUrl(g))}</span><button class="secondary small" onclick="copyGateUrl(${g.id})">Copy</button></div></div>
${u?`<details style="margin-top:8px"><summary class="hint">Last upload received ${esc(u.at)} · ${u.epcs} tag(s) found${u.epcs?'':' — check the reader\'s JSON format'}</summary><pre class="code" style="white-space:pre-wrap;max-height:160px;overflow:auto">${esc(u.content_type)}\n${esc(u.raw)}</pre></details>`:'<p class="hint" style="margin:8px 0 0">Nothing received from this reader since the server started.</p>'}
</div>`}).join('')||'<p class="hint">No doors yet. Add one above (e.g. "Main door") to get the address for the reader.</p>';
 }catch(e){$('grList').innerHTML=`<p class="hint">${esc(e.message)}</p>`}
}
window.copyGateUrl=async id=>{
 const g=(window._gates||[]).find(x=>x.id===id);if(!g)return;const url=gateUploadUrl(g);
 try{await navigator.clipboard.writeText(url);alert('Copied:\n'+url)}catch{prompt('Copy this address:',url)}
};
window.newGateKey=async id=>{
 if(!confirm('Make a new upload address for this door? The old address stops working, so you must enter the new one in the door reader.'))return;
 try{await api(`/gate/readers/${id}/new-key`,'POST');loadGateReaders()}catch(e){alert(e.message)}
};
$('grAdd').onclick=async()=>{
 try{await api('/gate/readers','POST',{name:$('grName').value,cooldown_seconds:$('grCooldown').value});$('grName').value='';loadGateReaders()}catch(e){alert(e.message)}
};
window.simulateGate=async id=>{
 const g=(window._gates||[]).find(x=>x.id===id);if(!g)return;
 const epc=prompt('EPC to send as if the door reader saw it (try an IN STOCK item to hear the alarm):','');
 if(!epc)return;
 try{const r=await fetch(`/api/gate/${g.reader_key}/upload`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({epcs:[epc]})}).then(x=>x.json());
  alert(r.error||`Result: ${r.results.map(x=>x.result+(x.repeat?' (repeat, within cooldown)':'')+(x.logged===false?' (not logged — Show unknown tags is off)':'')).join(', ')}${r.alarm?' — ALARM':''}`);pollGate();refreshGateEvents();loadGateReaders();
 }catch(e){alert(e.message)}
};
window.toggleGate=async id=>{
 const g=(window._gates||[]).find(x=>x.id===id);if(!g)return;
 try{await api('/gate/readers/'+id,'PUT',{name:g.name,cooldown_seconds:g.cooldown_seconds,active:!g.active});loadGateReaders()}catch(e){alert(e.message)}
};
window.deleteGate=async id=>{if(!confirm('Delete this door? Its past events stay in the history.'))return;try{await api('/gate/readers/'+id,'DELETE');loadGateReaders()}catch(e){alert(e.message)}};


// ---------- Workers & Devices ----------
async function loadUsers(){
 try{
  const r=await api('/users');
  $('uRows').innerHTML=r.map(u=>`<tr><td>${esc(u.username)}</td><td>${esc(u.full_name)}</td><td>${u.role==='ADMIN'?'Admin':'Worker'}</td><td>${u.active?'<span class="pill ok-pill">Active</span>':'<span class="pill bad-pill">Disabled</span>'}</td><td class="nowrap"><button class="secondary small" onclick="resetPwd(${u.id})">Reset password</button> <button class="secondary small" onclick="setUserActive(${u.id},${u.active?0:1})">${u.active?'Disable':'Enable'}</button> <button class="danger small" onclick="deleteUser(${u.id})">Delete</button></td></tr>`).join('')||'<tr><td colspan="5">No workers yet.</td></tr>';
  window._users=r;
 }catch(e){$('uRows').innerHTML=`<tr><td colspan="5">${esc(e.message)}</td></tr>`}
}
$('uAdd').onclick=async()=>{
 try{await api('/users','POST',{username:$('uName').value,full_name:$('uFull').value,password:$('uPass').value,role:$('uRole').value});
  ['uName','uFull','uPass'].forEach(id=>$(id).value='');$('uMsg').textContent='Worker added.';loadUsers();
 }catch(e){$('uMsg').textContent=e.message}
};
const userById=id=>(window._users||[]).find(u=>u.id===id);
window.resetPwd=async id=>{const u=userById(id);const p=prompt(`New password for ${u.username} (min 6 characters). They will be signed out of the app.`);if(!p)return;try{await api('/users/'+id,'PUT',{full_name:u.full_name,role:u.role,active:u.active,password:p});alert('Password changed.')}catch(e){alert(e.message)}};
window.setUserActive=async(id,active)=>{const u=userById(id);try{await api('/users/'+id,'PUT',{full_name:u.full_name,role:u.role,active:!!active});loadUsers()}catch(e){alert(e.message)}};
window.deleteUser=async id=>{const u=userById(id);if(!confirm(`Delete ${u.username}? Their reports are kept.`))return;try{await api('/users/'+id,'DELETE');loadUsers()}catch(e){alert(e.message)}};
async function loadMobileInfo(){
 try{const info=await getSysInfo(),hosts=info.lan_ips.length?info.lan_ips:[location.hostname];
  $('mobileInfo').innerHTML=`Server address for the mobile app (phone on the shop Wi-Fi):<br>${hosts.map(h=>`<span class="code">http://${esc(h)}:${info.port}/api/mobile</span>`).join(' ')}<br>The app signs in with a worker account above (POST /login), looks products up by EPC (GET /items/&lt;epc&gt;) and sends stock checks (POST /reports). Full reference: <span class="code">docs/MOBILE_API.md</span>. Allow port ${info.port} in the Windows firewall for phones to reach this PC.`;
 }catch(e){$('mobileInfo').textContent=e.message}
}
$('bridgeUrl').value=bridge.url();
async function showBridgeInfo(){
 const s=await checkUsbStatus();$('bridgeInfo').textContent=s?JSON.stringify(s,null,2):'Reader Bridge not reachable.';
}
$('bridgeSave').onclick=()=>{localStorage.setItem('asha_bridge_url',$('bridgeUrl').value.trim()||'http://127.0.0.1:8765');showBridgeInfo()};
$('bridgeTest').onclick=async()=>{usbAuto.paused++;try{$('bridgeInfo').textContent='Tag read: '+await readOneTag()}catch(e){$('bridgeInfo').textContent=e.message}finally{usbAuto.paused--}};

// ---------- tab hooks ----------
window.onTabShown=name=>{
 if(name==='reports')loadReports();
 if(name==='freetag')loadRewrites();
 if(name==='gate'){loadGateSettings().then(refreshGateEvents);loadGateReaders()}
 if(name==='users'){loadUsers();loadMobileInfo();showBridgeInfo()}
};
setInterval(()=>{if(!$('users').classList.contains('hidden'))checkUsbStatus()},5000);
