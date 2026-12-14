// Stock-check (audit) reports from the mobile app and the website, plus Excel downloads.
const ExcelJS=require('exceljs');
const db=require('./db');
const {clean,has,num,httpError,route,normEpc,parseDateTime}=require('./util');

const RESULT_ORDER={MISSING:0,FOUND:1,SOLD:2,UNKNOWN:3};
const RESULT_LABEL={FOUND:'Found (in stock)',MISSING:'Missing',SOLD:'Sold item scanned',UNKNOWN:'Unknown tag'};
const RESULT_FILL={FOUND:'FFE8F7EF',MISSING:'FFFDE2E1',SOLD:'FFFFF4DA',UNKNOWN:'FFEDF2F7'};

// Compares scanned EPCs with the stock in the database and saves the report.
// ignoreUnknown: tags that are not registered are dropped (not counted, not saved) - used for the mobile app.
async function createReport({source,userId=null,performedBy,deviceId,scannedAt,durationSeconds,notes,epcs,ignoreUnknown=false}){
 if(!Array.isArray(epcs))throw httpError(400,'scanned_epcs must be a list of EPCs');
 if(epcs.length>20000)throw httpError(413,'Too many EPCs in one report (max 20000)');
 const scanned=[...new Set(epcs.map(normEpc).filter(Boolean))];
 const [items]=await db.query('SELECT id,epc,item_code,category,purity,weight_g,pcs,status FROM items ORDER BY id DESC');
 const inStock=new Map(),sold=new Map();
 for(const x of items){const k=normEpc(x.epc);if(x.status==='IN_STOCK')inStock.set(k,x);else if(!sold.has(k))sold.set(k,x)}
 const rows=[];
 for(const epc of scanned){
  const x=inStock.get(epc)||sold.get(epc);
  if(!x&&ignoreUnknown)continue;
  rows.push({epc,result:inStock.has(epc)?'FOUND':x?'SOLD':'UNKNOWN',item:x||null});
 }
 const seen=new Set(scanned);
 for(const [epc,x] of inStock)if(!seen.has(epc))rows.push({epc,result:'MISSING',item:x});
 const count=r=>rows.filter(x=>x.result===r).length;
 const header={source,user_id:userId,performed_by:clean(performedBy).slice(0,120)||'Unknown',device_id:clean(deviceId).slice(0,120)||null,
  scanned_at:parseDateTime(scannedAt),duration_seconds:has(durationSeconds)?Math.max(0,Math.round(num(durationSeconds))):null,
  notes:clean(notes).slice(0,500)||null,expected_count:inStock.size,scanned_count:rows.length-count('MISSING'),
  found_count:count('FOUND'),missing_count:count('MISSING'),sold_count:count('SOLD'),unknown_count:count('UNKNOWN')};
 const conn=await db.getConnection();
 try{
  await conn.beginTransaction();
  const cols=Object.keys(header);
  const [ins]=await conn.query(`INSERT INTO audit_reports(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`,Object.values(header));
  const id=ins.insertId;
  for(let i=0;i<rows.length;i+=1000){
   const chunk=rows.slice(i,i+1000).map(r=>[id,r.epc,r.result,r.item?.id??null,r.item?.item_code??null,r.item?.category??null,r.item?.purity??null,r.item?.weight_g??null,r.item?.pcs??null]);
   await conn.query('INSERT INTO audit_report_items(report_id,epc,result,item_id,item_code,category,purity,weight_g,pcs) VALUES ?',[chunk]);
  }
  await conn.commit();
  return getReport(id);
 }catch(e){await conn.rollback();throw e}finally{conn.release()}
}

async function getReport(id){
 const [r]=await db.query('SELECT * FROM audit_reports WHERE id=?',[id]);
 if(!r.length)throw httpError(404,'Report not found');
 const [items]=await db.query('SELECT epc,result,item_id,item_code,category,purity,weight_g,pcs FROM audit_report_items WHERE report_id=?',[id]);
 items.sort((a,b)=>RESULT_ORDER[a.result]-RESULT_ORDER[b.result]||String(a.item_code||a.epc).localeCompare(String(b.item_code||b.epc)));
 return {...r[0],items};
}

async function listReports(q){
 const where=[],args=[];
 if(has(q.source)){where.push('source=?');args.push(clean(q.source).toUpperCase())}
 if(has(q.from)){where.push('scanned_at>=?');args.push(clean(q.from)+(clean(q.from).length===10?' 00:00:00':''))}
 if(has(q.to)){where.push('scanned_at<=?');args.push(clean(q.to)+(clean(q.to).length===10?' 23:59:59':''))}
 if(has(q.user_id)){where.push('user_id=?');args.push(q.user_id)}
 const limit=Math.min(500,Math.max(1,parseInt(q.limit,10)||100));
 const [r]=await db.query(`SELECT * FROM audit_reports ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY scanned_at DESC,id DESC LIMIT ${limit}`,args);
 return r;
}

// ---------- Excel ----------
function styleHeader(row){row.font={bold:true,color:{argb:'FFFFFFFF'}};row.eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF17243A'}}})}
async function sendWorkbook(res,wb,filename){
 res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
 await wb.xlsx.write(res);res.end();
}
async function reportWorkbook(rep){
 const wb=new ExcelJS.Workbook();wb.creator='Asha Jewellers RFID';
 const s=wb.addWorksheet('Summary');
 s.columns=[{width:26},{width:40}];
 s.addRow(['ASHA JEWELLERS — Stock check report']).font={bold:true,size:14};
 s.addRow([]);
 [['Report No.',rep.id],['Done by',rep.performed_by],['Source',rep.source==='MOBILE'?'Mobile app':'Website'],['Device',rep.device_id||'—'],
  ['Scanned at',rep.scanned_at],['Scan duration (s)',rep.duration_seconds??'—'],['Notes',rep.notes||'—'],[],
  ['Expected in stock',rep.expected_count],['Tags scanned',rep.scanned_count],['Found',rep.found_count],['Missing',rep.missing_count],
  ['Sold items scanned',rep.sold_count],['Unknown tags',rep.unknown_count]].forEach(r=>{const row=s.addRow(r);if(r.length)row.getCell(1).font={bold:true}});
 const sheet=wb.addWorksheet('Items',{views:[{state:'frozen',ySplit:1}]});
 sheet.columns=[{header:'Result',key:'result',width:20},{header:'RFID EPC',key:'epc',width:30},{header:'Item Code',key:'item_code',width:18},
  {header:'Category',key:'category',width:16},{header:'Purity',key:'purity',width:10},{header:'Weight (g)',key:'weight_g',width:12},{header:'PC',key:'pcs',width:8}];
 styleHeader(sheet.getRow(1));
 for(const it of rep.items){
  const row=sheet.addRow({...it,result:RESULT_LABEL[it.result]||it.result,weight_g:it.weight_g==null?null:Number(it.weight_g)});
  row.getCell('result').fill={type:'pattern',pattern:'solid',fgColor:{argb:RESULT_FILL[it.result]||'FFFFFFFF'}};
  row.getCell('weight_g').numFmt='0.000';
 }
 sheet.autoFilter={from:'A1',to:'G1'};
 return wb;
}

function mountReports(app){
 app.get('/api/audit-reports',route(async(q,s)=>s.json(await listReports(q.query))));
 app.get('/api/audit-reports/:id',route(async(q,s)=>s.json(await getReport(q.params.id))));
 app.get('/api/audit-reports/:id/excel',route(async(q,s)=>{
  const rep=await getReport(q.params.id);
  await sendWorkbook(s,await reportWorkbook(rep),`asha-stock-check-${rep.id}-${String(rep.scanned_at).slice(0,10)}.xlsx`);
 }));
 app.delete('/api/audit-reports/:id',route(async(q,s)=>{
  const [r]=await db.query('DELETE FROM audit_reports WHERE id=?',[q.params.id]);
  if(!r.affectedRows)throw httpError(404,'Report not found');s.json({ok:true});
 }));
 // Website "RFID Stock Audit" → save as a report.
 app.post('/api/audit-reports',route(async(q,s)=>{
  const b=q.body;
  s.status(201).json(await createReport({source:'WEBSITE',performedBy:clean(b.performed_by)||'Website',deviceId:'Website',scannedAt:b.scanned_at,durationSeconds:b.duration_seconds,notes:b.notes,epcs:b.scanned_epcs}));
 }));
}

module.exports={createReport,getReport,listReports,mountReports,sendWorkbook,styleHeader,ExcelJS};
