const mysql=require('mysql2/promise');
// dateStrings for DATE/DATETIME columns: return 'YYYY-MM-DD[ HH:MM:SS]' local values instead of JS Dates,
// which would be shifted (e.g. to the previous day) when serialised as UTC in India.
module.exports=mysql.createPool({host:process.env.DB_HOST,port:+(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME,waitForConnections:true,connectionLimit:10,decimalNumbers:true,dateStrings:['DATE','DATETIME']});
