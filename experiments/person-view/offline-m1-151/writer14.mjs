import {openLab} from './lab14.mjs';
const db=openLab(process.argv[2]);
const op=JSON.parse(process.argv[3]);
process.once('message',()=>{
  let result;
  try{ result=db.write(op)?'written':'duplicate'; }
  catch(e){result=e.message;}
  finally{db.close();}
  process.send(result,()=>process.disconnect());
});
process.send('ready');
