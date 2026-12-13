// Small helpers shared by every route module.
const clean=v=>String(v??'').trim();
const has=v=>v!==undefined&&v!==null&&String(v).trim()!=='';
const num=(v,d=0)=>{if(!has(v))return d;const x=Number(v);return Number.isFinite(x)?x:d};
const r2=x=>Math.round((x+Number.EPSILON)*100)/100;
const today=()=>new Date().toLocaleDateString('en-CA'); // local YYYY-MM-DD
const pad=n=>String(n).padStart(2,'0');
// Local 'YYYY-MM-DD HH:MM:SS' for DATETIME columns (no UTC shift).
const localDateTime=(d=new Date())=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
// Accepts an ISO / 'YYYY-MM-DD HH:MM[:SS]' string; returns a local DATETIME string, or the fallback.
function parseDateTime(v,fallback=localDateTime()){
 if(!has(v))return fallback;
 const d=new Date(String(v).trim().replace(' ','T'));
 return Number.isNaN(d.getTime())?fallback:localDateTime(d);
}
const httpError=(status,message)=>Object.assign(new Error(message),{status});
const route=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
// EPC as stored by readers: hex, upper case, no spaces or dashes.
const normEpc=v=>clean(v).replace(/[\s:-]/g,'').toUpperCase();
const isHexEpc=v=>/^[0-9A-F]+$/.test(v)&&v.length%4===0&&v.length>=4&&v.length<=124;

module.exports={clean,has,num,r2,today,localDateTime,parseDateTime,httpError,route,normEpc,isHexEpc};
