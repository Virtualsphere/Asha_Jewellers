const mysql=require('mysql2/promise');
// dateStrings for DATE/DATETIME columns: return 'YYYY-MM-DD[ HH:MM:SS]' local values instead of JS Dates,
// which would be shifted (e.g. to the previous day) when serialised as UTC in India.
const pool=mysql.createPool({host:process.env.DB_HOST,port:+(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME,waitForConnections:true,connectionLimit:10,decimalNumbers:true,dateStrings:['DATE','DATETIME']});
// Each connection uses the shop's time zone, so NOW() and TIMESTAMP columns match the times the app writes.
// India has no daylight saving, so a fixed offset is safe. Override with DB_TIMEZONE in .env.
const DB_TZ=process.env.DB_TIMEZONE||'+05:30';
pool.pool.on('connection',conn=>conn.query('SET time_zone=?',[DB_TZ],e=>{if(e)console.error('Could not set MySQL time_zone:',e.message)}));
module.exports=pool;
