import {randomInt} from 'node:crypto';

// Temporary, server-only. Never expose individual ballots via the events API.
export function journalFor(db,id){
  db.exec('CREATE TABLE IF NOT EXISTS mixed_journal(election TEXT REFERENCES elections(id),k TEXT,value TEXT,PRIMARY KEY(election,k))');
  const read=db.prepare('SELECT value FROM mixed_journal WHERE election=? AND k=?');
  const put=db.prepare('INSERT INTO mixed_journal VALUES(?,?,?)');
  const get=k=>JSON.parse(read.get(id,k)?.value??'null');
  const save=(k,value)=>put.run(id,k,JSON.stringify(value));
  let index=0;
  const previous=new Map();
  for(const row of db.prepare('SELECT * FROM events WHERE election=? ORDER BY id').all(id)){
    const k=JSON.stringify([row.phase,row.type,row.private,row.payload]);
    if(!previous.has(k)) previous.set(k,[]);
    previous.get(k).push(row.id);
  }
  return {get,save,
    random(limit){
      const k='draw:'+(index++)+':'+limit;
      const old=get(k);
      if(old!==null) return old;
      const n=randomInt(limit);
      save(k,n);
      return n;
    },
    existing(phase,type,secret,data){
      return previous.get(JSON.stringify([phase,type,Number(secret),JSON.stringify(data)]))?.shift();
    },
    clear(){db.prepare('DELETE FROM mixed_journal WHERE election=?').run(id);}
  };
}
