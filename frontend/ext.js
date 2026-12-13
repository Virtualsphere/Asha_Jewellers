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
async function checkBridgePill(){
 const el=$('bridgeState');
 try{const s=await bridge.call('/status');
  el.textContent=(s.usb.connected?'Reader Bridge: USB reader ready':s.usb.attached?'Reader Bridge: USB reader found':'Reader Bridge: running, no USB reader')+(s.gate&&s.gate.monitoring?(s.gate.connected?' · door watched':' · DOOR READER OFFLINE'):'');
  el.className='pill '+(s.usb.attached||s.usb.connected?'ok':'');return s;
 }catch{el.textContent='Reader Bridge: offline';el.className='pill';return null}
}
async function readOneTag(){
 const r=await bridge.call('/usb/scan','POST',{ms:800});
 if(!r.epcs.length)throw Error('No tag read. Put the tag on the USB reader and try again.');
 if(r.epcs.length>1)throw Error(`More than one tag on the reader (${r.epcs.join(', ')}). Keep only one tag on it.`);
 return r.epcs[0];
}
document.querySelectorAll('.usbRead').forEach(b=>b.onclick=async()=>{
 const target=$(b.dataset.target),label=b.textContent;b.disabled=true;b.textContent='Reading…';
 try{
  target.value=await readOneTag();
  target.dispatchEvent(new Event('input'));
  if(b.dataset.enter)target.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
 }catch(e){alert(e.message)}finally{b.disabled=false;b.textContent=label}
});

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
$('ftRead').onclick=async()=>{
 const b=$('ftRead');b.disabled=true;
 try{$('ftOld').value=await readOneTag();await describeOldTag($('ftOld').value)}catch(e){setStatus('ftStatus',esc(e.message),true)}finally{b.disabled=false}
};
$('ftOld').addEventListener('change',()=>{if($('ftOld').value.trim())describeOldTag($('ftOld').value.trim()).catch(e=>setStatus('ftStatus',esc(e.message),true))});
$('ftGen').onclick=async()=>{try{$('ftNew').value=(await api('/tags/next-epc')).epc}catch(e){setStatus('ftStatus',esc(e.message),true)}};
$('ftClear').onclick=()=>{['ftOld','ftNew','ftPwd','ftNotes'].forEach(id=>$(id).value='');setStatus('ftStatus','Step 1: put the sold item\'s tag on the USB reader and click Read. Step 2: Generate a new EPC. Step 3: Write.')};
$('ftWrite').onclick=async()=>{
 const oldEpc=$('ftOld').value.trim(),newEpc=$('ftNew').value.trim(),pwd=$('ftPwd').value.trim();
 if(!oldEpc){setStatus('ftStatus','Read the tag first.',true);return}
 if(!newEpc){setStatus('ftStatus','Generate or type the new EPC.',true);return}
 if(pwd&&!HEX8.test(pwd)){setStatus('ftStatus','Access password must be 8 hex characters (or blank).',true);return}
 const b=$('ftWrite');b.disabled=true;
 try{
  const chk=await api('/tags/check','POST',{old_epc:oldEpc,new_epc:newEpc});
  if(!confirm(`Write new EPC\n${chk.new_epc}\nto the tag that now reads\n${chk.old_epc}?`))return;
  setStatus('ftStatus','Writing… keep the tag still on the reader.');
  const w=await bridge.call('/usb/write-epc','POST',{old_epc:chk.old_epc,new_epc:chk.new_epc,access_password:pwd||undefined});
  try{
   await api('/tags/rewrites','POST',{old_epc:chk.old_epc,new_epc:chk.new_epc,notes:$('ftNotes').value.trim()});
  }catch(e){
   setStatus('ftStatus',`The tag was written with <b>${esc(chk.new_epc)}</b>, but saving the record failed: ${esc(e.message)}. Note the new EPC; the tag can still be used in Add / Edit Stock.`,true);return;
  }
  setStatus('ftStatus',`Done. The tag now has EPC <b>${esc(chk.new_epc)}</b>${w.verified?' (read back and verified)':' (written, but it was not read back — check with Read)'}. It is listed below as FREE and offered in Add / Edit Stock.`);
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
function enableSound(){
 audioCtx=audioCtx||new (window.AudioContext||window.webkitAudioContext)();
 audioCtx.resume();soundOn=true;localStorage.setItem('asha_gate_sound','1');
 $('gateSound').textContent='Alarm sound ON (click to test)';
}
$('gateSound').onclick=()=>{if(soundOn&&audioCtx){siren();return}enableSound();siren()};
// Browsers only allow sound after a click on the page: re-arm it on the first click.
document.addEventListener('click',()=>{if(soundOn&&!audioCtx)enableSound()},{once:true});
if(soundOn)$('gateSound').textContent='Alarm sound ON (click anywhere once to arm)';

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
const GATE_PILL={ALERT:['ALERT — NOT SOLD','bad-pill'],SOLD:['SOLD — OK','ok-pill'],UNKNOWN:['UNKNOWN TAG','']};
async function refreshGateEvents(){
 try{
  const f=$('gateFilter').value,r=await api('/gate/events?limit=200'+(f?'&result='+f:''));
  setStatus('gateState',r.open_alerts?`<b>${r.open_alerts} alert(s) waiting to be acknowledged.</b>`:'No open alerts.',r.open_alerts>0);
  $('gateRows').innerHTML=r.events.map(e=>{const [t,c]=GATE_PILL[e.result];return `<tr class="${e.result==='ALERT'&&!e.acknowledged_at?'alert':''}"><td>${esc(e.created_at)}</td><td>${esc(e.reader_name||'—')}</td><td><span class="pill ${c}">${t}</span></td><td>${esc(e.epc)}</td><td>${esc(e.item_code||'—')}${e.category?' · '+esc(e.category):''}</td><td>${e.weight_g==null?'—':g3(e.weight_g)}</td><td>${e.acknowledged_at?esc(e.acknowledged_at)+' · '+esc(e.acknowledged_by||''):'—'}</td><td>${e.result==='ALERT'&&!e.acknowledged_at?`<button class="small" onclick="ackGate(${e.id})">Acknowledge</button>`:''}</td></tr>`}).join('')||'<tr><td colspan="8">No door events yet.</td></tr>';
 }catch(e){setStatus('gateState',esc(e.message),true)}
}
$('gateFilter').onchange=refreshGateEvents;$('gateRefresh').onclick=()=>{refreshGateEvents();loadGateReaders();bridgeGateStatus()};
$('gateFrom').value=today();$('gateTo').value=today();
$('gateExcel').onclick=()=>{location.href=`/api/gate/events/excel?from=${$('gateFrom').value}&to=${$('gateTo').value}`};

let sysInfo=null;
async function getSysInfo(){if(!sysInfo)sysInfo=await api('/system/info');return sysInfo}
// ----- doors (one per door reader; the key links the bridge's checks to the door) -----
async function loadGateReaders(){
 try{
  const list=await api('/gate/readers');
  window._gates=list;
  $('grList').innerHTML=list.map(g=>`<div class="panel" style="background:#f8fafc;margin-bottom:10px">
<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><b>${esc(g.name)}</b> ${g.active?'<span class="pill ok-pill">ON</span>':'<span class="pill bad-pill">OFF</span>'} <span class="hint">· repeat cooldown ${g.cooldown_seconds} s · last tag ${esc(g.last_seen_at||'never')}</span></div>
<div class="actions" style="margin:0"><button class="secondary small" onclick="simulateGate(${g.id})">Simulate tag</button><button class="secondary small" onclick="toggleGate(${g.id})">${g.active?'Switch off':'Switch on'}</button><button class="danger small" onclick="deleteGate(${g.id})">Delete</button></div></div></div>`).join('')||'<p class="hint">No doors yet. One called "Main door" is added when you first start monitoring.</p>';
  const sel=$('gcDoor'),keep=sel.value||(gateBridge&&gateBridge.door_key)||'';
  sel.innerHTML=list.filter(g=>g.active).map(g=>`<option value="${esc(g.reader_key)}">${esc(g.name)}</option>`).join('')||'<option value="">Main door (added on start)</option>';
  if(keep&&[...sel.options].some(o=>o.value===keep))sel.value=keep;
 }catch(e){$('grList').innerHTML=`<p class="hint">${esc(e.message)}</p>`}
}
$('grAdd').onclick=async()=>{
 try{await api('/gate/readers','POST',{name:$('grName').value,cooldown_seconds:$('grCooldown').value});$('grName').value='';loadGateReaders()}catch(e){alert(e.message)}
};
window.simulateGate=async id=>{
 const g=(window._gates||[]).find(x=>x.id===id);if(!g)return;
 const epc=prompt('EPC to send as if the door reader saw it (try an IN STOCK item to hear the alarm):','');
 if(!epc)return;
 try{const r=await fetch(`/api/gate/${g.reader_key}/upload`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({epcs:[epc]})}).then(x=>x.json());
  alert(r.error||`Result: ${r.results.map(x=>x.result+(x.repeat?' (repeat, within cooldown)':'')).join(', ')}${r.alarm?' — ALARM':''}`);pollGate();refreshGateEvents();loadGateReaders();
 }catch(e){alert(e.message)}
};
window.toggleGate=async id=>{
 const g=(window._gates||[]).find(x=>x.id===id);if(!g)return;
 try{await api('/gate/readers/'+id,'PUT',{name:g.name,cooldown_seconds:g.cooldown_seconds,active:!g.active});loadGateReaders()}catch(e){alert(e.message)}
};
window.deleteGate=async id=>{if(!confirm('Delete this door? Its past events stay in the history.'))return;try{await api('/gate/readers/'+id,'DELETE');loadGateReaders()}catch(e){alert(e.message)}};

// ----- door reader connection & monitoring (through the Reader Bridge, like the inventory app) -----
let gateBridge=null,gateFormFilled=false,gateNoteMsg=null;
// A message from the last action (connect failed, COM ports found…) stays on top for 10 s.
function gateNote(html,bad=false){gateNoteMsg={html,bad,until:Date.now()+10000};setStatus('gcState',html,bad)}
const isCom=a=>/^COM\d+$/i.test(String(a||'').trim());
function gateAddrMode(){
 const com=$('gcType').value==='com';
 $('gcAddrLabel').textContent=com?'COM port':'Reader IP address';
 $('gcAddress').placeholder=com?'e.g. COM3':'e.g. 192.168.1.100';
 $('gcDetect').classList.toggle('hidden',!com);
}
$('gcType').onchange=()=>{$('gcAddress').value='';gateAddrMode();if($('gcType').value==='com')detectPorts()};
async function detectPorts(){
 try{const r=await bridge.call('/gate/ports');
  $('gcPorts').innerHTML=r.ports.map(p=>`<option value="${p}">`).join('');
  if(r.ports.length&&!isCom($('gcAddress').value))$('gcAddress').value=r.ports[0];
  gateNote(r.ports.length?`COM ports on this PC: ${r.ports.join(', ')}`:'No COM ports detected. Check the cable / USB-serial driver, or type the port.',!r.ports.length);
 }catch(e){gateNote(esc(e.message),true)}
}
$('gcDetect').onclick=detectPorts;
function alarmSettings(){
 return {buzzer_on:$('gaBuzzer').checked,buzzer_gpo:+$('gaBuzzerGpo').value,light_on:$('gaLight').checked,light_gpo:+$('gaLightGpo').value,pulse_ms:+$('gaPulse').value};
}
function fillGateForm(g){
 if(gateFormFilled)return;gateFormFilled=true;
 if(g.address){$('gcType').value=isCom(g.address)?'com':'ip';$('gcAddress').value=g.address}
 $('gcAntennas').value=String(g.antennas||1);
 const pw=[...$('gcPower').options].map(o=>+o.value).reduce((b,v)=>Math.abs(v-g.power)<Math.abs(b-g.power)?v:b,30);$('gcPower').value=String(pw);
 $('gaBuzzer').checked=g.buzzer_on;$('gaBuzzerGpo').value=String(g.buzzer_gpo);
 $('gaLight').checked=g.light_on;$('gaLightGpo').value=String(g.light_gpo);
 $('gaPulse').value=[...$('gaPulse').options].some(o=>+o.value===g.pulse_ms)?String(g.pulse_ms):'700';
 if(g.door_key&&[...$('gcDoor').options].some(o=>o.value===g.door_key))$('gcDoor').value=g.door_key;
 gateAddrMode();
}
function showGateState(g){
 gateBridge=g;fillGateForm(g);
 const connected=g.connected;
 ['gcType','gcAddress','gcAntennas','gcPower','gcDetect'].forEach(id=>$(id).disabled=connected||g.monitoring);
 $('gcDoor').disabled=g.monitoring;
 $('gcConnect').disabled=connected;$('gcDisconnect').disabled=!connected&&!g.reconnecting;$('gcTest').disabled=!connected;
 $('gmStart').disabled=!connected||g.monitoring;$('gmStop').disabled=!g.monitoring;
 let text,bad=false;
 if(g.monitoring&&connected&&g.reading)text=`<b>Monitoring</b> ${esc(g.door_name||'the door')} on ${esc(g.address)} since ${esc(g.started_at)}. Items still in stock sound the ${[g.buzzer_on?'buzzer':'',g.light_on?'light':''].filter(Boolean).join(' and ')||'website alarm only'}.`;
 else if(g.monitoring){text=`<b>Monitoring is on, but the reader at ${esc(g.address)} is not responding — reconnecting every 5 s.</b>`;bad=true}
 else if(connected)text=`Connected to ${esc(g.address)}. Press <b>Start monitoring</b>.`;
 else if(g.reconnecting){text=`Reconnecting to ${esc(g.address)}…`;bad=true}
 else text='Not connected. Enter the reader\'s IP address or COM port and press Connect.';
 if(g.last_error)text+=`<br><small>${esc(g.last_error)}</small>`;
 if(g.last_alarm)text+=`<br><small>Last alarm: ${esc(g.last_alarm)}</small>`;
 if(gateNoteMsg&&Date.now()<gateNoteMsg.until)setStatus('gcState',gateNoteMsg.html+`<br><small>${text}</small>`,gateNoteMsg.bad);
 else setStatus('gcState',text,bad);
 $('gtReads').textContent=g.reads;$('gtChecked').textContent=g.checked;$('gtAlerts').textContent=g.alerts;$('gtSold').textContent=g.sold;$('gtUnknown').textContent=g.unknown;
}
async function bridgeGateStatus(){
 try{showGateState(await bridge.call('/gate/status'))}
 catch(e){
  gateBridge=null;
  ['gcConnect','gcDisconnect','gcTest','gmStart','gmStop'].forEach(id=>$(id).disabled=true);
  setStatus('gcState',esc(e.message),true);
 }
}
async function gateAction(btn,fn){
 const label=btn.textContent;btn.disabled=true;btn.textContent='Please wait…';
 try{const r=await fn();if(r&&r.address!==undefined){gateNoteMsg=null;showGateState(r)}return r}
 catch(e){gateNote(esc(e.message),true);return null}
 finally{btn.textContent=label;bridgeGateStatus()}
}
$('gcConnect').onclick=()=>{
 const address=$('gcAddress').value.trim();
 if(!address){gateNote($('gcType').value==='com'?'Enter or detect the COM port.':'Enter the door reader\'s IP address.',true);return}
 gateNote(`Connecting to ${esc(address)}…`);
 gateAction($('gcConnect'),()=>bridge.call('/gate/connect','POST',{address,antennas:+$('gcAntennas').value,power:+$('gcPower').value}));
};
$('gcDisconnect').onclick=()=>{
 if(gateBridge&&gateBridge.monitoring&&!confirm('Disconnect the door reader? The door will not be watched until you connect again.'))return;
 gateAction($('gcDisconnect'),()=>bridge.call('/gate/disconnect','POST'));
};
$('gcTest').onclick=()=>gateAction($('gcTest'),async()=>{const r=await bridge.call('/gate/test-alarm','POST',alarmSettings());gateNote(`Test alarm sent: ${esc(r.pulsed)}.`);return null});
$('gmStart').onclick=()=>gateAction($('gmStart'),async()=>{
 let key=$('gcDoor').value,name=$('gcDoor').selectedOptions[0]?.textContent||'';
 if(!key){const d=await api('/gate/readers','POST',{name:'Main door',cooldown_seconds:10});key=d.reader_key;name=d.name;await loadGateReaders();$('gcDoor').value=key}
 return bridge.call('/gate/start','POST',{door_key:key,door_name:name,...alarmSettings()});
});
$('gmStop').onclick=()=>{
 if(!confirm('Stop monitoring the door? Items leaving will not raise an alarm.'))return;
 gateAction($('gmStop'),()=>bridge.call('/gate/stop','POST'));
};
['gaBuzzer','gaBuzzerGpo','gaLight','gaLightGpo','gaPulse'].forEach(id=>$(id).onchange=()=>{
 if(gateBridge)bridge.call('/gate/settings','POST',alarmSettings()).then(showGateState).catch(e=>gateNote(esc(e.message),true));
});
gateAddrMode();
setInterval(()=>{if(!$('gate').classList.contains('hidden'))bridgeGateStatus()},2000);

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
 try{const s=await bridge.call('/status');$('bridgeInfo').textContent=JSON.stringify(s,null,2)}catch(e){$('bridgeInfo').textContent=e.message}
 checkBridgePill();
}
$('bridgeSave').onclick=()=>{localStorage.setItem('asha_bridge_url',$('bridgeUrl').value.trim()||'http://127.0.0.1:8765');showBridgeInfo()};
$('bridgeTest').onclick=async()=>{try{$('bridgeInfo').textContent='Tag read: '+await readOneTag()}catch(e){$('bridgeInfo').textContent=e.message}};

// ---------- tab hooks ----------
window.onTabShown=name=>{
 if(name==='reports')loadReports();
 if(name==='freetag'){loadRewrites();checkBridgePill()}
 if(name==='gate'){refreshGateEvents();loadGateReaders();bridgeGateStatus()}
 if(name==='users'){loadUsers();loadMobileInfo();showBridgeInfo()}
};
checkBridgePill();setInterval(checkBridgePill,20000);
