import {readFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';

const tables=['elections','events','campaign_announcements','republic_runs','replicas',
  'crisis_runs','mixed_runs','mixed_usage','personal_sessions'];

export function readArchive(){
  return Array.from({length:40},(_,i)=>{
    const file=new URL('../archive/'+String(i+1).padStart(2,'0')+'.json',import.meta.url);
    const run=JSON.parse(readFileSync(file,'utf8'));
    const [e]=run.elections;
    assert.equal(run.elections.length,1);
    assert.ok(['complete','failed'].includes(e.status));
    for(const table of tables.slice(1))assert.ok(run[table].every(r=>r.election===e.id));
    return run;
  });
}

// Import only into an empty database. Identifiers come from the local schema.
export function importArchive(db){
  db.exec('BEGIN IMMEDIATE');
  try{
    const archive=readArchive();
    const existing=db.prepare('SELECT id FROM elections ORDER BY rowid LIMIT 40').all();
    if(existing.length){
      assert.deepEqual(existing.map(x=>x.id),archive.map(x=>x.elections[0].id),
        'Questo database contiene già una storia diversa. Usa un nuovo file AICRACY_DB.');
    }else{
      for(const table of tables){
        const cols=db.prepare('PRAGMA table_info('+table+')').all().map(row=>row.name);
        const insert=db.prepare('INSERT INTO '+table+' ('+cols.join(',')+') VALUES ('+cols.map(()=>'?').join(',')+')');
        for(const run of archive)for(const row of run[table]){
          insert.run(...cols.map(k=>{
            const val=row[k];
            return val!=null && typeof val==='object'?JSON.stringify(val):val??null;
          }));
        }
      }
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(),undefined);
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}
